import { type ChildProcess, execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { type Browser, type Page, chromium } from "@playwright/test"
import { shutDownAiRuntime } from "./broker"
import { type ReportedError, isObsidiansIllegalAccess, watchClosedWindows } from "./illegalAccess"
import { pathWithoutAgents } from "./pathWithoutAgents"
import { PLUGIN_ID, REPO_ROOT, pluginArtifactsDir } from "./paths"

export type ObsidianLanguage = "en" | "ja"

export interface LaunchOptions {
  /** Throwaway directory that receives the config dir and the vault. */
  workDir: string
  language: ObsidianLanguage
  obsidianExecutable: string
  ldLibraryPath: string
  /** The app (obsidian-<version>.asar) to run instead of the bundled one; empty for the bundled one. */
  appAsar: string
  /**
   * A home folder for Obsidian (and every CLI it spawns) other than the
   * user's, so a test never reads or writes the real ~/.claude and the like.
   * Without one, or with the user's, the launch is refused (see homeEnv).
   */
  home?: string
  /**
   * PATH for Obsidian (and every process it spawns) instead of the test
   * runner's. A Dock-launched Obsidian on macOS gets launchd's minimal PATH,
   * which a terminal-started test run would otherwise never see.
   */
  processPath?: string
  /**
   * Files put into the vault before Obsidian opens it, e.g. an older vault's
   * folders: vault-relative path → content, or null for an empty folder.
   */
  seedVault?: Record<string, string | null>
  /**
   * Told each time Obsidian's own "illegal access" is left out of `errors`
   * (see illegalAccess.ts). Without it, none is left out.
   */
  onIllegalAccess?: () => void
}

export interface ObsidianSession {
  page: Page
  vaultDir: string
  /** Console errors and uncaught page errors seen since the plugin loaded, but for those onIllegalAccess hears of. */
  errors: string[]
  /** Every console line, for attaching to a failed test. */
  consoleLines: string[]
  close(): Promise<void>
  /**
   * Closes Obsidian's window, or with `killed` ends its processes outright,
   * and opens the same vault again: `page` is the new window from then on.
   */
  reopen(how?: { killed?: boolean }): Promise<void>
}

// Fixed so the trust flag below can be keyed by it.
const VAULT_ID = "e2e0000000000001"
const VAULT_TEMPLATE = path.join(REPO_ROOT, "tests", "e2e", "fixtures", "vault")
const PLUGIN_FILES = ["main.js", "manifest.json", "styles.css"]
const CONNECT_TIMEOUT_MS = 30_000
const READY_TIMEOUT_MS = 30_000
const PLUGIN_LOAD_TIMEOUT_MS = 5_000
const QUIT_TIMEOUT_MS = 10_000

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })
}

function seedVaultFiles(vaultDir: string, files: Record<string, string | null>): void {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(vaultDir, relative)
    if (content === null) {
      fs.mkdirSync(target, { recursive: true })
      continue
    }
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
  }
}

interface Directories {
  configDir: string
  vaultDir: string
}

function prepareDirectories(workDir: string, appAsar: string): Directories {
  const configDir = path.join(workDir, "config")
  const vaultDir = path.join(workDir, "vault")
  fs.rmSync(workDir, { recursive: true, force: true })
  fs.mkdirSync(configDir, { recursive: true })
  fs.cpSync(VAULT_TEMPLATE, vaultDir, { recursive: true })

  const pluginDir = path.join(vaultDir, ".obsidian", "plugins", PLUGIN_ID)
  fs.mkdirSync(pluginDir, { recursive: true })
  for (const file of PLUGIN_FILES) {
    const source = path.join(pluginArtifactsDir(), file)
    if (!fs.existsSync(source)) {
      throw new Error(`${source} is missing; run \`npm run build\` first.`)
    }
    fs.copyFileSync(source, path.join(pluginDir, file))
  }
  fs.writeFileSync(
    path.join(vaultDir, ".obsidian", "community-plugins.json"),
    JSON.stringify([PLUGIN_ID]),
  )
  // Menus drawn in the page, so tests can see and click them. On macOS
  // Obsidian 1.14 defaults to the system's native menus, which are not in
  // the DOM: every menu (".menu") would be missing there.
  const appJson = path.join(vaultDir, ".obsidian", "app.json")
  const appConfig: Record<string, unknown> = fs.existsSync(appJson)
    ? (JSON.parse(fs.readFileSync(appJson, "utf8")) as Record<string, unknown>)
    : {}
  if (!("nativeMenus" in appConfig)) {
    fs.writeFileSync(appJson, JSON.stringify({ ...appConfig, nativeMenus: false }))
  }

  // Opening a registered vault with open: true skips the vault picker, and
  // updateDisabled keeps Obsidian from swapping in a newer app.asar mid-run.
  fs.writeFileSync(
    path.join(configDir, "obsidian.json"),
    JSON.stringify({
      updateDisabled: true,
      vaults: { [VAULT_ID]: { path: vaultDir, ts: Date.now(), open: true } },
    }),
  )
  // Obsidian loads the newest obsidian-*.asar in its config dir over the app
  // its installer bundled. A hard link saves copying 28 MB for every test.
  if (appAsar) {
    const target = path.join(configDir, path.basename(appAsar))
    try {
      fs.linkSync(appAsar, target)
    } catch {
      fs.copyFileSync(appAsar, target)
    }
  }
  return { configDir, vaultDir }
}

