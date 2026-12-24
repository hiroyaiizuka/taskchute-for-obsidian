import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { chromium, expect, type Page } from "@playwright/test"
import { PLUGIN_ID, openTaskChute } from "../helpers/aiTask"
import { enableAi, five, inTurn, licenseActiveAtLoad, releaseDir, restartAfterCrash, scenario, type Release, type Session } from "../helpers/updatelib"

// LEV-542: updates from 3.1.3 with Obsidian's own settings screen, its own
// buttons and its own installPlugin. GitHub only has 3.1.4, so the files
// Obsidian downloads are swapped for those of the build under test at the
// moment it writes them.
//
//   update     the plugin's Update button
//   off-on     switched off, updated at once, switched on again
//   off-on-late  the same, but switched on again 2 s later, once the list is saved without it
//   all        "Update all", with three other real plugins that have updates

const A = "check-a"
const B = "check-b"
// Updated in the order of the community list: these two before TaskChute Plus, charted-roots after it.
const BEFORE = ["calendar", "dataview"]
/** The plugins updated after TaskChute Plus: a small one first (main.js 7 kB), or a large one (9 MB). */
const AFTER = [["bases-lock", "charted-roots"], ["charted-roots", "save-modified-times"]]
/** Bytes of the released styles.css; calendar has none. */
const NEW_CSS: Record<string, number> = { dataview: 2965, "bases-lock": 4049, "charted-roots": 876270, "save-modified-times": 635 }
const OLD_CSS = "/* old */\n"
const FILES = ["community-plugins", "core-plugins", "app", "appearance"]
const SETTLE_MS = 6_000

const manifest = (id: string, version: string) =>
  JSON.stringify({ id, name: id, version, minAppVersion: "1.0.0", description: "Synthetic.", author: "check", isDesktopOnly: false })
const probe = (id: string, version = "1.0.0"): Record<string, string> => ({
  [`.obsidian/plugins/${id}/manifest.json`]: manifest(id, version),
  [`.obsidian/plugins/${id}/main.js`]: "const { Plugin } = require('obsidian')\nmodule.exports = class extends Plugin {}\n",
})
const seed = (ids: string[], more: Record<string, string>): Record<string, string> => ({
  ...more,
  ".obsidian/community-plugins.json": JSON.stringify(ids),
  ".obsidian/core-plugins.json": JSON.stringify({ graph: false, "word-count": false, "file-explorer": true }),
  ".obsidian/app.json": JSON.stringify({ nativeMenus: false, alwaysUpdateLinks: true, tabSize: 3 }),
  ".obsidian/appearance.json": JSON.stringify({ baseFontSize: 18, accentColor: "#336699" }),
})

const sha = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")

function settings(vaultDir: string): Record<string, string> {
  return Object.fromEntries(FILES.map((name) => {
    const file = path.join(vaultDir, ".obsidian", `${name}.json`)
    if (!fs.existsSync(file)) return [name, "ABSENT"]
    const raw = fs.readFileSync(file, "utf8")
    try {
      const value = JSON.parse(raw)
      if (Array.isArray(value)) return [name, JSON.stringify([...value].sort())]
      return [name, JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))))]
    } catch {
      return [name, `BROKEN ${raw.length}`]
    }
  }))
}

const loaded = (page: Page) => page.evaluate(() => Object.keys((window as any).app?.plugins?.plugins ?? {}).sort())

async function openPluginSettings(session: Session): Promise<Page> {
  const ownWindow = session.page.context().waitForEvent("page", { timeout: 10_000 }).catch(() => null)
  await session.page.evaluate(() => {
    const { setting } = (window as any).app
    setting.open()
    setting.openTabById("community-plugins")
  })
  const screen = (await ownWindow) ?? session.page
  await session.page.waitForTimeout(3_000)
  screen.setDefaultTimeout(20_000)
  return screen
}

const row = (screen: Page) => screen.locator(".setting-item", { hasText: "TaskChute Plus" }).first()
const labels = (screen: Page) => screen.locator("button, .clickable-icon").evaluateAll((all) =>
  all.map((el) => (el.textContent || el.getAttribute("aria-label") || "").trim()).filter(Boolean),
)

