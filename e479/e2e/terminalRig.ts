import { type ChildProcess, execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { type Browser, type Locator, type Page, chromium } from "@playwright/test"
import { expect, test } from "../fixtures"
import { pathWithoutAgents } from "../obsidian/pathWithoutAgents"
import { PLUGIN_ID, activateProLicense } from "./aiTask"

// PR 479, CI only. A real Obsidian that can be quit or killed and opened again
// on the same vault and settings, with another version of the plugin if need be.
// What happened is written down (FACT); what must hold is a RULE, kept apart.

const VAULT_ID = "e2e0000000000001"
const REPO = path.resolve(__dirname, "../../..")
const PLUGIN_FILES = ["main.js", "manifest.json", "styles.css"]

export const isWindows = process.platform === "win32"
export const isMac = process.platform === "darwin"
export const OS = isWindows ? "windows" : isMac ? "mac" : "linux"
export const OUT = process.env.TF_OUT ?? path.join(os.tmpdir(), "terminal-facts")
fs.mkdirSync(path.join(OUT, "shots"), { recursive: true })

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Neither the name of the user nor where things are belongs in a report. */
function clean(text: string): string {
  let cleaned = text
  for (const [from, to] of [
    [REPO, "<repo>"],
    [OUT, "<out>"],
    [os.homedir(), "<home>"],
    [os.userInfo().username, "<user>"],
  ]) {
    cleaned = cleaned.split(from).join(to).split(JSON.stringify(from).slice(1, -1)).join(to)
  }
  return cleaned
}

function put(line: string): void {
  console.log(line)
  fs.appendFileSync(path.join(OUT, "facts.txt"), `${line}\n`)
}

export function fact(name: string, value: unknown): void {
  put(clean(`FACT ${OS} ${name} ${JSON.stringify(value)}`))
}

/** What must hold. The test goes on after a break, and fails at its end. */
export function rule(number: number, name: string, isKept: boolean, seen?: unknown): void {
  put(clean(`RULE ${OS} ${isKept ? "kept" : "BROKEN"} ${number} ${name}${seen === undefined ? "" : ` ${JSON.stringify(seen)}`}`))
  expect.soft(isKept, `rule ${number}: ${name}`).toBe(true)
}

/** Runs a step whose failure is a fact, too. */
export async function attempt<T>(name: string, step: () => Promise<T>): Promise<T | undefined> {
  try {
    return await step()
  } catch (error) {
    fact(`${name}: could not be done`, String(error).replace(/\s+/g, " ").slice(0, 400))
    return undefined
  }
}

// --- processes ---

/** A zombie counts as gone. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  if (isWindows) return true
  try {
    return !execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim().startsWith("Z")
  } catch {
    return false
  }
}

/** How long it took to end, or null when it had not by then. */
export async function endsWithin(pid: number, limitMs: number, everyMs = 25): Promise<number | null> {
  const from = Date.now()
  while (isAlive(pid)) {
    if (Date.now() - from > limitMs) return null
    await sleep(everyMs)
  }
  return Date.now() - from
}

/** The pids of the programs with exactly this command line. */
export function programs(args: string): number[] {
  if (isWindows) return []
  return execFileSync("ps", ["-axo", "pid=,args="], { encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(.*)$/))
    .filter((found) => found?.[2] === args)
    .map((found) => Number(found![1]))
}

export function killNow(pid: number): void {
  try {
    process.kill(pid, "SIGKILL")
  } catch {
    // Already gone.
  }
}

// --- Obsidian ---

export interface Place {
  configDir: string
  vaultDir: string
  home: string
  pathLinks: string
  shell?: string
}

export interface Rig {
  page: Page
  place: Place
  errors: string[]
  /** As the menu does; how long until its process was gone. */
  quit(): Promise<number>
  /** As a crash does. */
  kill(): Promise<void>
}

export function installPlugin(place: Place, from: string): void {
  const dir = path.join(place.vaultDir, ".obsidian", "plugins", PLUGIN_ID)
  fs.mkdirSync(dir, { recursive: true })
  for (const file of PLUGIN_FILES) fs.copyFileSync(path.join(from, file), path.join(dir, file))
}

/** The version under test, built by the suite's global setup. */
export const NEW_PLUGIN = REPO
/** The release people have now; the workflow puts it there. */
export const OLD_PLUGIN = process.env.TF_OLD_PLUGIN_DIR ?? ""

/** Prompts that are quick and easy to wait for. */
export function writePlainPrompts(home: string): void {
  for (const file of [".zshrc", ".zprofile", ".bashrc", ".bash_profile"]) fs.writeFileSync(path.join(home, file), "PS1='~ $ '\n")
  fs.writeFileSync(path.join(home, ".zshenv"), "skip_global_compinit=1\n")
  const fish = path.join(home, ".config", "fish")
  fs.mkdirSync(fish, { recursive: true })
  fs.writeFileSync(path.join(fish, "config.fish"), "set -g fish_greeting\nfunction fish_prompt; echo -n '~ $ '; end\n")
}

export function makePlace(plugin: string, shell?: string, name = "place"): Place {
  const root = test.info().outputPath(name)
  const place: Place = {
    configDir: path.join(root, "config"),
    vaultDir: path.join(root, "vault"),
    home: path.join(root, "home"),
    pathLinks: path.join(root, "path"),
    shell,
  }
  for (const dir of [place.configDir, place.home, path.join(place.vaultDir, ".obsidian")]) fs.mkdirSync(dir, { recursive: true })
  if (fs.realpathSync.native(place.home) === fs.realpathSync.native(os.userInfo().homedir)) throw new Error("real home: stop")
  fs.cpSync(path.join(REPO, "tests", "e2e", "fixtures", "vault"), place.vaultDir, { recursive: true })
  installPlugin(place, plugin)
  fs.writeFileSync(path.join(place.vaultDir, ".obsidian", "community-plugins.json"), JSON.stringify([PLUGIN_ID]))
  fs.writeFileSync(path.join(place.vaultDir, ".obsidian", "app.json"), JSON.stringify({ nativeMenus: false }))
  fs.writeFileSync(
    path.join(place.configDir, "obsidian.json"),
    JSON.stringify({ updateDisabled: true, vaults: { [VAULT_ID]: { path: place.vaultDir, ts: Date.now(), open: true } } }),
  )
  const appAsar = process.env.TASKCHUTE_E2E_APP_ASAR ?? ""
  if (appAsar) fs.copyFileSync(appAsar, path.join(place.configDir, path.basename(appAsar)))
  if (!isWindows) writePlainPrompts(place.home)
  return place
}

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

function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return
  try {
    if (isWindows) execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" })
    else process.kill(-child.pid, "SIGKILL")
  } catch {
    // Already gone.
  }
}

