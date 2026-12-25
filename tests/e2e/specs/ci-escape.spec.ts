import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { type ObsidianSession, launchObsidian } from "../obsidian/launch"
import { PLUGIN_ID, TASK_FOLDER, aiRunLogStatuses, aiRuns, completedTaskPaths, enableAiTasks, openTaskChute, processAlive, readRunningTaskPaths, rowState, taskRow, todayKey } from "../helpers/aiTask"
import { type FakeAgent, reply, writeFakeAgent } from "../helpers/fakeAgent"
import { createNotes } from "../helpers/vault"
import { MOMENTS, closeSettingsWith } from "./closeSettings"

// Measuring only, for LEV-753. The first answer of the AI's program is lost, so the chat stays at
// "Starting Claude". Each test makes that state anew and tries one way out of it.

const ANSWER = "An answer of the AI."
const FIRST = "Draft it."
const WAITING = "The waiting message"

interface Scene { page: Page; vaultDir: string; home: string; agent: FakeAgent; task: string; name: string; steps: Record<string, unknown>[] }

const texts = (page: Page, selector: string) => page.locator(selector).allInnerTexts().catch(() => [] as string[])

async function look(scene: Scene, when: string): Promise<void> {
  const { page, vaultDir, agent, task, name, steps } = scene
  const starts = agent.received().filter(({ method }) => method === "started").map(({ params }) => params as { pid: number; taskId: string | null })
  steps.push({
    when,
    tabs: await texts(page, ".ai-chat__open-tab-name"),
    said: await texts(page, '.ai-chat [data-kind="user"]'),
    replies: await texts(page, ".ai-chat__reply"),
    queued: await texts(page, ".ai-chat__queued-text"),
    inInput: await page.locator(".ai-chat__input").first().inputValue({ timeout: 1_000 }).catch(() => null),
    working: await texts(page, ".ai-chat__working"),
    list: await texts(page, ".ai-chat__row:not(.is-hidden)"),
    notices: await texts(page, ".notice"),
    row: await rowState(taskRow(page, task)).catch(() => "?"),
    runs: (await aiRuns(page).catch(() => [])).map(({ status }) => status),
    timers: await readRunningTaskPaths(vaultDir).catch(() => ["?"]),
    completed: await completedTaskPaths(vaultDir).catch(() => ["?"]),
    aiLog: aiRunLogStatuses(vaultDir),
    programs: starts.map(({ pid }) => (processAlive(pid) ? "alive" : "ended")),
    messagesTheAiGot: agent.messages(),
    chat: ((await texts(page, ".ai-chat"))[0] ?? "").replace(/\s+/g, " ").slice(-220),
  })
  const shot = `escape-${name}-${steps.length}-${when}`.replace(/[^a-z0-9]+/gi, "-")
  await page.screenshot({ path: path.join(process.env.PROOF!, "shots", `${shot}.png`) }).catch(() => undefined)
}

async function say(scene: Scene, text: string): Promise<void> {
  const input = scene.page.locator(".ai-chat__input").first()
  const wasSaid = await input.fill(text, { timeout: 4_000 }).then(() => input.press("Enter")).then(() => true, () => false)
  if (!wasSaid) scene.steps.push({ when: `could not write "${text}"` })
  await scene.page.waitForTimeout(8_000)
}

const stopTask = async ({ page, task }: Scene) => {
  await taskRow(page, task).locator(".play-stop-button").first().click({ timeout: 5_000 })
  await page.waitForTimeout(4_000)
}

async function newChat({ page, steps }: Scene): Promise<void> {
  const opened = await page.locator(".ai-chat__new").first().click({ timeout: 5_000 })
    .then(() => page.locator(".menu-item", { hasText: "Claude" }).first().click({ timeout: 5_000 }))
    .then(() => true, () => false)
  if (!opened) steps.push({ when: "could not open a new chat" })
  await page.waitForTimeout(3_000)
}

async function openPane(scene: Scene): Promise<void> {
  const { page, agent } = scene
  await enableAiTasks(page, agent.cli)
  await openTaskChute(page)
  await page.evaluate(async () => {
    interface Leaf { setViewState(state: { type: string }): Promise<void> }
    const workspace = window.app.workspace as unknown as { getLeavesOfType(type: string): Leaf[]; getRightLeaf(split: boolean): Leaf; revealLeaf(leaf: Leaf): Promise<void> }
    const leaf = workspace.getLeavesOfType("taskchute-ai-chat")[0] ?? workspace.getRightLeaf(false)
    await leaf.setViewState({ type: "taskchute-ai-chat" })
    await workspace.revealLeaf(leaf)
  })
  await page.waitForTimeout(3_000)
}

async function openTheSameChat({ page, steps }: Scene): Promise<void> {
  const opened = await page.locator(".ai-chat__row:not(.is-hidden)", { hasText: "Draft" }).first().click({ timeout: 4_000 }).then(() => true, () => false)
  if (!opened) steps.push({ when: "the chat is not in the list" })
  await page.waitForTimeout(3_000)
}

