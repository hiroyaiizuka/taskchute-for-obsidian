import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { THIS_MANAGER, crashCode, installAndReload, releasedMainJs } from "../../helpers/pluginUpdate"
import { REPO_ROOT, pluginArtifactsDir } from "../../obsidian/paths"

// A probe of LEV-864, not to be merged. After an update from a release with chats the
// window reloads once the plugin has started. "Update all" is writing the files of the
// next plugin by then. What becomes of them, and does the window crash, when
//
//   as it is         the build reloads as it does now
//   onload kept open its onload ends only after the reload, so "Update all" does not go on
//   writes held      what is written to the folders of other plugins waits for the reload
//
// The last two are put on top of the built main.js here; the product is not changed.
// One line for each run: "[all] {...}".
//
// On this branch alone the AiTaskManager has number 16, as the next release will: an
// update from 3.2.0-beta.20, which has 15, then reloads too. "manager" in the line says
// the numbers the window had before and after.

const WAYS = ["as it is", "onload kept open", "writes held"] as const
type Way = (typeof WAYS)[number]

const RELEASES = [
  { version: "3.2.0-beta.19", manager: 14 },
  { version: "3.2.0-beta.20", manager: 15 },
] as const
type Release = (typeof RELEASES)[number]
/** Updated after TaskChute Plus, in the order of Obsidian's list: a small one and a large one. */
const OTHERS = ["bases-lock", "charted-roots"]
const PLUGINS = ".obsidian/plugins"
const OLD = "0.0.1"
const OLD_CSS = "/* old */\n"
const OLD_MAIN = "const { Plugin } = require('obsidian')\nmodule.exports = class extends Plugin {}\n"
const oldManifest = (id: string): string =>
  JSON.stringify({ id, name: id, version: OLD, minAppVersion: "1.0.0", description: "Made up.", author: "check", isDesktopOnly: false })

const KEEP_AFTER_RELOAD_MS = 5_000
const RELOAD_WAIT_MS = 75_000
const AFTER_RELOAD_MS = 4_000
const ANSWER = "The build has started"

/** The plugin of the built main.js, as this code sees it. */
function build(way: Way): string {
  const source = fs.readFileSync(path.join(pluginArtifactsDir(), "main.js"), "utf8")
  if (way === "as it is") return source
  if (!source.includes("reloadOnceStarted")) throw new Error("this build does not reload once it has started")
  return `${source}
;(() => {
  const { prototype } = module.exports.default ?? module.exports
  const onload = prototype.onload
  prototype.onload = async function () {
    const listed = this.app.plugins.enabledPlugins.has(this.manifest.id)
    const start = this.reloadOnceStarted
    let reload
    this.reloadOnceStarted = () => (reload = start.call(this))
    await onload.call(this)
    if (!reload || !listed) return
    const over = reload.then(() => new Promise((resolve) => window.setTimeout(resolve, ${KEEP_AFTER_RELOAD_MS})))
    console.debug("[all] way: ${way}")
    if (${way === "onload kept open"}) return over
    const { adapter } = this.app.vault
    const write = adapter.write
    const own = this.app.vault.configDir + "/plugins/" + this.manifest.id + "/"
    adapter.write = async function (file, ...rest) {
      if (file.includes("/plugins/") && !file.startsWith(own) && /\\/(main\\.js|manifest\\.json|styles\\.css)$/.test(file)) await over
      return write.call(this, file, ...rest)
    }
    void over.then(() => { adapter.write = write })
  }
})()
`
}

interface Mark {
  at: number
  what: string
  bytes?: number
}

interface Updater {
  plugins: Record<string, unknown> & { enabledPlugins: Set<string>; installPlugin(...args: unknown[]): Promise<unknown>; updates?: Record<string, unknown> }
  vault: { configDir: string; adapter: Record<string, unknown> & { write(file: string, text: string, ...rest: unknown[]): Promise<void>; getFullPath(file: string): string } }
  commands: { executeCommandById(id: string): unknown }
  setting: { open(): void; openTabById(id: string): void }
}

declare global {
  interface Window {
    __updateAllOf?: Updater
  }
}

/**
 * Writes down in the old window what Obsidian writes and when, and gives TaskChute Plus
 * the files of this build: GitHub only has the released ones. Obsidian 1.13.7 writes
 * them with adapter.write. 1.16.2 does not, so they are also put in place right before
 * the plugin is read or loaded.
 */
