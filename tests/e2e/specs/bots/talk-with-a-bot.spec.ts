import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { TASK, botView, createBot, makeBot, runNotes, runNow } from "../../helpers/bots"
import { checkComposer } from "../../helpers/chatComposer"
import { reply, writeFakeAgent, writes, type FakeStep } from "../../helpers/fakeAgent"
import { reloadWindow } from "../../helpers/reloadWindow"
import { createNotes } from "../../helpers/vault"

test.use({ isolatedHome: true })

const chat = (page: Page): Locator => page.locator(".ai-chat")

const startChat = (page: Page): Promise<void> => botView(page).locator(".ai-chat__input").click()

test("Send and Stop stay equally inset in the Bot composer", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[reply("Reviewing."), "until-stopped"]] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await startChat(page)
  await checkComposer(botView(page).locator(".ai-chat__chat"), agent)
})

const block = (kind: string, value: unknown): string => `\n\`\`\`taskchute-${kind}\n${JSON.stringify(value)}\n\`\`\``

test("the schedule is changed in a chat, once the user says so on the card", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, {
    turns: [
      [reply("This is how it is now. What shall I change?" + block("choices", ["Patrol", "Nothing"]))],
      [reply("I would change this." + block("schedule", { patrol: { on: true, days: [0, 1, 2, 3, 4, 5, 6], times: ["9:00"] } }))],
      [reply("Good.")],
    ],
  })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  const patrol = botView(page).locator('[data-job="patrol"]')
  await expect(patrol).toContainText("Weekdays 8, 12, 16, 20:00")

  await startChat(page)
  await chat(page).locator("textarea").fill("I want to change the schedule")
  await chat(page).locator("textarea").press("Enter")
  await expect(chat(page).locator('[data-kind="user"]')).toHaveText("I want to change the schedule")
  await expect(chat(page).locator(".ai-chat__reply")).toHaveText("This is how it is now. What shall I change?")
  const told = JSON.stringify(agent.received().find(({ method }) => method === "session/prompt")?.params)
  expect(told).toContain("Add the FAQ")
  expect(told).toContain("taskchute-schedule")

  await chat(page).locator(".bot-choices").getByRole("button", { name: "Patrol" }).click()
  const card = chat(page).locator(".bot-change")
  await expect(card).toContainText("Weekdays 8, 12, 16, 20:00")
  await expect(card).toContainText("Every morning 9:00")
  await expect(chat(page).locator(".bot-choices")).toBeHidden()
  // Not before the user says so.
  await expect(patrol).toContainText("Weekdays 8, 12, 16, 20:00")

  await card.getByRole("button", { name: "Change to this" }).click()
  await expect(card).toContainText("Changed to this")
  await expect(card.locator("button")).toHaveCount(0)
  await expect(patrol).toContainText("Every morning 9:00")

  // The Bot hears of the change with the next message.
  await chat(page).locator("textarea").fill("Thanks")
  await chat(page).locator("textarea").press("Enter")
  await expect(chat(page).locator(".ai-chat__reply")).toHaveCount(3)
  const last = agent.received().filter(({ method }) => method === "session/prompt")
  expect(JSON.stringify(last[last.length - 1].params)).toContain("The user applied this change")
  await expect(chat(page).locator('[data-kind="user"]').last()).toHaveText("Thanks")
  await expect(card).toContainText("Changed to this")
})

