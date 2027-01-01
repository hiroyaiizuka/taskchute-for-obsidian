// LEV-854: keep the chat composer and send button in view across narrow, stacked, wide, and short Bot screens.
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { PROJECT, botView, makeBot } from "../../helpers/bots"
import { expectClearComposer } from "../../helpers/chatComposer"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

test.use({ isolatedHome: true, language: "ja" })

const PAST_ONE = "先週の議事録を整理する"
const PAST_TWO = "公開前の案内文を見直す"
const LONG_PROMPT = "公開までの確認項目を詳しく並べてください"
const PROJECT_PROMPT = "講座サイトの進行状況をまとめてください"
const THREAD_PROMPT = "FAQ の草案を確認してください"
const LONG_REPLY = Array.from(
  { length: 36 },
  (_, index) => `${index + 1}. 確認項目 ${index + 1}: 受講開始日・視聴期限・案内メール・質問受付の導線を点検します。`,
).join("\n\n")

type WidthMode = "420" | "580" | "wide"

async function openRightChatSidebar(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const workspace = window.app.workspace as unknown as {
      leftSplit: { collapse(): void }
      rightSplit: { collapsed: boolean; expand(): void; setSize(width: number): void }
      getRightLeaf(split: boolean): { setViewState(state: object): Promise<void> }
      revealLeaf(leaf: object): Promise<void>
    }
    workspace.leftSplit.collapse()
    if (workspace.rightSplit.collapsed) workspace.rightSplit.expand()
    workspace.rightSplit.setSize(300)
    // Asking for a leaf again would add a second chat beside the first.
    if (document.querySelector(".mod-right-split .ai-chat")) return
    const leaf = workspace.getRightLeaf(false)
    await leaf.setViewState({ type: "taskchute-ai-chat", active: true })
    await workspace.revealLeaf(leaf)
  })
}

async function setScreenMode(page: Page, view: Locator, mode: WidthMode, height: number): Promise<void> {
  if (mode === "580") {
    await page.setViewportSize({ width: 940, height })
    await openRightChatSidebar(page)
    await expect(page.locator(".mod-right-split .ai-chat")).toBeVisible()
    const sample = (await view.boundingBox())!
    const chrome = Math.max(0, 940 - Math.round(sample.width))
    await page.setViewportSize({ width: 580 + chrome, height })
    await expect.poll(async () => {
      const box = await view.boundingBox()
      return box ? Math.round(box.width) : 0
    }).toBeLessThanOrEqual(600)
    await expect(view.locator(".bot-view__body")).toHaveCSS("flex-direction", "column")
    return
  }
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as {
      leftSplit: { collapse(): void }
      rightSplit: { collapse(): void }
    }
    workspace.leftSplit.collapse()
    workspace.rightSplit.collapse()
  })
  await page.setViewportSize({ width: mode === "420" ? 420 : 1440, height })
  await expect(view.locator(".bot-view__body")).toHaveCSS("flex-direction", mode === "420" ? "column" : "row")
}

async function expectComposerInsideScreen(page: Page, view: Locator, chat: Locator, label: string): Promise<void> {
  const composer = chat.locator(".ai-chat__composer")
  const send = composer.locator(".ai-chat__send")
  await expect(composer, label).toBeVisible()
  await expect(send, label).toBeVisible()
  await expect(send, label).toBeInViewport()
  await expectClearComposer(chat)

  const viewport = page.viewportSize()!
  const [viewBox, mainBox, composerBox, sendBox] = await Promise.all([
    view.boundingBox(),
    view.locator(".bot-view__main").boundingBox(),
    composer.boundingBox(),
    send.boundingBox(),
  ])
  expect(viewBox, label).not.toBeNull()
  expect(mainBox, label).not.toBeNull()
  expect(composerBox, label).not.toBeNull()
  expect(sendBox, label).not.toBeNull()

  const screenBottom = Math.min(viewport.height, viewBox!.y + viewBox!.height, mainBox!.y + mainBox!.height)
  expect(composerBox!.y, `${label}: composer top`).toBeGreaterThanOrEqual(mainBox!.y)
  expect(composerBox!.y + composerBox!.height, `${label}: composer bottom`).toBeLessThanOrEqual(screenBottom + 0.5)
  expect(sendBox!.y, `${label}: send top`).toBeGreaterThanOrEqual(composerBox!.y - 0.5)
  expect(sendBox!.y + sendBox!.height, `${label}: send bottom`).toBeLessThanOrEqual(screenBottom + 0.5)
}

