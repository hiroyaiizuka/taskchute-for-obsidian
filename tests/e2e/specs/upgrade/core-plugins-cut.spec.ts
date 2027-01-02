import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import type { ObsidianSession } from "../../obsidian/launch"

// For LEV-864 only, never to be merged. It changes nothing and judges nothing.
//
// On a Mac a window that was reloaded while it saved core-plugins.json left the file
// empty, twice with TaskChute on and never with it off. Is that TaskChute, or chance?
// Node opens a file, which empties it, and writes in a second step. A window that
// ends in between leaves it empty. So here the window is sure to be saving as it ends.
//
// "racing": as Obsidian begins the save it makes half a second after a start, the window
//   is told to reload, and goes on with that same save, again and again, until it is gone.
//   Nothing is slowed down. What is left is whole or empty by where the last one stopped.
// "held": the file is emptied and never written. Always cut; it shows what a person loses.
//
// Each round prints "[cut] {...}", each test ends with "[cut sum] {...}" for all so far.

const BLOCKS = Number(process.env.TASKCHUTE_E2E_CUT_BLOCKS ?? 6)
const ROUNDS_PER_BLOCK = Number(process.env.TASKCHUTE_E2E_CUT_ROUNDS ?? 10)
const LOAD_MS = 20_000
/** When a window has made the saves of its start: they are planned within 0.3 s and begin 0.5 s and 1 s later. */
const SETTLED_MS = 2_500
const SPARE_ID = "tc864-spare"
const TRAP = "tc864-trap"
const WINDOWS = "tc864-windows"
const LEFT = "tc864-left"
const UNREADABLE = "Unexpected end of JSON input"

const SETTINGS = ["core-plugins", "app", "appearance", "community-plugins"] as const
type Setting = (typeof SETTINGS)[number]

/** What is on in the window that is left. The made-up plugins do one thing each that TaskChute could do. */
const CONDITIONS = {
  "TaskChute on": [PLUGIN_ID],
  "TaskChute off": [],
  /** Off, and another plugin reads files for the first 1.5 s, four at a time: as many as Node reads at once. */
  "off, a plugin reads files": [SPARE_ID],
  /** Off, and another plugin keeps the window busy for the first 1.5 s, 8 ms at a time. */
  "off, a plugin computes": [SPARE_ID],
  /** Off, and another plugin works for 20 ms as the window is left. */
  "off, a plugin works on leaving": [SPARE_ID],
} as const
type Condition = keyof typeof CONDITIONS
const ALL = Object.keys(CONDITIONS) as Condition[]

const SPARE: Partial<Record<Condition, string>> = {
  "off, a plugin reads files": `
    const fs = require("fs"), path = require("path")
    const root = this.app.vault.adapter.basePath, dir = path.join(root, ".obsidian")
    const files = [path.join(root, "Welcome.md"), ...["app.json", "community-plugins.json", "plugins/${PLUGIN_ID}/manifest.json", "plugins/${PLUGIN_ID}/styles.css"].map((name) => path.join(dir, name))]
    const read = async (index) => {
      while (performance.now() < 1500) await fs.promises.readFile(files[index++ % files.length]).catch(() => undefined)
    }
    for (let index = 0; index < 4; index += 1) void read(index)`,
  "off, a plugin computes": `
    const compute = () => {
      const begun = performance.now()
      while (performance.now() - begun < 8);
      if (begun < 1500) window.setTimeout(compute, 0)
    }
    compute()`,
  "off, a plugin works on leaving": `
    window.addEventListener("pagehide", () => {
      const begun = performance.now()
      while (performance.now() - begun < 20);
    })`,
}

interface Trap {
  how: "racing" | "held"
  setting: Setting
}

/** What the window that was left wrote down as it went. */
interface Left {
  /** ms since the window began. */
  trapped: number
  /** How long the first save took, as it was made. Null when the window was gone first. */
  firstSave: number | null
  /** The longest of the saves that ended. */
  longest: number
  saves: number
  /** When the window was left, and how long the save under way had been going on by then. */
  left: number | null
  sinceLast: number | null
  /** Saves that ended after that. */
  savesAfter: number
}

