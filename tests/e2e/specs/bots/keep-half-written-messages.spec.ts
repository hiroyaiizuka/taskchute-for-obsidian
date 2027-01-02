import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import type { ObsidianSession } from "../../obsidian/launch"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot, showBots, waitUntilOnDisk } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// LEV-315: what is half written to a Bot is still there after Obsidian was quit, killed or loaded again.

type Ending = "quit" | "killed" | "reloaded"

const FOR_HOME = "Half written in the home chat"
const FOR_ANOTHER = "Half written in another chat"

const chat = (page: Page) => botView(page).locator(".ai-chat")
const input = (page: Page) => chat(page).locator(".ai-chat__input")
const tabs = (page: Page) => chat(page).locator(".ai-chat__tab")

async function addChat(page: Page, ai: "Claude" | "Codex"): Promise<void> {
  const before = await tabs(page).count()
  await chat(page).locator(".ai-chat__new").click()
  await page.locator(".menu .menu-item-title").filter({ hasText: new RegExp(`^${ai}$`) }).first().click()
  await expect(tabs(page)).toHaveCount(before + 1)
  await expect(tabs(page).last()).toHaveClass(/is-active/)
}

async function showTab(page: Page, index: number): Promise<void> {
  await tabs(page).nth(index).getByRole("tab").click()
  await expect(tabs(page).nth(index)).toHaveClass(/is-active/)
}

async function showBot(page: Page, name: string): Promise<void> {
  await botView(page).locator(".bot-view__row[data-bot]", { hasText: name }).locator(".bot-view__open").click()
  await expect(botView(page).locator('.bot-view__row[data-bot].is-shown [aria-current="page"]')).toContainText(name)
}

/** What is in the box of each chat of the Bot on screen, in the order of the tabs. None of it was sent or waits to be. */
async function expectBoxes(page: Page, texts: readonly string[]): Promise<void> {
  await expect(tabs(page)).toHaveCount(texts.length)
  for (const [index, text] of texts.entries()) {
    await showTab(page, index)
    await expect(input(page)).toHaveValue(text)
    await expect(chat(page).locator(".ai-chat__queued-text")).toHaveCount(0)
    await expect(chat(page).locator('[data-kind="user"]', { hasText: "Half written" })).toHaveCount(0)
  }
}

/** Ends Obsidian and opens it again. `last` is what was saved last: a killed Obsidian only has what is on the disk. */
async function openAgain(obsidian: ObsidianSession, how: Ending, cli: string, last: string): Promise<void> {
  // Obsidian saves which panes are open a while after they were opened.
  await obsidian.page.evaluate(() => (window.app.workspace as unknown as { saveLayout(): Promise<void> }).saveLayout())
  if (how === "reloaded") {
    await obsidian.page.reload()
    await obsidian.page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 30_000 })
  } else {
    if (how === "killed") await waitUntilOnDisk(test.info(), last)
    await obsidian.reopen({ killed: how === "killed" })
  }
  await enableAiTasks(obsidian.page, cli)
  await showBots(obsidian.page)
}

