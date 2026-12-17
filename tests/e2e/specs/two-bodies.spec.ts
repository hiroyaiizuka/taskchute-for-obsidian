// Measurement only (LEV-563): which ways of opening a vault a second time give
// it a second Obsidian body, i.e. a second writer of what is kept per vault.
import { type ChildProcess, spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { type Browser, type Page, chromium } from "@playwright/test"
import { expect, test } from "../fixtures"

const PLUGIN_ID = "taskchute-plus"
const OUT = path.join(process.env.OUT ?? ".", "two-bodies.jsonl")
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const record = (scenario: string, result: Record<string, unknown>) => {
  const line = JSON.stringify({ scenario, ...result })
  fs.appendFileSync(OUT, `${line}\n`)
  console.log(line)
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })

interface WindowInfo {
  url: string
  basePath: string | null
  realPath: string | null
  rendererPid: number | null
  plugin: boolean
  hasOwnApp: boolean
  openerMarker: string | null
}

const inspect = async (page: Page): Promise<WindowInfo> => {
  const info = await page
    .evaluate((id) => {
      const w = window as unknown as {
        app?: { vault?: { adapter?: { basePath?: string } }; plugins?: { plugins: Record<string, unknown> } }
        process?: { pid?: number }
        opener?: { lev563Marker?: string } | null
      }
      return {
        basePath: w.app?.vault?.adapter?.basePath ?? null,
        rendererPid: w.process?.pid ?? null,
        plugin: Boolean(w.app?.plugins?.plugins[id]),
        hasOwnApp: w.app !== undefined,
        openerMarker: w.opener?.lev563Marker ?? null,
      }
    }, PLUGIN_ID)
    .catch(() => ({ basePath: null, rendererPid: null, plugin: false, hasOwnApp: false, openerMarker: null }))
  return { url: page.url(), ...info, realPath: info.basePath ? fs.realpathSync(info.basePath) : null }
}

const windowsOf = async (browser: Browser) =>
  Promise.all(browser.contexts().flatMap((context) => context.pages()).map(inspect))

const bodies = (windows: WindowInfo[], vaultDir: string) =>
  windows.filter((w) => w.realPath === fs.realpathSync(vaultDir)).length

const spawnObsidian = async (configDir: string, home: string, extra: string[] = []) => {
  const port = await freePort()
  const child = spawn(
    process.env.TASKCHUTE_E2E_OBSIDIAN as string,
    ["--use-mock-keychain", "--no-sandbox", `--user-data-dir=${configDir}`, `--remote-debugging-port=${port}`, ...extra],
    {
      detached: true,
      stdio: "ignore",
      env: {
        ...process.env,
        LD_LIBRARY_PATH: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
        HOME: home,
        USERPROFILE: home,
      },
    },
  )
  return { child, port }
}

const stop = (child: ChildProcess) => {
  if (child.pid === undefined || child.exitCode !== null) return
  try {
    process.kill(-child.pid, "SIGKILL")
  } catch {
    // Already gone.
  }
}

const exitWithin = (child: ChildProcess, ms: number) =>
  Promise.race([
    new Promise<string>((resolve) => child.once("exit", (code, signal) => resolve(`exit ${code ?? signal}`))),
    sleep(ms).then(() => "still running"),
  ])

/** Whether another window of `other` sees a lock this page holds. */
const lockIsShared = async (holder: Page, other: Page) => {
  await holder.evaluate(
    () =>
      new Promise<void>((held) => {
        void navigator.locks.request("lev563-probe", () => {
          held()
          return new Promise<void>(() => undefined)
        })
      }),
  )
  return other.evaluate(async () => {
    let got = false
    await navigator.locks.request("lev563-probe", { ifAvailable: true }, (lock) => {
      got = lock !== null
    })
    return !got
  })
}

test.setTimeout(180_000)

test("same config dir, started twice", async ({ obsidian, home }, testInfo) => {
  const { page, vaultDir } = obsidian
  const browser = page.context().browser() as Browser
  const before = await windowsOf(browser)
  const configDir = testInfo.outputPath("run", "config")
  const again = await spawnObsidian(configDir, home as string)
  const plain = await exitWithin(again.child, 15_000)
  const afterPlain = await windowsOf(browser)
  const uri = await spawnObsidian(configDir, home as string, [
    `obsidian://open?path=${encodeURIComponent(path.join(vaultDir, "README.md"))}`,
  ])
  const withUri = await exitWithin(uri.child, 15_000)
  const afterUri = await windowsOf(browser)
  stop(again.child)
  stop(uri.child)
  record("same config dir, started twice", {
    secondProcess: plain,
    secondProcessWithUri: withUri,
    bodies: [bodies(before, vaultDir), bodies(afterPlain, vaultDir), bodies(afterUri, vaultDir)],
    windows: [before.length, afterPlain.length, afterUri.length],
  })
  expect(bodies(before, vaultDir)).toBe(1)
})