export async function pluginLoaded(page: Page): Promise<void> {
  await page.waitForFunction((id) => window.app?.workspace?.layoutReady === true && !!window.app.plugins?.plugins?.[id], PLUGIN_ID, { timeout: 30_000 })
}

interface Electron {
  remote: { app: { quit(): void }; getCurrentWindow(): { setContentSize(width: number, height: number): void } }
}

/** Opens Obsidian on the place, as it was left. */
async function openOnce(place: Place): Promise<Rig> {
  const port = await freePort()
  const home = fs.realpathSync.native(place.home)
  const child = spawn(
    process.env.TASKCHUTE_E2E_OBSIDIAN ?? "",
    ["--no-sandbox", "--use-mock-keychain", `--user-data-dir=${place.configDir}`, `--remote-debugging-port=${port}`],
    {
      // On Windows only taskkill ends it, with or without a group of its own.
      detached: true,
      stdio: "ignore",
      env: {
        ...process.env,
        ...(process.platform === "linux" ? { LC_ALL: undefined, LC_CTYPE: "C.UTF-8" } : {}),
        LD_LIBRARY_PATH: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
        HOME: home,
        USERPROFILE: home,
        PATH: pathWithoutAgents(process.env.PATH ?? "", place.pathLinks),
        ...(place.shell === undefined ? {} : { SHELL: place.shell }),
      },
    },
  )
  const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()))
  const atExit = () => killTree(child)
  process.once("exit", atExit)
  let browser: Browser | undefined
  const end = async () => {
    process.removeListener("exit", atExit)
    killTree(child)
    await Promise.race([gone, sleep(5_000)])
    await browser?.close().catch(() => undefined)
  }
  try {
    await expect(async () => {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
    }).toPass({ timeout: 40_000 })
    let page: Page | undefined
    await expect(async () => {
      for (const each of browser!.contexts().flatMap((context) => context.pages())) {
        if (await each.evaluate(() => Boolean(window.app?.vault?.adapter)).catch(() => false)) page = each
      }
      expect(page).toBeDefined()
    }).toPass({ timeout: 40_000 })
    // Nothing waits for ever: a step that cannot be done is written down, and the test goes on.
    page!.setDefaultTimeout(20_000)
    const errors: string[] = []
    page!.on("console", (message) => {
      if (message.type() === "error") errors.push(clean(message.text()).slice(0, 300))
    })
    page!.on("pageerror", (error) => errors.push(clean(error.message).slice(0, 300)))
    // Whatever would hold up the end of the window is let go.
    page!.on("dialog", (dialog) => {
      dialog.accept().catch(() => undefined)
    })
    return {
      page: page!,
      place,
      errors,
      kill: end,
      quit: async () => {
        const from = Date.now()
        await page!
          .evaluate(() => {
            const { remote } = (window as unknown as { require(name: string): Electron }).require("electron")
            window.setTimeout(() => remote.app.quit(), 0)
          })
          .catch(() => undefined)
        const isGoneWithin = (ms: number) => Promise.race([gone.then(() => true), sleep(ms).then(() => false)])
        let isGone = await isGoneWithin(8_000)
        if (!isGone) {
          // The system asks an app to end with this signal, too, and the app then quits in its own way.
          fact("Obsidian was still there 8 s after it was told to quit; its window was closed", page!.isClosed())
          if (!isWindows) child.kill("SIGTERM")
          isGone = await isGoneWithin(8_000)
          fact("it ended once asked by the system", isGone)
        }
        const took = Date.now() - from
        await end()
        return took
      },
    }
  } catch (error) {
    await end()
    throw error
  }
}