/** Marks of the old window, the swap of the downloaded files, and what asks for a list save. */
async function prepare(session: Session, to: Release): Promise<void> {
  await licenseActiveAtLoad(session)
  const files = Object.fromEntries(["main.js", "styles.css"].map((name) => [name, fs.readFileSync(path.join(releaseDir(to), name), "utf8")]))
  await session.page.evaluate(
    ([id, files, swap]) => {
      const { plugins, vault } = (window as any).app
      const { adapter } = vault
      const marks: Array<[number, string]> = []
      const mark = (name: string) => {
        marks.push([Date.now(), name])
        localStorage.setItem("check-marks", JSON.stringify(marks))
      }
      ;(window as any).__checkMark = (name: string) => mark(`${name} with ${JSON.stringify([...plugins.enabledPlugins])}`)
      ;(window as any).__checkInstance = (instance: any) => {
        const enabled = instance.onUserEnable
        instance.onUserEnable = function () {
          mark("onUserEnable")
          return enabled.call(this)
        }
      }
      window.addEventListener("pagehide", () => mark("unload"))
      const manager = plugins.plugins[id].aiTaskManager
      const detach = manager.prepareForRendererReload
      manager.prepareForRendererReload = function (...args: unknown[]) {
        mark("detach")
        return detach.apply(this, args)
      }
      const write = adapter.write
      adapter.write = async function (file: string, content: string, ...rest: unknown[]) {
        const short = String(file).replace(".obsidian/", "")
        const name = short.split("/").pop()!
        const mine = short === `plugins/${id}/${name}`
        mark(`write ${short}`)
        await write.call(this, file, swap && mine && files[name] !== undefined ? files[name] : content, ...rest)
        mark(`written ${short}`)
      }
      for (const name of ["installPlugin", "enablePluginAndSave", "disablePluginAndSave"]) {
        const original = plugins[name]
        plugins[name] = async function (...args: unknown[]) {
          mark(`${name} ${String(name === "installPlugin" ? (args[2] as any)?.id : args[0])}`)
          const result = await original.apply(this, args)
          mark(`${name} done`)
          return result
        }
      }
    },
    [PLUGIN_ID, files, to !== "released"] as const,
  )
}

const marksOf = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem("check-marks") ?? "[]") as Array<[number, string]>)

async function checkForUpdates(session: Session, screen: Page): Promise<void> {
  await screen.locator("button", { hasText: /^Check for updates$/ }).first().click()
  await expect(row(screen).locator("button", { hasText: /^Update$/ })).toBeVisible({ timeout: 60_000 }).catch(async (error: unknown) => {
    session.note("BUTTONS", await labels(screen))
    throw error
  })
}

function report(session: Session, name: string, from: number, marks: Array<[number, string]>, rest: Record<string, unknown>): void {
  const at = (start: string) => marks.find(([, mark]) => mark.startsWith(start))?.[0] ?? Number.NaN
  const unload = marks.findIndex(([, mark]) => mark === "unload")
  const last = (mark: string) => marks.slice(0, unload === -1 ? undefined : unload).findLastIndex(([, found]) => found === mark)
  session.note("RESULT", {
    name,
    waitMs: at("detach") - at("onload"),
    enabledMs: at("onUserEnable") - at("onload"),
    detachToUnloadMs: at("unload") - at("detach"),
    // From the end of the last list save to the detach; null when the list was not saved before the reload.
    listSavedBeforeDetachMs: last("written community-plugins.json") === -1 ? null : at("detach") - marks[last("written community-plugins.json")][0],
    openAtUnload: FILES.filter((file) => last(`write ${file}.json`) > last(`written ${file}.json`)),
    installed: sha(path.join(session.vaultDir, ".obsidian", "plugins", PLUGIN_ID, "main.js")),
    ...rest,
    marks: marks.filter(([time]) => time >= from).map(([time, mark]) => `${time - from} ${mark}`),
  })
}

