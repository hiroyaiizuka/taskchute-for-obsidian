import { spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { chromium, expect, test, type Browser, type Page, type TestInfo } from "@playwright/test"
import { launchObsidian, type ObsidianSession } from "../obsidian/launch"
import { PLUGIN_ID, TASK_FOLDER, activateProLicense, rowState, taskRow, todayKey, writeNodeCli } from "./aiTask"

// Copied only into the CI runner's disposable test directory. The released
// files are hash-checked before startup. No real AI client is used.

/** 3.1.3, the released 3.1.4, or the build under test; the others are that build changed (variant.cjs). */
export type Release = "older" | "released" | "candidate" | "nowait" | "late" | "sealed" | "timed" | "skip" | "loop" | "loopwait" | "looprest"

/**
 * The compared builds, `cycles` times each and in another order every time, as
 * machines differ in how often they crash. `candidate`, known to crash, only
 * joins every `every`th cycle.
 */
export function five(cycles: number, every = 1): Release[] {
  // <spec>-five-loop…: the builds of $COMPARED.
  if (/^five-loop/.test(process.env.ARM ?? "")) return inTurn(process.env.COMPARED!.split(" ") as Release[], cycles)
  // <spec>-five-seal…: only these two.
  if (/^five-seal/.test(process.env.ARM ?? "")) return inTurn(["nowait", "sealed"], cycles)
  const others: Release[] = ["nowait", "late", "timed", "skip"]
  return Array.from({ length: cycles }, (_, cycle) => {
    const builds = [...others.slice(cycle % 4), ...others.slice(0, cycle % 4)]
    if (cycle % every === 0) builds.splice(cycle % 5, 0, "candidate")
    return builds
  }).flat()
}

/** `builds` in turn, `cycles` times each, in another order every time. */
export const inTurn = (builds: Release[], cycles: number): Release[] =>
  Array.from({ length: cycles }, (_, cycle) => [...builds.slice(cycle % builds.length), ...builds.slice(0, cycle % builds.length)]).flat()

/** Each holds main.js, manifest.json and styles.css of that release. */
export const releaseDir = (release: Release): string => path.join(process.env.BUNDLES!, release)

export const HOSTS = { antigravity: "agy", claude: "claude", codex: "codex", cursor: "cursor-agent" } as const

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any

export interface Session extends ObsidianSession {
  home: string
  /** Folder of the stand-in CLIs. */
  bin: string
  /** Main-frame navigations since the first version finished loading. */
  navigations(): number
  /** One line of the report: `CHECK <test label> <parts…>`. */
  note(...parts: unknown[]): void
}

const text = (part: unknown): string => (typeof part === "string" ? part : JSON.stringify(part))

/**
 * Starts Obsidian with `release` installed from the first moment, in a home
 * folder of its own, the way a user who had that version would have it.
 */
export async function start(info: TestInfo, release: Release, label: string, seedVault?: Record<string, string>): Promise<Session> {
  const home = info.outputPath("home")
  fs.rmSync(home, { recursive: true, force: true })
  fs.mkdirSync(home, { recursive: true })
  const bin = path.join(home, ".local", "bin")
  fs.mkdirSync(bin, { recursive: true })
  // Quick prompts, and the stand-in CLIs on PATH for a terminal run.
  for (const rc of [".zshrc", ".bashrc", ".bash_profile", ".zprofile", ".profile"]) {
    fs.writeFileSync(path.join(home, rc), 'export PATH="$HOME/.local/bin:$PATH"\nPS1=\'$ \'\n')
  }
  process.env.TASKCHUTE_E2E_PLUGIN_DIR = releaseDir(release)
  const session = await launchObsidian({
    workDir: info.outputPath("run"),
    language: process.env.ARM === "shots" ? "ja" : "en",
    obsidianExecutable: process.env.TASKCHUTE_E2E_OBSIDIAN!,
    ldLibraryPath: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
    appAsar: process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
    home,
    seedVault,
  })
  let navigations = 0
  session.page.on("framenavigated", (frame) => {
    if (frame === session.page.mainFrame()) navigations += 1
  })
  return {
    ...session,
    home,
    bin,
    navigations: () => navigations,
    note: (...parts) => console.log(["CHECK", label, ...parts.map(text)].join(" ")),
  }
}

/**
 * One scenario in an Obsidian of its own. Console errors are reported, not
 * asserted: what an update prints is one of the things being measured.
 */
export function scenario(
  label: string,
  release: Release,
  body: (session: Session, info: TestInfo) => Promise<void>,
  timeoutMs = 180_000,
  seedVault?: Record<string, string>,
): void {
  test(label, async ({}, info) => {
    test.setTimeout(timeoutMs)
    const session = await start(info, release, label, seedVault)
    try {
      await body(session, info)
    } catch (error) {
      await info.attach("screenshot", {
        body: await session.page.screenshot().catch(() => Buffer.alloc(0)),
        contentType: "image/png",
      })
      session.note("FAILED", String(error instanceof Error ? error.message : error).split("\n")[0].slice(0, 300))
      throw error
    } finally {
      session.note("console-errors", session.errors.length)
      for (const line of session.errors.slice(0, 6)) session.note("console-error", line.replace(/\s+/g, " ").slice(0, 240))
      await session.close()
    }
  })
}

/** Waits for the plugin of whatever document the window now shows. */
export async function pluginLoaded(page: Page, timeout = 60_000): Promise<void> {
  await page.waitForFunction(
    (id) => !!(window.app?.workspace?.layoutReady && window.app.plugins?.plugins?.[id]),
    PLUGIN_ID,
    { timeout },
  )
}

/**
 * The four stand-in CLIs. Each appends its name to `marker` when it starts as
 * a task, answers `ping` typed into it, and says when it is told to stop.
 */
export function writeClis(session: Session, marker: string): void {
  for (const name of Object.values(HOSTS)) {
    writeNodeCli(session.bin, name, [
      "const fs = require('node:fs')",
      "const args = process.argv.slice(2)",
      "if (args.includes('--version') || args[0] === 'models') process.exit(0)",
      `const id = ${JSON.stringify(name)}`,
      `const marker = ${JSON.stringify(marker)}`,
      "fs.appendFileSync(marker, id + ' start ' + process.pid + '\\n')",
      "for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(signal, () => { fs.appendFileSync(marker, id + ' ' + signal + ' ' + process.pid + '\\n'); process.exit(0) })",
      "if (args.includes('stream-json')) {",
      "  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'check-session', model: 'fake' }))",
      "  console.log(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'CONVERSATION_TEXT' }] } }))",
      "  const end = marker + '.end-' + process.pid",
      "  setInterval(() => {",
      "    if (!fs.existsSync(end)) return",
      "    fs.unlinkSync(end)",
      "    fs.appendFileSync(marker, id + ' finish ' + process.pid + '\\n')",
      "    console.log(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'AFTER_UPDATE' }] } }))",
      "    console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'CONVERSATION_DONE' }))",
      "    setTimeout(() => process.exit(0), 200)",
      "  }, 100)",
      "} else console.log('Test CLI  /  ' + id)",
      "let pings = 0",
      "process.stdin.on('data', (chunk) => { if (String(chunk).includes('finish')) { fs.appendFileSync(marker, id + ' finish ' + process.pid + '\\n'); console.log('LAST_LINE'); process.exit(0) } if (String(chunk).includes('ping')) { pings += 1; fs.appendFileSync(marker, id + ' pong ' + process.pid + '\\n'); console.log('PONG_' + (pings * 7 + 35)) } })",
      "setTimeout(() => {}, 600000)",
    ].join("\n"))
  }
}

/** Has the conversation-mode stand-in `pid` print its last lines and end by itself. */
export function endConversation(marker: string, pid: number): void {
  fs.writeFileSync(`${marker}.end-${pid}`, "")
}

/** How many processes the Obsidian that uses `configDir` has. */
function obsidianProcesses(configDir: string): number {
  return fs.readdirSync("/proc").filter((name) => {
    if (!/^\d+$/.test(name)) return false
    try {
      return fs.readFileSync(`/proc/${name}/cmdline`, "utf8").includes(configDir)
    } catch {
      return false
    }
  }).length
}

/**
 * Closes Obsidian's window the way its close button does, waits until
 * Obsidian has ended, and starts it again on the same vault and config, with
 * the arguments and the home folder of launchObsidian().
 */
export async function reopen(session: Session, info: TestInfo): Promise<Session> {
  const configDir = path.join(info.outputPath("run"), "config")
  const closedAt = Date.now()
  // Obsidian holds its window back (beforeunload) until its quit tasks are
  // done. Electron answers that itself, so there may be no dialog left here.
  session.page.on("dialog", (dialog) => void dialog.accept().catch(() => undefined))
  await session.page
    .evaluate(() => {
      const remote = (window as Any).electron?.remote
      window.setTimeout(() => (remote ? remote.getCurrentWindow().close() : window.close()), 0)
    })
    .catch(() => undefined)
  await expect.poll(() => obsidianProcesses(configDir), { timeout: 45_000 }).toBe(0)
  session.note("QUIT", { ms: Date.now() - closedAt })
  return startAgain(session, configDir)
}

/** Ends an Obsidian whose page crashed, as a user would have to, and starts it again on the same vault. */
export async function restartAfterCrash(session: Session): Promise<Session> {
  const configDir = path.join(path.dirname(session.home), "run", "config")
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    for (const name of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
      try {
        if (fs.readFileSync(`/proc/${name}/cmdline`, "utf8").includes(configDir)) process.kill(Number(name), signal)
      } catch {
        // Gone already.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 3_000))
  }
  return startAgain(session, configDir)
}

async function startAgain(session: Session, configDir: string): Promise<Session> {
  const port = await new Promise<number>((resolve) => {
    const server = net.createServer()
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })
  const child = spawn(
    process.env.TASKCHUTE_E2E_OBSIDIAN!,
    ["--no-sandbox", `--user-data-dir=${configDir}`, `--remote-debugging-port=${port}`],
    {
      detached: true,
      stdio: "ignore",
      env: {
        ...process.env,
        LD_LIBRARY_PATH: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
        HOME: session.home,
        USERPROFILE: session.home,
      },
    },
  )
  let browser: Browser | undefined
  const close = async () => {
    await browser?.close().catch(() => undefined)
    try {
      process.kill(-child.pid!, "SIGKILL")
    } catch {
      // Already gone.
    }
  }
  try {
    await expect.poll(async () => {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined)
      return !!browser
    }, { timeout: 30_000 }).toBe(true)
    let found: Page | undefined
    await expect.poll(async () => {
      for (const candidate of browser!.contexts().flatMap((context) => context.pages())) {
        const vault = await candidate.evaluate(() => (window as Any).app?.vault?.adapter?.basePath ?? null).catch(() => null)
        if (vault && fs.realpathSync(vault) === fs.realpathSync(session.vaultDir)) found = candidate
      }
      return !!found
    }, { timeout: 30_000 }).toBe(true)
    const page = found!
    const errors: string[] = []
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(`[error] ${message.text()}`)
    })
    page.on("pageerror", (error) => {
      errors.push(`[pageerror] ${error.message}`)
    })
    await pluginLoaded(page)
    let navigations = 0
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) navigations += 1
    })
    return { ...session, page, errors, navigations: () => navigations, close }
  } catch (error) {
    await close()
    throw error
  }
}