// Kill the whole process group: Obsidian forks GPU and renderer helpers, and a
// survivor keeps the debugging port, so a later run would attach to it.
function killGroup(child: ChildProcess): void {
  if (child.pid === undefined) return
  try {
    if (process.platform === "win32") {
      // No process groups on Windows; taskkill /T takes the helpers with it.
      execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" })
    } else {
      process.kill(-child.pid, "SIGKILL")
    }
  } catch {
    // Already gone.
  }
}

// macOS reports /private/tmp for /tmp, and Windows paths differ in case.
function samePath(left: string, right: string): boolean {
  const real = (p: string) => {
    try {
      return fs.realpathSync(p)
    } catch {
      return path.resolve(p)
    }
  }
  const [a, b] = [real(left), real(right)]
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b
}

/**
 * The variables that give Obsidian its home folder. Never the user's own: on
 * macOS, and on Linux without XDG_RUNTIME_DIR, Obsidian recreates
 * ~/.obsidian-cli.sock as it starts, which cuts the Obsidian the user has open
 * off from its CLI. The real home comes from the OS account, as $HOME may point
 * elsewhere. Asked again as Obsidian starts, in case the folder was swapped.
 */
function homeEnv(home: string | undefined): { HOME: string; USERPROFILE: string } {
  if (!home) throw new Error("Refusing to start Obsidian without a home folder of its own.")
  const resolved = fs.realpathSync.native(home)
  const own = fs.statSync(resolved, { bigint: true })
  const real = fs.statSync(os.userInfo().homedir, { bigint: true })
  if (own.dev === real.dev && own.ino === real.ino) {
    throw new Error(`Refusing to start Obsidian with the real home folder (${home}).`)
  }
  return { HOME: resolved, USERPROFILE: resolved }
}

async function connect(port: number): Promise<Browser> {
  const deadline = Date.now() + CONNECT_TIMEOUT_MS
  for (;;) {
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
    } catch (error) {
      if (Date.now() > deadline) throw error
      await sleep(250)
    }
  }
}

async function findVaultWindow(browser: Browser, vaultDir: string): Promise<Page> {
  const deadline = Date.now() + READY_TIMEOUT_MS
  while (Date.now() < deadline) {
    for (const page of browser.contexts().flatMap((context) => context.pages())) {
      const basePath = await page
        .evaluate(() => window.app?.vault?.adapter?.basePath ?? null)
        .catch(() => null)
      // Guard against attaching to some other Obsidian instance.
      if (basePath !== null && samePath(basePath, vaultDir)) return page
    }
    await sleep(250)
  }
  throw new Error(`No Obsidian window opened the vault at ${vaultDir}`)
}

/**
 * Starts Obsidian on a fresh config dir and vault with the built plugin
 * installed and trusted, in the requested language.
 *
 * Playwright's _electron.launch() cannot be used: Obsidian's Electron build
 * disables Node's --inspect, so the suite connects over the Chrome DevTools
 * protocol instead.
 */
