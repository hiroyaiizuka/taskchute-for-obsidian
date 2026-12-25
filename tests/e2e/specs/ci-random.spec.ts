import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey } from "../helpers/aiTask"
import { type FakeStep, writeFakeAgent } from "../helpers/fakeAgent"
import { createNotes } from "../helpers/vault"

// Measuring only, for LEV-753. The settings are closed at random moments of an answer, and nothing
// keeps the window busy. How often does the chat stay stuck, and how long is what a closing drops?

const ANSWER_MS = 30_000
const CLOSES = 5
const APART_MS = 3_500
const FIRST_MS = 2_500
const ANSWERS = Number(process.env.LEV749_ANSWERS ?? 10)
const SEED = Number(process.env.LEV749_SEED ?? 1)

type SettingsApp = { setting: { open(): void; close(): void } }
interface Clock { text: string; stop(): void }
type Holder = Window & { lev753?: Clock; require(id: string): unknown }

function randomOf(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Moments of the closings in ms after the answer began, any moment to its very end, `APART_MS` apart. */
function moments(random: () => number): number[] {
  for (;;) {
    const chosen = Array.from({ length: CLOSES }, () => Math.round(FIRST_MS + random() * (ANSWER_MS - FIRST_MS))).sort((a, b) => a - b)
    if (chosen.every((at, i) => i === 0 || at - chosen[i - 1] >= APART_MS)) return chosen
  }
}

const waitUntil = (page: Page, time: number) => page.waitForTimeout(Math.max(0, time - Date.now()))

/** A program that writes the time every few ms, read by the window as the AI's words are. */
async function startClock(page: Page): Promise<void> {
  await page.evaluate((node) => {
    const holder = window as unknown as Holder
    const { spawn } = holder.require("child_process") as { spawn(cmd: string, args: string[]): { stdout: { on(name: "data", cb: (data: unknown) => void): void }; kill(): void } }
    const child = spawn(node, ["-e", "let i = 0; setInterval(() => { i++; process.stdout.write('#' + i + ':' + Date.now() + ':' + i + ';') }, 4)"])
    const clock: Clock = { text: "", stop: () => child.kill() }
    child.stdout.on("data", (data) => { clock.text += String(data) })
    holder.lev753 = clock
  }, process.execPath)
}

const takeClock = (page: Page) => page.evaluate(() => {
  const clock = (window as unknown as Holder).lev753!
  const { text } = clock
  clock.text = ""
  return text
})

/** What is missing between the lines that arrived: when, and for how long. */
function gapsOf(text: string): { gaps: { from: number; ms: number; lines: number }[]; every: number; longest: number } {
  const lines = [...text.matchAll(/#(\d+):(\d{13}):(\d+);/g)].filter(([, a, , b]) => a === b).map(([, n, time]) => ({ n: Number(n), time: Number(time) }))
  const steps = lines.slice(1).flatMap((line, i) => (line.n === lines[i].n + 1 ? [line.time - lines[i].time] : [])).sort((a, b) => a - b)
  const every = steps[steps.length >> 1] ?? 0
  const gaps = lines.slice(1).flatMap((line, i) => {
    const before = lines[i]
    const missing = line.n - before.n - 1
    return missing > 0 ? [{ from: before.time, ms: Math.max(0, line.time - before.time - every), lines: missing }] : []
  })
  return { gaps, every, longest: steps.at(-1) ?? 0 }
}

test("random: the settings closed at any moment of an answer", async ({ obsidian, home }) => {
  test.setTimeout(1_500_000)
  const { page, errors } = obsidian
  const random = randomOf(SEED)
  const stream: FakeStep[] = [{ stream: { ms: ANSWER_MS, every: 100 } }]
  const agent = writeFakeAgent(home!, { turns: [stream] })
  const again = path.join(home!, ".fake-claude", "again")
  const task = `${TASK_FOLDER}/Draft.md`
  await enableAiTasks(page, agent.cli)
  await createNotes(page, { [task]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Draft it.", ""].join("\n") })
  await openTaskChute(page)
  await startClock(page)
  const working = page.locator(".ai-chat__working")
  const keep = (result: Record<string, unknown>) => fs.appendFileSync(path.join(process.env.PROOF!, "random.jsonl"), `${JSON.stringify({ os: process.platform, cell: process.env.LEV749_CELL, seed: SEED, answerMs: ANSWER_MS, ...result })}\n`)

  // The last answer is one with no closing, to see that nothing is lost then.
  for (let answer = 0; answer <= ANSWERS; answer++) {
    const isControl = answer === ANSWERS
    if (answer === 0) await taskRow(page, task).locator(".play-stop-button").click()
    else {
      const input = page.locator(".ai-chat__input").first()
      await input.fill(`Message ${answer}`)
      await input.press("Enter")
    }
    const streams = () => agent.received().filter(({ method }) => method === "streaming")
    await expect.poll(() => streams().length, { timeout: 30_000 }).toBe(answer + 1)
    const began = streams().at(-1)!.params.began as number
    await takeClock(page)
    const before = errors.length
    const planned = isControl ? [] : moments(random)
    const closes: { planned: number; at: number; closeTook: number; where: string }[] = []
    for (const at of planned) {
      await waitUntil(page, began + at - 1_800)
      const opened = page.context().waitForEvent("page", { timeout: 1_500 }).catch(() => null)
      await page.evaluate(() => (window.app as unknown as SettingsApp).setting.open())
      const own = await opened
      const { time, took } = await page.evaluate((target) => new Promise<{ time: number; took: number }>((resolve) => {
        const wait = () => {
          const left = target - Date.now()
          if (left > 0) { setTimeout(wait, left); return }
          const time = Date.now()
          const start = performance.now()
          ;(window.app as unknown as SettingsApp).setting.close()
          resolve({ time, took: performance.now() - start })
        }
        wait()
      }), began + at)
      closes.push({ planned: at, at: time - began, closeTook: Math.round(took), where: own ? "own window" : "vault window" })
    }
    await waitUntil(page, began + ANSWER_MS + 3_000)
    let stuck = (await working.count()) > 0
    if (stuck) {
      await page.waitForTimeout(6_000)
      stuck = (await working.count()) > 0
    }
    let healed: boolean | undefined
    const { gaps, every, longest } = gapsOf(await takeClock(page))
    if (stuck) {
      await page.screenshot({ path: path.join(process.env.PROOF!, "shots", `random-${process.env.LEV749_CELL}-${answer}.png`) }).catch(() => undefined)
      fs.writeFileSync(again, "")
      healed = await expect(working).toHaveCount(0, { timeout: 5_000 }).then(() => true, () => false)
    }
    // A closing drops what comes from its start until the next one.
    const lostOf = (from: number, to: number) => gaps.filter((gap) => gap.from >= from - 50 && gap.from < to).reduce((sum, { ms }) => sum + ms, 0)
    const perClose = closes.map((close, i) => ({ ...close, lostMs: lostOf(began + close.at, began + (closes[i + 1]?.at ?? ANSWER_MS + 60_000) - 50) }))
    keep({
      answer, isControl, closes: perClose, stuck, healed, every, longest,
      lostInAll: gaps.reduce((sum, { ms }) => sum + ms, 0), gaps: gaps.map((gap) => ({ ...gap, from: gap.from - began })),
      illegalAccess: errors.length - before,
    })
    if (stuck && !healed) throw new Error("the chat could not be brought back")
  }
  await page.evaluate(() => (window as unknown as Holder).lev753!.stop())
  errors.length = 0
})
