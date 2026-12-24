import { execFileSync, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { chromium, expect, test, type Browser, type Page, type TestInfo } from "@playwright/test"
import { PLUGIN_ID, activateProLicense, openTaskChute, rowState, writeFakeClaude } from "../helpers/aiTask"
import { launchObsidian, type ObsidianSession } from "../obsidian/launch"
import { DEFAULT_SETTINGS } from "../../../src/settings/defaults"

// LEV-554: how often Obsidian's page crashes when 3.1.12 is updated to 3.2.0
// with the settings screen's own "Update" button. Copied into the CI runner's
// disposable checkout; see JUDGE.md for what counts as what. Every line this
// prints that starts with CHECK is read by judge.py.

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any
/** `forced` is `current` with the page killed on purpose, to check the way a crash is counted. */
type Version = "current" | "closed" | "forced"

const OTHERS = ["check-a", "check-b"]
const SETTLE_MS = 6_000
/** From the new files being in the vault to the first look: the reload and the saves that follow it. */
const RELOAD_MS = 8_000
const ANSWER_MS = 25_000
const INSTALL_MS = 60_000

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const bundle = (version: Version | "old", file: string) =>
  path.join(process.env.BUNDLES!, version === "forced" ? "current" : version, file)
const sha = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")
const short = (error: unknown) => String(error instanceof Error ? error.message : error).split("\n")[0].slice(0, 300)

/** The versions in the order they run: AB BA AB …, as machines differ in how often they crash. */
function inTurn(): Version[] {
  const turns = JSON.parse(process.env.TURNS!) as Record<"current" | "closed", number>
  const order: Version[] = []
  for (let pair = 0; pair < Math.max(turns.current, turns.closed); pair += 1) {
    const both = pair % 2 === 0 ? (["current", "closed"] as const) : (["closed", "current"] as const)
    order.push(...both.filter((version) => pair < turns[version]))
  }
  return [...order, ...Array.from({ length: Number(process.env.FORCED) }, (): Version => "forced")]
}

// ---- the vault ----

const RUNNING = "check-running"
const DONE = "check-done"
const COPY = "check-copy"
const DATA = `.obsidian/plugins/${PLUGIN_ID}/data.json`

/** TaskChute's settings before the update. None may be its default, or a reset to the defaults would not show. */
const seededSettings = (claude: string): Record<string, unknown> => ({
  aiTaskEnabled: true, aiTaskClaudePath: claude, aiTaskLogRetentionDays: 45,
  dayCommentsEnabled: true, rowCommentsEnabled: true, defaultReminderMinutes: 7,
  goalTitlePrefix: "目標 - ", backupRetentionDays: 3,
})

/** The files a user would miss: two other plugins, the settings, and today's tasks and records. */
function seed(now: Date, settings: Record<string, unknown>): Record<string, string> {
  const pad = (n: number) => String(n).padStart(2, "0")
  const month = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`
  const today = `${month}-${pad(now.getDate())}`
  const task = (body: string) => ["---", "tags:", "  - task", `target_date: "${today}"`, "---", "", body, ""].join("\n")
  const execution = (instanceId: string, comment: string) => ({
    instanceId, taskTitle: "Send invoice", taskPath: "TaskChute/Tasks/Send invoice.md", slotKey: "none",
    startTime: "00:01:00", stopTime: "00:03:00", duration: 120, executionComment: comment, focusLevel: 4,
  })
  const files: Record<string, string> = {
    ".obsidian/community-plugins.json": JSON.stringify([OTHERS[0], PLUGIN_ID, OTHERS[1]]),
    ".obsidian/core-plugins.json": JSON.stringify({ graph: false, "word-count": false, "file-explorer": true }),
    ".obsidian/app.json": JSON.stringify({ nativeMenus: false, alwaysUpdateLinks: true, tabSize: 3 }),
    ".obsidian/appearance.json": JSON.stringify({ baseFontSize: 18, accentColor: "#336699" }),
    [DATA]: JSON.stringify(settings),
    // GitHub's newest release is 3.1.12 itself. Only with an older number does Obsidian offer an update.
    [`.obsidian/plugins/${PLUGIN_ID}/manifest.json`]: JSON.stringify(
      { ...(JSON.parse(fs.readFileSync(bundle("old", "manifest.json"), "utf8")) as object), version: "3.1.11" }, null, 2),
    "TaskChute/Tasks/Write report.md": task("Outline first."),
    "TaskChute/Tasks/Send invoice.md": task("To the client."),
    "TaskChute/Tasks/Read book.md": task("Chapter 3."),
    [`TaskChute/Logs/${month}-tasks.json`]: JSON.stringify({
      // On the 1st of a month both are the same day.
      taskExecutions: today === `${month}-01`
        ? { [today]: [execution("check-earlier", "Earlier"), execution(DONE, "Sent")] }
        : { [`${month}-01`]: [execution("check-earlier", "Earlier")], [today]: [execution(DONE, "Sent")] },
      dailySummary: {},
      meta: { revision: 0, processedCursor: {} },
    }),
    [`TaskChute/Logs/${month}-state.json`]: JSON.stringify({
      days: {
        [today]: {
          hiddenRoutines: [], deletedInstances: [], slotOverrides: {}, orders: {},
          duplicatedInstances: [{ instanceId: COPY, originalPath: "TaskChute/Tasks/Read book.md", slotKey: "none", timestamp: now.getTime() }],
          comments: [{ id: "c-1", at: now.getTime(), text: "A quiet day", updatedAt: now.getTime() }],
        },
      },
      metadata: { version: "1.0", lastUpdated: now.toISOString() },
    }),
    "TaskChute/Logs/running-task.json": JSON.stringify([{
      date: today, taskTitle: "Write report", taskPath: "TaskChute/Tasks/Write report.md",
      startTime: new Date(now.getTime() - 60_000).toISOString(), slotKey: "none", instanceId: RUNNING, isRoutine: false,
    }]),
  }
  for (const id of OTHERS) {
    files[`.obsidian/plugins/${id}/manifest.json`] = JSON.stringify(
      { id, name: id, version: "1.0.0", minAppVersion: "1.0.0", description: "Synthetic.", author: "check", isDesktopOnly: false })
    files[`.obsidian/plugins/${id}/main.js`] = 'module.exports = class extends require("obsidian").Plugin {}\n'
    files[`.obsidian/plugins/${id}/data.json`] = JSON.stringify({ kept: id })
  }
  return files
}

/** What a file holds: its JSON or text, or that it is gone or cut, then with every byte of it in base64. */
type Held = { ok: unknown } | { bad: string; raw?: string }

function snapshot(vaultDir: string, watched: string[]): Record<string, Held> {
  return Object.fromEntries(watched.map((name): [string, Held] => {
    let raw: Buffer
    try {
      raw = fs.readFileSync(path.join(vaultDir, name))
    } catch (error) {
      return [name, { bad: (error as NodeJS.ErrnoException).code ?? "unreadable" }]
    }
    if (!name.endsWith(".json")) return [name, { ok: raw.toString("utf8") }]
    try {
      return [name, { ok: JSON.parse(raw.toString("utf8")) as unknown }]
    } catch {
      return [name, { bad: `not JSON, ${raw.length} bytes`, raw: raw.toString("base64") }]
    }
  }))
}

/** The files once they are whole and stay the same for a second: they are written in place. */
async function settled(vaultDir: string, watched: string[]): Promise<Record<string, Held>> {
  const deadline = Date.now() + 15_000
  let last = snapshot(vaultDir, watched)
  for (;;) {
    await sleep(1_000)
    const next = snapshot(vaultDir, watched)
    const still = JSON.stringify(next) === JSON.stringify(last)
    last = next
    if (Date.now() > deadline || (still && Object.values(next).every((held) => "ok" in held))) return next
  }
}

// ---- Obsidian ----

const loaded = (page: Page) => page.evaluate(() => Object.keys((window as Any).app?.plugins?.plugins ?? {}).sort())

/** The processes of this turn's Obsidian. `ps`, as macOS has no /proc. */
function processes(configDir: string): Array<{ pid: number; command: string }> {
  return execFileSync("ps", ["axww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\n")
    .filter((line) => line.includes(`--user-data-dir=${configDir}`))
    .map((line) => {
      const [, pid, command] = line.match(/^\s*(\d+)\s+(.*)$/)!
      return { pid: Number(pid), command }
    })
}

function kill(configDir: string, signal: "SIGTERM" | "SIGKILL", only = ""): number {
  const found = processes(configDir).filter(({ command }) => command.includes(only))
  for (const { pid } of found) {
    try {
      process.kill(pid, signal)
    } catch {
      // Gone already.
    }
  }
  return found.length
}

function debuggingPort(configDir: string): number {
  for (const { command } of processes(configDir)) {
    const port = command.match(/--remote-debugging-port=(\d+)/)
    if (port) return Number(port[1])
  }
  throw new Error("No Obsidian with this vault")
}

/** Ends an Obsidian whose page crashed, as a user would have to, and opens it again on the same vault. */
async function openAgain(session: ObsidianSession, home: string, configDir: string): Promise<{ page: Page; close(): Promise<void> }> {
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    kill(configDir, signal)
    await sleep(3_000)
  }
  const port = await new Promise<number>((resolve) => {
    const server = net.createServer()
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })
  // The arguments and the home of launchObsidian(), without its fresh folders.
  const child = spawn(
    process.env.TASKCHUTE_E2E_OBSIDIAN!,
    ["--no-sandbox", `--user-data-dir=${configDir}`, `--remote-debugging-port=${port}`, "--use-mock-keychain"],
    {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, LD_LIBRARY_PATH: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "", HOME: home, USERPROFILE: home },
    },
  )
  let browser: Browser | undefined
  const close = async () => {
    await browser?.close().catch(() => undefined)
    try {
      process.kill(-child.pid!, "SIGKILL")
    } catch {
      // Gone already.
    }
  }
  try {
    let page: Page | undefined
    await expect.poll(async () => {
      browser ??= await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined)
      for (const candidate of browser?.contexts().flatMap((context) => context.pages()) ?? []) {
        const vault = await candidate.evaluate(() => (window as Any).app?.vault?.adapter?.basePath ?? null).catch(() => null)
        if (vault && fs.realpathSync(vault) === fs.realpathSync(session.vaultDir)) page = candidate
      }
      return !!page
    }, { timeout: 60_000 }).toBe(true)
    await page!.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 30_000 })
    return { page: page!, close }
  } catch (error) {
    await close()
    throw error
  }
}

/** Opens Settings → Community plugins, in a window of its own where Obsidian has one, and has it look for updates. */
async function offerUpdate(page: Page): Promise<Page> {
  const ownWindow = page.context().waitForEvent("page", { timeout: 10_000 }).catch(() => null)
  await page.evaluate(() => {
    const { setting } = window.app
    setting.open()
    setting.openTabById("community-plugins")
  })
  const screen = (await ownWindow) ?? page
  await page.waitForTimeout(3_000)
  screen.setDefaultTimeout(20_000)
  await screen.locator("button", { hasText: /^Check for updates$/ }).first().click()
  await expect(updateButton(screen)).toBeVisible({ timeout: 60_000 })
  return screen
}

const updateButton = (screen: Page) =>
  screen.locator(".setting-item", { hasText: "TaskChute Plus" }).first().locator("button", { hasText: /^Update$/ })

/**
 * In the old window: the swap of the downloaded files for those of the version
 * under test, marks of what happens (kept in localStorage, to be read by the
 * next window), and an active license for the new version while it loads.
 */
async function prepare(page: Page, version: Version): Promise<void> {
  const files = Object.fromEntries(["main.js", "styles.css"].map((name) => [name, fs.readFileSync(bundle(version, name), "utf8")]))
  await page.evaluate(
    ([id, files]) => {
      const { plugins, vault, setting, commands } = (window as Any).app
      const marks: Array<[number, string, string?]> = []
      const mark = (name: string, by?: string) => {
        marks.push([Date.now(), name, by])
        localStorage.setItem("check-marks", JSON.stringify(marks))
      }
      mark("prepared")
      ;(window as Any).__checkOldWindow = true
      window.addEventListener("pagehide", () => mark("unload"))

      const write = vault.adapter.write
      vault.adapter.write = async function (file: string, content: string, ...rest: unknown[]) {
        const name = String(file).split("/").pop()!
        const mine = String(file) === `${vault.configDir}/plugins/${id}/${name}`
        await write.call(this, file, mine && files[name] !== undefined ? files[name] : content, ...rest)
      }
      const install = plugins.installPlugin
      plugins.installPlugin = async function (...args: unknown[]) {
        mark("installPlugin")
        const result = await install.apply(this, args)
        mark("installPlugin done")
        return result
      }
      const close = setting.close
      setting.close = function (...args: unknown[]) {
        // Obsidian closes it by itself when it reloads. Who called tells that from the change of `closed`.
        mark("setting.close", new Error().stack!.split("\n").slice(2, 5).map((line) => line.trim()).join(" < "))
        return close.apply(this, args)
      }
      const run = commands.executeCommandById
      commands.executeCommandById = function (command: string, ...rest: unknown[]) {
        if (command === "app:reload") mark("app:reload")
        return run.call(this, command, ...rest)
      }

      const licensed = (license: Any): Any => {
        if (!license || typeof license !== "object") return license
        license.state = { status: "active" }
        license.isActive = () => true
        return license
      }
      const load = plugins.loadPlugin
      plugins.loadPlugin = function (this: Any, name: string, ...rest: unknown[]) {
        // Obsidian assigns plugins[name] right before it calls load().
        if (name === id && !Object.getOwnPropertyDescriptor(this.plugins, id)) {
          Object.defineProperty(this.plugins, id, {
            configurable: true,
            enumerable: true,
            get: () => undefined,
            set: (plugin) => {
              Object.defineProperty(this.plugins, id, { configurable: true, enumerable: true, writable: true, value: plugin })
              let license = licensed(plugin.licenseManager)
              Object.defineProperty(plugin, "licenseManager", {
                configurable: true,
                enumerable: true,
                get: () => license,
                set: (value) => {
                  license = licensed(value)
                },
              })
              mark("onload")
            },
          })
        }
        return load.apply(this, [name, ...rest])
      }
    },
    [PLUGIN_ID, files] as const,
  )
}

interface Seen {
  marks: Array<[number, string, string?]>
  /** Whether this is still the window the update began in. */
  oldWindow: boolean
  navigation: string
}

/** Connects again and asks the main window. A crashed page never answers; an error before the limit is tried again. */
async function ask(port: number, tries: string[]): Promise<{ page: Page; seen: Seen } | null> {
  const deadline = Date.now() + ANSWER_MS
  const once = async () => {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: ANSWER_MS })
    const page = browser.contexts().flatMap((context) => context.pages()).find((found) => found.url().startsWith("app://obsidian.md"))
    if (!page) throw new Error("No main window")
    const seen = await page.evaluate((): Seen => ({
      marks: JSON.parse(localStorage.getItem("check-marks") ?? "[]"),
      oldWindow: !!(window as Any).__checkOldWindow,
      navigation: (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type ?? "",
    }))
    return { page, seen }
  }
  while (Date.now() < deadline) {
    const answer = await Promise.race([once(), sleep(deadline - Date.now()).then(() => null)]).catch((error: unknown) => {
      tries.push(short(error))
      return undefined
    })
    if (answer !== undefined) return answer
    await sleep(500)
  }
  return null
}

// ---- one turn ----

async function update(turn: number, version: Version, info: TestInfo): Promise<void> {
  const note = (kind: string, body: Record<string, unknown> = {}) =>
    console.log(`CHECK ${turn} ${version} ${kind} ${JSON.stringify(body)}`)
  // Records are kept by day, so no turn may run into the next one.
  const now = new Date()
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime()
  if (midnight - now.getTime() < 6 * 60_000) await sleep(midnight - now.getTime() + 5_000)

  const began = Date.now()
  note("START", { at: new Date().toISOString() })
  const home = info.outputPath("home")
  const configDir = path.join(info.outputPath("run"), "config")
  let session: ObsidianSession | undefined
  let again: { page: Page; close(): Promise<void> } | undefined
  try {
    fs.mkdirSync(home, { recursive: true })
    const settings = seededSettings(writeFakeClaude(path.join(home, "bin"), "runs-until-killed"))
    const defaults = DEFAULT_SETTINGS as unknown as Record<string, unknown>
    note("SEED", Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, { value, default: defaults[key] }])))
    for (const [key, value] of Object.entries(settings)) expect(value, key).not.toEqual(defaults[key])
    const vault = seed(new Date(), settings)
    // All but the manifest, which the update is there to replace.
    const watched = Object.keys(vault).filter((name) => name !== `.obsidian/plugins/${PLUGIN_ID}/manifest.json`)
    process.env.TASKCHUTE_E2E_PLUGIN_DIR = path.dirname(bundle("old", "main.js"))
    session = await launchObsidian({
      workDir: info.outputPath("run"),
      language: "en",
      obsidianExecutable: process.env.TASKCHUTE_E2E_OBSIDIAN!,
      ldLibraryPath: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
      appAsar: process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
      home,
      seedVault: vault,
    })
    const { page, vaultDir } = session

    // 3.1.12 with AI tasks on, today's list open, one task running and one done.
    await activateProLicense(page)
    await page.waitForFunction((id) => !!(window.app.plugins.plugins[id] as Any).aiTaskManager, PLUGIN_ID)
    await openTaskChute(page)
    const row = (id: string) => page.locator(`.taskchute-view-root .task-item[data-instance-id="${id}"]`)
    for (const [id, state] of [[RUNNING, "running"], [DONE, "done"], [COPY, "idle"]] as const) {
      await expect.poll(() => rowState(row(id)), { timeout: 15_000 }).toBe(state)
    }
    await page.waitForTimeout(SETTLE_MS)
    const manager = await page.evaluate((id) => (window.app.plugins.plugins[id] as Any).aiTaskManager.runtimeApiVersion as number, PLUGIN_ID)
    expect(manager).toBe(3)

    await prepare(page, version)
    const screen = await offerUpdate(page)
    if (turn === 1) await screen.screenshot({ path: path.join(process.env.IMAGES!, "settings.png") }).catch(() => undefined)
    const before = { files: await settled(vaultDir, watched), loaded: await loaded(page) }
    note("BEFORE", { ...before, manager, ownWindow: screen !== page, app: await page.title() })
    expect(before.loaded).toEqual([...OTHERS, PLUGIN_ID].sort())
    expect(Object.entries(before.files).filter(([, held]) => "bad" in held)).toEqual([])
    expect((before.files[DATA] as { ok: unknown }).ok).toMatchObject(settings)

    // The button is pressed by the page itself, once no debugger is attached any more.
    const port = debuggingPort(configDir)
    await updateButton(screen).evaluate((button) => {
      window.setTimeout(() => (button as HTMLElement).click(), 2_000)
    })
    note("CLICK", { sinceStartMs: Date.now() - began })
    await page.context().browser()!.close()

    const wanted = sha(bundle(version, "main.js"))
    const main = path.join(vaultDir, ".obsidian", "plugins", PLUGIN_ID, "main.js")
    const installed = () => {
      try {
        return sha(main) === wanted
      } catch {
        return false
      }
    }
    for (const until = Date.now() + INSTALL_MS; !installed() && Date.now() < until;) await sleep(100)
    await sleep(RELOAD_MS)
    if (version === "forced") note("KILLED", { renderers: kill(configDir, "SIGKILL", "--type=renderer") })

    const tries: string[] = []
    const answer = await ask(port, tries)
    if (!answer) {
      note("CRASH", { installed: installed(), tries, disk: snapshot(vaultDir, watched), processes: processes(configDir).length })
      try {
        again = await openAgain(session, home, configDir)
        const list = await openTaskChute(again.page).then(() => true, () => false)
        await sleep(SETTLE_MS)
        note("AFTER", { opens: true, list, loaded: await loaded(again.page), files: await settled(vaultDir, watched) })
      } catch (error) {
        note("AFTER", { opens: false, why: short(error), files: snapshot(vaultDir, watched) })
      }
      return
    }
    const from = answer.seen.marks[0]?.[0] ?? 0
    note("RESULT", {
      installed: installed(), tries, oldWindow: answer.seen.oldWindow, navigation: answer.seen.navigation,
      marks: answer.seen.marks.map(([at, ...mark]) => [at - from, ...mark]),
    })
    await answer.page.waitForFunction((id) => !!window.app?.plugins?.plugins?.[id], PLUGIN_ID, { timeout: 15_000 }).catch(() => undefined)
    note("AFTER", { opens: true, loaded: await loaded(answer.page), files: await settled(vaultDir, watched) })
    // Not part of the update: what the change of `closed` does where no settings screen is open.
    if (turn <= 2) {
      note("CLOSE-UNOPENED", await answer.page.evaluate(() => {
        const setting = (window as Any).app.setting
        try {
          setting.close()
          setting.close()
          return { threw: null, close: typeof setting.close }
        } catch (error) {
          return { threw: String(error), close: typeof setting.close }
        }
      }))
    }
    await answer.page.context().browser()!.close()
  } catch (error) {
    note("FAILED", { why: short(error) })
    await session?.page.screenshot({ path: path.join(process.env.IMAGES!, `failed-${turn}.png`), timeout: 5_000 }).catch(() => undefined)
    throw error
  } finally {
    await again?.close()
    await session?.close()
    kill(configDir, "SIGKILL")
    note("END", { tookMs: Date.now() - began })
  }
}

for (const [at, version] of inTurn().entries()) {
  test(`turn ${at + 1} ${version}`, async ({}, info) => {
    test.setTimeout(12 * 60_000)
    await update(at + 1, version, info)
  })
}