function watchUpdates(page: Page, files: Record<string, string>, callReloadOff: boolean): Promise<void> {
  return page.evaluate(
    ([id, files, callReloadOff]) => {
      const app = window.app as unknown as Updater
      const marks: Mark[] = []
      const mark = (what: string, bytes?: number) => {
        marks.push({ at: Date.now(), what, bytes })
        localStorage.setItem("update-all-marks", JSON.stringify(marks))
      }
      window.addEventListener("pagehide", () => mark("unload"))
      const write = app.vault.adapter.write.bind(app.vault.adapter)
      app.vault.adapter.write = async (file, text, ...rest) => {
        const short = String(file).split("/plugins/")[1]
        const mine = short?.startsWith(`${id}/`) ? files[short.slice(id.length + 1)] : undefined
        const content = mine ?? text
        if (short) mark(`write ${short}`, new TextEncoder().encode(content).length)
        await write(file, content, ...rest)
        if (short) mark(`written ${short}`)
      }
      const disk = (window as unknown as { require(name: "fs"): { writeFileSync(file: string, text: string): void } }).require("fs")
      const putOurs = (why: string) => {
        for (const [name, text] of Object.entries(files)) disk.writeFileSync(app.vault.adapter.getFullPath(`${app.vault.configDir}/plugins/${id}/${name}`), text)
        mark(`this build put in place before ${why}`)
      }
      /** Every function of `owner`, whichever this version of Obsidian has. */
      const watch = (owner: Record<string, unknown>, label: string, skip: string[], before: (name: string, first: string) => void) => {
        const names = new Set<string>()
        for (let at: object | null = owner; at && at !== Object.prototype; at = Object.getPrototypeOf(at) as object | null)
          for (const name of Object.getOwnPropertyNames(at)) if (name !== "constructor" && !skip.includes(name)) names.add(name)
        for (const name of names) {
          const method = owner[name]
          // requestSaveConfig has its own run and cancel, which the product uses.
          if (typeof method !== "function" || Object.keys(method).length > 0) continue
          owner[name] = function (this: unknown, ...args: unknown[]) {
            if (typeof args[0] === "string") before(`${label}.${name}`, args[0])
            return (method as (...args: unknown[]) => unknown).apply(this, args)
          }
        }
      }
      watch(app.plugins, "plugins", ["installPlugin"], (name, first) => {
        if (!/^plugins\.(load|enable|disable|unload|uninstall)/.test(name)) return
        mark(`${name} ${first}`)
        if (first === id && /^plugins\.(load|enable)/.test(name)) putOurs(name)
      })
      watch(app.vault.adapter, "adapter", ["write", "getFullPath"], (name, first) => {
        const short = first.split("/plugins/")[1]
        if (!short || !/\/(main\.js|manifest\.json|styles\.css)$/.test(short)) return
        mark(`${name} ${short}`)
        if (short === `${id}/main.js` && name.startsWith("adapter.read")) putOurs(name)
      })
      const install = app.plugins.installPlugin.bind(app.plugins)
      app.plugins.installPlugin = async (...args) => {
        const manifest = args.find((arg) => typeof arg === "object" && arg !== null && "id" in arg) as { id: string } | undefined
        mark(`install ${manifest?.id ?? "?"}`)
        const result = await install(...args)
        mark(`installed ${manifest?.id ?? "?"}`)
        return result
      }
      const execute = app.commands.executeCommandById.bind(app.commands)
      app.commands.executeCommandById = (command) => {
        if (command !== "app:reload") return execute(command)
        mark("reload asked for")
        return callReloadOff ? true : execute(command)
      }
    },
    [PLUGIN_ID, files, callReloadOff] as const,
  )
}

const marksOf = (page: Page): Promise<Mark[]> => page.evaluate(() => JSON.parse(localStorage.getItem("update-all-marks") ?? "[]") as Mark[])

/** Obsidian's own list of plugins, which may open in a window of its own. */
async function openPluginSettings(page: Page): Promise<Page> {
  const ownWindow = page.context().waitForEvent("page", { timeout: 5_000 }).catch(() => null)
  await page.evaluate(() => {
    const { setting } = window.app as unknown as Updater
    setting.open()
    setting.openTabById("community-plugins")
  })
  const screen = (await ownWindow) ?? page
  screen.setDefaultTimeout(20_000)
  return screen
}

async function press(screen: Page, name: RegExp, timeout: number): Promise<void> {
  const button = screen.locator("button", { hasText: name }).first()
  await button.click({ timeout }).catch(async (error: unknown) => {
    const shown = await screen.locator("button").evaluateAll((all) => all.map((button) => (button.textContent ?? "").trim()).filter(Boolean))
    throw new Error(`no button ${String(name)} among ${JSON.stringify(shown)}: ${String(error).split("\n")[0]}`)
  })
}

