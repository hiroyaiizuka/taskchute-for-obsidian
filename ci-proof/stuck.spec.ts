import fs from "node:fs"
import path from "node:path"
import type { Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import type { ObsidianSession } from "../../obsidian/launch"
import { TASK_FOLDER, aiRunLogStatuses, aiRuns, completedTaskPaths, enableAiTasks, openTaskChute, processAlive, readRunningTaskPaths, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { type FakeAgent, reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// LEV-763, looking only: what becomes of a chat that stays at "Starting Claude", and of the
// messages that wait in it. Nothing is asserted but that the state was reached.

const TASK = `${TASK_FOLDER}/Draft the page.md`
const FIRST = "Draft it."
const WAITS = "Keep it short."
const PROOF = process.env.PROOF!

interface Scene {
  page: Page
  vaultDir: string
  home: string
  agent: FakeAgent
  name: string
  steps: Record<string, unknown>[]
}

const texts = (page: Page, selector: string) => page.locator(selector).allInnerTexts()

async function look(scene: Scene, when: string): Promise<void> {
  const { page, vaultDir, agent, name, steps } = scene
  const input = page.locator(".ai-chat__input")
  const hasInput = (await input.count()) > 0
  const button = page.locator(".ai-chat__send")
  const body = await page.locator(".ai-chat").innerText().catch(() => "")
  steps.push({
    when,
    tabs: await texts(page, ".ai-chat__open-tab-name"),
    said: await texts(page, ".ai-chat__user-text"),
    queued: await texts(page, ".ai-chat__queued"),
    boxVisible: hasInput && (await input.first().isVisible()),
    boxValue: hasInput ? await input.first().inputValue() : null,
    waitsIsOnScreen: body.includes(WAITS) || (hasInput && (await input.first().isVisible()) && (await input.first().inputValue()).includes(WAITS)),
    sendButton: (await button.count()) > 0 ? { visible: await button.first().isVisible(), label: await button.first().getAttribute("aria-label"), disabled: await button.first().isDisabled() } : null,
    working: await texts(page, ".ai-chat__working"),
    cards: await texts(page, ".ai-chat__card"),
    notices: await texts(page, ".notice"),
    row: await rowState(taskRow(page, TASK)).catch(() => "?"),
    runs: (await aiRuns(page)).map(({ status }) => status),
    timers: await readRunningTaskPaths(vaultDir),
    completed: await completedTaskPaths(vaultDir),
    aiLog: aiRunLogStatuses(vaultDir),
    programs: agent.starts().map(({ pid }) => (processAlive(pid) ? "alive" : "ended")),
    messagesTheAiGot: agent.messages(),
  })
  await page.screenshot({ path: path.join(PROOF, "shots", `${name}-${steps.length}-${when}.png`.replace(/[^a-z0-9.]+/gi, "-")) })
}

async function stuck({ page, vaultDir }: ObsidianSession, home: string, info: TestInfo, name: string): Promise<Scene> {
  const agent = writeFakeAgent(home, { startsWith: path.join(home, "never") })
  await enableAiTasks(page, agent.cli)
  await createNotes(page, {
    [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", FIRST, ""].join("\n"),
  })
  await openTaskChute(page)
  await taskRow(page, TASK).locator(".play-stop-button").click()
  await expect.poll(() => agent.received().filter(({ method }) => method === "initialize").length, { timeout: 30_000 }).toBe(1)
  await expect(page.locator(".ai-chat__working")).toBeVisible()
  const scene: Scene = { page, vaultDir, home, agent, name: `${name}-${info.repeatEachIndex}`, steps: [] }
  await page.waitForTimeout(1_500)
  await look(scene, "starting")
  return scene
}

/** From now on the AI answers as it should. */
const heal = (scene: Scene): void => {
  scene.agent = writeFakeAgent(scene.home, { turns: [[reply("Here is a draft.")]] })
}

async function say({ page }: Scene, text: string): Promise<void> {
  const input = page.locator(".ai-chat__input").first()
  await input.fill(text)
  await input.press("Enter")
  await page.waitForTimeout(1_000)
}

async function stopTask({ page }: Scene): Promise<void> {
  await taskRow(page, TASK).locator(".play-stop-button").first().click()
  await expect.poll(() => rowState(taskRow(page, TASK))).toBe("done")
  await page.waitForTimeout(2_000)
}

async function newChat({ page }: Scene): Promise<void> {
  await page.locator(".ai-chat__new").first().click()
  await page.locator(".menu-item", { hasText: "Claude" }).first().click()
  await page.waitForTimeout(2_000)
}

async function backToTheTask({ page, steps }: Scene): Promise<void> {
  const tab = page.locator(".ai-chat__open-tab-button", { hasText: "Draft the page" })
  if ((await tab.count()) === 0) steps.push({ when: "its tab is not there" })
  else await tab.first().click()
  await page.waitForTimeout(2_000)
}

const keep = ({ name, steps }: Scene): void => fs.appendFileSync(path.join(PROOF, "stuck.jsonl"), `${JSON.stringify({ os: process.platform, name, steps })}\n`)

test.setTimeout(150_000)

test("1 waits, the task is stopped, the pencil is pressed, another tab and back", async ({ obsidian, home }, info) => {
  const scene = await stuck(obsidian, home!, info, "pencil")
  await say(scene, WAITS)
  await look(scene, "one waits")
  await stopTask(scene)
  await look(scene, "task stopped")
  await scene.page.locator('.ai-chat__queued [aria-label="Edit"]').click()
  await scene.page.waitForTimeout(1_000)
  await look(scene, "pencil pressed")
  heal(scene)
  await newChat(scene)
  await look(scene, "another chat")
  await backToTheTask(scene)
  await look(scene, "back")
  keep(scene)
})

test("2 waits, the task is stopped, another tab and back, the pencil is not pressed", async ({ obsidian, home }, info) => {
  const scene = await stuck(obsidian, home!, info, "tabs")
  await say(scene, WAITS)
  await stopTask(scene)
  heal(scene)
  await newChat(scene)
  await backToTheTask(scene)
  await look(scene, "back")
  keep(scene)
})

test("3 waits, the task is stopped and started again", async ({ obsidian, home }, info) => {
  const scene = await stuck(obsidian, home!, info, "again")
  await say(scene, WAITS)
  await stopTask(scene)
  heal(scene)
  await taskRow(scene.page, TASK).locator(".play-stop-button").last().click()
  await expect.poll(() => scene.agent.messages().length, { timeout: 20_000 }).toBe(1)
  await scene.page.waitForTimeout(2_000)
  await look(scene, "started again")
  await scene.page.locator(".ai-chat__open-tab-button").first().click()
  await scene.page.waitForTimeout(2_000)
  await look(scene, "the first tab")
  keep(scene)
})

test("4 nothing waits, the task is stopped, another tab and back", async ({ obsidian, home }, info) => {
  const scene = await stuck(obsidian, home!, info, "empty")
  await stopTask(scene)
  await look(scene, "task stopped")
  heal(scene)
  await newChat(scene)
  await backToTheTask(scene)
  await look(scene, "back")
  keep(scene)
})

test("5 a new chat of no task, its first message typed while it starts", async ({ obsidian, home }, info) => {
  const scene = await stuck(obsidian, home!, info, "new")
  await newChat(scene)
  await look(scene, "new and empty")
  await say(scene, "Compare the two plans.")
  await look(scene, "typed")
  keep(scene)
})
