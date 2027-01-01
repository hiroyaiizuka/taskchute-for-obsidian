import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { parse } from "yaml"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { botView } from "../../helpers/bots"
import { type FakeAgent, reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

test.use({ isolatedHome: true, language: "ja" })

const course = "Projects/講座サイト.md"
const other = "Projects/会報.md"
const otherPrompt = "会報の特集は？"
const otherReply = "受講者の体験談を掲載しましょう。"
const draft = "申込完了メールの文面も確認したいです。"
const capture = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(name + ".png"), animations: "disabled" })

async function startChat(page: Page, agent: FakeAgent, project: string, prompt: string) {
  const chatId = await page.evaluate(async ({ id, project, prompt }) => {
    const { aiTaskManager } = window.app.plugins.plugins[id] as {
      aiTaskManager: {
        startAgentSession(options: { host: "claude"; cwd: string; name: string; project: string; prompt: string }): Promise<{ id: string }>
      }
    }
    const run = await aiTaskManager.startAgentSession({ host: "claude", cwd: window.app.vault.adapter.basePath, name: "", project, prompt })
    return run.id
  }, { id: PLUGIN_ID, project, prompt })
  await expect.poll(() => agent.messages(), { timeout: 20_000 }).toContainEqual(expect.stringContaining(prompt))
  return chatId
}

function live(page: Page, chatId: string) {
  return page.evaluate(({ id, chatId }) => {
    const { aiTaskManager } = window.app.plugins.plugins[id] as { aiTaskManager: { liveRunOf(id: string): unknown } }
    return !!aiTaskManager.liveRunOf(chatId)
  }, { id: PLUGIN_ID, chatId })
}

async function prepare(page: Page, agent: FakeAgent, notes: Record<string, string> = {}) {
  await enableAiTasks(page, agent.cli)
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.evaluate(async id => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    plugin.settings.projectsFolder = "Projects"
    await plugin.saveSettings()
  }, PLUGIN_ID)
  await createNotes(page, { [course]: "---\nstatus: todo\n---\n", [other]: "---\nstatus: todo\n---\n", ...notes })
  await openTaskChute(page)
  return startChat(page, agent, other, otherPrompt)
}

async function openThreads(page: Page, name: string, otherId: string) {
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  const view = botView(page)
  await view.locator(`[data-project="${course}"] .bot-view__open`).click()
  const chat = view.locator(".project-conversation")
  await expect(chat.locator("strong")).toHaveText("講座サイト")
  const input = chat.getByRole("textbox")
  await input.fill(draft)
  const toggle = view.locator(".bot-view__threads-toggle")
  await expect(toggle).toHaveAttribute("aria-expanded", /^(true|false)$/)
  if (await toggle.getAttribute("aria-expanded") === "false") {
    await expect(toggle).toBeVisible()
    await toggle.click()
  }
  const panel = view.locator(".bot-view__side .tc-threads")
  const list = panel.locator(".tc-threads__list")
  const detail = panel.locator(".tc-threads__detail")
  async function checkIsolation() {
    await expect(input).toHaveValue(draft)
    await expect(chat.getByRole("log")).toBeEmpty()
    await expect(list.locator(".tc-threads__name")).toHaveText([name])
    await expect(panel).not.toContainText(otherReply)
    await expect(panel).not.toContainText(draft)
    expect(await live(page, otherId)).toBe(true)
  }
  await expect(list).toBeVisible()
  await checkIsolation()
  return { list, detail, checkIsolation }
}

test("project thread actions pin, unpin and resolve only the confirmed chat", async ({ obsidian: { page, vaultDir }, home }) => {
  const prompt = "視聴期限は？"
  const answer = "受講開始から90日です。"
  const agent = writeFakeAgent(home!, { readable: true, answersTo: { [otherPrompt]: otherReply, [prompt]: answer } })
  const otherId = await prepare(page, agent)
  const chatId = await startChat(page, agent, course, prompt)
  const { list, detail, checkIsolation } = await openThreads(page, prompt, otherId)
  const marks = path.join(vaultDir, "TaskChute/AI/Chats/marks")
  const saved = () => readJsonFile(path.join(marks, chatId + ".json"))
  const status = detail.locator(".tc-threads__status")
  await expect(list.locator(".tc-threads__resting .tc-threads__summary")).toHaveText(answer)
  await list.locator(".tc-threads__open").click()
  await detail.getByRole("button", { name: "ピン留め", exact: true }).click()
  await expect(status).toHaveText("ピン留め")
  expect(await saved()).toEqual({ version: 1, chatId, pinnedAt: expect.any(Number) })
  await checkIsolation()
  await capture(page, "thread-pinned")
  await detail.getByRole("button", { name: "ピン留めを外す", exact: true }).click()
  await expect(status).toHaveText("ひと区切り")
  expect(await saved()).toEqual({ version: 1, chatId })
  await expect(detail.locator(".tc-threads__entry > div")).toHaveText([prompt, answer])
  await checkIsolation()

  await detail.getByRole("button", { name: "解決", exact: true }).click()
  const confirm = page.locator(".taskchute-confirm-modal")
  await expect(confirm.locator("h3")).toHaveText("解決 · " + prompt)
  await expect(confirm.locator(".modal-message")).toContainText("実行中のAIを停止")
  await capture(page, "thread-resolve-confirm")
  expect(await live(page, chatId)).toBe(true)
  expect(await saved()).toEqual({ version: 1, chatId })
  await confirm.getByRole("button", { name: "解決", exact: true }).click()
  await expect(status).toHaveText("解決済み")
  expect(await saved()).toEqual({ version: 1, chatId, closedAt: expect.any(Number) })
  expect(await live(page, chatId)).toBe(false)
  expect(fs.existsSync(path.join(marks, otherId + ".json"))).toBe(false)
  await detail.getByRole("button", { name: "一覧に戻る" }).click()
  await expect(list.locator(".tc-threads__closed .tc-threads__name")).toBeVisible()
  await checkIsolation()
  await capture(page, "thread-resolved")
  expect(agent.messages().some(message => message.includes(draft))).toBe(false)
})

