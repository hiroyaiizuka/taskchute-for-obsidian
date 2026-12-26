import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"

// Throwaway: what happened around a grip that stays hidden under the mouse.

type Watch = { log: Array<Record<string, unknown>> }
declare global {
  interface Window {
    gripWatch?: Watch
  }
}

/** Keeps the last mouse events, redraws of the list and changes of the window in the page. */
export async function watchMouse(page: Page): Promise<void> {
  await page.evaluate(() => {
    const watch: Watch = { log: [] }
    window.gripWatch = watch
    const add = (entry: Record<string, unknown>) => {
      watch.log.push({ t: Math.round(performance.now()), ...entry })
      if (watch.log.length > 150) watch.log.shift()
    }
    const name = (node: EventTarget | null) => (node instanceof Element ? `${node.tagName}.${node.getAttribute("class") ?? ""}` : String(node))
    for (const type of ["mousemove", "mousedown", "mouseup", "wheel"]) {
      document.addEventListener(type, (e) => add({ type, x: (e as MouseEvent).clientX, y: (e as MouseEvent).clientY, trusted: e.isTrusted, on: name(e.target) }), { capture: true, passive: true })
    }
    document.documentElement.addEventListener("mouseleave", () => add({ type: "left the page" }))
    document.documentElement.addEventListener("mouseenter", () => add({ type: "entered the page" }))
    for (const type of ["blur", "focus", "resize"]) window.addEventListener(type, () => add({ type, width: window.innerWidth }))
    document.addEventListener("scroll", (e) => add({ type: "scroll", on: name(e.target) }), { capture: true, passive: true })
    const isRow = (n: Node) => n instanceof Element && (n.matches(".task-item, .task-list, .task-list__rows") || !!n.querySelector(".task-item"))
    new MutationObserver((records) => {
      const added = records.reduce((n, r) => n + Array.from(r.addedNodes).filter(isRow).length, 0)
      const removed = records.reduce((n, r) => n + Array.from(r.removedNodes).filter(isRow).length, 0)
      if (added || removed) add({ type: "rows redrawn", added, removed })
      for (const r of records) {
        for (const n of Array.from(r.addedNodes)) if (n instanceof Element && n.matches(".notice, .notice-container, .tooltip, .modal-container, .popover, .menu")) add({ type: "over the page", on: name(n) })
      }
    }).observe(document.body, { childList: true, subtree: true })
  })
}

const look = (el: Element) => {
  const { left, top, width, height } = el.getBoundingClientRect()
  const at = document.elementFromPoint(left + width / 2, top + height / 2)
  const hovered = Array.from(document.querySelectorAll(":hover"))
  return {
    now: Math.round(performance.now()),
    opacity: getComputedStyle(el).opacity,
    box: { left, top, width, height },
    gripIsHovered: el.matches(":hover"),
    rowIsHovered: !!el.closest(".task-item")?.matches(":hover"),
    onTopOfGrip: at ? `${at.tagName}.${at.getAttribute("class") ?? ""}` : null,
    onTopIsGrip: !!at && el.contains(at),
    deepestHovered: hovered.length ? `${hovered[hovered.length - 1].tagName}.${hovered[hovered.length - 1].getAttribute("class") ?? ""}` : null,
    focused: document.hasFocus(),
    visible: document.visibilityState,
    hoverNone: window.matchMedia("(hover: none)").matches,
    body: document.body.className,
    log: window.gripWatch?.log.slice(-80),
  }
}

let count = 0
/** Writes down what the page looks like when the grip is hidden, and whether moving the mouse by 1px shows it. */
export async function recordIfHidden(page: Page, grip: Locator, where: string): Promise<boolean> {
  const seen = await grip.evaluate(look)
  if (seen.opacity === "1") return false
  const file = path.join(process.env.PROBE_DIR!, `hidden-${process.pid}-${++count}`)
  await page.screenshot({ path: `${file}.png` })
  await page.waitForTimeout(300)
  const later = await grip.evaluate(look)
  await page.mouse.move(seen.box.left + seen.box.width / 2 + 1, seen.box.top + seen.box.height / 2)
  await page.waitForTimeout(300)
  const nudged = await grip.evaluate(look)
  fs.writeFileSync(`${file}.json`, JSON.stringify({ where, seen, later: { ...later, log: undefined }, nudged: { ...nudged, log: nudged.log?.slice(-6) } }, null, 1))
  console.log(`HIDDEN ${where}: grip hovered ${seen.gripIsHovered}, row hovered ${seen.rowIsHovered}, on top ${seen.onTopOfGrip}, deepest ${seen.deepestHovered}; after a nudge ${nudged.opacity}`)
  return true
}