test.describe("Keep the chat composer in view", () => {
  test("the composer bottom and send button stay inside the screen across widths, heights, history, and conversations", async ({
    obsidian: { page },
    home,
  }) => {
    test.setTimeout(240_000)
    const agent = writeFakeAgent(home!, {
      readable: true,
      answersTo: {
        [PAST_ONE]: "議事録を整理しました。",
        [PAST_TWO]: "案内文を見直しました。",
        [LONG_PROMPT]: LONG_REPLY,
        [PROJECT_PROMPT]: LONG_REPLY,
        [THREAD_PROMPT]: "草案を確認しました。",
      },
    })
    await enableAiTasks(page, agent.cli)
    await makeBot(page)
    await page.evaluate(async (id) => {
      const plugin = window.app.plugins.plugins[id] as { bots: { runner: { stopHere(): Promise<void> } } }
      await plugin.bots.runner.stopHere()
    }, PLUGIN_ID)

    await createNotes(page, {
      "Projects/Newsletter.md": "---\nstatus: in-progress\n---\n",
      "Projects/Workshop.md": "---\nstatus: in-progress\n---\n",
      "Projects/Archive review.md": "---\nstatus: in-progress\n---\n",
      "Projects/Spring launch.md": "---\nstatus: in-progress\n---\n",
    })

    const view = botView(page)
    const botChat = view.locator(".bot-view__columns > .workspace-leaf-content .ai-chat__chat")

    for (const prompt of [PAST_ONE, PAST_TWO]) {
      await view.locator(".ai-chat__new").click()
      await page.locator(".menu-item", { hasText: "Claude" }).first().click()
      await botChat.locator("textarea.ai-chat__input").fill(prompt)
      await botChat.locator("textarea.ai-chat__input").press("Enter")
      await expect(botChat.locator(".ai-chat__reply")).toHaveCount(1)
      await view.locator(".bot-view__chat-line", { hasText: prompt }).locator(".bot-view__chat-close").click()
    }

    await view.locator(".ai-chat__new").click()
    await page.locator(".menu-item", { hasText: "Claude" }).first().click()
    await botChat.locator("textarea.ai-chat__input").fill(LONG_PROMPT)
    await botChat.locator("textarea.ai-chat__input").press("Enter")
    await expect(botChat.locator(".ai-chat__reply")).toContainText("確認項目 36")

    const historyToggle = view.locator(".bot-view__all-chats")
    const homeRow = view.locator(".bot-view__home")
    const longRow = view.locator(".bot-view__chat-line", { hasText: LONG_PROMPT }).locator(".bot-view__chat")

    for (const mode of ["420", "580", "wide"] as const) {
      for (const height of [950, 600] as const) {
        await setScreenMode(page, view, mode, height)

        // Short conversation, history closed.
        if ((await historyToggle.getAttribute("aria-expanded")) === "true") await historyToggle.click()
        await homeRow.click()
        await expect(homeRow).toHaveAttribute("aria-current", "true")
        await expectComposerInsideScreen(page, view, botChat, `bot short ${mode}x${height}`)

        // History opened in the left list.
        await historyToggle.click()
        await expect(historyToggle).toHaveAttribute("aria-expanded", "true")
        await expect(view.locator(".bot-view__history-chat")).toHaveCount(2)
        await expectComposerInsideScreen(page, view, botChat, `bot history ${mode}x${height}`)

        // Long conversation with history still open: only the inner message pane scrolls.
        await longRow.click()
        await expect(longRow).toHaveAttribute("aria-current", "true")
        await expectComposerInsideScreen(page, view, botChat, `bot long ${mode}x${height}`)
        const scrolling = await view.evaluate((el) => {
          const body = el.querySelector<HTMLElement>(".bot-view__body")!
          const messages = el.querySelector<HTMLElement>(".bot-view__columns > .workspace-leaf-content .ai-chat__messages")!
          return {
            bodyOverflow: body.scrollHeight - body.clientHeight,
            messagesOverflow: messages.scrollHeight - messages.clientHeight,
          }
        })
        expect(scrolling.bodyOverflow, `body does not scroll as one page at ${mode}x${height}`).toBeLessThanOrEqual(1)
        expect(scrolling.messagesOverflow, `messages scroll internally at ${mode}x${height}`).toBeGreaterThan(0)
      }
    }

    // Very short height (such as a shrunk window or mobile keyboard): the list shrinks first and the composer stays visible.
    await setScreenMode(page, view, "420", 380)
    await expectComposerInsideScreen(page, view, botChat, "bot very short 420x380")

    // Project conversation, right thread drawer, and narrow project board comments button (7cad90098).
    await setScreenMode(page, view, "wide", 950)
    const projectRow = view.locator(`.bot-view__row[data-project="${PROJECT}"]`)
    await projectRow.locator(".bot-view__open").click()
    const projectChat = view.locator(".project-conversation")
    await projectChat.getByRole("textbox").fill(PROJECT_PROMPT)
    await projectChat.locator(".ai-chat__send").click()
    await expect(projectChat.getByRole("log").locator(".ai-chat__reply")).toContainText("確認項目 36")

    await page.evaluate(
      async ({ id, project, prompt }) => {
        const { aiTaskManager } = window.app.plugins.plugins[id] as {
          aiTaskManager: { startAgentSession(options: Record<string, string>): Promise<unknown> }
        }
        const cwd = (window.app.vault.adapter as unknown as { getBasePath(): string }).getBasePath()
        await aiTaskManager.startAgentSession({ project, host: "claude", name: "FAQ review", cwd, prompt })
      },
      { id: PLUGIN_ID, project: PROJECT, prompt: THREAD_PROMPT },
    )
    const resting = view.locator(".tc-threads__list .tc-threads__resting")
    await expect(resting.locator(".tc-threads__open")).toHaveCount(1)

    for (const mode of ["420", "580", "wide"] as const) {
      await setScreenMode(page, view, mode, 600)
      await expectComposerInsideScreen(page, view, projectChat, `project conversation ${mode}x600`)

      if (mode !== "wide") await view.locator(".bot-view__threads-toggle").click()
      if ((await view.locator(".tc-threads__detail").count()) === 0) {
        if (!(await resting.evaluate((el) => el.hasAttribute("open")))) await resting.locator("summary").click()
        await resting.locator(".tc-threads__open").click()
      }
      const thread = view.locator(".tc-threads__detail")
      await expect(thread.locator(".ai-chat__reply")).toContainText("草案を確認しました。")
      await expectComposerInsideScreen(page, view, thread, `right thread ${mode}x600`)
      if (mode !== "wide") await view.locator(".bot-view__close-side").click()
    }

    // Narrow project details board keeps the floating comments button on screen (7cad90098).
    await setScreenMode(page, view, "420", 600)
    await projectRow.hover()
    await projectRow.locator(".bot-view__more").click()
    await page.locator(".menu .menu-item-title", { hasText: /^プロジェクトの詳細$/ }).click()
    const commentsButton = view.locator(".project-screen-frame > .taskchute-day-comments-button")
    await expect(commentsButton).toBeVisible()
    await expect(commentsButton).toBeInViewport()
  })
})