test.describe("Keep what is half written to a Bot when Obsidian closes", () => {
  // Obsidian starts up to three times.
  test.setTimeout(150_000)

  for (const how of ["quit", "killed", "reloaded"] as const) {
    test(`after Obsidian is ${how}, each chat has what was half written in it once, and no AI got it`, async ({ obsidian, home }, testInfo) => {
      const codex = writeFakeAgent(home!, { host: "codex" })
      const claude = writeFakeAgent(home!, { turns: [[reply("Hello.")]] })
      await enableAiTasks(obsidian.page, claude.cli)
      await makeBot(obsidian.page)
      await createNotes(obsidian.page, { "Projects/Newsletter.md": "---\nstatus: in-progress\n---\n" })
      // Not in the window: that sends a first message.
      await obsidian.page.evaluate(async (id) => {
        const { bots } = window.app.plugins.plugins[id] as { bots: { store: { create(name: string, projects: string[]): Promise<unknown> } } }
        await bots.store.create("Newsletter", ["Projects/Newsletter.md"])
      }, PLUGIN_ID)
      await showBot(obsidian.page, "Course site")
      await addChat(obsidian.page, "Claude")
      await addChat(obsidian.page, "Codex")
      await showTab(obsidian.page, 0)
      await input(obsidian.page).fill(FOR_HOME)
      await showTab(obsidian.page, 1)
      await input(obsidian.page).fill(FOR_ANOTHER)
      await expectBoxes(obsidian.page, [FOR_HOME, FOR_ANOTHER, ""])

      for (const start of [1, 2]) {
        await openAgain(obsidian, how, claude.cli, FOR_ANOTHER)
        await showBot(obsidian.page, "Course site")
        await expectBoxes(obsidian.page, [FOR_HOME, FOR_ANOTHER, ""])
        await showTab(obsidian.page, 0)
        await obsidian.page.screenshot({ path: testInfo.outputPath(`start-${start}.png`) })
        await showBot(obsidian.page, "Newsletter")
        await expectBoxes(obsidian.page, [""])
        expect([...claude.messages(), ...codex.messages()]).toEqual([])
      }

      // The user sends one: it is the first message that any AI gets, so none went out before it.
      await showBot(obsidian.page, "Course site")
      await showTab(obsidian.page, 1)
      await input(obsidian.page).press("Enter")
      await expect(chat(obsidian.page).locator(".ai-chat__reply")).toHaveText("Hello.")
      expect(claude.messages()).toEqual([expect.stringContaining(FOR_ANOTHER)])
      expect(codex.messages()).toEqual([])
      await showTab(obsidian.page, 0)
      await expect(input(obsidian.page)).toHaveValue(FOR_HOME)
    })
  }

  test("after Start fresh, what was half written is in the new home chat only, also when Obsidian opens again", async ({ obsidian, home }, testInfo) => {
    const claude = writeFakeAgent(home!, { turns: [[reply("Hello.")]], readable: true })
    await enableAiTasks(obsidian.page, claude.cli)
    await makeBot(obsidian.page)
    await input(obsidian.page).fill("How are things?")
    await input(obsidian.page).press("Enter")
    await expect(chat(obsidian.page).locator(".ai-chat__reply")).toHaveText("Hello.")
    await expect(chat(obsidian.page).locator(".ai-chat__working")).toHaveCount(0)
    await input(obsidian.page).fill(FOR_HOME)
    await botView(obsidian.page).locator(".bot-view__restart").click()
    await expect(chat(obsidian.page).locator('[data-kind="user"]')).toHaveCount(0)
    await expect(input(obsidian.page)).toHaveValue(FOR_HOME)
    // The user goes on writing there.
    const more = `${FOR_HOME}, and more`
    await input(obsidian.page).fill(more)

    for (const how of ["killed", "quit"] as const) {
      await openAgain(obsidian, how, claude.cli, more)
      await expectBoxes(obsidian.page, [more])
      await expect(chat(obsidian.page).locator('[data-kind="user"]')).toHaveCount(0)
      await obsidian.page.screenshot({ path: testInfo.outputPath(`${how}.png`) })
    }

    // The chat it was written in first has none of it.
    await botView(obsidian.page).locator(".bot-view__all-chats").click()
    await botView(obsidian.page).locator(".bot-view__history-chat").first().click()
    await expect(chat(obsidian.page).locator('[data-kind="user"]')).toHaveText("How are things?")
    await expect(input(obsidian.page)).toHaveValue("")
    await expectBoxes(obsidian.page, [more, ""])
    expect(claude.messages()).toEqual([expect.stringContaining("How are things?")])
  })

  test("what the user deletes from the box does not come back when Obsidian opens again", async ({ obsidian, home }) => {
    const claude = writeFakeAgent(home!)
    await enableAiTasks(obsidian.page, claude.cli)
    await makeBot(obsidian.page)
    await addChat(obsidian.page, "Claude")
    await showTab(obsidian.page, 0)
    await input(obsidian.page).fill(FOR_HOME)
    await openAgain(obsidian, "killed", claude.cli, FOR_HOME)
    await showTab(obsidian.page, 0)
    await expect(input(obsidian.page)).toHaveValue(FOR_HOME)

    await input(obsidian.page).fill("")
    // Saved after the other one is deleted. When this is on the disk, so is that.
    await showTab(obsidian.page, 1)
    await input(obsidian.page).fill(FOR_ANOTHER)
    for (const how of ["killed", "quit"] as const) {
      await openAgain(obsidian, how, claude.cli, FOR_ANOTHER)
      await expectBoxes(obsidian.page, ["", FOR_ANOTHER])
    }
    expect(claude.messages()).toEqual([])
  })
})