/** The first window of a new place: trusted, in English, with what it stored on the disk. */
export async function openFirst(place: Place, language = "en"): Promise<Rig> {
  for (let tries = 1; ; tries += 1) {
    let rig: Rig | undefined
    try {
      rig = await openOnce(place)
      await rig.page.evaluate(
        ([vault, lang]) => {
          localStorage.setItem(`enable-plugin-${vault}`, "true")
          localStorage.setItem("language", lang)
        },
        [VAULT_ID, language] as const,
      )
      await rig.page.reload()
      await pluginLoaded(rig.page)
      await enlarge(rig.page)
      return rig
    } catch (error) {
      await rig?.kill()
      // Obsidian now and then replaces its first window as it starts (see launch.ts).
      if (tries >= 3) throw error
    }
  }
}

/** Opens it again. The window is not reloaded: that would be a second thing to live through. */
export async function openAgain(place: Place): Promise<Rig> {
  const rig = await openOnce(place)
  try {
    const isLoaded = await pluginLoaded(rig.page).then(
      () => true,
      () => false,
    )
    if (!isLoaded) {
      fact("the plugin was off after opening again; trusted and reloaded", true)
      await rig.page.evaluate((vault) => localStorage.setItem(`enable-plugin-${vault}`, "true"), VAULT_ID)
      await rig.page.reload()
      await pluginLoaded(rig.page)
    }
    await enlarge(rig.page)
    return rig
  } catch (error) {
    await rig.kill()
    throw error
  }
}

async function enlarge(page: Page): Promise<void> {
  await page
    .evaluate(() => {
      const { remote } = (window as unknown as { require(name: string): Electron }).require("electron")
      remote.getCurrentWindow().setContentSize(1400, 860)
    })
    .catch(() => undefined)
}

export async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: path.join(OUT, "shots", `${OS}-${name}.png`) }).catch(() => undefined)
}

// --- the plugin ---

export interface Run {
  id: string
  host: string
  status: string
  mode?: string
  taskName: string
  terminalLabel?: string
}

interface Manager {
  getRuns(): Run[]
  startShellSession(options: { name?: string }): { id: string }
  settleShellSessionSupport?(): Promise<void>
  onTerminalData(run: string, listener: (chunk: string) => void): () => void
  sendTerminalInput(run: string, data: string): void
  stopRun(run: string): void
  probeShell?(run: string): Promise<{ program: { name?: string } | null; background?: { name?: string } } | null>
}