test("same body asked for the vault again, and popouts", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const browser = page.context().browser() as Browser
  await page.evaluate(() => {
    ;(window as unknown as { lev563Marker: string }).lev563Marker = "main"
  })
  const openVault = (vault: string) =>
    page.evaluate((target) => {
      const electron = (window as unknown as {
        require(id: "electron"): { ipcRenderer: { sendSync(channel: string, ...args: unknown[]): unknown } }
      }).require("electron")
      return electron.ipcRenderer.sendSync("vault-open", target, false)
    }, vault)
  const answer = await openVault(vaultDir)
  await sleep(8_000)
  const afterOpen = await windowsOf(browser)
  record("the vault switcher opens the open vault", { answer, bodies: bodies(afterOpen, vaultDir), windows: afterOpen })

  const commands = await page.evaluate(() =>
    Object.keys(window.app.commands.commands).filter((id) => /window|popout|vault/.test(id)),
  )
  const ran = await page.evaluate(() => window.app.commands.executeCommandById("workspace:new-window"))
  await sleep(4_000)
  const withPopout = await windowsOf(browser)
  record("the New window command (popout)", { commands, ran, bodies: bodies(withPopout, vaultDir), windows: withPopout })
  expect(bodies(withPopout, vaultDir)).toBeGreaterThan(0)
})

test("one body, the same folder under a second path", async ({ obsidian }, testInfo) => {
  const { page, vaultDir } = obsidian
  const browser = page.context().browser() as Browser
  const link = testInfo.outputPath("linked-vault")
  fs.symlinkSync(vaultDir, link, "dir")
  const answer = await page.evaluate((target) => {
    const electron = (window as unknown as {
      require(id: "electron"): { ipcRenderer: { sendSync(channel: string, ...args: unknown[]): unknown } }
    }).require("electron")
    return electron.ipcRenderer.sendSync("vault-open", target, false)
  }, link)
  await sleep(10_000)
  const windows = await windowsOf(browser)
  const pages = browser.contexts().flatMap((context) => context.pages())
  let other: Page | undefined
  for (const candidate of pages) {
    if ((await inspect(candidate)).basePath === link) other = candidate
  }
  record("a symlink to the vault opened as another vault", {
    answer,
    bodies: bodies(windows, vaultDir),
    windows,
    lockShared: other ? await lockIsShared(page, other) : null,
  })
})

test("another config dir", async ({ obsidian, home }, testInfo) => {
  const { page, vaultDir } = obsidian
  const firstConfig = testInfo.outputPath("run", "config")
  const configDir = testInfo.outputPath("second-config")
  fs.mkdirSync(configDir, { recursive: true })
  for (const name of fs.readdirSync(firstConfig).filter((n) => n.endsWith(".asar"))) {
    fs.copyFileSync(path.join(firstConfig, name), path.join(configDir, name))
  }
  const vaultId = "e2e0000000000002"
  fs.writeFileSync(
    path.join(configDir, "obsidian.json"),
    JSON.stringify({ updateDisabled: true, vaults: { [vaultId]: { path: vaultDir, ts: Date.now(), open: true } } }),
  )
  const second = await spawnObsidian(configDir, home as string)
  try {
    let browser: Browser | undefined
    for (let i = 0; i < 120 && !browser; i += 1) {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${second.port}`).catch(() => undefined)
      if (!browser) await sleep(250)
    }
    if (!browser) throw new Error("the second Obsidian did not answer")
    let other: Page | undefined
    for (let i = 0; i < 120 && !other; i += 1) {
      for (const candidate of browser.contexts().flatMap((context) => context.pages())) {
        if ((await inspect(candidate)).basePath) other = candidate
      }
      if (!other) await sleep(250)
    }
    if (!other) throw new Error("the second Obsidian did not open the vault")
    await other.evaluate((id) => localStorage.setItem(`enable-plugin-${id}`, "true"), vaultId)
    await other.reload()
    await other.waitForFunction((id) => !!window.app?.plugins?.plugins[id], PLUGIN_ID, { timeout: 30_000 })
    const [first, again] = [await inspect(page), await inspect(other)]
    record("another config dir", {
      secondProcess: second.child.exitCode === null ? "still running" : `exit ${second.child.exitCode}`,
      bodies: [first, again].filter((w) => w.realPath === fs.realpathSync(vaultDir) && w.plugin).length,
      windows: [first, again],
      lockShared: await lockIsShared(page, other),
    })
    await browser.close()
  } finally {
    stop(second.child)
  }
})