test("project thread actions reject a simulated permission request once", async ({ obsidian: { page }, home }) => {
  const prompt = "配色の見本を確認して。"
  const operation = "配色の見本をプレビュー"
  const answer = "プレビューは行いませんでした。"
  const agent = writeFakeAgent(home!, { answersTo: { [otherPrompt]: otherReply }, turns: [[{ ask: operation }, reply(answer)]] })
  const otherId = await prepare(page, agent)
  await startChat(page, agent, course, prompt)
  const { list, detail, checkIsolation } = await openThreads(page, prompt, otherId)
  await list.locator(".tc-threads__waiting .tc-threads__open").click()
  const request = detail.locator(".tc-threads__permission")
  await expect(request).toBeVisible()
  await expect(request.locator(".tc-threads__question")).toHaveText(operation)
  // The fake sends only a title. No operation is performed or eligible for approval.
  await expect(request.getByRole("button")).toHaveText(["許可しない"])
  expect(agent.answers()).toEqual([])
  await capture(page, "thread-permission-pending")
  await request.getByRole("button", { name: "許可しない", exact: true }).click()
  await expect(detail.locator(".tc-threads__entry > div")).toHaveText([prompt, answer])
  await expect(request).toHaveCount(0)
  await expect(detail.locator(".tc-threads__status")).toHaveText("ひと区切り")
  await checkIsolation()
  await capture(page, "thread-permission-rejected")
  expect(agent.answers()).toEqual(["reject"])
  expect(agent.messages()).toEqual([expect.stringContaining(otherPrompt), expect.stringContaining(prompt)])
})

test("project thread actions save the selected answer in the task question note", async ({ obsidian: { page, vaultDir }, home }) => {
  const name = "講座の募集日を決める"
  const task = `${TASK_FOLDER}/${name}.md`
  const taskId = "tc-task-course-date"
  const prompt = "募集開始日の候補を出して。"
  const answer = "月曜と水曜が候補です。"
  const agent = writeFakeAgent(home!, { answersTo: { [otherPrompt]: otherReply, [prompt]: answer } })
  const otherId = await prepare(page, agent, {
    [task]: [
      "---", "tags: [task]", `taskId: ${taskId}`, `target_date: "${await todayKey(page)}"`, "ai_task: true",
      "ai_task_host: claude", 'project: "[[講座サイト]]"', "---", "", "## Prompt", "", prompt, "",
    ].join("\n"),
  })
  await taskRow(page, task).locator(".play-stop-button").click()
  await expect(page.locator(".mod-right-split .ai-chat__reply")).toHaveText(answer, { timeout: 20_000 })
  const runId = agent.starts().find(start => start.taskId === taskId)?.runId
  if (!runId) throw new Error("Missing task run for the question")
  const question = "募集開始日はいつにしますか？"
  const options = ["月曜", "水曜"]
  const dedupeKey = JSON.stringify(["question", "task", taskId, runId, question])
  const itemId = "q-" + createHash("sha256").update(dedupeKey).digest("hex")
  const file = `TaskChute/AI/Items/${itemId}.md`
  const fields = {
    schemaVersion: 1, kind: "question", status: "needs_you", createdAt: new Date().toISOString(),
    itemId, dedupeKey, taskId, runId, question, options, recommend: options[0],
  }
  const yaml = Object.entries(fields).map(([key, value]) => key + ": " + JSON.stringify(value)).join("\n")
  await createNotes(page, { [file]: `---\n${yaml}\n---\n募集日を決めてから案内を送ります。\n` })
  const read = (): unknown => parse(fs.readFileSync(path.join(vaultDir, file), "utf8").split("---")[1])
  const { list, checkIsolation } = await openThreads(page, name, otherId)
  const choices = list.locator(".tc-threads__waiting").getByRole("group", { name: question })
  await expect(choices).toBeVisible()
  await expect(choices.getByRole("button")).toHaveText(options)
  expect(read()).toEqual(fields)
  await capture(page, "thread-question-pending")
  await choices.getByRole("button", { name: options[1], exact: true }).click()
  await expect(choices).toHaveCount(0)
  await expect(list.locator(".tc-threads__resting .tc-threads__name")).toHaveText(name)
  expect(read()).toEqual({ ...fields, status: "done", answer: options[1], answeredVia: "ui", answeredAt: expect.any(String) })
  await checkIsolation()
  await capture(page, "thread-question-answered")
  expect(agent.messages()).toEqual([expect.stringContaining(otherPrompt), expect.stringContaining(prompt)])
})
