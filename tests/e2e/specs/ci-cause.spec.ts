import fs from "node:fs"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { MOMENTS, closeSettingsWith } from "./closeSettings"

// Measuring only. TaskChute's AI is off here: a program of our own counts in the vault window
// while a second window opens and closes. Does the vault window throw "illegal access", does it
// lose what the program wrote, and does it help to stop reading while the window closes?

const TIMES = 25

type Counter = { text: string; stop(): void; pause(): void; resume(): void; readStop(): void; readStart(): void }
type SettingsApp = { setting: { open(): void; close(): void; containerEl?: HTMLElement; activeTab?: { containerEl?: HTMLElement }; openTabById(id: string): void; settingTabs?: { id: string }[] }; workspace: { on(name: string, cb: () => void): unknown; openPopoutLeaf(): { detach(): void } } }
interface Child { stdout: { on(name: "data", cb: (data: unknown) => void): void; pause(): void; resume(): void; _handle: { readStop(): void; readStart(): void } }; on(name: string, cb: () => void): void; kill(): void; pid?: number }
declare global {
  interface Window { lev749?: Counter; lev749Leaf?: { detach(): void }; lev749Seen?: string[]; lev749Heard?: number }
}

async function startCounting(page: Page): Promise<void> {
  await page.evaluate((node) => {
    const { spawn } = (window as unknown as { require(id: string): { spawn(cmd: string, args: string[]): Child } }).require("child_process")
    const child = spawn(node, ["-e", "let i = 0; setInterval(() => process.stdout.write(++i + '\\n'), 3)"])
    const counter: Counter = { text: "", stop: () => child.kill(), pause: () => child.stdout.pause(), resume: () => child.stdout.resume(), readStop: () => child.stdout._handle.readStop(), readStart: () => child.stdout._handle.readStart() }
    child.stdout.on("data", (data) => { counter.text += String(data) })
    window.lev749 = counter
  }, process.execPath)
  await expect.poll(() => page.evaluate(() => window.lev749!.text.length)).toBeGreaterThan(20)
}

async function missing(page: Page): Promise<{ last: number; missing: number }> {
  await page.waitForTimeout(500)
  await page.evaluate(() => window.lev749!.stop())
  await page.waitForTimeout(500)
  const numbers = (await page.evaluate(() => window.lev749!.text)).split("\n").slice(0, -1).map(Number)
  let gaps = 0
  for (let i = 1; i < numbers.length; i++) gaps += Math.max(0, numbers[i] - numbers[i - 1] - 1)
  return { last: numbers[numbers.length - 1], missing: gaps }
}

/** pause() leaves Node reading until its buffer is full; readStop() makes it stop at once. */
async function openAndCloseSettings(page: Page, pausing: "" | "pause" | "readStop" = ""): Promise<string> {
  const opened = page.context().waitForEvent("page", { timeout: 1_500 }).catch(() => null)
  await page.evaluate(() => {
    const { setting } = window.app as unknown as SettingsApp
    setting.open()
  })
  const own = await opened
  await page.waitForTimeout(200)
  const closed = own?.waitForEvent("close", { timeout: 5_000 }).catch(() => undefined)
  await page.evaluate((pause) => {
    const { setting } = window.app as unknown as SettingsApp
    const other = (setting.activeTab?.containerEl ?? setting.containerEl)?.ownerDocument.defaultView
    if (other && other !== window) {
      for (const name of ["beforeunload", "pagehide", "unload"]) other.addEventListener(name, () => console.debug(`[lev749] ${Date.now()} settings ${name}`))
    }
    if (pause === "pause") window.lev749!.pause()
    if (pause === "readStop") window.lev749!.readStop()
    setting.close()
    if (pause) setTimeout(() => pause === "pause" ? window.lev749!.resume() : window.lev749!.readStart(), 700)
  }, pausing)
  await closed
  if (pausing) await page.waitForTimeout(900)
  return own ? "own window" : "vault window"
}