export interface MarkerLine {
  cli: string
  event: string
  pid: number
}

export function readMarker(marker: string): MarkerLine[] {
  if (!fs.existsSync(marker)) return []
  return fs
    .readFileSync(marker, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [cli, event, pid] = line.split(" ")
      return { cli, event, pid: Number(pid) }
    })
}

/**
 * The kernel's one-letter state of a process (R running, S sleeping, Z ended
 * but not yet collected by its parent), or "gone".
 */
export function processState(pid: number): string {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8")
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3)
  } catch {
    return "gone"
  }
}

export function alive(pid: number): boolean {
  return !["gone", "Z", "X"].includes(processState(pid))
}

/**
 * Turns AI tasks on in the loaded plugin, as the suite always does: settings
 * in memory, then a stubbed active license. `persist` also writes the settings
 * to data.json, as a user's are.
 */
export async function enableAi(session: Session, mode: "terminal" | "headless", persist = false): Promise<void> {
  const { page, bin } = session
  await pluginLoaded(page)
  await page.evaluate(
    async ([id, bin, mode, persist]) => {
      const plugin = window.app.plugins.plugins[id] as Any
      Object.assign(plugin.settings, {
        aiTaskEnabled: true,
        aiTaskRunMode: mode,
        aiTaskClaudePath: bin + "/claude",
        aiTaskAntigravityPath: bin + "/agy",
        aiTaskCodexPath: bin + "/codex",
        aiTaskCursorPath: bin + "/cursor-agent",
      })
      if (persist) await plugin.saveSettings()
    },
    [PLUGIN_ID, bin, mode, persist] as const,
  )
  await activateProLicense(page)
  await page.waitForFunction((id) => !!(window.app.plugins.plugins[id] as Any).aiTaskManager, PLUGIN_ID)
}