interface Notes {
  /** What each terminal was sent, in order. */
  sent: { run: string; at: number; data: string }[]
  /** What each terminal wrote, a replay included. */
  wrote: Record<string, string>
  /** The names of the tabs each time they changed, and what was pressed. */
  seen: { at: number; tabs?: string[]; pressed?: string }[]
  stop: (() => void)[]
  watching?: (() => void)[]
}

declare global {
  interface Window {
    __tf?: Notes
  }
}

/** Turns the AI tasks on, as the settings and a license do, and starts to take notes. */
export async function turnOn(page: Page, cli: string, runMode?: "terminal"): Promise<void> {
  await page.evaluate(
    ([id, claude, mode]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.aiTaskEnabled = true
      plugin.settings.aiTaskClaudePath = claude
      if (mode) plugin.settings.aiTaskRunMode = mode
    },
    [PLUGIN_ID, cli, runMode] as const,
  )
  await activateProLicense(page)
  await page.waitForFunction((id) => !!(window.app.plugins.plugins[id] as { aiTaskManager?: unknown }).aiTaskManager, PLUGIN_ID, { timeout: 30_000 })
  await takeNotes(page)
}

export async function takeNotes(page: Page): Promise<void> {
  await page.evaluate((id) => {
    const { aiTaskManager: manager } = window.app.plugins.plugins[id] as { aiTaskManager: Manager & { __tfNoted?: boolean } }
    window.__tf ??= { sent: [], wrote: {}, seen: [], stop: [] }
    if (manager.__tfNoted) return
    manager.__tfNoted = true
    const send = manager.sendTerminalInput.bind(manager)
    manager.sendTerminalInput = (run, data) => {
      window.__tf!.sent.push({ run, at: performance.now(), data })
      send(run, data)
    }
  }, PLUGIN_ID)
}

export const runs = (page: Page): Promise<Run[]> =>
  page.evaluate((id) => {
    const { aiTaskManager: manager } = window.app.plugins.plugins[id] as { aiTaskManager?: Manager }
    return (manager?.getRuns() ?? []).map(({ id: run, host, status, mode, taskName, terminalLabel }) => ({ id: run, host, status, mode, taskName, terminalLabel }))
  }, PLUGIN_ID)

export const shells = async (page: Page): Promise<Run[]> => (await runs(page)).filter(({ host }) => host === "shell")

/** Notes everything a terminal writes from now on, what it wrote before included. */
export async function listen(page: Page, run: string): Promise<void> {
  await page.evaluate(
    ([id, of]) => {
      const { aiTaskManager: manager } = window.app.plugins.plugins[id] as { aiTaskManager: Manager }
      const notes = window.__tf!
      if (notes.wrote[of] !== undefined) return
      notes.wrote[of] = ""
      notes.stop.push(
        manager.onTerminalData(of, (chunk) => {
          notes.wrote[of] += chunk
        }),
      )
    },
    [PLUGIN_ID, run] as const,
  )
}

export const wrote = (page: Page, run: string): Promise<string> => page.evaluate((of) => window.__tf?.wrote[of] ?? "", run)
export const sentTo = (page: Page, run: string): Promise<string[]> =>
  page.evaluate((of) => (window.__tf?.sent ?? []).filter((each) => each.run === of).map(({ data }) => data), run)

/** Straight to the shell, past xterm. */
export async function send(page: Page, run: string, data: string): Promise<void> {
  await page.evaluate(
    ([id, of, text]) => {
      const { aiTaskManager: manager } = window.app.plugins.plugins[id] as { aiTaskManager: Manager }
      manager.sendTerminalInput(of, text)
    },
    [PLUGIN_ID, run, data] as const,
  )
}

/** What the product can tell runs in the terminal: "idle", "cannot tell", or what it is. */
export const probe = (page: Page, run: string): Promise<string> =>
  page.evaluate(
    async ([id, of]) => {
      const { aiTaskManager: manager } = window.app.plugins.plugins[id] as { aiTaskManager: Manager }
      const sample = await manager.probeShell?.(of)
      if (!sample) return "cannot tell"
      if (sample.program) return `program ${sample.program.name ?? "(no name)"}`
      return sample.background ? `background ${sample.background.name ?? "(no name)"}` : "idle"
    },
    [PLUGIN_ID, run] as const,
  )

export const count = (text: string, part: string): number => text.split(part).length - 1