const offered = (page: Page): Promise<string[]> => page.evaluate(() => Object.keys((window.app as unknown as Updater).plugins.updates ?? {}).sort())

type Part = "old" | "new" | "cut" | "unknown"

/**
 * What the disk holds of a plugin. A file is new when it is as long as what Obsidian was
 * told to write, or, where that is not seen, when Obsidian had finished the update.
 */
function look(vaultDir: string, id: string, marks: Mark[]): { parts: Record<string, Part>; whole: Part | "mixed" } {
  const before: Record<string, string> = { "manifest.json": oldManifest(id), "main.js": OLD_MAIN, "styles.css": OLD_CSS }
  const parts = Object.fromEntries(
    Object.entries(before).map(([name, old]): [string, Part] => {
      const file = path.join(vaultDir, PLUGINS, id, name)
      const text = fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0)
      if (text.toString("utf8") === old) return [name, "old"]
      const told = [...marks].reverse().find(({ what }) => what === `write ${id}/${name}`)
      const finished = marks.some(({ what }) => what === `installed ${id}`)
      if (!told) return [name, text.length === 0 ? "cut" : finished ? "new" : "unknown"]
      return [name, told.bytes === text.length ? "new" : "cut"]
    }),
  )
  const found = [...new Set(Object.values(parts))]
  return { parts, whole: found.length === 1 ? found[0] : found.includes("cut") ? "cut" : found.includes("unknown") ? "unknown" : "mixed" }
}

test.use({
  isolatedHome: true,
  seedVault: {
    ".obsidian/community-plugins.json": JSON.stringify([PLUGIN_ID, ...OTHERS]),
    // Older than any release, so that Obsidian offers an update.
    [`${PLUGINS}/${PLUGIN_ID}/manifest.json`]: JSON.stringify({
      ...(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "manifest.json"), "utf8")) as Record<string, unknown>),
      version: OLD,
    }),
    ...Object.fromEntries(
      OTHERS.flatMap((id) => [
        [`${PLUGINS}/${id}/manifest.json`, oldManifest(id)],
        [`${PLUGINS}/${id}/main.js`, OLD_MAIN],
        [`${PLUGINS}/${id}/styles.css`, OLD_CSS],
      ]),
    ),
  },
})

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const answers = (page: Page): Promise<boolean> => Promise.race([page.evaluate(() => true).catch(() => false), sleep(10_000).then(() => false)])

const managerNumber = (page: Page): Promise<number | undefined> =>
  page.evaluate((id) => (window.app.plugins.plugins[id] as { aiTaskManager?: { runtimeApiVersion?: number } }).aiTaskManager?.runtimeApiVersion, PLUGIN_ID)

/** The release runs in the window, and a Bot has answered in its chat. Returns the command of the AI. */
async function talk(release: Release, page: Page, vaultDir: string, home: string): Promise<string> {
  const agent = writeFakeAgent(home, { readable: true, turns: [[reply(ANSWER)]] })
  await installAndReload(page, vaultDir, await releasedMainJs(release.version))
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { bots: { runner: { stopHere(): Promise<void> } } }
    await plugin.bots.runner.stopHere()
  }, PLUGIN_ID)
  const chat = botView(page).locator(".ai-chat")
  await page.setViewportSize({ width: 1920, height: 900 })
  await chat.locator(".ai-chat__tab.is-home").getByRole("tab").click()
  const input = chat.locator("textarea.ai-chat__input")
  await input.fill("How are things?")
  await input.press("Enter")
  await expect(chat.locator(".ai-chat__reply")).toHaveText(ANSWER, { timeout: 20_000 })
  await expect(chat.locator(".ai-chat__working")).toHaveCount(0)
  return agent.cli
}

