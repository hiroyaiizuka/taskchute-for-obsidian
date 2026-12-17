// Measurement only (LEV-563): how far apart a 30 s interval fires while the
// Obsidian window is out of sight. Nothing is attached to the window meanwhile:
// a DevTools client can keep a page "visible", which would hide the throttling.
import { spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { type Browser, type Page, chromium } from "@playwright/test"
import { expect, test } from "../fixtures"

const CONDITION = process.env.CONDITION ?? "hidden"
const MINUTES = Number(process.env.MINUTES ?? 15)
const OUT = path.join(process.env.OUT ?? ".", `hidden-window-${CONDITION}.json`)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })

const vaultPage = async (port: number): Promise<{ browser: Browser; page: Page }> => {
  for (let i = 0; i < 120; i += 1) {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined)
    if (browser) {
      for (const page of browser.contexts().flatMap((context) => context.pages())) {
        const ready = await page.evaluate(() => window.app?.workspace?.layoutReady === true).catch(() => false)
        if (ready) return { browser, page }
      }
      await browser.close()
    }
    await sleep(500)
  }
  throw new Error("no Obsidian window")
}

const gaps = (times: number[]) => times.slice(1).map((time, i) => time - times[i])
const summary = (times: number[]) => {
  const sorted = gaps(times).sort((a, b) => a - b)
  return {
    fired: times.length,
    minMs: sorted[0] ?? null,
    medianMs: sorted[Math.floor(sorted.length / 2)] ?? null,
    maxMs: sorted.at(-1) ?? null,
    over60s: sorted.filter((gap) => gap > 60_000).length,
  }
}

test(`a 30 s interval while the window is ${CONDITION}`, async ({ obsidian, home }, testInfo) => {
  test.setTimeout((MINUTES + 5) * 60_000)
  // The fixture's Obsidian prepared the vault and config; its own connection
  // stays open, so the measurement runs in a second one it does not attach to.
  const { vaultDir } = obsidian
  const configDir = testInfo.outputPath("measured-config")
  fs.mkdirSync(configDir, { recursive: true })
  const firstConfig = testInfo.outputPath("run", "config")
  for (const name of fs.readdirSync(firstConfig).filter((n) => n.endsWith(".asar"))) {
    fs.copyFileSync(path.join(firstConfig, name), path.join(configDir, name))
  }
  const copy = testInfo.outputPath("measured-vault")
  fs.cpSync(vaultDir, copy, { recursive: true })
  const vaultId = "e2e0000000000003"
  fs.writeFileSync(
    path.join(configDir, "obsidian.json"),
    JSON.stringify({ updateDisabled: true, vaults: { [vaultId]: { path: copy, ts: Date.now(), open: true } } }),
  )
  const port = await freePort()
  const child = spawn(
    process.env.TASKCHUTE_E2E_OBSIDIAN as string,
    ["--use-mock-keychain", "--no-sandbox", `--user-data-dir=${configDir}`, `--remote-debugging-port=${port}`],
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
  try {
    let { browser, page } = await vaultPage(port)
    await page.evaluate((id) => localStorage.setItem(`enable-plugin-${id}`, "true"), vaultId)
    await page.reload()
    await page.waitForFunction(() => !!window.app?.plugins?.plugins["taskchute-plus"], undefined, { timeout: 30_000 })
    await page.evaluate((condition) => {
      type Series = { window: number[]; worker: number[]; node: number[]; visibility: string[]; hiddenAt: number }
      const w = window as unknown as {
        lev563: Series
        require(id: "timers"): { setInterval(callback: () => void, ms: number): unknown }
        electronWindow?: { hide(): void; minimize(): void }
      }
      const series: Series = { window: [], worker: [], node: [], visibility: [], hiddenAt: 0 }
      w.lev563 = series
      window.setInterval(() => {
        series.window.push(Date.now())
        series.visibility.push(document.visibilityState)
      }, 30_000)
      w.require("timers").setInterval(() => series.node.push(Date.now()), 30_000)
      const source = URL.createObjectURL(new Blob(["setInterval(() => postMessage(0), 30000)"]))
      new Worker(source).onmessage = () => series.worker.push(Date.now())
      // Once the DevTools client has let go.
      window.setTimeout(() => {
        series.hiddenAt = Date.now()
        if (condition === "hidden") w.electronWindow?.hide()
        if (condition === "minimized") w.electronWindow?.minimize()
      }, 5_000)
    }, CONDITION)
    await browser.close()

    await sleep(MINUTES * 60_000)

    ;({ browser, page } = await vaultPage(port))
    const series = await page.evaluate(
      () =>
        (window as unknown as {
          lev563: { window: number[]; worker: number[]; node: number[]; visibility: string[]; hiddenAt: number }
        }).lev563,
    )
    const result = {
      condition: CONDITION,
      minutes: MINUTES,
      visibility: series.visibility.reduce<Record<string, number>>((all, v) => ({ ...all, [v]: (all[v] ?? 0) + 1 }), {}),
      window: summary(series.window),
      worker: summary(series.worker),
      node: summary(series.node),
      series,
    }
    fs.writeFileSync(OUT, JSON.stringify(result, null, 1))
    console.log(JSON.stringify({ ...result, series: undefined }))
    console.log("window gaps (ms):", gaps(series.window).join(" "))
    expect(series.window.length).toBeGreaterThan(5)
    await browser.close()
  } finally {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL")
    } catch {
      // Already gone.
    }
  }
})
