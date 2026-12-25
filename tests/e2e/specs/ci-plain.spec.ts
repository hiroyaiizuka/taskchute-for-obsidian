import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, taskRow, todayKey } from "../helpers/aiTask"
import { type FakeAgent, type FakeStep, reply, writeFakeAgent } from "../helpers/fakeAgent"
import { createNotes } from "../helpers/vault"

// Measuring only, for LEV-753. The settings are closed as a user does, and nothing keeps the window
// busy. One notice of the AI is sent 0 to 200 ms after the closing began. Does the chat stay stuck?

const OFFSETS = Array.from({ length: 21 }, (_, i) => i * 10)
const END_ROUNDS = Number(process.env.LEV749_END_ROUNDS ?? 4)
const START_ROUNDS = Number(process.env.LEV749_START_ROUNDS ?? 1)
const LEAD = 150
type SettingsApp = { setting: { open(): void; close(): void } }

const chatText = async (page: Page) => (await page.locator(".ai-chat").first().innerText().catch(() => "")).replace(/\s+/g, " ")
const note = async (page: Page) => ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Draft it.", ""].join("\n")
const keep = (file: string, result: Record<string, unknown>) =>
  fs.appendFileSync(path.join(process.env.PROOF!, file), `${JSON.stringify({ os: process.platform, cell: process.env.LEV749_CELL, ...result })}\n`)

async function say(page: Page, text: string): Promise<void> {
  const input = page.locator(".ai-chat__input").first()
  await input.fill(text, { timeout: 5_000 })
  await input.press("Enter")
}

/** Opens the settings and closes them again; the agent sends its notice `offset` ms after the closing began. */
async function closeSettings(page: Page, file: string, offset: number): Promise<{ where: string; began: number }> {
  const opened = page.context().waitForEvent("page", { timeout: 3_000 }).catch(() => null)
  await page.evaluate(() => (window.app as unknown as SettingsApp).setting.open())
  const own = await opened
  await page.waitForTimeout(400)
  const closed = own?.waitForEvent("close", { timeout: 5_000 }).catch(() => undefined)
  const began = await page.evaluate(([file, offset, lead]) => new Promise<number>((resolve) => {
    const { writeFileSync } = (window as unknown as { require(id: string): { writeFileSync(path: string, text: string): void } }).require("fs")
    const start = Date.now() + lead
    writeFileSync(file, `${start + offset};`)
    const wait = () => {
      const left = start - Date.now()
      if (left > 0) { setTimeout(wait, left); return }
      const now = Date.now()
      ;(window.app as unknown as SettingsApp).setting.close()
      resolve(now)
    }
    wait()
  }), [file, offset, LEAD] as const)
  await closed
  return { where: own ? "own window" : "vault window", began }
}

const sent = (agent: FakeAgent) => agent.received().filter(({ method }) => method === "sent").map(({ params }) => params as { to: string; at: number })
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(process.env.PROOF!, "shots", `${name}.png`) }).catch(() => undefined)

test("plain: the end of an answer", async ({ obsidian, home }) => {
  test.setTimeout(1_200_000)
  const { page, errors } = obsidian
  const tries = Array.from({ length: END_ROUNDS }, () => OFFSETS).flat()
  const file = (i: number) => path.join(home!, `at-${i}`)
  const agent = writeFakeAgent(home!, { turns: tries.map((_, i): FakeStep[] => [reply(`answer ${i}.`), { at: file(i) }]) })
  const again = path.join(home!, ".fake-claude", "again")
  const task = `${TASK_FOLDER}/Draft.md`
  await enableAiTasks(page, agent.cli)
  await createNotes(page, { [task]: await note(page) })
  await openTaskChute(page)
  await taskRow(page, task).locator(".play-stop-button").click()
  const working = page.locator(".ai-chat__working")
  let shots = 0
  for (const [i, offset] of tries.entries()) {
    if (i > 0) await say(page, `Message ${i}`)
    await expect(page.locator(".ai-chat").first()).toContainText(`answer ${i}.`, { timeout: 20_000 })
    const before = errors.length
    const { where, began } = await closeSettings(page, file(i), offset)
    await expect.poll(() => sent(agent).filter(({ to }) => to === "session/prompt").length, { timeout: 10_000 }).toBe(i + 1)
    const { at } = sent(agent).at(-1)!
    await page.waitForTimeout(1_000)
    let stuck = (await working.count()) > 0
    if (stuck) {
      await page.waitForTimeout(6_000)
      stuck = (await working.count()) > 0
      if (stuck && shots++ < 3) await shot(page, `plain-end-${process.env.LEV749_CELL}-${i}`)
    }
    let healed: boolean | undefined
    if (stuck) {
      fs.writeFileSync(again, "")
      healed = await expect(working).toHaveCount(0, { timeout: 5_000 }).then(() => true, () => false)
    }
    keep("plain.jsonl", { what: "end", i, offset, actual: at - began, where, stuck, healed, illegalAccess: errors.length - before, errors: [...new Set(errors.slice(before))].map((e) => e.slice(0, 80)) })
    if (stuck && !healed) throw new Error("the chat could not be brought back")
  }
  errors.length = 0
})