/** Prints `<mark>_<a+b>`: what comes back is told from what was typed. */
export const sum = (mark: string, a: number, b: number): string =>
  isWindows ? `echo "${mark}_$(${a}+${b})"` : isFish ? `echo ${mark}_(math ${a}+${b})` : `echo ${mark}_$((${a}+${b}))`

let isFish = false
/** The shell of the test; fish counts in its own way. */
export function speak(shell: string | undefined): void {
  isFish = shell?.endsWith("fish") === true
}

const pidCommand = () => (isWindows ? 'echo "PID_$($PID)_"' : isFish ? 'echo "PID_"$fish_pid"_"' : "echo PID_$$_")

/** The pid of the shell, asked of the shell itself. */
export async function pidOf(page: Page, run: string, command = pidCommand()): Promise<number> {
  await listen(page, run)
  let pid = 0
  await expect(async () => {
    await send(page, run, `${command}\r`)
    await sleep(700)
    pid = Number((await wrote(page, run)).match(/PID_(\d+)_/)?.[1] ?? 0)
    expect(pid).toBeGreaterThan(0)
  }).toPass({ timeout: 40_000 })
  return pid
}

// --- programs to run in a terminal ---

/** A program that writes the time down ten times a second, so that a stop, or a pause, can be seen from outside. */
export function writeWorker(place: Place, name: string, isStubborn = false): { command: string; ticks: () => number[] } {
  const log = path.join(place.home, `${name}.ticks`)
  const script = path.join(place.home, `${name}.js`)
  fs.writeFileSync(
    script,
    [
      isStubborn ? 'for (const signal of ["SIGHUP", "SIGTERM", "SIGINT"]) process.on(signal, () => {})' : "",
      `require("node:fs").writeFileSync(${JSON.stringify(`${log}.pids`)}, process.pid + " " + process.ppid)`,
      `console.log("WORK_" + process.pid + "_")`,
      `setInterval(() => require("node:fs").appendFileSync(${JSON.stringify(log)}, Date.now() + "\\n"), 100)`,
    ].join("\n"),
  )
  const line = `'${process.execPath}' '${script}'`
  return {
    command: isWindows ? `& ${line}` : line,
    ticks: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map(Number) : []),
  }
}

export async function startWorker(page: Page, run: string, command: string): Promise<number> {
  await listen(page, run)
  const before = count(await wrote(page, run), "WORK_")
  await send(page, run, `${command}\r`)
  let pid = 0
  await expect
    .poll(
      async () => {
        const found = [...(await wrote(page, run)).matchAll(/WORK_(\d+)_/g)]
        pid = found.length > before ? Number(found.at(-1)![1]) : 0
        return pid
      },
      { timeout: 20_000 },
    )
    .toBeGreaterThan(0)
  return pid
}

// --- the pane of chats and terminals ---

/** Everything in the screen of a terminal and above it, in the n-th pane. */
export const buffer = (page: Page, run: string, pane = 0): Promise<string> =>
  page.evaluate(
    ([of, nth]) => {
      interface View {
        terminals?: Map<string, { adapter: { snapshotText(): string } }>
      }
      const leaf = window.app.workspace.getLeavesOfType("taskchute-ai-chat")[nth] as unknown as { view: View } | undefined
      return leaf?.view.terminals?.get(of)?.adapter.snapshotText().replace(/\u00a0/g, " ") ?? ""
    },
    [run, pane] as const,
  )

/** The connection to the broker breaks; the broker and its shells go on. */
export const cutBroker = (page: Page): Promise<boolean> =>
  page.evaluate((id) => {
    interface Deps {
      deps: { terminal?: { dispatcher?: { broker?: { socket: { destroy(): void } | null } } } }
    }
    const { aiTaskManager: manager } = window.app.plugins.plugins[id] as unknown as { aiTaskManager: Deps }
    const socket = manager.deps.terminal?.dispatcher?.broker?.socket
    socket?.destroy()
    return Boolean(socket)
  }, PLUGIN_ID)

/** A shell without the pane, the same way in every version. */
export const startShell = (page: Page, name: string): Promise<string> =>
  page.evaluate(
    async ([id, called]) => {
      const { aiTaskManager: manager } = window.app.plugins.plugins[id] as { aiTaskManager: Manager }
      await manager.settleShellSessionSupport?.()
      return manager.startShellSession({ name: called }).id
    },
    [PLUGIN_ID, name] as const,
  )