/**
 * Makes every plugin instance created from now on, in this document and after
 * a reload, find its license active while it loads, as a Pro user's is. The
 * stubbed license of enableAi() only exists once the test puts it there,
 * which is after the load.
 */
export async function licenseActiveAtLoad(session: Session): Promise<void> {
  const install = (id: string): void => {
    const w = window as Any
    if (w.__v3LicenseAtLoad) return
    w.__v3LicenseAtLoad = true
    w.__v3LicensedInstances = 0
    const activate = (plugin: Any): void => {
      const patch = (license: Any): Any => {
        if (!license || typeof license !== "object") return license
        license.state = { status: "active" }
        license.isActive = () => true
        w.__v3LicensedInstances += 1
        return license
      }
      let current = patch(plugin.licenseManager)
      Object.defineProperty(plugin, "licenseManager", {
        configurable: true,
        enumerable: true,
        get: () => current,
        set: (value) => {
          current = patch(value)
        },
      })
    }
    const arm = (): boolean => {
      const plugins = w.app?.plugins
      if (!plugins || typeof plugins.loadPlugin !== "function") return false
      if (plugins.__v3Armed) return true
      plugins.__v3Armed = true
      const load = plugins.loadPlugin
      plugins.loadPlugin = function (this: Any, name: string, ...rest: unknown[]) {
        // Obsidian assigns plugins[name] right before it calls load().
        if (name === id && !Object.getOwnPropertyDescriptor(this.plugins, id)) {
          let instance: Any
          Object.defineProperty(this.plugins, id, {
            configurable: true,
            enumerable: true,
            get: () => instance,
            set: (value) => {
              instance = value
              Object.defineProperty(this.plugins, id, { configurable: true, enumerable: true, writable: true, value })
              activate(value)
              w.__checkMark?.("onload")
              w.__checkInstance?.(value)
            },
          })
        }
        return load.apply(this, [name, ...rest])
      }
      return true
    }
    if (arm()) return
    // A new document: Obsidian assigns window.app when the app object is
    // built, and app.plugins some awaits later, before it loads any plugin
    // (app.js, `window.app=new …` and `this.plugins=new …`).
    const whenSet = (target: Any, key: string, then: (value: Any) => void): void => {
      if (target[key]) return then(target[key])
      Object.defineProperty(target, key, {
        configurable: true,
        enumerable: true,
        get: () => undefined,
        set: (value) => {
          Object.defineProperty(target, key, { configurable: true, enumerable: true, writable: true, value })
          if (value) then(value)
        },
      })
    }
    whenSet(w, "app", (app) => whenSet(app, "plugins", () => arm()))
  }
  await session.page.addInitScript(install, PLUGIN_ID)
  await session.page.evaluate(install, PLUGIN_ID)
}

