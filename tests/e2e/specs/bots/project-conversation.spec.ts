import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute, processAlive } from "../../helpers/aiTask"
import { PROJECT, botView, makeBot } from "../../helpers/bots"
import { expectClearComposer } from "../../helpers/chatComposer"
import { reply, writeFakeAgent, type FakeStep } from "../../helpers/fakeAgent"

test.use({ isolatedHome: true, language: "ja" })

const question = "講座サイトの公開前に、まず何を確認すればいい？"
const answer = "よくある質問に、受講開始日と動画の視聴期限を載せましょう。"
const followUp = "視聴期限は受講開始から90日です。掲載文を一文でお願い。"
const continuation = "講座の動画は、受講開始日から90日間ご覧いただけます。"

async function openProject(page: Page, home: string, firstReply = answer, followUpWork = 0) {
  const steps: FakeStep[] = firstReply === markdown ? [
    reply("確認します。"),
    { update: { sessionUpdate: "tool_call", toolCallId: "read", title: "Read Guide.md", kind: "read", status: "completed" } },
  ] : []
  const agent = writeFakeAgent(home, { readable: true, turns: [[...steps, reply(firstReply)], [{ waitMs: followUpWork }, reply(continuation)]] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { bots: { runner: { stopHere(): Promise<void> } } }
    await plugin.bots.runner.stopHere()
  }, PLUGIN_ID)
  const view = botView(page)
  const row = view.locator(`.bot-view__row[data-project="${PROJECT}"]`)
  await row.locator(".bot-view__open").click()
  await expect(row.locator(".bot-view__open")).toHaveAttribute("aria-current", "page")
  return { view, row, agent }
}

async function expectBoard(view: Locator) {
  await expect(view.locator(".project-conversation")).toHaveCount(0)
  await expect(view.locator(".project-screen__title")).toHaveText("📁 Course site")
  await expect(view.locator(".project-screen__column")).toHaveCount(4)
  await expect(view.locator(".project-screen__card", { hasText: "Add the FAQ" })).toBeVisible()
}

const capture = (view: Locator, name: string) =>
  view.screenshot({ path: test.info().outputPath(name + ".png"), animations: "disabled" })

const sendButton = (chat: Locator) => chat.locator(".ai-chat__composer").getByRole("button", { name: "送信", exact: true })

async function expectReplyFinished(chat: Locator) {
  await expect(chat.getByRole("button", { name: "停止", exact: true })).toBeHidden()
  await expect(sendButton(chat)).toBeDisabled()
  await expectClearComposer(chat)
}

test.describe("Comparison on the previous build", () => {
  test.skip(process.env.TASKCHUTE_E2E_PROJECT_BEFORE !== "1", "Only for capturing the previous project board")

  test("before: clicking a project opens its board", async ({ obsidian: { page }, home }) => {
    const { view, agent } = await openProject(page, home!)
    await expectBoard(view)
    await capture(view, "before")
    expect(agent.starts()).toEqual([])
    expect(agent.messages()).toEqual([])
  })
})

