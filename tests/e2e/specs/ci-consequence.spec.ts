import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { TASK_FOLDER, aiRunLogStatuses, aiRuns, completedTaskPaths, enableAiTasks, openTaskChute, readRunningTaskPaths, rowState, taskRow, todayKey } from "../helpers/aiTask"
import { type FakeAgent, type FakeStep, reply, writeFakeAgent } from "../helpers/fakeAgent"
import { createNotes } from "../helpers/vault"
import { MOMENTS, closeSettingsWith } from "./closeSettings"

// Measuring only, for LEV-753. One notice of the AI is made to arrive while the settings close.
// When it is lost: what does the user see, and what brings the chat back?

const TASK = `${TASK_FOLDER}/Draft.md`
const TURNS = 8

interface Scene { page: Page; vaultDir: string; errors: string[]; agent: FakeAgent; home: string; name: string; notes: Record<string, unknown>[] }

const working = (page: Page) => page.locator(".ai-chat__working").count()
const chatText = async (page: Page) => (await page.locator(".ai-chat").first().innerText().catch(() => "")).replace(/\s+/g, " ")

async function say(page: Page, text: string): Promise<void> {
  const input = page.locator(".ai-chat__input").first()
  await input.fill(text, { timeout: 5_000 })
  await input.press("Enter")
}

async function look(scene: Scene, when: string): Promise<void> {
  const { page, vaultDir, agent, name } = scene
  const seen = {
    when,
    working: await working(page),
    workingText: await page.locator(".ai-chat__working").allInnerTexts().catch(() => []),
    queued: await page.locator(".ai-chat__queued-text").allInnerTexts().catch(() => []),
    row: await rowState(taskRow(page, TASK)).catch(() => "?"),
    runs: await aiRuns(page).catch(() => []),
    timers: await readRunningTaskPaths(vaultDir).catch(() => ["?"]),
    completed: await completedTaskPaths(vaultDir).catch(() => ["?"]),
    aiLog: aiRunLogStatuses(vaultDir),
    messages: agent.messages(),
    cancels: agent.received().filter(({ method }) => method === "session/cancel").length,
    chat: (await chatText(page)).slice(-260),
  }
  scene.notes.push(seen)
  const shot = `${name}-${scene.notes.length}-${when}`.replace(/[^a-z0-9]+/gi, "-")
  await page.screenshot({ path: path.join(process.env.PROOF!, "shots", `${shot}.png`) }).catch(() => undefined)
}

