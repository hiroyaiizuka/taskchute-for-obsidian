import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import type { ObsidianSession } from "../../obsidian/launch"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent, type FakeAgent } from "../../helpers/fakeAgent"
import { reloadWindow } from "../../helpers/reloadWindow"

// A chat with a Bot whose AI was started for the first letters, and in which nothing was sent before Obsidian closed.
// What is written in it after that is written anew here: this does not depend on whether the letters were kept.

test.use({ isolatedHome: true })

type Ending = "quit" | "killed" | "reloaded"

const chat = (page: Page) => botView(page).locator(".ai-chat")
const input = (page: Page) => chat(page).locator(".ai-chat__input")
const tabs = (page: Page) => chat(page).locator(".ai-chat__tab")
const permission = (page: Page) => chat(page).locator(".ai-chat-mode__trigger")

async function showTab(page: Page, index: number): Promise<void> {
  await tabs(page).nth(index).getByRole("tab").click()
  await expect(tabs(page).nth(index)).toHaveClass(/is-active/)
}

/** The AI processes so far. Only those of a task are told the id of their run, so these are known by their own. */
const processes = (agent: FakeAgent) => agent.received().filter(({ method }) => method === "started").map(({ params }) => params.pid)

/** Writes without sending. Returns the id of the run that is begun for it, whose AI may not be there yet. */
async function write(page: Page, index: number, text: string): Promise<string> {
  await showTab(page, index)
  await input(page).fill(text)
  await expect(tabs(page).nth(index)).not.toHaveAttribute("data-chat", /^(new:|$)/)
  return (await tabs(page).nth(index).getAttribute("data-chat")) ?? ""
}

/** Writes without sending, until the AI of the chat has started and opened its conversation. */
async function begin(page: Page, agent: FakeAgent, index: number, text: string): Promise<string> {
  const before = processes(agent).length
  const id = await write(page, index, text)
  await expect.poll(() => processes(agent).length, { message: "the AI of the chat has started" }).toBe(before + 1)
  await expect(permission(page)).toHaveText("Auto")
  return id
}

/** The chats are on screen, and no AI was started for them. */
async function expectNotStarted(page: Page, count: number): Promise<void> {
  await expect(tabs(page)).toHaveCount(count)
  for (let index = 0; index < count; index++) {
    await showTab(page, index)
    await expect(tabs(page).nth(index)).toHaveAttribute("data-chat", /^new:/)
  }
}

async function chooseManual(page: Page): Promise<void> {
  await permission(page).click()
  await page.getByRole("dialog", { name: "Permissions for this chat" }).getByText("Manual", { exact: true }).click()
}

async function expectSentInManual(agent: FakeAgent): Promise<void> {
  await expect.poll(() => agent.received().filter(({ method }) => method === "prompt-mode").map(({ params }) => params.mode)).toEqual(["default"])
  expect(agent.messages()).toEqual([expect.stringContaining("Ask before you write")])
}

async function send(page: Page, index: number, text: string, replies: number): Promise<void> {
  await showTab(page, index)
  await input(page).fill(text)
  await input(page).press("Enter")
  await expect(chat(page).locator(".ai-chat__reply")).toHaveCount(replies)
  await expect(chat(page).locator(".ai-chat__working")).toHaveCount(0)
  await expect(input(page)).toHaveValue("")
}

/** Chromium writes what is kept on this device a few seconds after it was saved. A killed Obsidian only has what is on the disk. */
async function waitUntilOnDisk(text: string): Promise<void> {
  const dir = test.info().outputPath("run", "config", "Local Storage", "leveldb")
  const isThere = (): boolean =>
    fs.readdirSync(dir).filter((name) => /\.(log|ldb)$/.test(name)).some((name) => {
      const bytes = fs.readFileSync(`${dir}/${name}`)
      return bytes.includes(Buffer.from(text, "latin1")) || bytes.includes(Buffer.from(text, "utf16le"))
    })
  await expect.poll(isThere, { message: `"${text}" on the disk`, timeout: 20_000 }).toBe(true)
}