test("the central project conversation continues after viewing details", async ({ obsidian: { page }, home }) => {
  const { view, row, agent } = await openProject(page, home!)
  const chat = view.locator(".project-conversation")
  const input = chat.getByRole("textbox")
  const send = sendButton(chat)
  const history = chat.getByRole("log").locator(".ai-chat__item")
  await expect(view.locator(".project-screen")).toHaveCount(0)
  await expect(chat.locator("strong")).toHaveText("Course site")
  await expect(input).toBeEditable()
  await expect(send).toBeInViewport()
  await expect(send).toBeDisabled()
  await expect(history).toHaveCount(0)
  await capture(view, "open")
  expect(agent.starts()).toEqual([])
  await input.fill(question)
  await expect(send).toBeEnabled()
  expect(agent.starts()).toEqual([])
  expect(agent.messages()).toEqual([])
  await send.click()
  await expect(history).toHaveText([question, answer])
  await expectReplyFinished(chat)
  await expect(history.last()).toBeInViewport()
  await expect(input).toHaveValue("")
  await capture(view, "reply")
  expect(agent.starts()).toHaveLength(1)
  expect(agent.messages()).toEqual([expect.stringContaining(question)])

  await row.hover()
  await row.locator(".bot-view__more").click()
  await page.locator(".menu .menu-item-title", { hasText: /^プロジェクトの詳細$/ }).click()
  await expectBoard(view)
  await capture(view, "details")

  await row.locator(".bot-view__open").click()
  await expect(view.locator(".project-screen")).toHaveCount(0)
  await expect(history).toHaveText([question, answer])
  await expect(input).toBeEditable()
  await expect(input).toHaveValue("")
  await capture(view, "reopened")
  expect(agent.starts()).toHaveLength(1)
  expect(agent.messages()).toHaveLength(1)
  await input.fill(followUp)
  await send.click()
  await expect(history).toHaveText([question, answer, followUp, continuation])
  await expectReplyFinished(chat)
  await expect(history.last()).toBeInViewport()
  await expect(input).toHaveValue("")
  await capture(view, "continued")

  await view.locator(".bot-view__row[data-bot] .bot-view__open").click()
  const homeRow = view.locator(".bot-view__home")
  const homeChat = view.locator(".ai-chat")
  await expect(homeRow).toHaveCount(1)
  await expect(homeChat.locator(".ai-chat__input")).toBeVisible()
  await expect(homeChat.locator(".ai-chat__input")).toHaveValue("")
  await expect(view.locator(".bot-view__chat:not(.bot-view__home), .ai-chat__item")).toHaveCount(0)
  for (const text of [question, answer, followUp, continuation]) {
    await expect(homeRow).not.toContainText(text)
    await expect(homeChat).not.toContainText(text)
  }
  await page.keyboard.press("ControlOrMeta+p")
  await page.locator(".prompt-input:visible").fill("AI の会話を開く")
  await page.locator(".suggestion-item:visible", { hasText: "AI の会話を開く" }).first().click()
  const right = page.locator(".mod-right-split .ai-chat")
  await expect(right.locator(".ai-chat__list-message")).toBeVisible()
  await expect(right.locator(".ai-chat__list-message")).toHaveText("この保管庫で動かした会話はまだありません。")
  await expect(right.locator(".ai-chat__row, .ai-chat__item")).toHaveCount(0)
  expect(agent.starts()).toHaveLength(1)
  expect(agent.messages()).toEqual([expect.stringContaining(question), expect.stringContaining(followUp)])
  const sessions = agent.received().filter(entry => entry.method === "session/prompt").map(entry => entry.params.sessionId)
  expect(sessions[0]).toBeTruthy()
  expect(sessions[1]).toBe(sessions[0])
})

const markdown = [
  "## 公開までの手順", "", "- 受講開始日を決める", "- 視聴期限を示す", "",
  "公開前に確認  ", "公開後に案内", "",
  "```text", "days = 90", "```", "",
  "| 項目 | 期限 |", "| --- | --- |", "| 動画 | 90日 |",
].join("\n")

async function expectStructuredReply(body: Locator) {
  await expect(body.locator("h2")).toHaveText("公開までの手順")
  await expect(body.locator("li")).toHaveText(["受講開始日を決める", "視聴期限を示す"])
  await expect(body.locator("p", { hasText: "公開前に確認" }).locator("br")).toHaveCount(1)
  await expect(body.locator("pre code")).toHaveText("days = 90")
  await expect(body.locator("tbody td")).toHaveText(["動画", "90日"])
}

test("the central project conversation renders a structured reply", async ({ obsidian: { page }, home }) => {
  const { view, agent } = await openProject(page, home!, markdown)
  const chat = view.locator(".project-conversation")
  await chat.getByRole("textbox").fill(question)
  await sendButton(chat).click()
  await expectStructuredReply(chat.getByRole("log").locator(".ai-chat__reply"))
  await expectReplyFinished(chat)
  await expect(chat.locator(".ai-chat__work > summary")).toHaveText("作業 1件")
  await expect(chat.locator(".ai-chat__item-actions button")).toHaveCount(1)
  await capture(view, "markdown")
  expect(agent.messages()).toEqual([expect.stringContaining(question)])
})