async function start(page: Page, agent: FakeAgent): Promise<void> {
  await enableAiTasks(page, agent.cli)
  await createNotes(page, {
    [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Draft it.", ""].join("\n"),
  })
  await openTaskChute(page)
  await taskRow(page, TASK).locator(".play-stop-button").click()
}

/** Presses what a user would, in order, and looks after each. */
async function tryToGoOn(scene: Scene): Promise<void> {
  const { page } = scene
  await look(scene, "right after")
  await page.waitForTimeout(10_000)
  await look(scene, "10 s later")
  await page.locator(".ai-chat__send").first().click({ timeout: 3_000 }).catch(() => undefined)
  await page.waitForTimeout(4_000)
  await look(scene, "after Stop in the chat")
  await say(page, "Another message").catch(() => undefined)
  await page.waitForTimeout(4_000)
  await look(scene, "after another message")
  await taskRow(page, TASK).locator(".play-stop-button").click({ timeout: 3_000 }).catch(() => undefined)
  await page.waitForTimeout(4_000)
  await look(scene, "after stopping the task")
  await say(page, "Go on after the stop").catch(() => undefined)
  await page.waitForTimeout(6_000)
  await look(scene, "after a message to the stopped chat")
}

function keep(scene: Scene, more: Record<string, unknown>): void {
  const { errors, name, notes } = scene
  fs.appendFileSync(path.join(process.env.PROOF!, "consequence.jsonl"), `${JSON.stringify({
    os: process.platform, cell: process.env.LEV749_CELL, name, ...more,
    illegalAccess: errors.filter((e) => e.includes("illegal access")).length,
    otherErrors: [...new Set(errors.filter((e) => !e.includes("illegal access")))], notes,
  })}\n`)
  errors.length = 0
}

const HOLD = (home: string, i: number) => path.join(home, `hold-${i}`)
const numbers = Array.from({ length: TURNS }, (_, i) => i + 1)

/** One turn a try, until the notice of a turn is lost. */
async function untilLost(scene: Scene, ready: (i: number) => Promise<void>, arrived: (i: number) => Promise<boolean>, next: (i: number) => Promise<void>) {
  const tries: string[] = []
  for (const i of numbers) {
    await ready(i)
    const moment = MOMENTS[i - 1]
    const before = scene.errors.length
    const where = await closeSettingsWith(scene.page, HOLD(scene.home, i), moment)
    await scene.page.waitForTimeout(2_000)
    const ok = await arrived(i)
    tries.push(`${JSON.stringify(moment)} ${where}: ${ok ? "arrived" : "LOST"}, illegal access ${scene.errors.length - before}`)
    if (!ok) return { lostAt: i, tries }
    if (i < TURNS) await next(i)
  }
  return { lostAt: null, tries }
}

test.describe("consequence", () => {
  test.setTimeout(240_000)

  test("the end of an answer is lost", async ({ obsidian, home }, info) => {
    const { page, vaultDir, errors } = obsidian
    const turns: FakeStep[][] = [...numbers.map((i): FakeStep[] => [reply(`answer ${i}.`), { hold: HOLD(home!, i) }]), [reply("later answer.")]]
    const agent = writeFakeAgent(home!, { turns })
    const scene: Scene = { page, vaultDir, errors, agent, home: home!, name: `end-${info.repeatEachIndex}`, notes: [] }
    await start(page, agent)
    const outcome = await untilLost(scene,
      async (i) => { await expect(page.locator(".ai-chat")).toContainText(`answer ${i}.`, { timeout: 20_000 }) },
      async () => (await working(page)) === 0,
      (i) => say(page, `Message ${i + 1}`))
    if (outcome.lostAt) await tryToGoOn(scene)
    keep(scene, outcome)
  })

  test("a question for permission is lost", async ({ obsidian, home }, info) => {
    const { page, vaultDir, errors } = obsidian
    const turns: FakeStep[][] = [...numbers.map((i): FakeStep[] => [reply(`looking ${i}.`), { hold: HOLD(home!, i) }, { ask: `Publish ${i}` }, reply(`published ${i}.`)]), [reply("later answer.")]]
    const agent = writeFakeAgent(home!, { turns })
    const scene: Scene = { page, vaultDir, errors, agent, home: home!, name: `permission-${info.repeatEachIndex}`, notes: [] }
    await start(page, agent)
    const allow = page.getByRole("button", { name: "Allow", exact: true })
    const outcome = await untilLost(scene,
      async (i) => { await expect(page.locator(".ai-chat")).toContainText(`looking ${i}.`, { timeout: 20_000 }) },
      async () => (await allow.count()) > 0,
      async (i) => {
        await allow.first().click()
        await expect(page.locator(".ai-chat")).toContainText(`published ${i}.`)
        await expect(page.locator(".ai-chat__working")).toHaveCount(0)
        await say(page, `Message ${i + 1}`)
      })
    if (outcome.lostAt) await tryToGoOn(scene)
    keep(scene, { ...outcome, answers: agent.answers() })
  })

  test("parts of an answer are lost", async ({ obsidian, home }, info) => {
    const { page, vaultDir, errors } = obsidian
    const words = Array.from({ length: 600 }, (_, k) => `w${k}w`)
    const agent = writeFakeAgent(home!, { turns: [[...words.flatMap((word): FakeStep[] => [reply(`${word} `), { waitMs: 12 }]), { waitMs: 1_000 }, reply("the last word.")], [reply("later answer.")]] })
    const scene: Scene = { page, vaultDir, errors, agent, home: home!, name: `text-${info.repeatEachIndex}`, notes: [] }
    await start(page, agent)
    await expect(page.locator(".ai-chat")).toContainText("w5w", { timeout: 20_000 })
    const written = () => {
      const folder = path.join(home!, ".fake-claude", "sessions")
      return fs.readdirSync(folder).map((name) => fs.readFileSync(path.join(folder, name), "utf8")).join("")
    }
    let closed = 0
    while (!written().includes("w560w")) {
      await closeSettingsWith(page, HOLD(home!, 1), { kind: "plain", atMs: 80 })
      closed++
    }
    await expect.poll(written, { timeout: 30_000 }).toContain("the last word.")
    await page.waitForTimeout(3_000)
    const missingNow = async () => {
      const text = await chatText(page)
      return { missing: words.filter((word) => !text.includes(word)).length, shown: words.filter((word) => text.includes(word)).length, last: text.includes("the last word."), working: await working(page) }
    }
    const back: Record<string, unknown> = { closed, inTheRecordOfTheAi: words.filter((word) => written().includes(word)).length, rightAfter: await missingNow() }
    await look(scene, "lost")
    const row = page.locator(".ai-chat__row:not(.is-hidden)", { hasText: "Draft" }).first()
    await page.locator(".ai-chat__open-tab", { hasText: "Draft" }).locator(".ai-chat__open-tab-close").click({ timeout: 5_000 }).catch(() => undefined)
    await row.click({ timeout: 5_000 }).catch(() => undefined)
    await page.waitForTimeout(3_000)
    back.tabClosedAndOpened = await missingNow()
    await look(scene, "tab closed and opened")
    await taskRow(page, TASK).locator(".play-stop-button").click({ timeout: 3_000 }).catch(() => undefined)
    await page.waitForTimeout(3_000)
    await say(page, "Go on").catch(() => undefined)
    await page.waitForTimeout(6_000)
    back.taskStoppedAndAMessage = await missingNow()
    await look(scene, "task stopped and a message")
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
    back.reloaded = await missingNow()
    await row.click({ timeout: 5_000 }).catch(() => undefined)
    await page.waitForTimeout(5_000)
    back.reloadedAndOpened = await missingNow()
    await look(scene, "Obsidian reloaded and the chat opened")
    keep(scene, { back })
  })

  for (const n of [0, 1, 2, 3]) {
    test(`the end of the AI's program is lost, try ${n}`, async ({ obsidian, home }) => {
      const { page, vaultDir, errors } = obsidian
      const agent = writeFakeAgent(home!, { turns: [[reply("answer 1."), { hold: HOLD(home!, 1) }, { crash: "out of memory" }]] })
      const scene: Scene = { page, vaultDir, errors, agent, home: home!, name: `exit-${n}`, notes: [] }
      await start(page, agent)
      await expect(page.locator(".ai-chat")).toContainText("answer 1.", { timeout: 20_000 })
      const where = await closeSettingsWith(page, HOLD(home!, 1), MOMENTS[n])
      await page.waitForTimeout(2_000)
      const lost = (await working(page)) > 0
      if (lost) await tryToGoOn(scene)
      else await look(scene, "arrived")
      keep(scene, { moment: MOMENTS[n], where, lost })
    })

    test(`the first answer of the AI's program is lost, try ${n}`, async ({ obsidian, home }) => {
      const { page, vaultDir, errors } = obsidian
      const agent = writeFakeAgent(home!, { holdStart: HOLD(home!, 1) })
      const scene: Scene = { page, vaultDir, errors, agent, home: home!, name: `start-${n}`, notes: [] }
      await start(page, agent)
      await expect.poll(() => agent.received().some(({ method }) => method === "initialize"), { timeout: 20_000 }).toBe(true)
      const where = await closeSettingsWith(page, HOLD(home!, 1), MOMENTS[n])
      await page.waitForTimeout(4_000)
      const lost = !(await chatText(page)).includes("Done.")
      if (lost) await tryToGoOn(scene)
      else await look(scene, "arrived")
      keep(scene, { moment: MOMENTS[n], where, lost })
    })
  }
})