export async function managerVersion(page: Page): Promise<number | null> {
  return page.evaluate(
    (id) => ((window.app.plugins.plugins[id] as Any)?.aiTaskManager?.runtimeApiVersion as number | undefined) ?? null,
    PLUGIN_ID,
  )
}

export interface UpdateResult {
  /** Whether the window loaded a new document. */
  reloaded: boolean
  /** From the moment the update began to the plugin being loaded again. */
  ms: number
}

/**
 * Updates the installed plugin the way Obsidian's own updater does: write
 * manifest.json, main.js and styles.css, re-read the manifest, then
 * disablePlugin and enablePlugin (app.js, installPlugin). Returns once the
 * plugin is loaded again, in this document or the next.
 */
export async function update(session: Session, to: Release, wait: "settled" | "started" | "installed" = "settled"): Promise<UpdateResult> {
  const { page, vaultDir } = session
  const dir = path.join(vaultDir, ".obsidian", "plugins", PLUGIN_ID)
  const mark = `v3-${Date.now()}-${Math.random()}`
  await page.evaluate((mark) => {
    ;(window as Any).__v3Document = mark
  }, mark)
  for (const file of ["manifest.json", "main.js", "styles.css"]) {
    fs.copyFileSync(path.join(releaseDir(to), file), path.join(dir, file))
  }
  // A plugin that is switched off: installPlugin only writes the files and reads the manifest again.
  if (wait === "installed") {
    await page.evaluate((id) => {
      const plugins = window.app.plugins as Any
      return plugins.loadManifest(plugins.manifests[id].dir)
    }, PLUGIN_ID)
    return { reloaded: false, ms: 0 }
  }
  const started = Date.now()
  const change = page
    .evaluate(async (id) => {
      const plugins = window.app.plugins as Any
      await plugins.loadManifest(plugins.manifests[id].dir)
      await plugins.disablePlugin(id)
      await plugins.enablePlugin(id, true)
    }, PLUGIN_ID)
    .catch((error: Error) => {
      // A reload in the middle takes the page.evaluate() call with it.
      if (!/context was destroyed|navigation|context with specified id|Target closed/i.test(error.message)) throw error
    })
  if (wait === "started") {
    void change
    return { reloaded: false, ms: 0 }
  }
  await change
  // A reload asked for during the load comes a moment later.
  await page.waitForTimeout(1_500)
  await pluginLoaded(page)
  const reloaded = await sameDocument(page, mark).then((same) => !same)
  return { reloaded, ms: Date.now() - started }
}