export async function openPane(page: Page): Promise<void> {
  await page.evaluate(async () => {
    interface Leaf {
      setViewState(state: { type: string }): Promise<void>
    }
    const workspace = window.app.workspace as unknown as {
      getLeavesOfType(type: string): Leaf[]
      getRightLeaf(split: boolean): Leaf
      revealLeaf(leaf: Leaf): Promise<void>
      rightSplit: { setSize?(size: number): void }
    }
    const leaf = workspace.getLeavesOfType("taskchute-ai-chat")[0] ?? workspace.getRightLeaf(false)
    await leaf.setViewState({ type: "taskchute-ai-chat" })
    await workspace.revealLeaf(leaf)
    workspace.rightSplit.setSize?.(720)
  })
  await page.locator(".ai-chat__new").first().waitFor({ timeout: 20_000 })
  // Its slide takes a moment, and the terminal takes the size it finds.
  await sleep(500)
}

export async function closePane(page: Page): Promise<void> {
  await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-ai-chat"))
  await expect(page.locator(".ai-chat__new")).toHaveCount(0)
}

export const allTabs = (page: Page) => page.locator(".ai-chat__open-tab")
export const tabNames = (page: Page) => page.locator(".ai-chat__open-tab-name").allInnerTexts()
export const tabOf = (page: Page, run: string): Locator => page.locator(`.ai-chat__open-tab[data-tab="${run}"]`)
export const terminalTabs = (page: Page): Promise<string[]> =>
  page.locator(".ai-chat__open-tab").evaluateAll((tabs) => tabs.filter((tab) => tab.querySelector(".ai-chat__open-tab-icon")).map((tab) => (tab as HTMLElement).dataset.tab ?? ""))
export const screen = (page: Page): Promise<string> =>
  page
    .locator(".ai-chat__terminal:not(.is-hidden) .xterm-rows")
    .innerText({ timeout: 5_000 })
    .then((text) => text.replace(/\u00a0/g, " "))

export const showTab = (page: Page, run: string) => tabOf(page, run).locator(".ai-chat__open-tab-button").click()

/** "+" and then what the menu offers. */
export async function addMenu(page: Page): Promise<string[]> {
  await page.locator(".ai-chat__new").click()
  await page.locator(".menu").waitFor()
  return page.locator(".menu .menu-item").allInnerTexts()
}

/** A new terminal, the way a person opens one; its run. */
export async function newTerminal(page: Page): Promise<string> {
  const before = new Set((await shells(page)).map(({ id }) => id))
  const item = page.locator(".menu .menu-item", { hasText: /New terminal|新しいターミナル/ })
  await expect(async () => {
    await addMenu(page)
    if ((await item.count()) === 0) await page.keyboard.press("Escape")
    await item.click({ timeout: 1_000 })
  }).toPass({ timeout: 40_000 })
  let run = ""
  await expect
    .poll(async () => {
      run = (await shells(page)).find(({ id }) => !before.has(id))?.id ?? ""
      return run
    })
    .not.toBe("")
  await tabOf(page, run).waitFor()
  await listen(page, run)
  return run
}

/** Until the shell answers. */
export async function answers(page: Page, run: string): Promise<void> {
  await listen(page, run)
  const mark = `READY${Math.floor(performance.now())}`
  await expect(async () => {
    await send(page, run, `${sum(mark, 40, 2)}\r`)
    await sleep(500)
    expect(await wrote(page, run)).toContain(`${mark}_42`)
  }).toPass({ timeout: 40_000 })
  await sleep(400)
}

// --- closing a terminal ---

export const question = (page: Page) => page.locator(".taskchute-confirm-modal")