async function openAgain(obsidian: ObsidianSession, how: Ending, cli: string): Promise<void> {
  // Obsidian saves which panes are open a while after they were opened.
  await obsidian.page.evaluate(() => (window.app.workspace as unknown as { saveLayout(): Promise<void> }).saveLayout())
  if (how === "reloaded") {
    await reloadWindow(obsidian.page)
    await obsidian.page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 30_000 })
  } else await obsidian.reopen({ killed: how === "killed" })
  const { page } = obsidian
  await enableAiTasks(page, cli)
  await page.setViewportSize({ width: 1440, height: 900 })
  if (!(await botView(page).first().isVisible())) {
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-taskchute-view`)
    await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  }
  await expect(chat(page)).toBeVisible()
}

test.describe("Send in a chat that was only begun when Obsidian closed", () => {
  // Obsidian starts three times.
  test.setTimeout(150_000)

  for (const how of ["quit", "killed", "reloaded"] as const) {
    test(`after Obsidian is ${how}, a message goes out once from the home chat and from a second tab, and both go on later`, async ({ obsidian, home }, testInfo) => {
      const agent = writeFakeAgent(home!, { turns: [[reply("Hello.")]], readable: true, mode: "auto" })
      await enableAiTasks(obsidian.page, agent.cli)
      await makeBot(obsidian.page)
      await chat(obsidian.page).locator(".ai-chat__new").click()
      await obsidian.page.locator(".menu .menu-item-title").filter({ hasText: /^Claude$/ }).first().click()
      await expect(tabs(obsidian.page)).toHaveCount(2)
      const begun = [await begin(obsidian.page, agent, 0, "Begun at home"), await begin(obsidian.page, agent, 1, "Begun beside it")]
      if (how === "killed") for (const id of begun) await waitUntilOnDisk(id)
      const started = processes(agent)
      expect(new Set(started).size).toBe(2)

      await openAgain(obsidian, how, agent.cli)
      await expectNotStarted(obsidian.page, 2)
      await obsidian.page.screenshot({ path: testInfo.outputPath("opened-again.png") })
      // Looking at them starts nothing: these are the two from before.
      expect([processes(agent), agent.messages()]).toEqual([started, []])

      await send(obsidian.page, 0, "From home", 1)
      await send(obsidian.page, 1, "From beside it", 1)
      expect(agent.messages()).toEqual([expect.stringContaining("From home"), expect.stringContaining("From beside it")])
      if (how === "killed") await waitUntilOnDisk("From beside it")

      await openAgain(obsidian, how, agent.cli)
      await expect(tabs(obsidian.page)).toHaveCount(2)
      for (const [index, text] of ["From home", "From beside it"].entries()) {
        await showTab(obsidian.page, index)
        await expect(chat(obsidian.page).locator('[data-kind="user"]')).toHaveText(text)
      }
      await send(obsidian.page, 0, "More from home", 2)
      await send(obsidian.page, 1, "More from beside it", 2)
      await obsidian.page.screenshot({ path: testInfo.outputPath("gone-on.png") })
      const prompts = agent.received().filter(({ method }) => method === "session/prompt")
      expect(prompts).toHaveLength(4)
      const sessions = prompts.map(({ params }) => params.sessionId)
      expect([sessions[2], sessions[3]]).toEqual([sessions[0], sessions[1]])
      expect(sessions[0]).not.toBe(sessions[1])
    })
  }

  test("a message goes out once from chats that were begun before the update, and both go on later", async ({ obsidian, home }, testInfo) => {
    const agent = writeFakeAgent(home!, { turns: [[reply("Hello.")]], readable: true, mode: "auto" })
    await enableAiTasks(obsidian.page, agent.cli)
    await makeBot(obsidian.page)
    await chat(obsidian.page).locator(".ai-chat__new").click()
    await obsidian.page.locator(".menu .menu-item-title").filter({ hasText: /^Claude$/ }).first().click()
    await expect(tabs(obsidian.page)).toHaveCount(2)
    await begin(obsidian.page, agent, 0, "Begun at home")
    await begin(obsidian.page, agent, 1, "Begun beside it")
    // Takes away what 3.2.0-beta.19 does not keep. The records of the chats have the same form there.
    await obsidian.page.evaluate(() => {
      const app = window.app as unknown as { loadLocalStorage(key: string): unknown; saveLocalStorage(key: string, value: unknown): void }
      const key = "taskchute-plus.bot-chat-tabs.v1"
      const bots = app.loadLocalStorage(key) as Record<string, { blanks?: unknown }>
      for (const open of Object.values(bots)) delete open.blanks
      app.saveLocalStorage(key, bots)
      app.saveLocalStorage("taskchute-plus.bot-unsaid-chats-found.v1", null)
    })

    await openAgain(obsidian, "quit", agent.cli)
    await expectNotStarted(obsidian.page, 2)
    await showTab(obsidian.page, 0)
    await expect(permission(obsidian.page)).toHaveText("Auto")
    await obsidian.page.screenshot({ path: testInfo.outputPath("after-the-update.png") })
    expect(agent.messages()).toEqual([])
    await send(obsidian.page, 0, "From home", 1)
    await send(obsidian.page, 1, "From beside it", 1)

    await openAgain(obsidian, "quit", agent.cli)
    await send(obsidian.page, 0, "More from home", 2)
    await send(obsidian.page, 1, "More from beside it", 2)
    const prompts = agent.received().filter(({ method }) => method === "session/prompt")
    expect(prompts).toHaveLength(4)
    const sessions = prompts.map(({ params }) => params.sessionId)
    expect([sessions[2], sessions[3]]).toEqual([sessions[0], sessions[1]])
  })

  test("the permission chosen before Obsidian closed is on screen again, and the message goes out under it", async ({ obsidian, home }, testInfo) => {
    const agent = writeFakeAgent(home!, { turns: [[reply("Hello.")]], mode: "auto" })
    await enableAiTasks(obsidian.page, agent.cli)
    await makeBot(obsidian.page)
    await begin(obsidian.page, agent, 0, "Check with me first")
    await chooseManual(obsidian.page)
    await expect(permission(obsidian.page)).toHaveText("Manual")

    for (const how of ["quit", "reloaded"] as const) {
      await openAgain(obsidian, how, agent.cli)
      await expect(permission(obsidian.page)).toHaveText("Manual")
    }
    await obsidian.page.screenshot({ path: testInfo.outputPath("manual.png") })
    expect(agent.messages()).toEqual([])
    await send(obsidian.page, 0, "Ask before you write", 1)
    await expect(permission(obsidian.page)).toHaveText("Manual")
    await expectSentInManual(agent)
  })

  test("a message goes out once when Obsidian closed before the AI had started", async ({ obsidian, home }) => {
    const canStart = path.join(home!, "can-start")
    const agent = writeFakeAgent(home!, { startsWith: canStart, turns: [[reply("Hello.")]], readable: true, mode: "auto" })
    await enableAiTasks(obsidian.page, agent.cli)
    await makeBot(obsidian.page)
    await write(obsidian.page, 0, "Begun at home")

    await openAgain(obsidian, "quit", agent.cli)
    await expectNotStarted(obsidian.page, 1)
    // The one from before may have got as far as its process, and no further.
    expect(agent.received().filter(({ method }) => method === "session/new")).toEqual([])
    fs.writeFileSync(canStart, "")
    await send(obsidian.page, 0, "From home", 1)
    expect(agent.messages()).toEqual([expect.stringContaining("From home")])

    await openAgain(obsidian, "quit", agent.cli)
    await send(obsidian.page, 0, "More from home", 2)
    expect(agent.messages()).toEqual([expect.stringContaining("From home"), expect.stringContaining("More from home")])
  })

  test("a permission chosen just before Obsidian closed is kept, though the AI was not in it yet", async ({ obsidian, home }, testInfo) => {
    const canChange = path.join(home!, "can-change-mode")
    const agent = writeFakeAgent(home!, { changesModeWith: canChange, turns: [[reply("Hello.")]], mode: "auto" })
    await enableAiTasks(obsidian.page, agent.cli)
    await makeBot(obsidian.page)
    await begin(obsidian.page, agent, 0, "Check with me first")
    await chooseManual(obsidian.page)
    await expect(permission(obsidian.page)).toHaveText("Pending: Manual")

    await openAgain(obsidian, "quit", agent.cli)
    await expect(permission(obsidian.page)).toHaveText("Manual")
    await obsidian.page.screenshot({ path: testInfo.outputPath("manual.png") })
    fs.writeFileSync(canChange, "")
    await send(obsidian.page, 0, "Ask before you write", 1)
    await expectSentInManual(agent)
  })

  test("a permission chosen in another pane, after the one that began the chat was closed, is kept", async ({ obsidian, home }, testInfo) => {
    const agent = writeFakeAgent(home!, { turns: [[reply("Hello.")]], mode: "auto" })
    await enableAiTasks(obsidian.page, agent.cli)
    await makeBot(obsidian.page)
    await obsidian.page.setViewportSize({ width: 3000, height: 900 })
    const header = obsidian.page.locator(".workspace-tab-header", { hasText: "Command center" })
    await header.first().click({ button: "right" })
    await obsidian.page.locator(".menu-item", { hasText: "Split right" }).first().click()
    await expect(chat(obsidian.page)).toHaveCount(2)
    const shown = chat(obsidian.page).locator(".ai-chat__tab.is-active")
    await input(obsidian.page).last().fill("Check with me first")
    await expect(shown.last()).not.toHaveAttribute("data-chat", /^(new:|$)/)
    await expect(shown.first()).toHaveAttribute("data-chat", (await shown.last().getAttribute("data-chat")) ?? "")
    await expect(permission(obsidian.page)).toHaveText(["Auto", "Auto"])
    await header.last().hover()
    await header.last().locator(".workspace-tab-header-inner-close-button").click()
    await expect(chat(obsidian.page)).toHaveCount(1)
    await chooseManual(obsidian.page)
    await expect(permission(obsidian.page)).toHaveText("Manual")

    await openAgain(obsidian, "quit", agent.cli)
    await expect(permission(obsidian.page)).toHaveText("Manual")
    await obsidian.page.screenshot({ path: testInfo.outputPath("manual.png") })
    await send(obsidian.page, 0, "Ask before you write", 1)
    await expectSentInManual(agent)
  })
})