test.describe("Probe: the plugins after TaskChute Plus in Update all", () => {
  const CASES = RELEASES.flatMap((release) =>
    (["alone", "with Update all", "with Update all, its reload called off"] as const).map((how) => ({ release, how })),
  )
  for (const { release, how } of CASES) {
    for (const way of WAYS) {
      test(`from ${release.version}, ${how}, ${way}: counted`, async ({ obsidian, home }, testInfo) => {
        test.setTimeout(300_000)
        const { page, vaultDir } = obsidian
        page.setDefaultTimeout(15_000)
        const claude = await talk(release, page, vaultDir, home!)
        const before = await managerNumber(page)
        const calledOff = how.endsWith("called off")
        const source = build(way)
        await watchUpdates(page, { "main.js": source, "styles.css": fs.readFileSync(path.join(pluginArtifactsDir(), "styles.css"), "utf8") }, calledOff)

        const at: { reloaded?: number; crashed?: number } = {}
        let reloads = 0
        let begun = Date.now()
        page.on("domcontentloaded", () => {
          reloads += 1
          at.reloaded ??= Date.now() - begun
        })
        page.on("crash", () => {
          at.crashed ??= Date.now() - begun
        })
        if (how === "alone") {
          const file = testInfo.outputPath("main.js")
          fs.writeFileSync(file, source)
          begun = Date.now()
          // The reload may cut this call off.
          await installAndReload(page, vaultDir, file).catch(() => undefined)
        } else {
          const screen = await openPluginSettings(page)
          await press(screen, /^Check for updates$/, 20_000)
          await expect.poll(() => offered(page), { timeout: 60_000 }).toEqual([...OTHERS, PLUGIN_ID].sort())
          begun = Date.now()
          await press(screen, /^Update all$/, 20_000)
        }
        const isOver = async () => {
          if (at.reloaded !== undefined || at.crashed !== undefined) return true
          return calledOff && (await marksOf(page)).some(({ what }) => what === `installed ${OTHERS[1]}`)
        }
        for (const until = begun + RELOAD_WAIT_MS; !(await isOver()) && Date.now() < until; ) await sleep(50)
        for (const until = Date.now() + AFTER_RELOAD_MS; at.crashed === undefined && Date.now() < until; ) await sleep(50)

        const lives = at.crashed === undefined && (await answers(page))
        if (!lives) await obsidian.reopen({ killed: true })
        const now = obsidian.page
        await now.waitForFunction((id) => Boolean(window.app?.workspace?.layoutReady && window.app.plugins?.plugins?.[id]), PLUGIN_ID, { timeout: 30_000 })
        const marks = await marksOf(now)
        const others = Object.fromEntries(OTHERS.map((id) => [id, look(vaultDir, id, marks)]))

        let offeredAgain: string[] | string = "not asked"
        if (how !== "alone" && !calledOff && (testInfo.repeatEachIndex === 0 || Object.values(others).some(({ whole }) => whole !== "old"))) {
          offeredAgain = await (async () => {
            await press(await openPluginSettings(now), /^Check for updates$/, 20_000)
            await sleep(12_000)
            return offered(now)
          })().catch((error: unknown) => String(error).split("\n")[0])
        }

        // A window whose reload was called off starts nothing.
        const after = calledOff
          ? null
          : await enableAiTasks(now, claude).then(() => managerNumber(now)).catch((error: unknown) => String(error).split("\n")[0])

        let outcome = "no reload"
        if (at.crashed !== undefined || !lives) outcome = "crashed"
        else if (reloads > 0) outcome = "reloaded"
        const from = marks[0]?.at ?? 0
        const line = {
          release: release.version,
          manager: { before, after },
          how,
          way,
          // Said by the build itself: without it a way was not in force.
          inForce: way === "as it is" || obsidian.consoleLines.some((said) => said.includes(`[all] way: ${way}`)),
          repeat: testInfo.repeatEachIndex,
          outcome,
          exit: outcome === "crashed" ? (crashCode(page) ?? "unknown") : null,
          reloads,
          on: await now.evaluate(() => [...(window.app as unknown as Updater).plugins.enabledPlugins].sort()),
          others,
          offeredAgain,
          ms: at,
          errors: obsidian.errors.map((error) => error.split("\n")[0]),
          marks: marks.map(({ at, what, bytes }) => `${at - from} ${what}${bytes === undefined ? "" : ` ${bytes}`}`),
        }
        console.log(`[all] ${JSON.stringify(line)}`)
        // The two other plugins are real ones once they are updated, and may say what they like. All of it is in the line.
        obsidian.errors.length = 0

        expect(line.inForce).toBe(true)
        expect(line.manager, "the update is one that reloads").toEqual({ before: release.manager, after: calledOff ? null : THIS_MANAGER })
        expect(THIS_MANAGER).toBe(16)
        expect(line.on).toEqual([...OTHERS, PLUGIN_ID].sort())
        if (way === "as it is") return // Only counted: it may cut files.
        if (calledOff) {
          expect({ outcome, others: Object.values(others).map(({ whole }) => whole) }, "the other updates go on").toEqual({ outcome: "no reload", others: ["new", "new"] })
          return
        }
        expect({ outcome, reloads }).toEqual({ outcome: "reloaded", reloads: 1 })
        expect(Object.values(others).map(({ whole }) => whole)).toEqual(["old", "old"])
      })
    }
  }
})