/**
 * Fonts installed for the user only (Linux: ~/.local/share/fonts, ~/.fonts)
 * are found through the home folder, so a home of Obsidian's own loses them
 * and Japanese text turns into boxes. Link them in.
 */
function linkUserFonts(home: string): void {
  if (process.platform !== "linux") return
  for (const relative of [path.join(".local", "share", "fonts"), ".fonts"]) {
    const source = path.join(os.homedir(), relative)
    const target = path.join(home, relative)
    if (!fs.existsSync(source) || fs.existsSync(target)) continue
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.symlinkSync(source, target, "dir")
  }
}

/**
 * On macOS, Chromium keeps its storage key ("obsidian Key") in the login
 * keychain, which it finds through the home folder. Under a home of
 * Obsidian's own there is none, and macOS holds the launch up with a
 * "keychain not found" dialog for the user to answer. The mock keychain keeps
 * that key in memory instead -- and keeps the user's real keychain out of
 * every test, home of its own or not.
 */
function platformArgs(): string[] {
  return process.platform === "darwin" ? ["--use-mock-keychain"] : []
}

/**
 * Linux only: a UTF-8 character locale for Obsidian. Each test's directories
 * are named after its title, so a title with "⋯" or "🎯" puts non-ASCII
 * characters in the config dir's path. Under the C/POSIX locale (a bare
 * container or CI shell with LANG unset) Chromium cannot turn that path into
 * a native one, IndexedDB fails to open, and Obsidian logs errors that fail
 * the test. macOS and Windows paths do not depend on the locale.
 */
function localeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (process.platform !== "linux") return {}
  const ctype = env.LC_ALL || env.LC_CTYPE || env.LANG || ""
  if (/utf-?8/i.test(ctype)) return {}
  return { LC_ALL: undefined, LC_CTYPE: "C.UTF-8" }
}

/**
 * Now and then the window this attached to closes while it loads (Playwright:
 * "Target page, context or browser has been closed"), before any test code
 * runs. Obsidian seems to replace its first window at startup. That is not
 * the test failing, so start over once, from fresh directories. Any other
 * error, or the same one twice, still fails the test.
 */
async function launch(options: LaunchOptions, opened?: Directories): Promise<ObsidianSession> {
  try {
    return await launchOnce(options, opened)
  } catch (error) {
    if (!windowWasClosed(error)) throw error
    return launchOnce(options, opened)
  }
}

export function launchObsidian(options: LaunchOptions): Promise<ObsidianSession> {
  return launch(options)
}

function windowWasClosed(error: unknown): boolean {
  return error instanceof Error && /has been closed/.test(error.message)
}