test("what a Bot made is below its reply, and among its outputs", async ({ obsidian, home }, testInfo) => {
  const { page, vaultDir } = obsidian
  const publish = (toolCallId: string, input: object): FakeStep => ({
    update: {
      sessionUpdate: "tool_call",
      toolCallId,
      title: "Artifact",
      kind: "other",
      status: "completed",
      rawInput: input,
      content: [{ type: "content", content: { type: "text", text: "Published https://claude.ai/code/artifact/0a1b2c" } }],
      _meta: { claudeCode: { toolName: "Artifact" } },
    },
  })
  const agent = writeFakeAgent(home!, {
    turns: [
      [...writes(path.join(vaultDir, "Prices.md"), "10\n"), publish("p1", { title: "Compare the prices" }), reply("Here they are.")],
      [publish("p2", {}), reply("Changed.")],
    ],
  })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await startChat(page)
  const say = async (text: string) => {
    await chat(page).locator("textarea").fill(text)
    await chat(page).locator("textarea").press("Enter")
  }
  await say("Compare them")
  const products = chat(page).locator(".ai-chat__products")
  await expect(products.locator(".ai-product")).toHaveText(["PricesNote", "Compare the pricesArtifact"])
  await expect(chat(page).locator(".ai-chat__work > summary")).toHaveText("2 steps")
  await expect(chat(page).locator(".ai-chat__work .ai-chat__products")).toHaveCount(0)
  await say("Change it")
  await expect(products.last().locator(".ai-product")).toHaveText(["Compare the pricesArtifact · Updated, version 2"])

  await botView(page).locator('.bot-view__tabs [data-tab="outputs"]').click()
  const outputs = botView(page).locator(".bot-view__content .ai-product")
  await expect(outputs).toHaveText([/^Compare the pricesArtifact · today/, /^PricesNote · today/])
  await page.screenshot({ path: testInfo.outputPath("outputs.png") })
  await outputs.last().click()
  await expect
    .poll(() => page.evaluate(() => (window.app.workspace as unknown as { getActiveFile(): { path: string } | null }).getActiveFile()?.path))
    .toBe("Prices.md")
})

test("a Bot uses its tools for what the user asks, once the user allows it", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[{ ask: "tco list" }, reply("You have two tasks.")]] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await startChat(page)
  await chat(page).locator("textarea").fill("Show me my tasks with tco")
  await expect(chat(page).locator(".ai-chat-mode__trigger")).toHaveText("Auto")
  await chat(page).locator("textarea").press("Enter")
  const card = page.locator(".ai-chat__card", { hasText: "tco list" })
  await expect(card).toBeVisible()
  expect(agent.answers()).toEqual([])
  await card.getByRole("button", { name: "Allow", exact: true }).click()
  await expect(chat(page).locator(".ai-chat__reply")).toHaveText("You have two tasks.")
  expect(agent.answers()).toEqual(["allow"])
  const opened = agent.received().find(({ method }) => method === "session/new")
  expect(JSON.stringify(opened?.params)).not.toContain('"tools"')
})