/** Writes down every change of the tabs, and every press, with the time in the window. */
export async function watchTabs(page: Page): Promise<void> {
  await page.evaluate(() => {
    const notes = window.__tf!
    for (const stop of notes.watching ?? []) stop()
    notes.watching = []
    notes.seen = []
    const row = document.querySelector(".ai-chat__open-tabs")
    if (!row) return
    const names = () => Array.from(row.querySelectorAll(".ai-chat__open-tab-name"), (each) => each.textContent ?? "")
    let last = ""
    const note = () => {
      const now = JSON.stringify(names())
      if (now === last) return
      last = now
      notes.seen.push({ at: performance.now(), tabs: names() })
    }
    note()
    const observer = new MutationObserver(note)
    observer.observe(row, { childList: true, subtree: true, characterData: true })
    const press = (event: Event) => {
      const button = (event.target as HTMLElement).closest("button, .clickable-icon")
      if (button) notes.seen.push({ at: performance.now(), pressed: button.getAttribute("aria-label") ?? button.textContent ?? "" })
    }
    document.addEventListener("click", press, true)
    notes.watching.push(() => {
      observer.disconnect()
      document.removeEventListener("click", press, true)
    })
  })
}

export interface Closing {
  asked: boolean
  title?: string
  message?: string
  /** From the last press to when the tab was gone; null when it was still there. */
  tabGoneMs: number | null
  /** What the tabs were called in between. */
  names: string[][]
}

/** Whether × brought up the question. It comes once `ps` has answered, for which it waits two seconds at most. */
async function pressClose(page: Page, run: string): Promise<boolean> {
  await tabOf(page, run).hover()
  await tabOf(page, run).locator(".ai-chat__open-tab-close").click()
  const answer = question(page)
    .waitFor({ timeout: 6_000 })
    .then(() => true)
  const gone = tabOf(page, run)
    .waitFor({ state: "detached", timeout: 6_000 })
    .then(() => false)
  return Promise.any([answer, gone]).catch(() => false)
}

const titleOf = (page: Page): Promise<string | undefined> =>
  question(page)
    .innerText()
    .then((text) => text.split("\n").find((line) => line.trim())?.trim())
    .catch(() => undefined)

/**
 * Presses × and, if it asks, "Stop and close". `onAsked` runs while the
 * question is up, `onStopping` right after the last press.
 */
export async function close(
  page: Page,
  run: string,
  { limitMs = 20_000, onAsked, onStopping }: { limitMs?: number; onAsked?: () => Promise<void>; onStopping?: () => Promise<void> } = {},
): Promise<Closing> {
  await watchTabs(page)
  const asked = await pressClose(page, run)
  const closing: Closing = { asked, tabGoneMs: null, names: [] }
  if (asked) {
    closing.title = await titleOf(page)
    await onAsked?.()
    await question(page).getByRole("button", { name: /Stop and close|止めて閉じる/ }).click()
  }
  await onStopping?.()
  await tabOf(page, run)
    .waitFor({ state: "detached", timeout: limitMs })
    .catch(() => undefined)
  const seen = await page.evaluate(() => window.__tf?.seen ?? [])
  const pressedAt = seen.filter(({ pressed }) => pressed !== undefined).at(-1)?.at ?? 0
  const after = seen.filter(({ tabs, at }) => tabs !== undefined && at >= pressedAt)
  const isGone = (await tabOf(page, run).count()) === 0
  closing.tabGoneMs = isGone && after.length > 0 ? Math.round(after.at(-1)!.at - pressedAt) : null
  closing.names = after.map(({ tabs }) => tabs!)
  return closing
}

/** × and then no: whether it asked, and with which words. The terminal stays when it asked. */
export async function askOnly(page: Page, run: string, picture?: string): Promise<{ asked: boolean; title?: string }> {
  const asked = await pressClose(page, run)
  if (!asked) return { asked }
  const title = await titleOf(page)
  if (picture) await shot(page, picture)
  await question(page).getByRole("button", { name: /Cancel|キャンセル/ }).click()
  await expect(question(page)).toHaveCount(0)
  return { asked, title }
}

/** Ends what runs in the plugin, and the pids given, whatever became of them. */
export async function tidy(rig: Rig | undefined, pids: number[]): Promise<void> {
  if (rig && !rig.page.isClosed()) {
    fact("errors in the console", [...new Set(rig.errors)].slice(0, 12))
    const over = rig.page
      .evaluate(async (id) => {
        const { aiTaskManager: manager } = window.app.plugins.plugins[id] as { aiTaskManager?: { disposeAndWait(): Promise<void> } }
        await manager?.disposeAndWait()
      }, PLUGIN_ID)
      .catch(() => undefined)
    await Promise.race([over, sleep(10_000)])
  }
  await rig?.kill()
  for (const pid of pids) if (pid > 0) killNow(pid)
}