/** In every window from now on: counts it, and springs the trap that was set for it. */
function installTrap(page: Page): Promise<unknown> {
  return page.addInitScript(
    ([trapKey, windowsKey, leftKey]) => {
      // A frame inside the window is no window.
      if (window.top !== window) return
      localStorage.setItem(windowsKey, String(Number(localStorage.getItem(windowsKey) ?? "0") + 1))
      const set = localStorage.getItem(trapKey)
      if (set === null) return
      localStorage.removeItem(trapKey)
      const { how, setting } = JSON.parse(set) as Trap

      const said: Left = { trapped: 0, firstSave: null, longest: 0, saves: 0, left: null, sinceLast: null, savesAfter: 0 }
      const say = () => localStorage.setItem(leftKey, JSON.stringify(said))
      let begun = 0
      window.addEventListener("pagehide", () => {
        said.left = Math.round(performance.now())
        said.sinceLast = Math.round((performance.now() - begun) * 100) / 100
        say()
      })

      type Write = (file: string, ...rest: unknown[]) => Promise<void>
      const timer = window.setInterval(() => {
        const files = (window as unknown as { app?: { vault?: { adapter?: { fsPromises?: { writeFile: Write } } } } }).app?.vault?.adapter?.fsPromises
        if (!files) return
        window.clearInterval(timer)
        const write = files.writeFile.bind(files)
        let isSprung = false
        files.writeFile = async (file, ...rest) => {
          if (isSprung || !new RegExp(`\\.obsidian[\\\\/]${setting}\\.json$`).test(String(file))) return write(file, ...rest)
          isSprung = true
          said.trapped = Math.round(performance.now())
          say()
          if (how === "held") {
            await write(file, "", ...rest.slice(1))
            window.location.reload()
            return new Promise<void>(() => undefined)
          }
          window.location.reload()
          const save = async () => {
            begun = performance.now()
            await write(file, ...rest)
            const took = Math.round((performance.now() - begun) * 100) / 100
            said.firstSave ??= took
            said.longest = Math.max(said.longest, took)
            said.saves += 1
            if (said.left === null) return
            said.savesAfter += 1
            say()
          }
          await save()
          // Obsidian goes on as after its own save.
          void (async () => {
            for (;;) await save()
          })()
        }
      }, 1)
    },
    [TRAP, WINDOWS, LEFT] as const,
  )
}

interface Shown {
  /** The core plugins that are on. */
  core: string[]
  /** Whether line numbers are shown, and the accent color: one setting each of app.json and appearance.json. */
  lineNumbers: unknown
  accent: unknown
  community: string[]
}

function shownSettings(page: Page): Promise<Shown> {
  return page.evaluate(() => {
    const app = window.app as unknown as {
      internalPlugins: { plugins: Record<string, { enabled: boolean }> }
      vault: { getConfig(name: string): unknown }
      plugins: { enabledPlugins: Set<string> }
    }
    return {
      core: Object.entries(app.internalPlugins.plugins)
        .filter(([, { enabled }]) => enabled)
        .map(([id]) => id)
        .sort(),
      lineNumbers: app.vault.getConfig("showLineNumber"),
      accent: app.vault.getConfig("accentColor"),
      community: [...app.plugins.enabledPlugins].sort(),
    }
  })
}

/** Lets Obsidian make the saves it has planned, and waits for the one under way. */
function finishSaves(page: Page): Promise<void> {
  return page.evaluate(async (names) => {
    const app = window.app as unknown as Record<"plugins" | "internalPlugins" | "vault", { requestSaveConfig: { run(): Promise<void> | undefined } }> & {
      vault: { configDir: string; adapter: { exists(file: string): Promise<boolean>; read(file: string): Promise<string> } }
    }
    for (let turn = 0; turn < 20; turn += 1) {
      const begun = [app.plugins, app.internalPlugins, app.vault].flatMap((store) => store.requestSaveConfig.run() ?? [])
      await Promise.all(begun)
      for (const name of names) {
        const file = `${app.vault.configDir}/${name}.json`
        if (await app.vault.adapter.exists(file)) await app.vault.adapter.read(file)
      }
      if (turn > 0 && begun.length === 0) return
    }
  }, SETTINGS)
}