const arms: Array<[string, Release, number]> = [["update", "candidate", 3], ["off-on", "candidate", 3], ["off-on", "released", 1], ["off-on-late", "candidate", 3], ["off-on-late", "released", 3], ["all", "candidate", 3], ["all", "released", 1]]
// screen-<off|update|free><n>_<variant>: one case, many times, to count how often the page crashes on the way.
//   free     the plugin's Update button, with no debugger attached from before the click until after the reload
const MANY: Record<string, string> = { off: "off-on", update: "update", free: "free" }
// screen-mix<n>: "free" with each build in turn on one machine, as machines differ in how often they crash.
const MIX = /^mix/.test(process.env.ARM!)
// screen-mixoff<n>: the same for "off-on", with and without the wait.
const MIX_OFF = /^mixoff/.test(process.env.ARM!)
const BUILDS = MIX_OFF ? ["candidate", "nowait"] : ["candidate", "nowait", "closed"]
// screen-five-<case><n>[x<cycles>]: every compared build in turn, `cycles` times each (36 unless given).
//   off        "off-on"; nodebug is the same with no debugger attached
//   free, all  as above
const FIVE = process.env.ARM!.match(/^five-(off|nodebug|free|all)\d+(?:x(\d+))?$/)
// screen-five-seal<case><n>x<cycles>: the same with only "nowait" and "sealed".
// screen-five-loop<case><n>x<cycles>: the same with the builds of $COMPARED.
const SEAL = process.env.ARM!.match(/^five-(?:seal|loop)(off|nodebug|free|all)\d+x(\d+)$/)
const CASES: Record<string, string> = { off: "off-on", nodebug: "off-on-free", free: "free", all: "all" }
const PAIR = (/^five-loop/.test(process.env.ARM!) ? process.env.COMPARED!.split(" ") : ["nowait", "sealed"]) as Release[]
if (SEAL) arms.splice(0, arms.length, ...inTurn(PAIR, Number(SEAL[2])).map((build): [string, Release, number] => [CASES[SEAL[1]], build, 1]))
else if (FIVE) {
  const name = { off: "off-on", nodebug: "off-on-free", free: "free", all: "all" }[FIVE[1]]!
  // The build known to crash needs fewer turns, but takes part in every short run.
  arms.splice(0, arms.length, ...five(Number(FIVE[2] ?? 36), FIVE[2] ? 1 : 3).map((build): [string, Release, number] => [name, build, 1]))
} else if (MIX) arms.splice(0, arms.length, ...Array.from({ length: 108 }, (_, n): [string, Release, number] => [MIX_OFF ? "off-on" : "free", BUILDS[(n + Math.floor(n / BUILDS.length)) % BUILDS.length] as Release, 1]))
else if (process.env.ARM !== "screen") arms.splice(0, arms.length, [MANY[process.env.ARM!.split(/[_\d]/)[0]], "candidate", 80])

function debuggingPort(session: Session): number {
  const config = `--user-data-dir=${path.join(path.dirname(session.home), "run", "config")}`
  for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    let args: string[] = []
    try {
      args = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split(/[\0 ]/)
    } catch {
      continue
    }
    const port = args.find((arg) => arg.startsWith("--remote-debugging-port="))
    if (port && args.includes(config)) return Number(port.split("=")[1])
  }
  throw new Error("No Obsidian with this vault")
}

/** Update with Playwright gone, then look again. */
async function updateUnwatched(session: Session, screen: Page, label: string, offAndOn: boolean, to: Release): Promise<void> {
  const port = debuggingPort(session)
  await row(screen).locator("button", { hasText: /^Update$/ }).evaluate((button, offAndOn) => {
    const { document } = button.ownerDocument.defaultView!
    const toggle = () => {
      const mine = [...document.querySelectorAll(".setting-item")].find((item) => item.textContent?.includes("TaskChute Plus"))!
      mine.querySelector<HTMLElement>(".checkbox-container")!.click()
    }
    const onceInstalled = () => {
      if (localStorage.getItem("check-marks")?.includes("installPlugin done")) toggle()
      else window.setTimeout(onceInstalled, 20)
    }
    window.setTimeout(() => {
      if (offAndOn) toggle()
      ;(button as HTMLElement).click()
      if (offAndOn) onceInstalled()
    }, 2_000)
  }, offAndOn)
  const from = Date.now()
  await session.page.context().browser()!.close()
  // The download takes as long as it takes. No debugger is needed to see it arrive in the vault.
  const wanted = sha(path.join(releaseDir(to), "main.js"))
  const installed = path.join(session.vaultDir, ".obsidian", "plugins", PLUGIN_ID, "main.js")
  await expect.poll(() => sha(installed), { timeout: 60_000, intervals: [100] }).toBe(wanted).catch(() => undefined)
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS + (offAndOn ? 4_000 : 2_000)))
  const targets = await fetch(`http://127.0.0.1:${port}/json`).then((answer) => answer.json() as Promise<Array<{ type: string; url: string }>>).catch(() => [])
  session.note("TARGETS", targets.map(({ type, url }) => `${type} ${url.slice(0, 60)}`))
  const look = async () => {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 15_000 })
    const page = browser.contexts().flatMap((context) => context.pages()).find((found) => found.url().startsWith("app://obsidian.md"))!
    const seen = { marks: await marksOf(page), loadedAfter: await loaded(page) }
    await browser.close()
    return seen
  }
  const seen = await Promise.race([look(), new Promise<null>((resolve) => setTimeout(() => resolve(null), 25_000))]).catch(() => null)
  if (!seen) {
    session.note("CRASH", { answered: false, disk: settings(session.vaultDir) })
    await useAfterCrash(session)
  }
  expect(seen).not.toBeNull()
  report(session, label, from, seen!.marks, {
    loadedAfter: seen!.loadedAfter,
    taskchuteOn: seen!.loadedAfter.includes(PLUGIN_ID),
    list: settings(session.vaultDir)["community-plugins"],
    disk: settings(session.vaultDir),
  })
  expect(seen!.marks.some(([, mark]) => mark === "unload")).toBe(true)
}

