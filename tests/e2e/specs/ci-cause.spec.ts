import fs from "node:fs"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"

// Measuring only, on ci/lev-749-terminal-tabs. TaskChute's AI is off here: a program of our own
// counts up in the vault window while a second window opens and closes. Does the vault window
// throw "illegal access", and does it lose what the program wrote?

const TIMES = 25

type Counter = { text: string; stop(): void; ended: boolean }
declare global {
  interface Window { lev749?: Counter }
}

async function startCounting(page: Page): Promise<void> {
  await page.evaluate(() => {
    interface Child { stdout: { on(name: "data", cb: (data: unknown) => void): void }; on(name: "close", cb: () => void): void; kill(): void }
    const { spawn } = (window as unknown as { require(id: string): { spawn(cmd: string, args: string[]): Child } }).require("child_process")
    const child = spawn("/bin/bash", ["-c", "i=0; while :; do i=$((i+1)); echo $i; sleep 0.003; done"])
    const counter: Counter = { text: "", ended: false, stop: () => child.kill() }
    child.stdout.on("data", (data) => { counter.text += String(data) })
    child.on("close", () => { counter.ended = true })
    window.lev749 = counter
  })
  await expect.poll(() => page.evaluate(() => window.lev749!.text.length)).toBeGreaterThan(20)
}

/** How many numbers are missing from what arrived. */
async function missing(page: Page): Promise<{ last: number; missing: number; broken: number }> {
  await page.evaluate(() => window.lev749!.stop())
  await page.waitForTimeout(500)
  const text = await page.evaluate(() => window.lev749!.text)
  const numbers = text.split("\n").slice(0, -1).map(Number)
  let gaps = 0
  let broken = 0
  for (let i = 1; i < numbers.length; i++) {
    const step = numbers[i] - numbers[i - 1]
    if (step > 1) gaps += step - 1
    else if (step < 1 || Number.isNaN(step)) broken++
  }
  return { last: numbers[numbers.length - 1], missing: gaps, broken }
}

const ways = {
  nothing: async (page: Page) => { await page.waitForTimeout(400) },
  settings: async (page: Page) => {
    const opened = page.context().waitForEvent("page", { timeout: 3_000 }).catch(() => null)
    await page.evaluate(() => window.app.setting.open())
    const own = await opened
    await page.waitForTimeout(200)
    const closed = own?.waitForEvent("close", { timeout: 5_000 }).catch(() => undefined)
    await page.evaluate(() => window.app.setting.close())
    await closed
    return own ? "own window" : "in the vault window"
  },
  popout: async (page: Page) => {
    const opened = page.context().waitForEvent("page", { timeout: 3_000 })
    await page.evaluate(() => {
      const workspace = window.app.workspace as unknown as { openPopoutLeaf(): unknown }
      window.lev749Leaf = workspace.openPopoutLeaf() as { detach(): void }
    })
    const own = await opened
    await page.waitForTimeout(200)
    const closed = own.waitForEvent("close", { timeout: 5_000 }).catch(() => undefined)
    await page.evaluate(() => window.lev749Leaf!.detach())
    await closed
    return "own window"
  },
}
declare global {
  interface Window { lev749Leaf?: { detach(): void } }
}

for (const [name, act] of Object.entries(ways)) {
  for (const counting of [true, false]) {
    test(`cause: ${name}, ${counting ? "a program is writing" : "no program"}`, async ({ obsidian }) => {
      test.setTimeout(180_000)
      const { page, errors } = obsidian
      if (counting) await startCounting(page)
      const seen: string[] = []
      for (let i = 0; i < TIMES; i++) seen.push(String(await act(page)))
      await page.waitForTimeout(500)
      const result = {
        name, counting, times: TIMES, where: [...new Set(seen)],
        illegalAccess: errors.filter((e) => e.includes("illegal access")).length,
        otherErrors: [...new Set(errors.filter((e) => !e.includes("illegal access")))],
        ...(counting ? await missing(page) : {}),
      }
      fs.appendFileSync(`${process.env.PROOF}/cause.jsonl`, `${JSON.stringify(result)}\n`)
      console.log(JSON.stringify(result))
      errors.length = 0
    })
  }
}
