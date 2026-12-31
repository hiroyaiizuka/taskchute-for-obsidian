import { writeFileSync } from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks } from "../../helpers/aiTask"
import { botView, createBot, makeBot } from "../../helpers/bots"
import { writeFakeAgent } from "../../helpers/fakeAgent"

test.use({ isolatedHome: true })

const center = (page: Page) => botView(page).locator(".ai-chat")
const input = (pane: Locator) => pane.locator(".ai-chat__input")
const tabs = (pane: Locator) => pane.locator(".ai-chat__tab")
const active = (pane: Locator) => pane.locator(".ai-chat__tab.is-active")
const capture = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(name + ".png") })

async function choose(pane: Locator, label = "Claude") {
  await pane.locator(".ai-chat__new").click()
  await pane.page().locator(".menu .menu-item-title").filter({ hasText: new RegExp("^" + label + "$") }).first().click()
}

async function setup(page: Page, home: string) {
  const agent = writeFakeAgent(home, { readable: true })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  return agent
}

async function submit(pane: Locator, text: string) {
  await input(pane).fill(text)
  await input(pane).press("Enter")
  await expect(pane.locator(".ai-chat__reply")).toHaveText("Done.")
}

test.describe("Add chats and terminals to a Bot", () => {
  test("five choices add five blank tabs and leave the first draft alone without launching an AI", async ({ obsidian: { page }, home }) => {
    const agent = await setup(page, home!)
    const pane = center(page)
    await page.setViewportSize({ width: 1900, height: 900 })
    await expect(tabs(pane)).toHaveCount(1)
    for (let n = 1; n <= 5; n++) {
      await choose(pane)
      await expect(tabs(pane)).toHaveCount(n + 1)
      await expect(input(pane)).toHaveValue("")
      if (n === 1) await input(pane).fill("Draft for the first course")
    }
    await capture(page, "five")
    await tabs(pane).nth(1).getByRole("tab").click()
    await expect(input(pane)).toHaveValue("Draft for the first course")
    expect(agent.starts()).toEqual([])
    await capture(page, "no-start")
    await page.keyboard.press("Control+p")
    await page.locator(".prompt-input:visible").fill("Open AI chats")
    await page.locator(".suggestion-item:visible", { hasText: "Open AI chats" }).first().click()
    const right = page.locator(".mod-right-split .ai-chat")
    const choices = page.locator(".menu .menu-item-title")
    await right.locator(".ai-chat__new").click()
    await expect(choices).toContainText(["Claude", "Codex", "Cursor", "Antigravity", "New terminal"])
    const titles = await choices.allTextContents()
    await capture(page, "right")
    await page.keyboard.press("Escape")
    await pane.locator(".ai-chat__new").click()
    await expect(choices).toHaveText(titles)
    await capture(page, "menu")
  })

  test("a terminal runs a command and keeps the same output behind another tab", async ({ obsidian: { page }, home }) => {
    for (const file of [".bashrc", ".bash_profile", ".zshrc", ".zprofile"]) writeFileSync(path.join(home!, file), "PS1='~ $ '\n")
    await setup(page, home!)
    const pane = center(page)
    await page.setViewportSize({ width: 1900, height: 900 })
    await choose(pane, "New terminal")
    const terminal = await active(pane).getAttribute("data-chat")
    expect(terminal).toBeTruthy()
    const screen = pane.locator(".ai-chat__terminal:not(.is-hidden) .xterm-rows")
    await expect(screen).toContainText("~ $")
    await page.keyboard.type("echo course_$((40+2))\n")
    await expect(screen).toContainText("course_42")
    await choose(pane)
    await pane.locator(`[data-chat="${terminal}"] .ai-chat__tab-open`).click()
    await expect(screen).toContainText("course_42")
    await capture(page, "terminal")
  })

  test("a closed chat can be reopened from the left even at one tab width", async ({ obsidian: { page }, home }) => {
    const agent = await setup(page, home!)
    const pane = center(page)
    await choose(pane)
    await submit(pane, "Outline the first lesson")
    const row = botView(page).locator(".bot-view__chat", { hasText: "Outline the first lesson" })
    await expect(row).toHaveAttribute("aria-current", "true")
    await capture(page, "selected")
    await active(pane).hover()
    await active(pane).locator(".ai-chat__tab-close").click()
    await expect(tabs(pane)).toHaveCount(1)
    await capture(page, "closed")
    const starts = agent.starts()
    await row.click()
    await expect(pane.locator(".ai-chat__reply")).toHaveText("Done.")
    await row.click()
    await expect(tabs(pane)).toHaveCount(2)
    expect(agent.starts()).toEqual(starts)
    await capture(page, "reopened")
    // Leave the central workspace itself at one tab width, as in bot-header.
    await page.locator(".sidebar-toggle-button.mod-left").first().click()
    await page.setViewportSize({ width: 540, height: 760 })
    await botView(page).getByRole("button", { name: "Close the list" }).click()
    await page.setViewportSize({ width: 360, height: 760 })
    await expect(pane.locator(".ai-chat__tab-one")).toBeVisible()
    await capture(page, "narrow-plus")
    await choose(pane)
    await expect(input(pane)).toHaveValue("")
    await pane.getByRole("button", { name: "Open the list" }).click()
    await expect(row).toBeVisible()
    await capture(page, "narrow")
    await row.click()
    await expect(row).toHaveAttribute("aria-current", "true")
    expect(agent.starts()).toEqual(starts)
  })

  test("opening an unreadable chat from the left replays its answer without another prompt", async ({ obsidian: { page }, home }) => {
    const agent = writeFakeAgent(home!, { readable: false })
    await enableAiTasks(page, agent.cli)
    await makeBot(page)
    const pane = center(page)
    await choose(pane)
    await submit(pane, "Review the last lesson")
    const row = botView(page).locator(".bot-view__chat", { hasText: "Review the last lesson" })
    await expect(row).toHaveAttribute("aria-current", "true")
    await active(pane).hover()
    await active(pane).locator(".ai-chat__tab-close").click()
    await expect(tabs(pane)).toHaveCount(1)
    await expect(pane.locator(".ai-chat__reply")).toHaveCount(0)
    const fold = botView(page).locator(".bot-view__fold")
    await fold.click()
    await expect(row).toHaveCount(0)
    await fold.click()
    await expect(row).toBeVisible()
    expect(agent.starts()).toHaveLength(1)
    const sent = agent.received().find(entry => entry.method === "session/prompt")!.params.sessionId
    expect(sent).toBeTruthy()
    await row.click()
    await expect(pane.locator(".ai-chat__reply")).toHaveText("Done.")
    await capture(page, "replayed")
    await choose(pane)
    await expect(pane.locator(".ai-chat__reply")).toHaveCount(0)
    expect(agent.starts()).toHaveLength(2)
    expect(agent.received().filter(entry => entry.method === "session/load").map(entry => entry.params.sessionId)).toEqual([sent])
    expect(agent.messages()).toHaveLength(1)
  })

  test("two split views keep both new drafts when closed and opened again", async ({ obsidian: { page }, home }) => {
    const agent = await setup(page, home!)
    await page.setViewportSize({ width: 3000, height: 900 })
    const header = page.locator(".workspace-tab-header", { hasText: "Command center" })
    await header.first().click({ button: "right" })
    await page.locator(".menu-item", { hasText: "Split right" }).first().click()
    const panes = page.locator(".bot-view:visible .ai-chat")
    await expect(panes).toHaveCount(2)
    const drafts = ["Left draft", "Right draft"]
    const ids = []
    for (const [i, draft] of drafts.entries()) {
      const pane = panes.nth(i)
      await choose(pane)
      await input(pane).fill(draft)
      ids.push(await active(pane).getAttribute("data-chat"))
    }
    expect(new Set(ids).size).toBe(2)
    await capture(page, "split")
    for (const count of [1, 0]) {
      await header.last().hover()
      await header.last().locator(".workspace-tab-header-inner-close-button").click()
      await expect(panes).toHaveCount(count)
    }
    await page.locator(".workspace-tab-header", { hasText: "TaskChute" }).first().click()
    await page.locator('.taskchute-view-root [data-screen="bots"]').click()
    for (const [i, id] of ids.entries()) {
      await panes.locator(`[data-chat="${id}"] .ai-chat__tab-open`).click()
      await expect(input(panes)).toHaveValue(drafts[i])
    }
    expect(agent.starts()).toEqual([])
    await capture(page, "split-return")
  })

  test("the first send follows a renamed Bot when another Bot takes the old name", async ({ obsidian: { page }, home }) => {
    const agent = await setup(page, home!)
    const view = botView(page)
    const pane = center(page)
    const selected = view.locator(".bot-view__row[data-bot].is-shown")
    await view.getByRole("button", { name: "Notes", exact: true }).click()
    const memo = view.locator('textarea[data-note="MEMORY.md"]')
    await memo.fill("Remember my original course")
    await memo.blur()
    await choose(pane)
    await input(pane).fill("Original draft")
    await selected.hover()
    await selected.locator(".bot-view__more").click()
    await page.locator(".menu-item", { hasText: "Rename" }).click()
    await page.locator(".modal input").fill("New course")
    await page.locator(".modal .form-button.create").click()
    await expect(selected).toContainText("New course")
    await view.locator(".bot-view__heading").first().locator("button").click()
    await createBot(page, "Course site", "Replacement only")
    await expect(selected).toContainText("Course site")
    await expect(pane.locator(".ai-chat__reply")).toHaveText("Done.")
    expect(agent.messages().join(" ")).not.toContain("Original draft")
    await view.locator(".bot-view__row[data-bot]", { hasText: "New course" }).locator(".bot-view__open").click()
    await expect(input(pane)).toHaveValue("Original draft")
    await input(pane).press("Enter")
    await expect(pane.locator(".ai-chat__reply")).toHaveText("Done.")
    const sent = agent.messages().filter(m => m.includes("Original draft"))
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain("Remember my original course")
    expect(sent[0]).not.toContain("Replacement only")
    await capture(page, "renamed")
  })
})