function askForSave(page: Page, setting: Setting): Promise<void> {
  return page.evaluate((name) => {
    const { internalPlugins, plugins, vault } = window.app as unknown as Record<"internalPlugins" | "plugins" | "vault", { requestSaveConfig(): void }>
    const store = name === "core-plugins" ? internalPlugins : name === "community-plugins" ? plugins : vault
    store.requestSaveConfig()
  }, setting)
}

/** Until the `count`-th window since the count was set to 0 is ready. */
function windowReady(page: Page, count: number, forAtLeast = 0): Promise<boolean> {
  return page
    .waitForFunction(
      ([key, wanted, ms]) => Number(localStorage.getItem(key)) >= wanted && window.app?.workspace?.layoutReady === true && performance.now() >= ms,
      [WINDOWS, count, forAtLeast] as const,
      { timeout: LOAD_MS },
    )
    .then(
      () => true,
      () => false,
    )
}

const windowsSoFar = (page: Page) => page.evaluate((key) => Number(localStorage.getItem(key)), WINDOWS).catch(() => 0)

/** The settings a person made: not one of them is as in a new vault. */
class Vault {
  private readonly dir: string
  private readonly written = new Map<Setting, string>()
  /** The core plugins of a new vault, and the ones a person has. */
  private asNew: string[] = []
  private chosen: string[] = []

  constructor(private readonly obsidian: ObsidianSession) {
    this.dir = path.join(obsidian.vaultDir, ".obsidian")
  }

  private file(setting: Setting): string {
    return path.join(this.dir, `${setting}.json`)
  }

  async setUp(): Promise<void> {
    const { page } = this.obsidian
    await finishSaves(page)
    this.asNew = (await shownSettings(page)).core
    // Two core plugins the other way round. An object of true and false, or in an older form a list of those that are on.
    const core = await readJsonFile<Record<string, boolean> | string[]>(this.file("core-plugins"))
    if (Array.isArray(core)) throw new Error("core-plugins.json has the older form")
    expect(core.graph, "the graph is on in a new vault").toBe(true)
    const off = ["slides", ...Object.keys(core)].find((id) => core[id] === false)
    if (off === undefined) throw new Error("no core plugin is off in a new vault")
    this.written.set("core-plugins", JSON.stringify({ ...core, graph: false, [off]: true }, null, 2))
    const app = await readJsonFile<Record<string, unknown>>(this.file("app"))
    this.written.set("app", JSON.stringify({ ...app, showLineNumber: true }, null, 2))
    this.written.set("appearance", JSON.stringify({ accentColor: "#123456" }, null, 2))

    await this.openWith("TaskChute on")
    await windowReady(page, 1, SETTLED_MS)
    this.chosen = (await shownSettings(page)).core
    expect(this.chosen, "the core plugins a person chose are on").not.toEqual(this.asNew)
  }