/** What a user finds who closes the crashed Obsidian and opens it again. */
async function useAfterCrash(session: Session): Promise<void> {
  if (!FIVE && !SEAL) return
  let again: Session | undefined
  try {
    const { page } = (again = await restartAfterCrash(session))
    const plugins = await loaded(page)
    await openTaskChute(page)
    // Past the saves that follow a start.
    await page.waitForTimeout(SETTLE_MS)
    session.note("AFTER-CRASH", { opens: true, loaded: plugins, disk: settings(session.vaultDir) })
  } catch (error) {
    session.note("AFTER-CRASH", { opens: false, why: String(error).split("\n")[0].slice(0, 300), disk: settings(session.vaultDir) })
  } finally {
    await again?.close()
  }
}

for (const [at, [name, to, turns]] of arms.entries()) {
  const ONE_EACH = MIX || !!FIVE || !!SEAL
  for (let turn = ONE_EACH ? at + 1 : 1; turn <= (ONE_EACH ? at + 1 : turns); turn += 1) {
    const OTHERS = [...BEFORE, ...AFTER[Math.floor(at / Math.max(1, PAIR.length)) % 2]]
    const ids = name === "all" ? [A, PLUGIN_ID, ...OTHERS] : [A, PLUGIN_ID, B]
    const more = { ...probe(A), ...(name === "all" ? Object.assign({}, ...OTHERS.map((id) => ({ ...probe(id, "0.0.1"), ...(id in NEW_CSS ? { [`.obsidian/plugins/${id}/styles.css`]: OLD_CSS } : {}) }))) : probe(B)) }
    scenario(`screen ${name} ${to} #${turn}`, "older", async (session) => {
      const { page, vaultDir } = session
      await enableAi(session, "terminal", true)
      await page.waitForTimeout(SETTLE_MS)
      const before = settings(vaultDir)
      const loadedBefore = await loaded(page)
      expect(loadedBefore).toEqual([...ids].sort())
      await prepare(session, to)
      const navigationsBefore = session.navigations()
      let crashed = false
      page.on("crash", () => {
        crashed = true
        session.note("CRASH", { reloads: session.navigations() - navigationsBefore, sinceClick: Date.now() - from, free: fs.readFileSync("/proc/meminfo", "utf8").split("\n")[2], disk: settings(vaultDir) })
      })
      let from = Date.now()
      const screen = await openPluginSettings(session)
      await checkForUpdates(session, screen)
      if (name === "all") {
        const source = await page.evaluate(async () => {
          const text = await (await fetch("app.js")).text()
          const found: string[] = []
          for (let at = text.indexOf("buttonUpdateAll"); at !== -1 && found.length < 4; at = text.indexOf("buttonUpdateAll", at + 1)) {
            found.push(text.slice(Math.max(0, at - 200), at + 900))
          }
          return found
        })
        if (turn === 1) for (const part of source) session.note("SOURCE", part.replace(/\s+/g, " "))
      }
      await screen.screenshot({ path: path.join(process.env.IMAGES!, `screen-${name}-${to}-${turn}.png`) })
      session.note("BEFORE", { loaded: loadedBefore, disk: before })
      if (name === "free" || name === "off-on-free") return updateUnwatched(session, screen, `${name} ${to} #${turn}`, name === "off-on-free", to)
      from = Date.now()
      if (name === "update") {
        await row(screen).locator("button", { hasText: /^Update$/ }).click()
      } else if (name.startsWith("off-on")) {
        await row(screen).locator(".checkbox-container").click()
        await row(screen).locator("button", { hasText: /^Update$/ }).click()
        await expect.poll(async () => (await marksOf(page)).some(([, mark]) => mark === "installPlugin done"), { timeout: 8_000, intervals: [50] }).toBe(true)
        if (name === "off-on-late") await page.waitForTimeout(2_000)
        await row(screen).locator(".checkbox-container").click()
      } else {
        const button = screen.locator("button", { hasText: /^Update all$/ }).first()
        await expect(button).toBeVisible({ timeout: 10_000 }).catch(async (error: unknown) => {
          session.note("BUTTONS", await labels(screen))
          throw error
        })
        await button.click()
      }
      const reloaded = await expect
        .poll(() => (crashed ? 1 : session.navigations() - navigationsBefore), { timeout: 60_000, intervals: [20] })
        .toBeGreaterThan(0)
        .then(() => true, () => false)
      await page.waitForTimeout(SETTLE_MS).catch(() => undefined)
      if (crashed) await useAfterCrash(session)
      expect(crashed).toBe(false)
      const after = settings(vaultDir)
      const loadedAfter = await loaded(page)
      const others = Object.fromEntries(OTHERS.filter(() => name === "all").map((id) => {
        const dir = path.join(vaultDir, ".obsidian", "plugins", id)
        const main = fs.readFileSync(path.join(dir, "main.js"), "utf8")
        const raw = fs.readFileSync(path.join(dir, "manifest.json"), "utf8")
        let version = "BROKEN"
        try {
          version = (JSON.parse(raw) as { version: string }).version
        } catch {
          // Reported as it is.
        }
        // installPlugin ends every main.js it writes with this comment.
        const parts = [
          version === "BROKEN" ? "cut" : version === "0.0.1" ? "old" : "new",
          main === more[`.obsidian/plugins/${id}/main.js`] ? "old" : main.trimEnd().endsWith("/* nosourcemap */") ? "new" : "cut",
        ]
        const css = path.join(dir, "styles.css")
        const cssBytes = fs.existsSync(css) ? fs.statSync(css).size : -1
        if (id in NEW_CSS) parts.push(cssBytes === OLD_CSS.length ? "old" : cssBytes === NEW_CSS[id] ? "new" : "cut")
        return [id, { version, bytes: main.length, cssBytes, parts, whole: parts.includes("cut") ? "cut" : parts.every((part) => part === parts[0]) ? parts[0] : "mixed" }]
      }))
      if (name === "all" && (turn <= PAIR.length || Object.values(others).some((other) => other.whole === "mixed" || other.whole === "cut"))) {
        // Does Obsidian still offer the update of a plugin left half new?
        const again = await openPluginSettings(session)
        await again.locator("button", { hasText: /^Check for updates$/ }).first().click()
        await page.waitForTimeout(12_000)
        const offered = await page.evaluate(() => Object.keys((window as any).app.plugins.updates ?? {}).sort())
        session.note("OFFERED", { offered, buttons: (await labels(again)).filter((label) => label === "Update").length, others })
      }
      report(session, `${name} ${to} #${turn}`, from, await marksOf(page), {
        reloaded,
        reloads: session.navigations() - navigationsBefore,
        taskchuteOn: loadedAfter.includes(PLUGIN_ID),
        loadedAfter,
        different: FILES.filter((file) => after[file] !== before[file]),
        list: after["community-plugins"],
        others,
      })
      if (to === "released") return
      expect(reloaded).toBe(true)
      const withoutMine = (list: string[]) => list.filter((id) => id !== PLUGIN_ID)
      if (name.startsWith("off-on")) {
        expect(withoutMine(loadedAfter)).toEqual(withoutMine(loadedBefore))
        expect(withoutMine(JSON.parse(after["community-plugins"]) as string[])).toEqual(withoutMine(JSON.parse(before["community-plugins"]) as string[]))
        expect({ ...after, "community-plugins": "" }).toEqual({ ...before, "community-plugins": "" })
      } else {
        expect(after).toEqual(before)
        expect(loadedAfter).toEqual(loadedBefore)
        expect(session.navigations() - navigationsBefore).toBe(1)
      }
      for (const other of Object.values(others)) expect(["old", "new"]).toContain(other.whole)
    }, 240_000, seed(ids, more))
  }
}
