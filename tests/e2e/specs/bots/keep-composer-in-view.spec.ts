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

const COMMANDS = Array.from({ length: 12 }, (_, index) => ({ name: `check-${index + 1}`, description: `Checks part ${index + 1}` }))

const NOTES = [1, 2, 3].map((part) => `講座サイトの進行状況と確認項目をまとめた長い名前のノート ${part}`)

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

/** Before the layout is looked at, so a failure tells the width, or that the screen is not shown. */
async function expectWidth(view: Locator, narrow: boolean): Promise<void> {
  await expect(view).toBeVisible()
  const width = expect.poll(async () => Math.round((await view.boundingBox())?.width ?? 0), "width of the Bot screen")
  if (narrow) await width.toBeLessThanOrEqual(600)
  else await width.toBeGreaterThan(600)
}

async function setScreenMode(page: Page, view: Locator, mode: WidthMode, height: number): Promise<void> {
  if (mode === "580") {
    await page.setViewportSize({ width: 940, height })
    await openRightChatSidebar(page)
    await expect(page.locator(".mod-right-split .ai-chat")).toBeVisible()
    const sample = (await view.boundingBox())!
    const chrome = Math.max(0, 940 - Math.round(sample.width))
    await page.setViewportSize({ width: 580 + chrome, height })
    await expectWidth(view, true)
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
  await expectWidth(view, mode === "420")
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

async function expectListScrollsFirstToLastAndClicksLast(view: Locator, label: string): Promise<string> {
  const listHeight = await view.locator(".bot-view__list").evaluate((el) => el.clientHeight)
  expect(listHeight, `${label}: desktop list keeps at least one row`).toBeGreaterThanOrEqual(26)

  const firstButton = view.locator(".bot-view__row .bot-view__open").first()
  await firstButton.click({ trial: true })
  await expect(firstButton, `${label}: first row visible`).toBeVisible()
  await expect(firstButton, `${label}: first row in viewport`).toBeInViewport()

  const projectRows = view.locator(".bot-view__row[data-project]")
  const count = await projectRows.count()
  let lastRow = projectRows.last()
  let lastPath = (await lastRow.getAttribute("data-project"))!
  if (lastPath === PROJECT && count > 1) {
    lastRow = projectRows.nth(count - 2)
    lastPath = (await lastRow.getAttribute("data-project"))!
  }
  const lastButton = lastRow.locator(".bot-view__open")
  await lastButton.click({ trial: true })
  await expect(lastButton, `${label}: last row visible`).toBeVisible()
  await expect(lastButton, `${label}: last row in viewport`).toBeInViewport()
  await lastButton.click()
  const expectedTitle = lastPath.replace(/^Projects\/|\.md$/g, "")
  await expect(view.locator(".project-conversation strong"), `${label}: last row click opens project`).toHaveText(expectedTitle)
  return expectedTitle
}

async function setMobileClasses(page: Page, enabled: boolean): Promise<void> {
  // app.emulateMobile(true) sets Platform.isDesktop = false and turns off local CLI AI tasks (availability.ts).
  // On the frame of this screen, not on the body: there Obsidian takes them as well, and this screen lost its narrow layout.
  // So what looks at the body, such as the gap under the input, keeps its desktop size here.
  await page.evaluate((on) => {
    const frame = document.querySelector('.workspace-leaf-content[data-type="taskchute-bot"]')!
    frame.classList.toggle("is-mobile", on)
    frame.classList.toggle("is-phone", on)
    // The mobile app has no status bar.
    document.querySelector<HTMLElement>(".status-bar")?.style.setProperty("display", on ? "none" : "")
    window.dispatchEvent(new Event("resize"))
  }, enabled)
}

/** However long the draft is, the send button stays inside the screen and can be clicked. */
async function expectDraftsKeepSend(page: Page, view: Locator, chat: Locator, label: string): Promise<void> {
  const input = chat.locator("textarea.ai-chat__input")
  for (const lines of [1, 6, 12]) {
    await input.fill(Array.from({ length: lines }, (_, index) => `下書き ${index + 1}`).join("\n"))
    await expectComposerInsideScreen(page, view, chat, `${label}, draft of ${lines}`)
    await chat.locator(".ai-chat__send").click({ trial: true })
    expect((await input.boundingBox())!.height, `${label}, draft of ${lines}: a line in sight`).toBeGreaterThanOrEqual(24)
  }
  await input.fill("")
}

/** Notes that take more than a row scroll in themselves: a line to write in and the send button stay. */
async function expectNotesKeepSend(page: Page, view: Locator, chat: Locator, label: string): Promise<void> {
  const input = chat.locator("textarea.ai-chat__input")
  const notes = chat.locator(".ai-chat__attachments .ai-chat__attachment-name")
  for (const [index, name] of NOTES.entries()) {
    // The list stays closed for an "@" that is done with. Typing passes an empty box; filling it over does not.
    await input.fill("")
    await input.fill(`@${name}`)
    await expect(chat.locator(".ai-chat__slash:not(.is-hidden) .is-selected .ai-chat__slash-title"), label).toHaveText(name)
    await input.press("Enter")
    await expect(notes, label).toHaveCount(index + 1)
  }
  await input.fill("ノートを見てください")
  await expectComposerInsideScreen(page, view, chat, `${label}, three notes`)
  await chat.locator(".ai-chat__send").click({ trial: true })
  expect((await input.boundingBox())!.height, `${label}, three notes: a line in sight`).toBeGreaterThanOrEqual(28)
  for (let left = NOTES.length; left > 0; left -= 1) {
    await chat.locator(".ai-chat__attachments button").last().click()
    await expect(notes, label).toHaveCount(left - 1)
  }
  await input.fill("")
}

/** The row that is chosen first and the close button are in sight over the input; the rest scrolls in the menu. */
async function expectCommandsInView(view: Locator, chat: Locator, label: string): Promise<void> {
  const input = chat.locator("textarea.ai-chat__input")
  await input.fill("/")
  const menu = chat.locator(".ai-chat__slash:not(.is-hidden)")
  const rows = menu.locator(".ai-chat__slash-row")
  await expect(rows.nth(COMMANDS.length - 1), label).toBeAttached()
  await expect(rows.first(), label).toHaveClass(/is-selected/)
  for (const [name, part] of [["first row", rows.first()], ["close button", menu.locator(".ai-chat__slash-close")]] as const) {
    await expect(part, `${label}: ${name}`).toBeInViewport({ ratio: 0.95 })
    await part.click({ trial: true })
  }
  const [menuBox, mainBox] = [(await menu.boundingBox())!, (await view.locator(".bot-view__main").boundingBox())!]
  expect(menuBox.y, `${label}: menu top`).toBeGreaterThanOrEqual(mainBox.y)
  await rows.last().click({ trial: true })
  await expect(rows.last(), `${label}: last row`).toBeInViewport({ ratio: 0.95 })
  await input.press("Escape")
  await expect(menu, label).toHaveCount(0)
  await input.fill("")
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

    // Very short height (such as a shrunk window): the list shrinks first and the composer stays visible.
    await setScreenMode(page, view, "420", 380)
    await expectComposerInsideScreen(page, view, botChat, "bot very short 420x380")

    // Prepare project conversation and right thread at wide 950 first.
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

    // Desktop 420x400 across Bot chat, project conversation, and right thread:
    // composer stays visible, Bot messages are about 120px, and the list keeps >= 26px and scrolls from first to last row to click.
    await setScreenMode(page, view, "420", 400)
    const botRowButton = view.locator(".bot-view__row[data-bot] .bot-view__open").first()
    await botRowButton.click()
    await expectComposerInsideScreen(page, view, botChat, "bot desktop 420x400")
    const botMessagesBox = await botChat.locator(".ai-chat__messages").boundingBox()
    expect(botMessagesBox, "bot desktop 420x400 messages box").not.toBeNull()
    // About 120px: the list keeps its row first.
    expect(botMessagesBox!.height, "bot desktop 420x400 messages height").toBeGreaterThanOrEqual(110)
    await expectListScrollsFirstToLastAndClicksLast(view, "bot desktop 420x400")

    // Project conversation at desktop 420x400.
    await projectRow.locator(".bot-view__open").click()
    await expect(projectChat.locator("strong")).toHaveText("Course site")
    await expectComposerInsideScreen(page, view, projectChat, "project desktop 420x400")
    await expectListScrollsFirstToLastAndClicksLast(view, "project desktop 420x400")

    // Right thread at desktop 420x400.
    await projectRow.locator(".bot-view__open").click()
    await expect(projectChat.locator("strong")).toHaveText("Course site")
    await view.locator(".bot-view__threads-toggle").click()
    if ((await view.locator(".tc-threads__detail").count()) === 0) {
      if (!(await resting.evaluate((el) => el.hasAttribute("open")))) await resting.locator("summary").click()
      await resting.locator(".tc-threads__open").click()
    }
    const threadAt400 = view.locator(".tc-threads__detail")
    await expect(threadAt400.locator(".ai-chat__reply")).toContainText("草案を確認しました。")
    await expectComposerInsideScreen(page, view, threadAt400, "thread desktop 420x400")
    await expectListScrollsFirstToLastAndClicksLast(view, "thread desktop 420x400")

    // Mobile shape (is-mobile + is-phone classes): list may shrink to 0 at 420x400 while composer stays visible,
    // and returns when height restores to 600px.
    await setMobileClasses(page, true)
    try {
      await setScreenMode(page, view, "420", 600)
      await botRowButton.click()

      await setScreenMode(page, view, "420", 400)
      await expectComposerInsideScreen(page, view, botChat, "bot mobile 420x400")
      expect(
        await view.locator(".bot-view__list").evaluate((el) => el.clientHeight),
        "mobile list gives its place to the conversation at 420x400",
      ).toBeLessThan(26)

      await setScreenMode(page, view, "420", 600)
      await expectComposerInsideScreen(page, view, botChat, "bot mobile 420x600")
      expect(
        await view.locator(".bot-view__list").evaluate((el) => el.clientHeight),
        "mobile list returns when height restores to 600px",
      ).toBeGreaterThanOrEqual(120)

      await projectRow.locator(".bot-view__open").click()
      await setScreenMode(page, view, "420", 400)
      await expectComposerInsideScreen(page, view, projectChat, "project mobile 420x400")
      await view.locator(".bot-view__threads-toggle").click()
      if ((await view.locator(".tc-threads__detail").count()) === 0) {
        if (!(await resting.evaluate((el) => el.hasAttribute("open")))) await resting.locator("summary").click()
        await resting.locator(".tc-threads__open").click()
      }
      await expectComposerInsideScreen(page, view, view.locator(".tc-threads__detail"), "thread mobile 420x400")
      await view.locator(".bot-view__close-side").click()
    } finally {
      await setMobileClasses(page, false)
    }

    // Narrow project details board keeps the floating comments button on screen once project comments are enabled (7cad90098).
    await page.evaluate(async (id) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
      plugin.settings.projectCommentsEnabled = true
      await plugin.saveSettings()
    }, PLUGIN_ID)
    await setScreenMode(page, view, "420", 600)
    await projectRow.hover()
    await projectRow.locator(".bot-view__more").click()
    await page.locator(".menu .menu-item-title", { hasText: /^プロジェクトの詳細$/ }).click()
    const commentsButton = view.locator(".project-screen-frame > .taskchute-day-comments-button")
    await expect(commentsButton).toBeVisible()
    await expect(commentsButton).toBeInViewport()
  })
  test("a long draft and the command menu fit a narrow, low screen", async ({ obsidian: { page }, home }) => {
    test.setTimeout(240_000)
    const agent = writeFakeAgent(home!, { commands: COMMANDS, answersTo: { [LONG_PROMPT]: LONG_REPLY, [PROJECT_PROMPT]: LONG_REPLY } })
    await enableAiTasks(page, agent.cli)
    await makeBot(page)
    await page.evaluate(async (id) => {
      const plugin = window.app.plugins.plugins[id] as { bots: { runner: { stopHere(): Promise<void> } } }
      await plugin.bots.runner.stopHere()
    }, PLUGIN_ID)

    await createNotes(page, Object.fromEntries(NOTES.map((name) => [`${name}.md`, "---\nkind: note\n---\n確認する事\n"])))

    const view = botView(page)
    const botChat = view.locator(".bot-view__columns > .workspace-leaf-content .ai-chat__chat")
    const projectChat = view.locator(".project-conversation")
    const showBot = () => view.locator(".bot-view__row[data-bot] .bot-view__open").first().click()
    const showProject = () => view.locator(`.bot-view__row[data-project="${PROJECT}"] .bot-view__open`).click()

    await view.locator(".ai-chat__new").click()
    await page.locator(".menu-item", { hasText: "Claude" }).first().click()
    await botChat.locator("textarea.ai-chat__input").fill(LONG_PROMPT)
    await botChat.locator("textarea.ai-chat__input").press("Enter")
    await expect(botChat.locator(".ai-chat__reply")).toContainText("確認項目 36")
    await showProject()
    await projectChat.getByRole("textbox").fill(PROJECT_PROMPT)
    await projectChat.locator(".ai-chat__send").click()
    await expect(projectChat.getByRole("log").locator(".ai-chat__reply")).toContainText("確認項目 36")

    for (const shape of ["desktop", "mobile"] as const) {
      await setMobileClasses(page, shape === "mobile")
      try {
        for (const [name, show, chat] of [["bot", showBot, botChat], ["project", showProject, projectChat]] as const) {
          // The list may be gone at 400 in the mobile shape.
          await setScreenMode(page, view, "420", 650)
          await show()
          await expect(chat).toBeVisible()
          for (const height of [400, 500, 600, 650]) {
            await setScreenMode(page, view, "420", height)
            const label = `${name} ${shape} 420x${height}`
            await expectDraftsKeepSend(page, view, chat, label)
            await expectCommandsInView(view, chat, label)
            if (height === 500) await expectNotesKeepSend(page, view, chat, label)
          }
        }
      } finally {
        await setMobileClasses(page, false)
      }
    }
  })
})
