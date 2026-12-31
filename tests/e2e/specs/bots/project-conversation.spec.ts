import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { PROJECT, botView, makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

test.use({ isolatedHome: true, language: "ja" })

const question = "講座サイトの公開前に、まず何を確認すればいい？"
const answer = "よくある質問に、受講開始日と動画の視聴期限を載せましょう。"
const followUp = "視聴期限は受講開始から90日です。掲載文を一文でお願い。"
const continuation = "講座の動画は、受講開始日から90日間ご覧いただけます。"

async function openProject(page: Page, home: string) {
  const agent = writeFakeAgent(home, { readable: true, turns: [[reply(answer)], [reply(continuation)]] })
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
  const send = chat.getByRole("button", { name: "送信", exact: true })
  const history = chat.getByRole("log").locator(".ai-chat__item")
  const stop = chat.getByRole("button", { name: "停止", exact: true })
  await expect(view.locator(".project-screen")).toHaveCount(0)
  await expect(chat.locator("strong")).toHaveText("Course site")
  await expect(input).toBeEditable()
  await expect(send).toBeInViewport()
  await expect(history).toHaveCount(0)
  await capture(view, "open")
  expect(agent.starts()).toEqual([])
  await input.fill(question)
  expect(agent.starts()).toEqual([])
  expect(agent.messages()).toEqual([])
  await send.click()
  await expect(history).toHaveText([question, answer])
  await expect(stop).toBeHidden()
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
  await expect(stop).toBeHidden()
  await expect(history.last()).toBeInViewport()
  await expect(input).toHaveValue("")
  await capture(view, "continued")

  await view.locator(".bot-view__row[data-bot] .bot-view__open").click()
  await expect(view.getByRole("button", { name: "Bot に話しかける" })).toBeVisible()
  await expect(view.locator(".bot-view__chat, .ai-chat__item")).toHaveCount(0)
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