test("count live fake AI processes after replies in three projects", async ({ obsidian: { page }, home }) => {
  const projects = [
    { name: "講座サイト", prompt: "公開前の確認事項は？", response: "受講期限の記載を確認しましょう。" },
    { name: "会報", prompt: "次号の特集は？", response: "受講者の体験談を掲載しましょう。" },
    { name: "体験会", prompt: "当日配るものは？", response: "演習用のワークシートを用意しましょう。" },
  ]
  const agent = writeFakeAgent(home!, { answersTo: Object.fromEntries(projects.map(p => [p.prompt, p.response])) })
  await enableAiTasks(page, agent.cli)
  await page.setViewportSize({ width: 1440, height: 900 })
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  const view = botView(page)
  const modal = page.locator(".project-edit-modal")
  for (const { name } of projects) {
    await view.locator(".bot-view__heading").getByRole("button", { name: "プロジェクトを作成", exact: true }).click()
    await modal.locator(".project-edit-title").fill(name)
    await modal.getByRole("button", { name: "作成", exact: true }).click()
    await expect(modal).toBeHidden()
  }
  const chat = view.locator(".project-conversation")
  for (const { name, prompt, response } of projects) {
    await view.locator(".bot-view__row[data-project]", { hasText: name }).locator(".bot-view__open").click()
    await expect(chat.locator("strong")).toHaveText(name)
    await expect(chat.getByRole("log")).toBeEmpty()
    await chat.getByRole("textbox").fill(prompt)
    await sendButton(chat).click()
    await expect(chat.getByRole("log").locator(".ai-chat__item")).toHaveText([prompt, response])
    await expectReplyFinished(chat)
  }
  const events = agent.received()
  const pids = new Set(events.filter(e => e.method === "started").map(e => Number(e.params.pid)))
  expect(pids.size).toBeGreaterThan(0)
  expect([...pids].every(pid => Number.isSafeInteger(pid) && pid > 0)).toBe(true)
  const alive = [...pids].filter(processAlive).length
  expect(agent.messages()).toEqual(projects.map(p => expect.stringContaining(p.prompt)))
  const sessions = events.filter(e => e.method === "session/prompt").map(e => e.params.sessionId)
  expect(sessions.every(id => typeof id === "string" && id.length > 0)).toBe(true)
  expect(new Set(sessions).size).toBe(3)
  console.log(alive)
})

test("copy the previous draft after recreating a project with the same name", async ({ obsidian: { page }, home }) => {
  const agent = writeFakeAgent(home!)
  await enableAiTasks(page, agent.cli)
  await page.setViewportSize({ width: 1440, height: 900 })
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  const view = botView(page)
  const name = "春の体験会"
  const row = view.locator(".bot-view__row[data-project]", { hasText: name })
  const chat = view.locator(".project-conversation")
  const input = chat.getByRole("textbox")
  async function createAndOpen() {
    await view.locator(".bot-view__heading").getByRole("button", { name: "プロジェクトを作成", exact: true }).click()
    const modal = page.locator(".project-edit-modal")
    await modal.locator(".project-edit-title").fill(name)
    await modal.getByRole("button", { name: "作成", exact: true }).click()
    await expect(modal).toBeHidden()
    await row.locator(".bot-view__open").click()
    await expect(chat.locator("strong")).toHaveText(name)
  }

  await createAndOpen()
  const originalPath = await row.getAttribute("data-project")
  const draft = "受付は午前九時からです。"
  await input.fill(draft)
  await expect(input).toHaveValue(draft)
  await row.hover()
  await row.locator(".bot-view__more").click()
  await page.locator(".menu .menu-item-title", { hasText: /^削除$/ }).click()
  await page.locator(".taskchute-confirm-modal").getByRole("button", { name: "削除する", exact: true }).click()
  await expect(row).toHaveCount(0)
  await expect(chat).toHaveCount(0)

  await createAndOpen()
  expect(originalPath).toBeTruthy()
  expect(await row.getAttribute("data-project")).toBe(originalPath)
  await chat.getByRole("button", { name: "新しい会話を始める", exact: true }).click()
  await expect(input).toBeEditable()
  await expect(input).toHaveValue("")
  // Replace any clipboard text from a previous run before testing Copy.
  const search = view.getByRole("searchbox", { name: "プロジェクトを検索" })
  await search.fill(name)
  await search.press("ControlOrMeta+a")
  await search.press("ControlOrMeta+c")
  await search.fill("")
  const previous = chat.locator(".ai-chat__messages details")
  await previous.locator("summary", { hasText: /^前の会話$/ }).click()
  const text = previous.getByText(draft, { exact: true })
  await expect(text).toBeVisible()
  await expect(input).toHaveValue("")
  await text.scrollIntoViewIfNeeded()
  const { left, right, y } = await text.evaluate(el => {
    const range = document.createRange()
    range.setStart(el, 0)
    range.setEnd(el, el.childNodes.length)
    const rect = range.getBoundingClientRect()
    return { left: rect.left + 1, right: rect.right - 1, y: rect.top + rect.height / 2 }
  })
  await page.mouse.move(left, y)
  await page.mouse.down()
  await page.mouse.move(right, y, { steps: 16 })
  await page.mouse.up()
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(draft)
  await page.keyboard.press("ControlOrMeta+c")
  await expect(input).toHaveValue("")
  await search.click()
  await page.keyboard.press("ControlOrMeta+v")
  await expect(search).toHaveValue(draft)
  await expect(input).toHaveValue("")
  await expect(chat.getByRole("log")).toBeEmpty()
  expect(agent.messages()).toEqual([])
  expect(agent.starts()).toEqual([])
})