test("an answer is taken at once, and its task goes to the day it says", async ({ obsidian, home }) => {
  const { page } = obsidian
  const card = { target: "T1", question: "Shall we add the FAQ this week?", reason: "", options: ["This week", "Next week"] }
  const agent = writeFakeAgent(home!, { turns: [[reply(JSON.stringify({ cards: [card], suggestions: [] }))]] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await runNow(page)
  await expect(botView(page).locator(".tc-bot-item-row")).toHaveCount(1)
  await botView(page).locator(".tc-bot-item-row").click()

  writeFakeAgent(home!, { turns: [[{ waitMs: 500 }, reply(JSON.stringify({ answers: [{ item: "A1", reply: "It waits until spring.", date: "2099-04-01" }] }))]] })
  await botView(page).locator(".tc-bot-item-card").getByRole("button", { name: "Next week" }).click()
  await expect(botView(page).locator(".tc-bot-item-card")).toContainText("Waiting for the bot")
  await expect(botView(page).locator(".tc-bot-item-card__turn.is-bot")).toContainText("It waits until spring.")
  await botView(page).locator(".tc-bot-item-card__back").click()
  await expect(botView(page).locator('[data-section="items"] .tc-bot-item-row')).toHaveCount(0)
  await expect(botView(page).locator(".tc-bot-item-row.is-done")).toHaveCount(1)
  await expect(botView(page).locator(".bot-run").first()).toContainText("Your answer · It waits until spring.")
  const day = () => /target_date: "?([\d-]+)/.exec(fs.readFileSync(path.join(obsidian.vaultDir, TASK), "utf8"))?.[1]
  await expect.poll(day).toBe("2099-04-01")
  await page.locator(".taskchute-undo-notice button").click()
  await expect.poll(day).toBe("2026-12-15")
})

test("the day stays where a task was made a routine while the Bot was at work", async ({ obsidian, home }) => {
  const { page, vaultDir } = obsidian
  const card = { target: "T1", question: "Shall we add the FAQ this week?", reason: "", options: ["This week", "Next week"] }
  const agent = writeFakeAgent(home!, { turns: [[reply(JSON.stringify({ cards: [card], suggestions: [] }))]] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await runNow(page)
  await expect(botView(page).locator(".tc-bot-item-row")).toHaveCount(1)
  await botView(page).locator(".tc-bot-item-row").click()

  writeFakeAgent(home!, { turns: [[{ waitMs: 2_500 }, reply(JSON.stringify({ answers: [{ item: "A1", reply: "Noted.", date: "2099-04-01" }] }))]] })
  await botView(page).locator(".tc-bot-item-card").getByRole("button", { name: "Next week" }).click()
  await expect(botView(page).locator(".tc-bot-item-card")).toContainText("Waiting for the bot")
  await page.waitForTimeout(500)
  const note = path.join(vaultDir, TASK)
  fs.writeFileSync(note, fs.readFileSync(note, "utf8").replace("target_date:", "isRoutine: true\nroutine_type: daily\ntarget_date:"))
  await expect(botView(page).locator(".tc-bot-item-card__turn.is-bot")).toContainText("Noted.")
  await botView(page).locator(".tc-bot-item-card__back").click()
  await expect(botView(page).locator(".bot-run").first()).toContainText("Your answer · Noted.")
  expect(fs.readFileSync(note, "utf8")).not.toContain("2099-04-01")
})

test("answers a Bot leaves out do not use up its runs", async ({ obsidian, home }) => {
  const { page, vaultDir } = obsidian
  const cards = ["T1", "T2"].map((target) => ({ target, question: `Shall we do ${target}?`, reason: "", options: ["Yes", "No"] }))
  const agent = writeFakeAgent(home!, { turns: [[reply(JSON.stringify({ cards, suggestions: [] }))]] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await runNow(page)
  const rows = botView(page).locator('[data-section="items"] .tc-bot-item-row')
  await expect(rows).toHaveCount(2)

  // Nothing to the first answer alone; of the two together only the second is taken.
  writeFakeAgent(home!, { turns: [[{ waitMs: 1_500 }, reply(JSON.stringify({ answers: [{ item: "A2", reply: "Taken.", date: null }] }))]] })
  const [first, second] = await rows.locator(".tc-bot-item-row__title").allTextContents()
  const card = botView(page).locator(".tc-bot-item-card")
  const yes = card.getByRole("button", { name: "Yes" })
  const open = card.locator(".tc-bot-item-card__title")
  const back = card.locator(".tc-bot-item-card__back")
  await rows.filter({ hasText: second }).click()
  await expect(open).toHaveText(second)
  await expect(yes).toHaveCount(1)
  await back.click()
  await rows.filter({ hasText: first }).click()
  await expect(open).toHaveText(first)
  await yes.click()
  await expect(card.locator(".tc-bot-item-card__waiting")).toHaveCount(1)
  await back.click()
  await rows.filter({ hasText: second }).click()
  await expect(open).toHaveText(second)
  await yes.click()
  await expect(card.locator(".tc-bot-item-card__waiting")).toHaveCount(1)
  await back.click()

  // The one given meanwhile is not held up by the run that failed.
  await expect(rows).toHaveCount(1)
  await expect(botView(page).locator(".tc-bot-item-row.is-done")).toHaveCount(1)
  await expect.poll(() => runNotes(vaultDir)).toBe(3)
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await page.waitForTimeout(3_000)
  expect(runNotes(vaultDir)).toBe(3)
})

test("the same Bot goes on from the list, told how things are now", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[reply("Hello.")], [reply("Still here.")]] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await startChat(page)
  await chat(page).locator("textarea").fill("How are things?")
  await chat(page).locator("textarea").press("Enter")
  await expect(chat(page).locator(".ai-chat__reply")).toHaveText("Hello.")
  await page.evaluate((id) => {
    const manager = (window.app.plugins.plugins[id] as { aiTaskManager: { getRuns(): { id: string }[]; stopRun(id: string): void } }).aiTaskManager
    manager.getRuns().forEach((run) => manager.stopRun(run.id))
  }, PLUGIN_ID)
  await chat(page).locator("textarea").fill("And now?")
  await chat(page).locator("textarea").press("Enter")
  await expect(chat(page).locator(".ai-chat__reply").last()).toHaveText("Still here.")
  const loaded = agent.received().find(({ method }) => method === "session/load")
  expect(JSON.stringify(loaded?.params)).not.toContain('"tools"')
  const prompts = agent.received().filter(({ method }) => method === "session/prompt")
  expect(JSON.stringify(prompts[1].params)).toContain("taskchute-schedule")
})

test("after Obsidian reloads, only a chat that still owed an answer says it was cut off", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[reply("Hello.")], [reply("Let me see."), "until-stopped"]] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await startChat(page)
  const cutOff = chat(page).locator(".ai-chat__card.is-interrupted")
  const say = async (text: string): Promise<void> => {
    await chat(page).locator("textarea").fill(text)
    await chat(page).locator("textarea").press("Enter")
  }
  const reload = async (): Promise<void> => {
    // It is saved a while after the pane was opened.
    await page.evaluate(() => (window.app.workspace as unknown as { saveLayout(): Promise<void> }).saveLayout())
    await reloadWindow(page)
    await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
    await enableAiTasks(page, agent.cli)
  }
  await say("How are things?")
  await expect(chat(page).locator(".ai-chat__reply")).toHaveText("Hello.")
  await expect(chat(page).locator(".ai-chat__working")).toHaveCount(0)

  await reload()
  await expect(chat(page).locator(".ai-chat__reply")).toHaveText("Hello.")
  await expect(cutOff).toHaveCount(0)

  // As one does: Obsidian 1.16 drops the keys pressed while it is still starting.
  await startChat(page)
  await say("And now?")
  await expect(chat(page).locator(".ai-chat__reply").last()).toHaveText("Let me see.")
  await reload()
  await expect(cutOff).toBeVisible()
  // There is no list in the middle.
  await expect(cutOff.getByRole("button")).toHaveText(["Continue"])
})

test("the chat and what waits are side by side, and where it is narrow the rest is a drawer", async ({ obsidian, home }) => {
  const { page } = obsidian
  const card = { target: "T1", question: "Shall we add the FAQ this week?", reason: "It was put off three times", options: ["Do it this week", "Move it to next week", "Drop it"] }
  const agent = writeFakeAgent(home!, { turns: [[reply(JSON.stringify({ cards: [card], suggestions: [] }))]] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await runNow(page)
  await expect(botView(page).locator(".tc-bot-item-row")).toHaveCount(1)
  await botView(page).locator(".tc-bot-item-row").click()
  await startChat(page)
  await chat(page).locator("textarea").fill("Draft for the bot")
  const pickers = chat(page).locator(".ai-chat__pickers")
  await expect(pickers.locator(".ai-chat-mode__trigger")).toHaveText("Auto")

  const inside = async (outer: Locator, buttons: Locator): Promise<boolean> => {
    const right = await outer.evaluate((el) => el.getBoundingClientRect().right)
    const ends = await buttons.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().right))
    return ends.length > 0 && ends.every((end) => end <= right)
  }
  const side = botView(page).locator(".bot-view__side")
  await page.evaluate(() => (window.app.workspace as unknown as { leftSplit: { collapse(): void } }).leftSplit.collapse())
  await page.setViewportSize({ width: 1280, height: 768 })
  await expect.poll(() => inside(side, botView(page).locator(".tc-bot-item-card button"))).toBe(true)
  await expect.poll(() => inside(chat(page), pickers.locator("button"))).toBe(true)

  // The column is closed for the chat, and says that something waits.
  await side.getByRole("button", { name: "Close the right column" }).click()
  await expect(side).toBeHidden()
  const open = chat(page).getByRole("button", { name: "Open the right column" })
  await expect(open).toHaveText("1")
  await open.click()
  await expect(side).toBeVisible()

  // The border between the two is dragged, and stays there.
  const width = async (): Promise<number> => (await side.boundingBox())!.width
  const before = await width()
  const border = (await botView(page).locator(".bot-view__columns > .taskchute-resize-handle").boundingBox())!
  await page.mouse.move(border.x, border.y + 200)
  await page.mouse.down()
  await page.mouse.move(border.x + 60, border.y + 200, { steps: 4 })
  await page.mouse.up()
  expect(Math.abs(before - 60 - (await width()))).toBeLessThan(3)

  // Without room for both, the chat is first and the rest is in a drawer.
  await page.setViewportSize({ width: 800, height: 768 })
  await expect(side).toBeHidden()
  await expect.poll(() => inside(chat(page), pickers.locator("button"))).toBe(true)
  await open.click()
  await expect.poll(() => inside(side, botView(page).locator(".tc-bot-item-card button"))).toBe(true)
  await side.getByRole("button", { name: "Close the right column" }).click()
  await expect(side).toBeHidden()
  await expect(chat(page).locator("textarea")).toBeVisible()
})

test("the chats with a Bot are tabs: a new one, back to the first, closed and opened again", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { readable: true, turns: [[reply("Hello.")]] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await page.setViewportSize({ width: 1920, height: 900 })
  const tabs = chat(page).locator(".ai-chat__tab")
  const input = chat(page).locator("textarea")
  await expect(tabs).toHaveText(["Home chat"])
  await expect(tabs.first().locator(".ai-chat__tab-close")).toHaveCount(0)
  await chat(page).locator(".ai-chat__new").click()
  await page.locator(".menu-item", { hasText: "Claude" }).first().click()
  await input.fill("How are things?")
  await input.press("Enter")
  await expect(chat(page).locator(".ai-chat__reply")).toHaveText("Hello.")
  await expect(tabs).toHaveText(["Home chat", "How are things?"])

  // Each chat has an AI of its own.
  writeFakeAgent(home!, { turns: [[reply("Let me see."), "until-stopped"]] })
  await input.fill("Half written")
  await chat(page).locator(".ai-chat__new").click()
  await page.locator(".menu-item", { hasText: "Claude" }).first().click()
  await expect(tabs).toHaveText(["Home chat", "How are things?", "New chat"])
  await expect(input).toHaveValue("")
  await input.fill("Look around")
  await input.press("Enter")
  await expect(tabs.last().locator(".ai-chat__state")).toHaveClass(/is-working/)
  await tabs.nth(1).getByRole("tab").click()
  await expect(input).toHaveValue("Half written")
  await expect(chat(page).locator('[data-kind="user"]')).toHaveText("How are things?")

  // Also after a look at something else.
  const project = botView(page).locator(".bot-view__row[data-project]", { hasText: "Course site" })
  await project.locator(".bot-view__open").click()
  await expect(botView(page).locator(".project-conversation .ai-chat__input")).toHaveValue("")
  await project.hover()
  await project.locator(".bot-view__more").click()
  await page.locator(".menu .menu-item-title", { hasText: /^Project details$/ }).click()
  await expect(botView(page).locator(".project-screen__title")).toHaveText("📁 Course site")
  await expect(chat(page)).toHaveCount(0)
  await botView(page).locator(".bot-view__row[data-bot]", { hasText: "Course site" }).locator(".bot-view__open").click()
  await expect(input).toHaveValue("Half written")

  // Its AI is at work: that is asked first, and stops with the tab.
  await tabs.last().hover()
  await tabs.last().getByRole("button", { name: "Close" }).click()
  const modal = page.locator(".modal", { hasText: "Look around" })
  await modal.getByRole("button", { name: "Cancel" }).click()
  await expect(tabs).toHaveCount(3)
  await tabs.last().hover()
  await tabs.last().getByRole("button", { name: "Close" }).click()
  await modal.getByRole("button", { name: "Stop and close" }).click()
  await expect(tabs).toHaveText(["Home chat", "How are things?"])
  const live = () =>
    page.evaluate((id) => {
      const manager = (window.app.plugins.plugins[id] as { aiTaskManager: { getRuns(): { status: string }[] } }).aiTaskManager
      return manager.getRuns().filter(({ status }) => status === "running" || status === "starting").length
    }, PLUGIN_ID)
  await expect.poll(live).toBe(1)

  // The unsent draft is included in the close confirmation.
  await tabs.nth(1).hover()
  await tabs.nth(1).getByRole("button", { name: "Close" }).click()
  await page.locator(".taskchute-confirm-modal").getByRole("button", { name: "Close", exact: true }).click()
  await expect(tabs).toHaveText(["Home chat"])
  await expect.poll(live).toBe(0)
  const starts = agent.starts()
  await botView(page).locator(".bot-view__all-chats").click()
  await botView(page).locator(".bot-view__history-chat", { hasText: "How are things?" }).click()
  await expect(tabs).toHaveText(["Home chat", "How are things?"])
  await expect(chat(page).locator(".ai-chat__reply")).toHaveText("Hello.")
  expect(agent.starts()).toEqual(starts)
})

test("no agent starts before the user wants to talk, and the chats on the right are left alone", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[reply("Hello.")]] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  const start = botView(page).locator(".ai-chat__input")
  await start.evaluate((el) => el.setAttribute("data-first", ""))
  expect(agent.starts()).toEqual([])

  // An empty chat in the right sidebar, with room for it beside the two.
  await page.setViewportSize({ width: 1920, height: 900 })
  await page.evaluate(async () => {
    const { workspace } = window.app as unknown as { workspace: { getRightLeaf(split: boolean): { setViewState(state: object): Promise<void> }; revealLeaf(leaf: object): Promise<void> } }
    const leaf = workspace.getRightLeaf(false)
    await leaf.setViewState({ type: "taskchute-ai-chat", active: true })
    await workspace.revealLeaf(leaf)
  })
  const right = page.locator(".mod-right-split .ai-chat")
  const middle = botView(page).locator(".ai-chat")
  await right.getByRole("button", { name: "Show the list" }).click()
  await right.locator(".ai-chat__list-nav").getByRole("button", { name: "New chat" }).click()
  await right.locator("textarea").fill("Not sent yet")

  // The same one as before the other chat began: a press on it is never lost.
  await expect(start).toHaveAttribute("data-first")
  await start.click()
  await middle.locator("textarea").fill("How are things?")
  await middle.locator("textarea").press("Enter")
  await expect(middle.locator(".ai-chat__reply")).toHaveText("Hello.")
  await right.locator("textarea").press("Enter")
  await expect(right.locator(".ai-chat__reply")).toHaveText("Hello.")
  await expect(middle.locator('[data-kind="user"]')).toHaveText("How are things?")
})