const ways: Record<string, (page: Page) => Promise<string>> = {
  nothing: async (page) => { await page.waitForTimeout(400); return "" },
  settings: (page) => openAndCloseSettings(page),
  "settings, reading paused": (page) => openAndCloseSettings(page, "pause"),
  "settings, reading stopped": (page) => openAndCloseSettings(page, "readStop"),
  "note in a window of its own": async (page) => {
    const opened = page.context().waitForEvent("page", { timeout: 5_000 })
    await page.evaluate(() => { window.lev749Leaf = (window.app as unknown as SettingsApp).workspace.openPopoutLeaf() })
    const own = await opened
    await page.waitForTimeout(200)
    const closed = own.waitForEvent("close", { timeout: 5_000 }).catch(() => undefined)
    await page.evaluate(() => window.lev749Leaf!.detach())
    await closed
    return "own window"
  },
}

/** Which app runs on which Electron: the app updates by itself, Electron only with a new installer. */
const versions = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { process: { versions: Record<string, string> }; require(id: "electron"): { ipcRenderer: { sendSync(channel: string): string } } }
  return { app: w.require("electron").ipcRenderer.sendSync("version"), electron: w.process.versions.electron, chrome: w.process.versions.chrome }
}).catch(() => ({}))

const keep = (result: Record<string, unknown>) =>
  fs.appendFileSync(`${process.env.PROOF}/cause.jsonl`, `${JSON.stringify({ os: process.platform, obsidian: process.env.TASKCHUTE_E2E_OBSIDIAN_VERSION ?? "1.13.7", ...result })}\n`)

for (const [name, act] of Object.entries(ways)) {
  test(`cause: ${name}`, async ({ obsidian }) => {
    test.setTimeout(180_000)
    const { page, errors } = obsidian
    await page.evaluate(() => {
      window.addEventListener("error", (event) => { if (String(event.message).includes("illegal access")) window.lev749Heard = (window.lev749Heard ?? 0) + 1 })
      for (const event of ["window-open", "window-close"]) {
        ;(window.app as unknown as SettingsApp).workspace.on(event, () => {
          ;(window.lev749Seen ??= []).push(event)
          console.debug(`[lev749] ${Date.now()} workspace ${event}`)
        })
      }
    })
    await startCounting(page)
    const where = new Set<string>()
    for (let i = 0; i < TIMES; i++) where.add(await act(page))
    const lost = await missing(page)
    keep({
      cell: process.env.LEV749_CELL, ...(await versions(page)),
      name, times: TIMES, where: [...where], ...lost,
      illegalAccess: errors.filter((e) => e.includes("illegal access")).length,
      otherErrors: [...new Set(errors.filter((e) => !e.includes("illegal access")))],
      heardInTheWindow: await page.evaluate(() => window.lev749Heard ?? 0),
      workspaceEvents: (await page.evaluate(() => window.lev749Seen ?? [])).length,
    })
    errors.length = 0
  })
}

test("cause: the end of a program, at each moment of the closing", async ({ obsidian }, info) => {
  test.setTimeout(180_000)
  const { page, errors } = obsidian
  for (const [i, moment] of [...MOMENTS, ...MOMENTS].entries()) {
    const file = info.outputPath(`hold-${i}`)
    await page.evaluate(([node, path]) => {
      window.lev749Seen = []
      const { spawn } = (window as unknown as { require(id: string): { spawn(cmd: string, args: string[]): Child } }).require("child_process")
      const source = "const fs=require('fs');const t=setInterval(()=>{if(fs.existsSync(process.argv[1])){clearInterval(t);process.stdout.write('last words')}},1)"
      const child = spawn(node, ["-e", source, path])
      child.stdout.on("data", () => window.lev749Seen!.push("data"))
      child.on("exit", () => window.lev749Seen!.push("exit"))
      child.on("close", () => window.lev749Seen!.push("close"))
    }, [process.execPath, file] as const)
    await page.waitForTimeout(300)
    const before = errors.length
    const where = await closeSettingsWith(page, file, moment)
    await page.waitForTimeout(2_000)
    keep({ cell: process.env.LEV749_CELL, name: "end of a program", moment, where, arrived: await page.evaluate(() => window.lev749Seen), illegalAccess: errors.length - before })
  }
  errors.length = 0
})