async function launchOnce(options: LaunchOptions, opened?: Directories): Promise<ObsidianSession> {
  const home = homeEnv(options.home)
  const directories = opened ?? prepareDirectories(options.workDir, options.appAsar)
  const { configDir, vaultDir } = directories
  if (!opened) seedVaultFiles(vaultDir, options.seedVault ?? {})
  linkUserFonts(home.HOME)
  const port = await freePort()
  const ownPath = options.processPath ?? process.env.PATH ?? ""
  // The tests with the real Claude Code need the programs of this machine.
  const usesRealAgent = process.env.TASKCHUTE_E2E_REAL_CLAUDE === "1"

  // Probe only, not to be merged: what Obsidian says as its window crashes.
  const stderr = process.env.TASKCHUTE_E2E_STDERR === "1" ? fs.openSync(path.join(path.dirname(options.workDir), "obsidian-stderr.txt"), "a") : "ignore"
  const child = spawn(
    options.obsidianExecutable,
    ["--no-sandbox", `--user-data-dir=${configDir}`, `--remote-debugging-port=${port}`, ...platformArgs()],
    {
      detached: true,
      stdio: ["ignore", "ignore", stderr],
      env: {
        ...process.env,
        ...(stderr === "ignore" ? {} : { ELECTRON_ENABLE_STACK_DUMPING: "true", ELECTRON_ENABLE_LOGGING: "1" }),
        ...localeEnv(process.env),
        LD_LIBRARY_PATH: options.ldLibraryPath,
        ...homeEnv(options.home),
        PATH: usesRealAgent ? ownPath : pathWithoutAgents(ownPath, path.join(options.workDir, "path")),
      },
    },
  )
  const onExit = () => killGroup(child)
  process.once("exit", onExit)

  let browser: Browser | undefined
  let page: Page | undefined
  const close = async () => {
    // The broker runs outside Obsidian's process group; ask it to exit first.
    if (page) await shutDownAiRuntime(page)
    await browser?.close().catch(() => undefined)
    killGroup(child)
    process.removeListener("exit", onExit)
  }

  try {
    browser = await connect(port)
    page = await findVaultWindow(browser, vaultDir)

    // Neither setting can be passed on the command line. Obsidian reads the
    // UI language from localStorage (getLanguage() returns it), and trusting
    // the vault is the enable-plugin-<vaultId> flag the "Trust author" button
    // sets. Both are read at load, hence the reload.
    await page.evaluate(
      ([vaultId, language]) => {
        localStorage.setItem(`enable-plugin-${vaultId}`, "true")
        localStorage.setItem("language", language)
      },
      [VAULT_ID, options.language] as const,
    )

    const errors: string[] = []
    const consoleLines: string[] = []
    const closedWindows = watchClosedWindows(page.context())
    const report = (seen: Omit<ReportedError, "platform" | "at" | "closedWindows">) => {
      const error = { ...seen, platform: process.platform, at: performance.now(), closedWindows }
      if (options.onIllegalAccess && isObsidiansIllegalAccess(error)) options.onIllegalAccess()
      else errors.push(`[${seen.source}] ${seen.message}`)
    }
    page.on("console", (message) => {
      consoleLines.push(`[${message.type()}] ${message.text()}`)
      if (message.type() !== "error") return
      report({ source: "error", message: message.text(), name: "", stack: "", location: { url: "", line: 0, column: 0 } })
    })
    // The page's "pageerror", which comes from the same event, does not tell where the error was thrown.
    page.context().on("weberror", (webError) => {
      if (webError.page() !== page) return
      const { message, name, stack } = webError.error()
      consoleLines.push(`[pageerror] ${stack ?? message}`)
      report({ source: "pageerror", message, name, stack: stack ?? "", location: webError.location() })
    })

    // A rejected promise can arrive without an origin whoever rejected it, and so pass for Obsidian's own
    // "illegal access", which is always thrown (15 of 15). Logged as an error too, it fails the test.
    await page.addInitScript(() => {
      window.addEventListener("unhandledrejection", ({ reason }) => {
        if (String(reason).includes("illegal access")) console.error("illegal access (rejected)")
      })
    })

    await page.reload()
    await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, {
      timeout: READY_TIMEOUT_MS,
    })
    // Community plugins load around layout-ready. One that throws while
    // loading never appears, so fail with the console output that says why
    // instead of a bare timeout.
    await page
      .waitForFunction((id) => !!window.app.plugins.plugins[id], PLUGIN_ID, {
        timeout: PLUGIN_LOAD_TIMEOUT_MS,
      })
      .catch((error: unknown) => {
        // A closed window is not a plugin failure; keep it so launchObsidian retries.
        if (windowWasClosed(error)) throw error
        throw new Error(
          `${PLUGIN_ID} did not load. Console errors:\n${errors.join("\n") || "(none)"}`,
        )
      })

    return {
      page,
      vaultDir,
      errors,
      consoleLines,
      close,
      async reopen(this: ObsidianSession, { killed = false } = {}) {
        if (!killed) {
          const quit = new Promise((resolve) => child.once("exit", resolve))
          // Obsidian holds the window open while it saves, and its shell
          // answers that question at once. With nobody listening, Playwright
          // answers it too, too late, which fails the test.
          this.page.on("dialog", () => undefined)
          const closed = this.page.waitForEvent("close", { timeout: QUIT_TIMEOUT_MS })
          await Promise.all([
            closed,
            this.page.evaluate(() => window.close()).catch((error: unknown) => {
              if (!windowWasClosed(error)) throw error
            }),
          ])
          await Promise.race([quit, sleep(QUIT_TIMEOUT_MS)])
        }
        await browser?.close().catch(() => undefined)
        killGroup(child)
        process.removeListener("exit", onExit)
        const next = await launch(options, directories)
        next.errors.unshift(...errors)
        next.consoleLines.unshift(...consoleLines)
        Object.assign(this, next)
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}