test("plain: the first answer of the AI's program", async ({ obsidian, home }) => {
  test.setTimeout(1_200_000)
  const { page, errors } = obsidian
  const tries = Array.from({ length: START_ROUNDS }, () => OFFSETS).flat()
  const startAt = path.join(home!, "start-at")
  const agent = writeFakeAgent(home!, { startAt })
  const again = path.join(home!, ".fake-claude", "again")
  await enableAiTasks(page, agent.cli)
  const task = (i: number) => `${TASK_FOLDER}/Draft ${i}.md`
  const text = await note(page)
  await createNotes(page, Object.fromEntries(tries.map((_, i) => [task(i), text])))
  await openTaskChute(page)
  let shots = 0
  for (const [i, offset] of tries.entries()) {
    const answered = () => sent(agent).filter(({ to }) => to === "session/prompt").length
    const done = answered()
    const button = taskRow(page, task(i)).locator(".play-stop-button")
    await button.click()
    await expect.poll(() => agent.received().filter(({ method }) => method === "initialize").length, { timeout: 30_000 }).toBe(i + 1)
    const before = errors.length
    const { where, began } = await closeSettings(page, startAt, offset)
    await expect.poll(() => sent(agent).filter(({ to }) => to === "initialize").length, { timeout: 10_000 }).toBe(i + 1)
    const { at } = sent(agent).filter(({ to }) => to === "initialize").at(-1)!
    const isOver = async () => answered() > done && (await page.locator(".ai-chat__working").count()) === 0
    let stuck = false
    let seen = ""
    let last = ""
    let healed: boolean | undefined
    if (!(await expect.poll(isOver, { timeout: 8_000 }).toBe(true).then(() => true, () => false))) {
      stuck = true
      seen = (await chatText(page)).slice(-90)
      last = sent(agent).at(-1)!.to
      if (shots++ < 3) await shot(page, `plain-start-${process.env.LEV749_CELL}-${i}`)
      fs.writeFileSync(again, "")
      healed = await expect.poll(isOver, { timeout: 8_000 }).toBe(true).then(() => true, () => false)
    }
    keep("plain.jsonl", { what: "start", i, offset, actual: at - began, where, stuck, healed, seen, last, illegalAccess: errors.length - before, errors: [...new Set(errors.slice(before))].map((e) => e.slice(0, 80)) })
    await button.click()
    await expect.poll(async () => (await aiRuns(page)).filter(({ status }) => status === "running").length, { timeout: 20_000 }).toBe(0)
    fs.rmSync(again, { force: true })
  }
  errors.length = 0
})

test("replay: a stopped chat after a reload, no window opened or closed", async ({ obsidian, home }) => {
  test.setTimeout(240_000)
  const { page, errors } = obsidian
  const words = Array.from({ length: 600 }, (_, k) => `w${k}w`)
  const agent = writeFakeAgent(home!, { turns: [[reply(`${words.join(" ")} the last word.`)], [reply("later answer.")], [reply("third answer.")]] })
  const task = `${TASK_FOLDER}/Draft.md`
  await enableAiTasks(page, agent.cli)
  await createNotes(page, { [task]: await note(page) })
  await openTaskChute(page)
  const button = taskRow(page, task).locator(".play-stop-button")
  const steps: Record<string, unknown>[] = []
  const look = async (when: string) => {
    const text = await chatText(page)
    steps.push({ when, words: words.filter((word) => text.includes(word)).length, later: text.includes("later answer."), third: text.includes("third answer."), runs: await aiRuns(page), start: text.slice(0, 80), end: text.slice(-120) })
    await shot(page, `replay-${process.env.LEV749_CELL}-${steps.length}`)
  }
  await button.click()
  await expect(page.locator(".ai-chat").first()).toContainText("the last word.", { timeout: 20_000 })
  await look("answered")
  await button.click()
  await page.waitForTimeout(3_000)
  await look("task stopped")
  await say(page, "Go on")
  await expect(page.locator(".ai-chat").first()).toContainText("later answer.", { timeout: 20_000 })
  await page.waitForTimeout(1_500)
  await look("a message sent")
  await page.reload()
  await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
  await enableAiTasks(page, agent.cli)
  await openTaskChute(page)
  await page.evaluate(async () => {
    interface Leaf { setViewState(state: { type: string }): Promise<void> }
    const workspace = window.app.workspace as unknown as { getLeavesOfType(type: string): Leaf[]; getRightLeaf(split: boolean): Leaf; revealLeaf(leaf: Leaf): Promise<void> }
    const leaf = workspace.getLeavesOfType("taskchute-ai-chat")[0] ?? workspace.getRightLeaf(false)
    await leaf.setViewState({ type: "taskchute-ai-chat" })
    await workspace.revealLeaf(leaf)
  })
  await page.waitForTimeout(4_000)
  await look("Obsidian reloaded")
  await page.locator(".ai-chat__row:not(.is-hidden)", { hasText: "Draft" }).first().click({ timeout: 5_000 }).catch(() => undefined)
  await page.waitForTimeout(4_000)
  await look("the chat opened")
  await say(page, "And then?").catch(() => undefined)
  await page.waitForTimeout(6_000)
  await look("another message sent")
  keep("replay.jsonl", { steps, errors: [...errors] })
  errors.length = 0
})