export async function sameDocument(page: Page, mark: string): Promise<boolean> {
  return page.evaluate((mark) => (window as Any).__v3Document === mark, mark).catch(() => false)
}

/** Marks the document the window shows now, to tell a later reload by. */
export async function markDocument(page: Page): Promise<string> {
  const mark = `v3-${Date.now()}-${Math.random()}`
  await page.evaluate((mark) => {
    ;(window as Any).__v3Document = mark
  }, mark)
  return mark
}

/** Creates a task note for today; `host` makes it an AI task of that host. */
export async function createTask(page: Page, title: string, host?: keyof typeof HOSTS, taskId?: string): Promise<string> {
  const file = `${TASK_FOLDER}/${title}.md`
  const lines = ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`]
  if (taskId) lines.push(`taskId: ${taskId}`)
  if (host) lines.push("ai_task: true", `ai_task_host: ${host}`)
  lines.push("---", "")
  if (host) lines.push("## Prompt", "", "Synthetic check.", "")
  await page.evaluate(
    async ([folder, file, content]) => {
      const vault = window.app.vault as Any
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      await vault.create(file, content)
    },
    [TASK_FOLDER, file, lines.join("\n")] as const,
  )
  await page.waitForFunction((file) => !!(window.app as Any).metadataCache.getCache(file)?.frontmatter, file)
  return file
}

export interface RunView {
  id: string
  taskPath: string
  host: string
  mode: string
  status: string
}

/** The AI runs the loaded plugin's manager knows, shell sessions excluded. */
export async function runs(page: Page): Promise<RunView[]> {
  return page.evaluate((id) => {
    const manager = (window.app.plugins.plugins[id] as Any)?.aiTaskManager
    if (!manager) return []
    return (manager.getRuns() as Any[])
      .filter((run) => run.host !== "shell")
      .map((run) => ({ id: run.id, taskPath: run.taskPath, host: run.host, mode: run.mode, status: run.status }))
  }, PLUGIN_ID)
}

/** Collects what a run prints from now on, the replay of its past included. */
export async function listen(page: Page, runId: string): Promise<void> {
  await page.evaluate(
    ([id, run]) => {
      const w = window as Any
      w.__v3Off?.()
      w.__v3Output = ""
      w.__v3Off = w.app.plugins.plugins[id].aiTaskManager.onTerminalData(run, (chunk: string) => {
        w.__v3Output += chunk
      })
    },
    [PLUGIN_ID, runId] as const,
  )
}

export async function heard(page: Page): Promise<string> {
  return page.evaluate(() => ((window as Any).__v3Output as string | undefined) ?? "").catch(() => "")
}

export async function type(page: Page, runId: string, data: string): Promise<void> {
  await page.evaluate(
    ([id, run, data]) => (window.app.plugins.plugins[id] as Any).aiTaskManager.sendTerminalInput(run, data),
    [PLUGIN_ID, runId, data] as const,
  )
}

/** The records of TaskChute/Logs/running-task.json, or what is wrong with the file. */
export function runningRecords(vaultDir: string): { state: "absent" | "empty" | "invalid" | "ok"; paths: string[] } {
  const file = path.join(vaultDir, "TaskChute", "Logs", "running-task.json")
  if (!fs.existsSync(file)) return { state: "absent", paths: [] }
  const raw = fs.readFileSync(file, "utf8")
  if (raw.trim() === "") return { state: "empty", paths: [] }
  try {
    const parsed: unknown = JSON.parse(raw)
    const paths = (Array.isArray(parsed) ? parsed : [])
      .map((entry) => (entry as { taskPath?: unknown }).taskPath)
      .filter((p): p is string => typeof p === "string")
    return { state: "ok", paths }
  } catch {
    return { state: "invalid", paths: [] }
  }
}

/** Completion entries of every monthly log, or what is wrong with a file. */
export function completions(vaultDir: string): { state: "absent" | "invalid" | "ok"; paths: string[] } {
  const dir = path.join(vaultDir, "TaskChute", "Logs")
  if (!fs.existsSync(dir)) return { state: "absent", paths: [] }
  const names = fs.readdirSync(dir).filter((name) => /^\d{4}-\d{2}-tasks\.json$/.test(name))
  if (names.length === 0) return { state: "absent", paths: [] }
  const paths: string[] = []
  for (const name of names) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as {
        taskExecutions?: Record<string, Array<{ taskPath?: string }>>
      }
      for (const entries of Object.values(parsed.taskExecutions ?? {})) {
        for (const entry of entries) if (entry.taskPath) paths.push(entry.taskPath)
      }
    } catch {
      return { state: "invalid", paths }
    }
  }
  return { state: "ok", paths }
}

export const SETTINGS_FILES = ["app.json", "core-plugins.json", "community-plugins.json"]

export interface Change {
  at: number
  file: string
  writtenAt: number
  /** "absent", "EMPTY", "ok <length>" or "BROKEN <length>"; only the length of a file that is not JSON. */
  state: string
}

/** Every content files of .obsidian are seen with, looked at each 2 ms. */
export function watchSettings(vaultDir: string, files = SETTINGS_FILES): { changes: Change[]; stop(): void } {
  const changes: Change[] = []
  const seen = new Map<string, string>()
  const stateOf = (name: string, content: string): string => {
    if (content === "") return "EMPTY"
    if (!name.endsWith(".json")) return String(content.length)
    try {
      JSON.parse(content)
      return `ok ${content.length}`
    } catch {
      return `BROKEN ${content.length}`
    }
  }
  const look = () => {
    for (const name of files) {
      const file = path.join(vaultDir, ".obsidian", name)
      const stat = fs.statSync(file, { throwIfNoEntry: false })
      const key = stat ? `${stat.mtimeMs} ${stat.size}` : "absent"
      if (seen.get(name) === key) continue
      seen.set(name, key)
      let state = "absent"
      try {
        if (stat) state = stateOf(name, fs.readFileSync(file, "utf8"))
      } catch {
        // Gone between the two looks.
      }
      changes.push({ at: Date.now(), file: name, writtenAt: stat?.mtimeMs ?? 0, state })
    }
  }
  look()
  const timer = setInterval(look, 2)
  return { changes, stop: () => clearInterval(timer) }
}

/** TCO_TASK_ID and TCO_RUN_ID in the environment a process was started with. */
export function idsOf(pid: number): Record<string, string> {
  const pairs = fs
    .readFileSync(`/proc/${pid}/environ`, "utf8")
    .split("\0")
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])
  return Object.fromEntries(pairs.filter(([name]) => /^tco_(task|run)_id$/i.test(name)))
}

/** The timer of `file` in running-task.json, or undefined. */
export function timerOf(vaultDir: string, file: string): Any {
  const raw = fs.readFileSync(path.join(vaultDir, "TaskChute", "Logs", "running-task.json"), "utf8")
  return (JSON.parse(raw) as Any[]).find((entry) => entry.taskPath === file)
}

/** Every completion entry of `file`, as the monthly logs hold them. */
export function entriesOf(vaultDir: string, file: string): Any[] {
  const dir = path.join(vaultDir, "TaskChute", "Logs")
  return fs
    .readdirSync(dir)
    .filter((name) => /^\d{4}-\d{2}-tasks\.json$/.test(name))
    .flatMap((name) => {
      const log = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as Any
      return Object.values(log.taskExecutions ?? {}) as Any[][]
    })
    .flat()
    .filter((entry) => entry.taskPath === file)
}

export interface RunNote {
  fields: Record<string, string>
  body: string
}

/** The run log notes under TaskChute/AI/Logs that are about `file`. */
export function runNotes(vaultDir: string, file: string): RunNote[] {
  const root = path.join(vaultDir, "TaskChute", "AI", "Logs")
  if (!fs.existsSync(root)) return []
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => {
      const content = fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8")
      const [, head = "", body = ""] = content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/) ?? []
      const fields = head.split("\n").map((line) => {
        const colon = line.indexOf(":")
        return [line.slice(0, colon), line.slice(colon + 1).trim().replace(/^"|"$/g, "")]
      })
      return { fields: Object.fromEntries(fields), body }
    })
    .filter((note) => note.fields.task_path === file)
}

/** The elapsed time a running row shows, in seconds. */
export async function shownSeconds(page: Page, file: string): Promise<number> {
  const shown = (await taskRow(page, file).locator(".task-timer-display").textContent()) ?? ""
  return shown.split(":").reduce((sum, part) => sum * 60 + Number(part), 0)
}

export const secondsSince = (iso: string): number => (Date.now() - Date.parse(iso)) / 1000

export async function waitForManager(page: Page): Promise<void> {
  await page.waitForFunction((id) => !!(window.app.plugins.plugins[id] as Any).aiTaskManager, PLUGIN_ID, { timeout: 30_000 })
}

/**
 * Presses a running row's stop button and checks the completion entry: one,
 * and as long as the timer ran, the time before an update included.
 */
export async function stopByHand(session: Session, file: string): Promise<Any> {
  const { page, vaultDir } = session
  const row = taskRow(page, file)
  const { startTime } = timerOf(vaultDir, file)
  const seconds = secondsSince(startTime)
  await row.locator(".play-stop-button").click()
  await expect.poll(() => rowState(row), { timeout: 20_000 }).toBe("done")
  await expect.poll(() => entriesOf(vaultDir, file).length, { timeout: 20_000 }).toBe(1)
  await expect.poll(() => runningRecords(vaultDir).paths).not.toContain(file)
  const [entry] = entriesOf(vaultDir, file)
  expect(entry.stopTime).toMatch(/^\d\d:\d\d:\d\d$/)
  expect(Math.abs(entry.durationSec - seconds)).toBeLessThan(5)
  return { startTime: entry.startTime, stopTime: entry.stopTime, durationSec: entry.durationSec }
}

/** Starts and stops a human task, and waits for its completion entry. */
export async function finishHumanTask(session: Session, file: string): Promise<void> {
  const row = taskRow(session.page, file)
  await row.locator(".play-stop-button").click()
  await expect.poll(() => rowState(row)).toBe("running")
  await row.locator(".play-stop-button").click()
  await expect.poll(() => rowState(row)).toBe("done")
  await expect.poll(() => completions(session.vaultDir).paths).toContain(file)
  await expect.poll(() => runningRecords(session.vaultDir).paths).not.toContain(file)
}

/**
 * Obsidian's own "Reload app without saving" command, with the plugin files
 * left as they are. `answerAfterMs` also answers a held CLI lookup (race
 * spec) that long after the command, or before it when negative.
 */
export async function plainReload(session: Session, answerAfterMs?: number): Promise<void> {
  const { page } = session
  const mark = await markDocument(page)
  await page
    .evaluate((after) => {
      const w = window as Any
      const reload = (): void => void w.app.commands.executeCommandById("app:reload")
      if (after === undefined) window.setTimeout(reload, 0)
      else if (after < 0) {
        w.__v3Answer()
        window.setTimeout(reload, -after)
      } else {
        window.setTimeout(() => {
          if (after === 0) w.__v3Answer()
          else window.setTimeout(() => w.__v3Answer(), after)
          reload()
        }, 0)
      }
    }, answerAfterMs)
  await expect.poll(() => sameDocument(page, mark), { timeout: 30_000 }).toBe(false)
  await pluginLoaded(page)
}
