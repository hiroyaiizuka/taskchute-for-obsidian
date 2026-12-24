import { type ChildProcess, spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { type Browser, type Page, type TestInfo, chromium } from "@playwright/test"
import { pluginArtifactsDir } from "../../obsidian/paths"
import { processesOf } from "./lev715-fix-processes"
import { COPY, FILE, PLUGIN, kindOf, parsed, readIfThere, sleep } from "./lev715-fix-shared"

const CONNECT_TIMEOUT_MS = 30_000
const READY_TIMEOUT_MS = 30_000
const GONE_TIMEOUT_MS = 15_000
const ID = "taskchute-plus"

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

/** As in the suite's launch.ts: now and then Obsidian replaces its first window as it starts. */
const windowWasReplaced = (error: unknown) =>
  error instanceof Error && /has been closed|context was destroyed/.test(error.message)

interface Vault {
  id: string
  dir: string
  settings: object
}

/** What the two files of a vault hold: which save, and whether they can be read. */
export interface OnDisk {
  file: ReturnType<typeof kindOf>
  copy: ReturnType<typeof kindOf>
  fileIs: string | null
  copyIs: string | null
}

/**
 * One Obsidian on a user-data-dir of its own, with TaskChute in made-up vaults. It can be ended in any way and opened
 * again on the same folders, on one vault at a time. The suite's launchObsidian() starts from fresh folders each time.
 */
export class Place {
  readonly config: string
  readonly vaults: Vault[]
  page!: Page
  /** Times the first window was replaced and Obsidian had to be started once more. */
  startedOver = 0
  readonly console: string[] = []
  private current = 0
  private readonly home: string
  private child: ChildProcess | undefined
  private browser: Browser | undefined
  private readonly onExit = () => this.kill()

  constructor(root: string, settings: object[], private readonly configFolder = ".obsidian") {
    // Never on someone's own machine: processesOf() needs /proc, and the workflow runs on Linux.
    if (process.platform !== "linux" || process.env.GITHUB_ACTIONS !== "true") {
      throw new Error("These scenes run on GitHub Actions only.")
    }
    this.config = path.join(root, "config")
    this.home = path.join(root, "home")
    fs.mkdirSync(this.config, { recursive: true })
    fs.mkdirSync(this.home, { recursive: true })
    if (fs.realpathSync(this.home) === fs.realpathSync(os.userInfo().homedir)) throw new Error("The real home folder.")
    this.vaults = settings.map((own, i) => ({ id: `e2e000000000000${i + 1}`, dir: path.join(root, `vault-${i + 1}`), settings: own }))
    for (const vault of this.vaults) for (const folder of new Set([".obsidian", configFolder])) this.fill(vault, folder)
    const asar = process.env.TASKCHUTE_E2E_APP_ASAR
    if (asar) fs.copyFileSync(asar, path.join(this.config, path.basename(asar)))
    process.once("exit", this.onExit)
  }

  private fill({ dir, settings }: Vault, folder: string): void {
    const plugin = path.join(dir, folder, PLUGIN)
    fs.mkdirSync(plugin, { recursive: true })
    for (const name of ["main.js", "manifest.json", "styles.css"]) fs.copyFileSync(path.join(pluginArtifactsDir(), name), path.join(plugin, name))
    if (folder === this.configFolder) fs.writeFileSync(path.join(plugin, FILE), JSON.stringify(settings))
    fs.writeFileSync(path.join(dir, folder, "app.json"), JSON.stringify({ nativeMenus: false }))
    fs.writeFileSync(path.join(dir, folder, "community-plugins.json"), JSON.stringify([ID]))
    fs.writeFileSync(path.join(dir, "Example.md"), "A made-up note.\n")
  }

  get vaultDir(): string {
    return this.vaults[this.current].dir
  }

  pathOf(name: string, vault = this.current): string {
    return path.join(this.vaults[vault].dir, this.configFolder, PLUGIN, name)
  }

  onDisk(vault = this.current): OnDisk {
    const [file, copy] = [FILE, COPY].map((name) => readIfThere(this.pathOf(name, vault)))
    const prefix = (text: string | null) => parsed<{ projectTitlePrefix?: string }>(text)?.projectTitlePrefix ?? null
    return { file: kindOf(file), copy: kindOf(copy), fileIs: prefix(file), copyIs: prefix(copy) }
  }

  /** The same once both can be read, or after five seconds: the plugin that runs saves now and then. */
  async settled(vault = this.current): Promise<OnDisk> {
    for (let tries = 0; ; tries += 1) {
      const seen = this.onDisk(vault)
      if ((seen.file === "readable" && seen.copy === "readable") || tries === 50) return seen
      await sleep(100)
    }
  }

  private left(): number[] {
    return processesOf(this.config, this.child?.pid)
  }

  private async spawnOn(vault: number): Promise<number> {
    const left = this.left()
    if (left.length > 0) throw new Error(`${left.length} processes of the last Obsidian are still running.`)
    this.current = vault
    fs.writeFileSync(
      path.join(this.config, "obsidian.json"),
      JSON.stringify({
        updateDisabled: true,
        vaults: Object.fromEntries(this.vaults.map(({ id, dir }, i) => [id, { path: dir, ts: Date.now(), ...(i === vault ? { open: true } : {}) }])),
      }),
    )
    const port = await freePort()
    this.child = spawn(
      process.env.TASKCHUTE_E2E_OBSIDIAN ?? "",
      ["--use-mock-keychain", "--no-sandbox", `--user-data-dir=${this.config}`, `--remote-debugging-port=${port}`],
      {
        detached: true,
        stdio: "ignore",
        env: { ...process.env, LD_LIBRARY_PATH: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "", HOME: this.home, USERPROFILE: this.home },
      },
    )
    return port
  }

  /** Starts Obsidian and lets it be: nothing is connected to it. The vault must have been trusted before, for good. */
  async startAlone(vault = this.current): Promise<void> {
    await this.spawnOn(vault)
  }

  /** Opens Obsidian on what the last one left. */
  async open(vault = this.current): Promise<void> {
    try {
      await this.openOnce(vault)
    } catch (error) {
      await this.end()
      if (!windowWasReplaced(error)) throw error
      this.startedOver += 1
      await this.openOnce(vault)
    }
  }

  private async openOnce(vault: number): Promise<void> {
    const port = await this.spawnOn(vault)
    this.browser = await this.connect(port)
    this.page = await this.findWindow(this.browser, this.vaults[vault].dir)
    this.page.on("console", (message) => {
      if (message.type() === "error") this.console.push(message.text().slice(0, 300))
    })
    this.page.on("pageerror", (error) => this.console.push(`[pageerror] ${error.message.slice(0, 300)}`))
    const flag = `enable-plugin-${this.vaults[vault].id}`
    if (!(await this.page.evaluate((key) => localStorage.getItem(key) === "true", flag))) {
      await this.page.evaluate((key) => localStorage.setItem(key, "true"), flag)
      await this.page.reload()
    }
    await this.loaded()
  }

  /** Until TaskChute has started or has said that it does not. viewController is set after the notice of a restore. */
  async loaded(): Promise<void> {
    await this.page.waitForFunction(
      (id) => {
        const plugin = window.app?.plugins?.plugins[id] as { viewController?: object } | undefined
        return window.app?.workspace?.layoutReady === true && plugin !== undefined &&
          (plugin.viewController !== undefined || (document.body.textContent ?? "").includes("TaskChute has not started"))
      },
      ID,
      { timeout: READY_TIMEOUT_MS },
    )
  }

  private async connect(port: number): Promise<Browser> {
    const deadline = Date.now() + CONNECT_TIMEOUT_MS
    for (;;) {
      try {
        return await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
      } catch (error) {
        if (Date.now() > deadline) throw error
        await sleep(100)
      }
    }
  }

  private async findWindow(browser: Browser, dir: string): Promise<Page> {
    const deadline = Date.now() + READY_TIMEOUT_MS
    const real = fs.realpathSync(dir)
    while (Date.now() < deadline) {
      for (const page of browser.contexts().flatMap((context) => context.pages())) {
        const base = await page.evaluate(() => window.app?.vault?.adapter?.basePath ?? null).catch(() => null)
        if (base !== null && fs.realpathSync(base) === real) return page
      }
      await sleep(100)
    }
    throw new Error(`No window opened the vault ${path.basename(dir)}.`)
  }

  /** The settings the plugin runs with (null: it has not started), and what it said. */
  running(): Promise<{ is: string | null; sections: number; restored: boolean; halted: boolean }> {
    return this.page.evaluate((id) => {
      const { settings } = window.app.plugins.plugins[id] as { settings?: { projectTitlePrefix?: string; customSections?: unknown[] } }
      const said = Array.from(document.querySelectorAll(".notice")).map((notice) => notice.textContent ?? "").join()
      return {
        is: settings?.projectTitlePrefix ?? null,
        sections: settings?.customSections?.length ?? 0,
        restored: said.includes("restored from the saved copy"),
        halted: said.includes("TaskChute has not started"),
      }
    }, ID)
  }

  /** SIGKILL to every process of this Obsidian at once. */
  kill(): void {
    if (this.child?.pid !== undefined) {
      try {
        process.kill(-this.child.pid, "SIGKILL")
      } catch {
        // Already gone.
      }
    }
    for (const pid of this.left()) {
      try {
        process.kill(pid, "SIGKILL")
      } catch {
        // Already gone.
      }
    }
  }

  private async gone(): Promise<boolean> {
    const deadline = Date.now() + GONE_TIMEOUT_MS
    while (this.left().length > 0) {
      if (Date.now() > deadline) return false
      await sleep(20)
    }
    return true
  }

  /** Kills what is left and makes sure that nothing is. */
  async end(): Promise<void> {
    this.kill()
    if (!(await this.gone())) throw new Error("Obsidian is still running after SIGKILL.")
    await this.browser?.close().catch(() => undefined)
    this.browser = undefined
    this.child = undefined
  }

  /** Closes the window the usual way, once the storage has had the time to reach the disk. */
  async close(): Promise<void> {
    await sleep(8_000)
    this.page.on("dialog", () => undefined)
    await this.page.evaluate(() => window.close()).catch((error: unknown) => {
      if (!windowWasReplaced(error)) throw error
    })
    await this.gone()
    await this.end()
  }

  dispose(): Promise<void> {
    process.removeListener("exit", this.onExit)
    return this.end()
  }
}

/** Obsidian on fresh folders, ended whatever becomes of the scene. */
export async function withPlace(info: Pick<TestInfo, "outputPath">, settings: object[], configFolder: string, scene: (place: Place) => Promise<void>): Promise<void> {
  const place = new Place(info.outputPath("run"), settings, configFolder)
  try {
    await scene(place)
  } finally {
    await place.dispose()
  }
}
