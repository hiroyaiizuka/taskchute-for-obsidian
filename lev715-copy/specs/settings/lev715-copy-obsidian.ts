import { type ChildProcess, spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { type Browser, type Page, type TestInfo, chromium } from "@playwright/test"
import { type Held, KEY, PROBE, type Probe, type Use, VAULT_FILES, heldIn } from "./lev715-copy-probe"
import { processesOf } from "./lev715-copy-processes"

const CONNECT_TIMEOUT_MS = 30_000
const READY_TIMEOUT_MS = 30_000
const GONE_TIMEOUT_MS = 15_000

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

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
}

export interface VaultWindow extends Vault {
  page: Page
  /** Whether the "trust this vault" flag, which lives in the same storage as L, was there as the window opened. */
  trusted: boolean
}

/**
 * One Obsidian on a user-data-dir and vaults of its own, which can be ended in any way and opened again on the same
 * ones. The suite's launchObsidian() starts from fresh folders each time, so it cannot be used here.
 */
export class Place {
  readonly config: string
  readonly vaults: Vault[]
  windows: VaultWindow[] = []
  openedAt = 0
  /** Times the first window was replaced and Obsidian had to be started once more. */
  startedOver = 0
  readonly console: string[] = []
  private readonly home: string
  private child: ChildProcess | undefined
  private browser: Browser | undefined
  private readonly onExit = () => this.kill()