test("what is half written to a Bot is still there after a new chat on the right", async ({ obsidian, home }) => {
  const { page } = obsidian
  await enableAiTasks(page, writeFakeAgent(home!).cli)
  await makeBot(page)
  await page.setViewportSize({ width: 1920, height: 900 })
  const middle = botView(page).locator(".ai-chat")
  const input = middle.locator("textarea")
  await startChat(page)
  await input.fill("Half written to the first one")
  await middle.locator('input[type="file"]').setInputFiles({
    name: "plan.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
  })
  await expect(middle.getByRole("img", { name: "plan.png" })).toBeVisible()

  await createNotes(page, { "Projects/Newsletter.md": "---\nstatus: in-progress\n---\n" })
  await botView(page).getByRole("button", { name: "Create a bot" }).click()
  await createBot(page, "Newsletter")
  await expect(botView(page).locator('.bot-view__row[data-bot].is-shown [aria-current="page"]')).toHaveText("🤖 Newsletter")
  // A chat with it begins by itself.
  await expect(middle.locator('[data-kind="user"]')).toHaveText("Let’s settle your role")
  await expect(input).toHaveValue("")

  await page.evaluate(async () => {
    const { workspace } = window.app as unknown as { workspace: { getRightLeaf(split: boolean): { setViewState(state: object): Promise<void> }; revealLeaf(leaf: object): Promise<void> } }
    const leaf = workspace.getRightLeaf(false)
    await leaf.setViewState({ type: "taskchute-ai-chat", active: true })
    await workspace.revealLeaf(leaf)
  })
  const right = page.locator(".mod-right-split .ai-chat")
  await right.getByRole("button", { name: "Show the list" }).click()
  await right.locator(".ai-chat__list-nav").getByRole("button", { name: "New chat" }).click()
  await expect(right.locator("textarea")).toHaveValue("")

  await botView(page).locator(".bot-view__row", { hasText: "Course site" }).first().getByRole("button").first().click()
  await expect(botView(page).locator('.bot-view__row[data-bot].is-shown [aria-current="page"]')).toHaveText("🤖 Course site")
  await expect(input).toHaveValue("Half written to the first one")
  await expect(middle.getByRole("img", { name: "plan.png" })).toBeVisible()
})