async function openThreadForReply(page: Page, home: string, work = 0, firstReply = answer) {
  const { view, agent } = await openProject(page, home, firstReply, work)
  const middle = view.locator(".project-conversation").getByRole("textbox")
  await middle.fill("真ん中の書きかけ")
  await page.evaluate(async ({ id, project, prompt }) => {
    const { aiTaskManager } = window.app.plugins.plugins[id] as {
      aiTaskManager: { startAgentSession(options: Record<string, string>): Promise<unknown> }
    }
    const cwd = (window.app.vault.adapter as unknown as { getBasePath(): string }).getBasePath()
    await aiTaskManager.startAgentSession({ project, host: "claude", name: "Review", cwd, prompt })
  }, { id: PLUGIN_ID, project: PROJECT, prompt: question })
  const resting = view.locator(".tc-threads__list .tc-threads__resting")
  await expect(resting.locator(".tc-threads__open")).toHaveCount(1)
  if (!await resting.evaluate(el => el.hasAttribute("open"))) await resting.locator("summary").click()
  await resting.locator(".tc-threads__open").click()
  const thread = view.locator(".tc-threads__detail")
  if (firstReply === answer) {
    await expect(thread.locator(".ai-chat__reply")).toContainText(answer)
    expect(agent.messages()).toHaveLength(1)
  }
  return { view, middle, thread, agent }
}

test("the project thread renders a structured reply", async ({ obsidian: { page }, home }) => {
  const { view, thread, agent } = await openThreadForReply(page, home!, 0, markdown)
  await expectStructuredReply(thread.locator(".ai-chat__reply"))
  await expectReplyFinished(thread)
  await expect(thread.locator(".ai-chat__work > summary")).toHaveText("作業 1件")
  await expect(thread.locator(".ai-chat__item-actions button")).toHaveCount(1)
  await expect(thread.locator(".view-header")).toBeHidden()
  await capture(view, "thread-markdown")
  expect(agent.messages()).toEqual([expect.stringContaining(question)])
})

test("reply in the thread, return to the list and keep the central draft", async ({ obsidian: { page }, home }) => {
  const { middle, thread, agent } = await openThreadForReply(page, home!)
  await thread.getByPlaceholder("スレッドで返信").fill(followUp)
  await sendButton(thread).click()
  await expect(thread.locator(".ai-chat__reply").last()).toContainText(continuation)
  await thread.locator(".tc-threads__back").click()
  await expect(thread).toHaveCount(0)
  await expect(middle).toHaveValue("真ん中の書きかけ")
  expect(agent.messages()).toEqual([expect.stringContaining(question), expect.stringContaining(followUp)])
})

test("a resolved thread returns to working after the reply reaches the agent", async ({ obsidian: { page }, home }) => {
  const { thread, agent } = await openThreadForReply(page, home!, 3000)
  await thread.locator(".tc-threads__menu summary").click()
  await thread.locator(".tc-threads__resolve").click()
  await page.locator(".taskchute-confirm-modal").getByRole("button", { name: "解決", exact: true }).click()
  const state = thread.locator(".tc-threads__status")
  await expect(state).toHaveText("解決済み")
  await thread.getByPlaceholder("スレッドで返信").fill(followUp)
  await expect(state).toHaveText("解決済み")
  await sendButton(thread).click()
  await expect(state).toHaveText("作業中")
  await expect(thread.locator(".ai-chat__reply").last()).toContainText(continuation)
  await expect(state).toHaveText("ひと区切り")
  // The question is the only prompt before resolving. Learning from it starts a separate session.
  const prompts = agent.received().filter(entry => entry.method === "session/prompt")
  const threadId = prompts[0]?.params.sessionId
  const memory = /^You look after the memory of the project/
  const messages: string[] = []
  for (const { params } of prompts) {
    expect(params.sessionId).toMatch(/\S/)
    const text = (params.prompt as { type: string; text?: string }[])
      .filter(block => block.type === "text")
      .map(block => block.text)
      .join("\n")
    if (params.sessionId === threadId) {
      expect(text).not.toMatch(memory)
      messages.push(text)
    } else {
      expect(text).toMatch(memory)
    }
  }
  expect(messages).toEqual([expect.stringContaining(question), expect.stringContaining(followUp)])
})