  constructor(root: string, names: string[]) {
    // Never on someone's own machine: processesOf() needs /proc, and the workflow runs on Linux.
    if (process.platform !== "linux" || process.env.GITHUB_ACTIONS !== "true") {
      throw new Error("These scenes run on GitHub Actions only.")
    }
    this.config = path.join(root, "config")
    this.home = path.join(root, "home")
    fs.mkdirSync(this.config, { recursive: true })
    fs.mkdirSync(this.home, { recursive: true })
    if (fs.realpathSync(this.home) === fs.realpathSync(os.userInfo().homedir)) throw new Error("The real home folder.")
    this.vaults = names.map((name, i) => ({ id: `e2e000000000000${i + 1}`, dir: path.join(root, name) }))
    for (const { dir } of this.vaults) {
      for (const [relative, content] of Object.entries(VAULT_FILES)) {
        const target = path.join(dir, relative)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, content)
      }
    }
    fs.writeFileSync(
      path.join(this.config, "obsidian.json"),
      JSON.stringify({
        updateDisabled: true,
        vaults: Object.fromEntries(this.vaults.map(({ id, dir }) => [id, { path: dir, ts: Date.now(), open: true }])),
      }),
    )
    process.once("exit", this.onExit)
  }

  get page(): Page {
    return this.windows[0].page
  }

  get vaultDir(): string {
    return this.vaults[0].dir
  }

  private left(): number[] {
    return processesOf(this.config, this.child?.pid)
  }

  /** Opens Obsidian on what the last one left, once nothing of that one is running. */
  async open(): Promise<void> {
    const left = this.left()
    if (left.length > 0) throw new Error(`${left.length} processes of the last Obsidian are still running.`)
    try {
      await this.openOnce()
    } catch (error) {
      await this.end()
      if (!windowWasReplaced(error)) throw error
      this.startedOver += 1
      await this.openOnce()
    }
  }

  private async openOnce(): Promise<void> {
    const port = await freePort()
    this.openedAt = Date.now()
    this.child = spawn(
      process.env.TASKCHUTE_E2E_OBSIDIAN ?? "",
      ["--use-mock-keychain", "--no-sandbox", `--user-data-dir=${this.config}`, `--remote-debugging-port=${port}`],
      {
        detached: true,
        stdio: "ignore",
        env: {
          ...process.env,
          LD_LIBRARY_PATH: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
          HOME: this.home,
          USERPROFILE: this.home,
        },
      },
    )
    this.browser = await this.connect(port)
    this.windows = []
    for (const vault of this.vaults) this.windows.push(await this.openWindow(this.browser, vault))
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

  private async openWindow(browser: Browser, vault: Vault): Promise<VaultWindow> {
    const page = await this.findWindow(browser, vault.dir)
    page.on("console", (message) => {
      if (message.type() === "error") this.console.push(message.text().slice(0, 300))
    })
    page.on("pageerror", (error) => this.console.push(`[pageerror] ${error.message.slice(0, 300)}`))
    const flag = `enable-plugin-${vault.id}`
    const trusted = await page.evaluate((key) => localStorage.getItem(key) === "true", flag)
    if (!trusted) {
      await page.evaluate((key) => localStorage.setItem(key, "true"), flag)
      await page.reload()
    }
    await loaded(page)
    return { ...vault, page, trusted }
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

  /** SIGKILL to every process of this Obsidian at once. Says when. */
  kill(): number {
    const at = Date.now()
    if (this.child?.pid !== undefined) {
      try {
        process.kill(-this.child.pid, "SIGKILL") // One call for the whole group.
      } catch {
        // Already gone.
      }
    }
    if (process.platform === "linux") {
      for (const pid of this.left()) {
        try {
          process.kill(pid, "SIGKILL")
        } catch {
          // Already gone.
        }
      }
    }
    return at
  }

  /** Waits for every process to be gone. */
  async gone(): Promise<boolean> {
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
    this.windows = []
  }

  /** Closes the windows the usual way. Says how long it took for every process to end by itself, or null if one did not. */
  async close(): Promise<{ askedAt: number; quitMs: number | null }> {
    // Obsidian holds the window open while it saves, and its shell answers that question at once. With nobody
    // listening, Playwright answers it too, too late, which is an error.
    for (const { page } of this.windows) page.on("dialog", () => undefined)
    const askedAt = Date.now()
    await Promise.all(
      this.windows.map(({ page }) =>
        page
          .evaluate(() => window.close())
          .catch((error: unknown) => {
            if (!windowWasReplaced(error)) throw error
          }),
      ),
    )
    const quitMs = (await this.gone()) ? Date.now() - askedAt : null
    await this.end()
    return { askedAt, quitMs }
  }

  dispose(): Promise<void> {
    process.removeListener("exit", this.onExit)
    return this.end()
  }
}

async function loaded(page: Page): Promise<void> {
  await page.waitForFunction(
    (id) =>
      window.app?.workspace?.layoutReady === true &&
      (window.app.plugins.plugins[id] as Probe | undefined)?.first !== undefined,
    PROBE,
    { timeout: READY_TIMEOUT_MS },
  )
}

export async function reload(page: Page): Promise<void> {
  await page.reload()
  await loaded(page)
}

/** Obsidian on fresh folders, ended whatever becomes of the scene. */
export async function withPlace(info: TestInfo, vaults: string[], scene: (place: Place) => Promise<void>): Promise<void> {
  const place = new Place(info.outputPath("run"), vaults)
  try {
    await place.open()
    await scene(place)
  } finally {
    await place.dispose()
  }
}

/** Keeps a copy and starts the save, which it does not wait for. */
export function copyThenSave(page: Page, n: number, bytes: number, use: Use): Promise<number> {
  return page.evaluate(
    async ({ id, n, bytes, use }) => (await (window.app.plugins.plugins[id] as Probe).once(n, bytes, use)).at,
    { id: PROBE, n, bytes, use },
  )
}

/** What loadLocalStorage() gives for the copy. */
export async function heldInDevice(page: Page): Promise<Held> {
  const text = await page.evaluate((key) => JSON.stringify(window.app.loadLocalStorage(key) ?? null), KEY)
  const held = heldIn(text)
  return held === "null" ? "missing" : held
}

export const firstLoadData = (page: Page): Promise<string> =>
  page.evaluate((id) => (window.app.plugins.plugins[id] as Probe).first ?? "?", PROBE)