  /** Puts the settings of a person there and reloads the window, which finds them and, if any, a trap. */
  async openWith(condition: Condition, trap?: Trap): Promise<void> {
    const { page } = this.obsidian
    await finishSaves(page).catch(() => undefined)
    for (const [setting, text] of this.written) fs.writeFileSync(this.file(setting), text)
    fs.writeFileSync(this.file("community-plugins"), JSON.stringify(CONDITIONS[condition]))
    const work = SPARE[condition]
    if (work) {
      const dir = path.join(this.dir, "plugins", SPARE_ID)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ id: SPARE_ID, name: "Spare", version: "1.0.0", minAppVersion: "1.0.0", description: "Made up", author: "Nobody", isDesktopOnly: true }))
      fs.writeFileSync(path.join(dir, "main.js"), `const { Plugin } = require("obsidian")\nmodule.exports = class extends Plugin {\n  onload() {${work}\n  }\n}\n`)
    }
    await page.evaluate(
      ([trapKey, windowsKey, leftKey, set]) => {
        localStorage.setItem(windowsKey, "0")
        localStorage.removeItem(leftKey)
        if (set === null) localStorage.removeItem(trapKey)
        else localStorage.setItem(trapKey, set)
      },
      [TRAP, WINDOWS, LEFT, trap ? JSON.stringify(trap) : null] as const,
    )
    // The trap can reload the window again before this one is done.
    await page.reload().catch(() => undefined)
  }

  state(setting: Setting): "none" | "empty" | "broken" | "whole" {
    const file = this.file(setting)
    if (!fs.existsSync(file)) return "none"
    const text = fs.readFileSync(file, "utf8")
    if (text === "") return "empty"
    try {
      JSON.parse(text)
      return "whole"
    } catch {
      return "broken"
    }
  }

  /** What a person sees of their settings in this window. */
  async kept(setting: Setting, condition: Condition): Promise<string> {
    const shown = await shownSettings(this.obsidian.page)
    const same = (left: readonly string[], right: readonly string[]) => JSON.stringify(left) === JSON.stringify(right)
    if (setting === "core-plugins") return same(shown.core, this.chosen) ? "kept" : same(shown.core, this.asNew) ? "as new" : `other: ${shown.core.join(" ") || "none on"}`
    if (setting === "community-plugins") return same(shown.community, [...CONDITIONS[condition]].sort()) ? "kept" : `other: ${shown.community.join(" ") || "none on"}`
    if (setting === "app") return shown.lineNumbers === true ? "kept" : `other: ${String(shown.lineNumbers)}`
    return shown.accent === "#123456" ? "kept" : `other: ${String(shown.accent)}`
  }
}

interface Result {
  how: Trap["how"]
  setting: Setting
  condition: Condition
  turn: number
  /** False when the window did not save the file, so nothing was cut. */
  sprung: boolean
  left: Left | null
  /** The next window could not read it. */
  unreadable: boolean
  /** The file and the settings once the next window has made its own saves, and after one more reload. */
  next: { ready: boolean; file: string; settings: string }
  again: { ready: boolean; file: string; settings: string; unreadable: boolean }
  otherErrors: string[]
}

async function round(obsidian: ObsidianSession, vault: Vault, condition: Condition, trap: Trap, turn: number): Promise<Result> {
  const { page, errors } = obsidian
  const { setting } = trap
  const takeErrors = () => errors.splice(0).map((error) => error.split("\n")[0])
  const isUnreadable = (error: string) => error.includes(UNREADABLE)
  const look = async (ready: boolean) => ({
    ready,
    file: vault.state(setting),
    settings: await vault.kept(setting, condition).catch((error: unknown) => `not seen: ${String(error).split("\n")[0]}`),
  })

  takeErrors()
  await vault.openWith(condition, trap)
  let isAsked = false
  for (const begun = Date.now(); (await windowsSoFar(page)) < 2 && Date.now() - begun < 6_000; ) {
    await new Promise((next) => setTimeout(next, 50))
    if (isAsked || Date.now() - begun < SETTLED_MS) continue
    // Obsidian had nothing to save in this file as it started. A change of a setting saves it too.
    isAsked = true
    await askForSave(page, setting).catch(() => undefined)
  }
  const sprung = (await windowsSoFar(page)) >= 2
  if (!sprung) {
    const result: Result = { how: trap.how, setting, condition, turn, sprung, left: null, unreadable: false, next: await look(false), again: { ...(await look(false)), unreadable: false }, otherErrors: [...new Set(takeErrors())] }
    console.log(`[cut] ${JSON.stringify(result)}`)
    return result
  }

  const next = await look(await windowReady(page, 2, SETTLED_MS))
  const left = JSON.parse((await page.evaluate((key) => localStorage.getItem(key), LEFT)) ?? "null") as Left | null
  const nextErrors = takeErrors()

  // As a person does, with nothing under way.
  await page.reload()
  const again = await look(await windowReady(page, 3, SETTLED_MS))
  const againErrors = takeErrors()

  const result: Result = {
    how: trap.how,
    setting,
    condition,
    turn,
    sprung,
    left,
    unreadable: nextErrors.some(isUnreadable),
    next,
    again: { ...again, unreadable: againErrors.some(isUnreadable) },
    otherErrors: [...new Set([...nextErrors, ...againErrors].filter((error) => !isUnreadable(error)))],
  }
  console.log(`[cut] ${JSON.stringify(result)}`)
  return result
}

