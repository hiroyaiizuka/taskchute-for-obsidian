import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import type { Locator, Page, TestInfo } from "@playwright/test"

// Throwaway, on ci/align86-compare only: what happened around a grip that stays hidden under the mouse.
// It only listens and reads: it adds no wait and no mouse move, and the checks stay as they are.

type Entry = Record<string, unknown>
declare global {
  interface Window {
    gripWatch?: { log: Entry[] }
  }
}

const OUT = process.env.WATCH_DIR ?? ""
const run = (file: string, args: string[]): string => {
  try {
    return execFileSync(file, args, { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] })
  } catch {
    return "(not available)"
  }
}

/** Names of the processes, without their arguments, and the windows and the pointer of the X display. */
const machine = () => ({
  load: fs.existsSync("/proc/loadavg") ? fs.readFileSync("/proc/loadavg", "utf8").trim() : "",
  processes: run("ps", ["-eo", "pid,ppid,etimes,pcpu,stat,comm"]).split("\n").filter((l) => /obsidian|node|xvfb|claude|sleep|sh$/i.test(l)),
  windows: run("xwininfo", ["-root", "-tree"]).split("\n").filter((l) => /0x/.test(l)).map((l) => l.trim()),
  pointer: run("xdotool", ["getmouselocation"]).trim(),
})

export async function watchMouse(page: Page): Promise<void> {
  fs.appendFileSync(path.join(OUT, "machine.jsonl"), JSON.stringify({ at: Date.now(), ...machine() }) + "\n")
  await page.evaluate(() => {
    const log: Entry[] = []
    window.gripWatch = { log }
    const add = (entry: Entry) => {
      log.push({ at: Date.now(), ...entry })
      if (log.length > 400) log.shift()
    }
    const name = (n: EventTarget | null) =>
      n instanceof Element ? `${n.tagName}.${n.getAttribute("class") ?? ""}`.slice(0, 80) : n === null ? null : "document"
    const quiet = { capture: true, passive: true }
    for (const type of ["mousemove", "mouseover", "mouseout", "mousedown", "mouseup", "wheel"]) {
      document.addEventListener(
        type,
        (e) => {
          const m = e as MouseEvent
          add({ type, x: m.clientX, y: m.clientY, sx: m.screenX, sy: m.screenY, trusted: e.isTrusted, on: name(e.target), other: name(m.relatedTarget) })
        },
        quiet,
      )
    }
    document.documentElement.addEventListener("mouseleave", () => add({ type: "left the page" }))
    document.documentElement.addEventListener("mouseenter", () => add({ type: "entered the page" }))
    for (const type of ["blur", "focus", "resize"]) {
      window.addEventListener(type, (e) => {
        if (e.target === window) add({ type: `window ${type}`, width: window.innerWidth, height: window.innerHeight })
      })
    }
    document.addEventListener("visibilitychange", () => add({ type: "visibility", now: document.visibilityState }))
    document.addEventListener("scroll", (e) => add({ type: "scroll", on: name(e.target) }), quiet)
    const isRow = (n: Node) => n instanceof Element && (n.matches(".task-item") || !!n.querySelector(".task-item"))
    const over = ".notice, .notice-container, .tooltip, .modal-container, .popover, .menu, .suggestion-container"
    new MutationObserver((records) => {
      let added = 0
      let removed = 0
      for (const r of records) {
        for (const n of Array.from(r.addedNodes)) {
          if (isRow(n)) added++
          if (n instanceof Element && n.matches(over)) add({ type: "over the page", on: name(n) })
        }
        for (const n of Array.from(r.removedNodes)) if (isRow(n)) removed++
      }
      if (added || removed) add({ type: "rows redrawn", added, removed })
    }).observe(document.body, { childList: true, subtree: true })
    // Which row and grip count as hovered, whenever that changes. Asking this lays nothing out.
    let last = ""
    window.setInterval(() => {
      const row = document.querySelector<HTMLElement>(".task-item:hover")
      const now = `${row?.dataset.taskPath ?? "-"} | grip ${!!document.querySelector(".drag-handle:hover")} | page ${document.documentElement.matches(":hover")}`
      if (now !== last) add({ type: "hovered", now })
      last = now
    }, 100)
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        add({ type: "layout shift", start: Math.round(performance.timeOrigin + e.startTime), value: (e as unknown as { value: number }).value })
      }
    }).observe({ type: "layout-shift" })
  })
}

const look = (el: Element) => {
  const round = (r: DOMRect) => [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 100) / 100)
  const name = (n: Element) => `${n.tagName}.${n.getAttribute("class") ?? ""}`
  const log = window.gripWatch?.log ?? []
  const mouse = [...log].reverse().find((e) => e.type === "mousemove") as { x: number; y: number } | undefined
  const row = el.closest(".task-item")
  const box = el.getBoundingClientRect()
  const css = getComputedStyle(el)
  const under = mouse ? document.elementsFromPoint(mouse.x, mouse.y) : []
  const hovered = Array.from(document.querySelectorAll(":hover"))
  return {
    at: Date.now(),
    opacity: css.opacity,
    display: css.display,
    visibility: css.visibility,
    pointerEvents: css.pointerEvents,
    grip: round(box),
    row: row ? round(row.getBoundingClientRect()) : null,
    mouse: mouse ? [mouse.x, mouse.y] : null,
    mouseIsInGrip: !!mouse && mouse.x >= box.left && mouse.x <= box.right && mouse.y >= box.top && mouse.y <= box.bottom,
    underMouse: under.slice(0, 4).map(name),
    gripIsUnderMouse: !!under[0] && el.contains(under[0]),
    gripIsHovered: el.matches(":hover"),
    rowIsHovered: !!row?.matches(":hover"),
    hovered: hovered.slice(-5).map(name),
    hoveredCount: hovered.length,
    focused: document.hasFocus(),
    visible: document.visibilityState,
    canHover: window.matchMedia("(hover: hover)").matches,
    window: [window.innerWidth, window.innerHeight, window.devicePixelRatio, window.outerWidth, window.outerHeight, window.screenX, window.screenY],
    body: document.body.className,
  }
}

let hidden = 0

/** Called right after the check of a grip: one line for each, and the picture and the whole log when the check failed. */
export async function record(page: Page, grip: Locator, testInfo: TestInfo, errorsBefore: number, step: Entry): Promise<void> {
  const seen = await grip.evaluate(look)
  const failed = testInfo.errors.length > errorsBefore
  fs.appendFileSync(path.join(OUT, "checks.jsonl"), JSON.stringify({ failed, ...step, seen }) + "\n")
  if (!failed) return
  const file = path.join(OUT, `hidden-${++hidden}`)
  const log = await page.evaluate(() => window.gripWatch?.log ?? [])
  await page.screenshot({ path: `${file}.png` })
  const afterPicture = await grip.evaluate(look)
  fs.writeFileSync(`${file}.json`, JSON.stringify({ ...step, seen, afterPicture, machine: machine(), log }, null, 1))
  console.log(
    `HIDDEN ${JSON.stringify(step)} grip hovered ${seen.gripIsHovered}, row hovered ${seen.rowIsHovered}, under the mouse ${seen.underMouse[0]}, in the grip's box ${seen.mouseIsInGrip}, after the picture ${afterPicture.opacity}`,
  )
}