/** A chat that stays at "Starting Claude", with a message that waits. */
async function stuck({ page, vaultDir }: ObsidianSession, home: string, name: string): Promise<Scene> {
  const text = ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", FIRST, ""].join("\n")
  const task = (i: number) => `${TASK_FOLDER}/Draft ${i}.md`
  const numbers = [1, 2, 3, 4, 5, 6]
  let agent = writeFakeAgent(home, { holdStart: path.join(home, "hold-1") })
  await enableAiTasks(page, agent.cli)
  await createNotes(page, Object.fromEntries(numbers.map((i) => [task(i), text])))
  await openTaskChute(page)
  for (const i of numbers) {
    const hold = path.join(home, `hold-${i}`)
    agent = writeFakeAgent(home, { holdStart: hold })
    const button = taskRow(page, task(i)).locator(".play-stop-button")
    await button.click()
    await expect.poll(() => agent.received().filter(({ method }) => method === "initialize").length, { timeout: 30_000 }).toBe(i)
    await closeSettingsWith(page, hold, MOMENTS[1])
    await page.waitForTimeout(6_000)
    if (agent.messages().length === 0 && (await page.locator(".ai-chat__working").count()) > 0) {
      agent = writeFakeAgent(home, { turns: [[reply(ANSWER)]] })
      const scene: Scene = { page, vaultDir, home, agent, task: task(i), name, steps: [] }
      await say(scene, WAITING)
      await look(scene, "stuck")
      return scene
    }
    await button.click()
    await page.waitForTimeout(3_000)
  }
  throw new Error("the chat did not get stuck")
}

const keep = ({ name, steps }: Scene) =>
  fs.appendFileSync(path.join(process.env.PROOF!, "escape.jsonl"), `${JSON.stringify({ os: process.platform, name, steps })}\n`)

test.describe("escape", () => {
  test.setTimeout(300_000)

  test("A: stop the task, write in the same chat", async ({ obsidian, home }, info) => {
    const scene = await stuck(obsidian, home!, `a-${info.repeatEachIndex}`)
    await stopTask(scene)
    await look(scene, "task stopped")
    await say(scene, "After the stop")
    await look(scene, "a message in the same chat")
    keep(scene)
    obsidian.errors.length = 0
  })

  test("B: stop the task, start the same task again", async ({ obsidian, home }, info) => {
    const scene = await stuck(obsidian, home!, `b-${info.repeatEachIndex}`)
    await stopTask(scene)
    await look(scene, "task stopped")
    await taskRow(scene.page, scene.task).locator(".play-stop-button").last().click({ timeout: 5_000 })
    await scene.page.waitForTimeout(8_000)
    await look(scene, "the same task started again")
    await say(scene, "After the new start")
    await look(scene, "a message in the new chat")
    keep(scene)
    obsidian.errors.length = 0
  })

  test("C: close the tab, write in a new chat", async ({ obsidian, home }, info) => {
    const scene = await stuck(obsidian, home!, `c-${info.repeatEachIndex}`)
    await scene.page.locator(".ai-chat__open-tab.is-active .ai-chat__open-tab-close").click({ timeout: 5_000 }).catch(() => scene.steps.push({ when: "could not close the tab" }))
    await scene.page.waitForTimeout(2_000)
    await look(scene, "tab closed")
    await newChat(scene)
    await say(scene, "In a new chat")
    await look(scene, "a message in a new chat")
    keep(scene)
    obsidian.errors.length = 0
  })

  test("D: turn the plugin off and on", async ({ obsidian, home }, info) => {
    const scene = await stuck(obsidian, home!, `d-${info.repeatEachIndex}`)
    await scene.page.evaluate(async (id) => {
      const plugins = window.app.plugins as unknown as { disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<void> }
      await plugins.disablePlugin(id)
      await plugins.enablePlugin(id)
    }, PLUGIN_ID)
    await scene.page.waitForFunction((id) => Boolean(window.app.plugins.plugins[id]), PLUGIN_ID)
    await openPane(scene)
    await look(scene, "plugin off and on")
    await openTheSameChat(scene)
    await look(scene, "the same chat opened")
    await say(scene, "In the same chat")
    await look(scene, "a message in the same chat")
    await newChat(scene)
    await say(scene, "In a new chat")
    await look(scene, "a message in a new chat")
    keep(scene)
    obsidian.errors.length = 0
  })

  test("E: quit Obsidian and start it again", async ({ obsidian, home, language }, info) => {
    const scene = await stuck(obsidian, home!, `e-${info.repeatEachIndex}`)
    // Leaving asks the page first; a user is not held up by that.
    scene.page.on("dialog", (dialog) => {
      scene.steps.push({ when: "a dialog as Obsidian quits", type: dialog.type(), text: dialog.message() })
      dialog.accept().catch(() => undefined)
    })
    const gone = new Promise<string>((resolve) => obsidian.child.once("exit", () => resolve("quit by itself")))
    await scene.page.evaluate(() => {
      const { remote } = (window as unknown as { require(id: string): { remote: { app: { quit(): void } } } }).require("electron")
      setTimeout(() => remote.app.quit(), 50)
    })
    const how = await Promise.race([gone, new Promise<string>((resolve) => setTimeout(() => resolve("did not quit in 20 s, ended by the test"), 20_000))])
    const starts = scene.agent.received().filter(({ method }) => method === "started").map(({ params }) => (params as { pid: number }).pid)
    scene.steps.push({ when: "Obsidian quit", how, programs: starts.map((pid) => (processAlive(pid) ? "alive" : "ended")) })
    if (how.startsWith("did not")) await obsidian.close()
    const next = await launchObsidian({
      workDir: info.outputPath("run"), language, again: true,
      obsidianExecutable: process.env.TASKCHUTE_E2E_OBSIDIAN!,
      ldLibraryPath: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
      appAsar: process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
      home,
    })
    try {
      scene.page = next.page
      await openPane(scene)
      await look(scene, "Obsidian started again")
      await openTheSameChat(scene)
      await look(scene, "the same chat opened")
      await say(scene, "In the same chat")
      await look(scene, "a message in the same chat")
      await newChat(scene)
      await say(scene, "In a new chat")
      await look(scene, "a message in a new chat")
      keep(scene)
    } finally {
      await next.close()
    }
    obsidian.errors.length = 0
  })
})