const results: Result[] = []

function tell(): void {
  const groups = new Map<string, Result[]>()
  for (const result of results) {
    const key = `${result.how} | ${result.setting} | ${result.condition}`
    groups.set(key, [...(groups.get(key) ?? []), result])
  }
  for (const [what, all] of groups) {
    const some = all.filter(({ sprung }) => sprung)
    const count = (of: (result: Result) => string) => some.reduce<Record<string, number>>((counts, result) => ({ ...counts, [of(result)]: (counts[of(result)] ?? 0) + 1 }), {})
    const middle = (numbers: number[]) => [...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)] ?? null
    const firsts = some.flatMap(({ left }) => left?.firstSave ?? [])
    console.log(
      `[cut sum] ${JSON.stringify({
        what,
        rounds: all.length,
        savingAsItWasLeft: some.length,
        unreadable: some.filter(({ unreadable }) => unreadable).length,
        stillEmpty: some.filter(({ next }) => next.file === "empty").length,
        stillEmptyAfterOneMoreReload: some.filter(({ again }) => again.file === "empty").length,
        settingsInTheNextWindow: count(({ next }) => next.settings),
        settingsAfterOneMoreReload: count(({ again }) => again.settings),
        firstSaveMs: { middle: middle(firsts), longest: Math.max(0, ...firsts), notEnded: some.length - firsts.length },
        longestSaveMs: Math.max(0, ...some.map(({ left }) => left?.longest ?? 0)),
        fromTheReloadToLeavingMs: middle(some.flatMap(({ left }) => (left?.left == null ? [] : left.left - left.trapped))),
        savesAfterLeaving: some.reduce((sum, { left }) => sum + (left?.savesAfter ?? 0), 0),
      })}`,
    )
  }
}

async function ready(obsidian: ObsidianSession): Promise<Vault> {
  obsidian.page.setDefaultTimeout(LOAD_MS)
  const vault = new Vault(obsidian)
  await installTrap(obsidian.page)
  await vault.setUp()
  return vault
}

// Blocks of their own, each in a new Obsidian: one that fails does not take the others with it.
for (let block = 0; block < BLOCKS; block += 1) {
  test(`racing, block ${block + 1}: the window ends while it saves core-plugins.json`, async ({ obsidian }) => {
    test.setTimeout(900_000)
    const vault = await ready(obsidian)
    let sprung = 0
    for (let turn = 0; turn < ROUNDS_PER_BLOCK; turn += 1) {
      // Each condition comes first, second … equally often, and on comes before off as often as after it.
      const from = (block * ROUNDS_PER_BLOCK + turn) % ALL.length
      const order = [...ALL.slice(from), ...ALL.slice(0, from)]
      for (const condition of turn % 2 === 0 ? order : order.reverse()) {
        const result = await round(obsidian, vault, condition, { how: "racing", setting: "core-plugins" }, block * ROUNDS_PER_BLOCK + turn)
        results.push(result)
        if (result.sprung) sprung += 1
      }
    }
    tell()
    obsidian.errors.splice(0)
    expect(sprung, "the window was left while it saved").toBeGreaterThan(0)
  })
}

test("held: what a person loses when each settings file is left empty", async ({ obsidian }) => {
  test.setTimeout(900_000)
  const vault = await ready(obsidian)
  let sprung = 0
  for (let turn = 0; turn < ROUNDS_PER_BLOCK; turn += 1) {
    for (const setting of SETTINGS) {
      for (const condition of ["TaskChute on", "TaskChute off"] as const) {
        // The other files half as often, and the list of plugins only with one in it.
        if (setting !== "core-plugins" && (turn % 2 === 1 || condition === "TaskChute off")) continue
        const result = await round(obsidian, vault, condition, { how: "held", setting }, turn)
        results.push(result)
        if (result.sprung) sprung += 1
      }
    }
  }
  tell()
  obsidian.errors.splice(0)
  expect(sprung, "the window was left while it saved").toBeGreaterThan(0)
})
