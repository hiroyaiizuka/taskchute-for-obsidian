import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import type { ObsidianSession } from "../../obsidian/launch"
import { PLUGIN_ID, enableAiTasks, openTaskChute, todayKey } from "../../helpers/aiTask"
import { startFromAiMenu } from "../../helpers/aiLaunchMenu"
import { botView, makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent, type FakeAgent } from "../../helpers/fakeAgent"
import {
  Notes, TASK, TEXTS, answerDialog, box, closeChat, closeForGood, copies, deliveries, dialog, everywhere, inRow, isBefore, isUnsent, makeTask, measured, newChat, nothingGoesOut, onDevice, openCopy,
  openList, openWaiting, pane, play, queued, reached, readable, reopen, say, sendShown, show, stopTask, strictAgent, taskIdLines, timers, waits,
} from "../../helpers/tc258"
import { createNotes } from "../../helpers/vault"

// Operations 8, 9, 11, 13 and 16 to 20 of the device check, and the two ways a
// chat can have another AI than its note.

const { first, second, third, other } = TEXTS
const BUSY = [[reply("Working on it."), "until-stopped"], [reply("Noted.")]] as const
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
test.afterEach(({ obsidian }, testInfo) => {
  if (!process.env.TC258_TRACE) return
  const lines = obsidian.consoleLines.filter((line) => line.includes("[TC258]"))
  fs.appendFileSync(process.env.TC258_TRACE, [`## ${testInfo.line} ${testInfo.repeatEachIndex} ${testInfo.status}`, ...lines, ""].join("\n"))
})

const working = (chat: Locator): Locator => chat.locator(".ai-chat__reply", { hasText: "Working on it." })

/** The chat of a task without a request, whose AI works on `first`. Gives the number of the chat. */
async function openBusyTask({ page }: ObsidianSession, agent: FakeAgent): Promise<string> {
  await enableAiTasks(page, agent.cli)
  await makeTask(page)
  await openTaskChute(page)
  await play(page)
  await expect(box(pane(page))).toBeVisible({ timeout: 20_000 })
  await say(pane(page), first)
  await expect(working(pane(page))).toBeVisible({ timeout: 30_000 })
  return reached(agent, first)[0]
}

/** The row of the copy that holds `text`: each is opened until it is found. */
async function openCopyOf(page: Page, text: string): Promise<void> {
  await openList(page)
  await expect(copies(pane(page)).first()).toBeVisible({ timeout: 20_000 })
  const count = await copies(pane(page)).count()
  for (let at = 0; at < count; at += 1) {
    await openCopy(page, pane(page), at)
    if ((await waits(pane(page))).some((row) => row.includes(text))) return
  }
  throw new Error(`No copy has ${text}`)
}

const resume = async (page: Page, text: string) => {
  await pane(page).getByRole("button", { name: "Resume conversation", exact: true }).click()
  await expect(inRow(pane(page), text, "Send now")).toBeEnabled({ timeout: 30_000 })
}
const unsent = async (page: Page) => (await waits(pane(page))).filter((row) => row.startsWith("Not sent"))

test("two chats have a copy each: one message of the first is sent and the second copy is discarded, and what is left stays", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no copies.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const notes = new Notes("08-two-chats", agent, testInfo, [second, third, other])
  const own = await openBusyTask(obsidian, agent)
  await say(pane(obsidian.page), second)
  await say(pane(obsidian.page), third)
  await expect(queued(pane(obsidian.page))).toHaveCount(2)
  await closeChat(obsidian.page)
  await newChat(obsidian.page)
  await say(pane(obsidian.page), "Start with the title.")
  await expect(working(pane(obsidian.page))).toBeVisible({ timeout: 30_000 })
  await say(pane(obsidian.page), other)
  await expect(queued(pane(obsidian.page))).toHaveCount(1)
  await closeChat(obsidian.page)

  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 2)
  await openList(page)
  await expect(copies(pane(page))).toHaveCount(2)
  await notes.at(page, "both have a copy")
  await openCopyOf(page, second)
  await resume(page, second)
  await inRow(pane(page), second, "Send now").click()
  await expect.poll(() => reached(agent, second), { timeout: 30_000 }).toEqual([own])
  await openCopyOf(page, other)
  await expect.poll(() => unsent(page)).toEqual([`Not sent: ${other}`])
  await pane(page).getByRole("button", { name: "Discard local copy", exact: true }).click()
  await notes.at(page, "the second is about to be discarded")
  await answerDialog(page, "Discard")
  await expect.poll(() => onDevice(page, other)).toEqual([])
  await openCopyOf(page, third)
  await expect.poll(() => unsent(page)).toEqual([`Not sent: ${third}`])
  await nothingGoesOut(page, agent, 3)
  await notes.at(page, "the third is still in the first")
  notes.end({ [first]: 1, [second]: 1, [third]: 0, [other]: 0 })
})

test("one chat is in two panes, a message is sent in one and both are closed, and only what waited comes back", async ({ obsidian, home }, testInfo) => {
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const notes = new Notes("09-two-panes", agent, testInfo, [first, second])
  await openBusyTask(obsidian, agent)
  const { page: old } = obsidian
  // The same view once more on the right, as when its tab is split.
  await old.evaluate(async () => {
    const { workspace } = window.app as unknown as {
      workspace: { getLeavesOfType(type: string): { view: { containerEl: HTMLElement } }[]; getRightLeaf(split: boolean): { setViewState(state: object): Promise<void> } | null }
    }
    const type = document.querySelector(".mod-right-split .ai-chat")!.closest(".workspace-leaf-content")!.getAttribute("data-type")!
    await workspace.getRightLeaf(true)!.setViewState({ type, active: true })
  })
  const chats = old.locator(".mod-right-split .ai-chat")
  await expect(chats).toHaveCount(2)
  const [one, two] = [chats.nth(0), chats.nth(1)]
  if (!(await working(two).isVisible().catch(() => false))) {
    await openList(old, two)
    await two.locator(".ai-chat__list .ai-chat__row:visible", { hasText: "Write the page" }).first().locator(".ai-chat__row-self").click()
  }
  await expect(working(two)).toBeVisible({ timeout: 20_000 })
  await say(one, second)
  await expect(queued(one)).toHaveCount(1)
  await notes.at(old, "it is in two panes, and one waits")
  await closeChat(old, one)
  await old.waitForTimeout(1_500)
  const close = two.locator(".ai-chat__open-tab.is-active .ai-chat__open-tab-close")
  if (await close.isVisible().catch(() => false)) {
    await close.click()
    if (await dialog(old).isVisible().catch(() => false)) await answerDialog(old, "Stop and close")
  }
  await old.waitForTimeout(1_000)
  await notes.at(old, "it was closed in both")

  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 1)
  if (isBefore) {
    const left: Record<string, unknown> = {}
    for (const text of [first, second]) left[text.split("\n")[0]] = { device: await onDevice(page, text), readable: await readable(page, text), sent: reached(agent, text).length }
    await notes.at(page, "every row was opened", { left })
    notes.end({ [first]: 1, [second]: 0 })
    return
  }
  await openList(page)
  await expect(copies(pane(page))).toHaveCount(1)
  await openCopy(page)
  // What the AI was at work on is still unconfirmed at most. Nothing of it is offered as not sent.
  await expect.poll(() => unsent(page)).toEqual([`Not sent: ${second}`])
  await notes.at(page, "the row of the copy was opened")
  notes.end({ [first]: 1, [second]: 0 })
})

test("the note of a task is renamed after its chat was closed, and what waited is sent to that chat", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no copies.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const notes = new Notes("11-rename", agent, testInfo, [second])
  const own = await openBusyTask(obsidian, agent)
  await say(pane(obsidian.page), second)
  await expect(queued(pane(obsidian.page))).toHaveCount(1)
  await closeChat(obsidian.page)
  await obsidian.page.waitForTimeout(1_000)
  const renamed = TASK.replace("the page", "the front page")
  await obsidian.page.evaluate(async ([from, to]) => {
    const app = window.app as unknown as { vault: { getAbstractFileByPath(path: string): unknown }; fileManager: { renameFile(file: unknown, to: string): Promise<void> } }
    await app.fileManager.renameFile(app.vault.getAbstractFileByPath(from), to)
  }, [TASK, renamed] as const)
  await obsidian.page.waitForTimeout(1_500)

  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 1)
  await openCopy(page)
  await expect.poll(() => unsent(page)).toEqual([`Not sent: ${second}`])
  await notes.at(page, "the row of the copy was opened")
  await resume(page, second)
  await inRow(pane(page), second, "Send now").click()
  await expect.poll(() => reached(agent, second), { timeout: 30_000 }).toEqual([own])
  await page.waitForTimeout(3_000)
  expect(reached(agent, second)).toEqual([own])
  await expect.poll(async () => (await timers(obsidian.vaultDir)).map(([task]) => task)).toEqual([renamed])
  await notes.at(page, "it was sent to its own chat")
  notes.end({ [first]: 1, [second]: 1 })
})

test("this device cannot be written to when the chat is closed, and what waited is saved once it can be", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no copies.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const notes = new Notes("13-no-room", agent, testInfo, [second])
  await openBusyTask(obsidian, agent)
  const { page: old } = obsidian
  await say(pane(old), second)
  await expect(queued(pane(old))).toHaveCount(1)
  await old.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- it is called with its own `this` below
    const real = Storage.prototype.setItem
    Object.assign(window, { tc258Room: () => (Storage.prototype.setItem = real) })
    Storage.prototype.setItem = function (key: string, value: string) {
      if (/ai-chat-(recovery|drafts)/.test(key)) throw new DOMException("No room", "QuotaExceededError")
      real.call(this, key, value)
    }
  })
  await closeChat(old)
  await expect(pane(old).getByText(/^Not saved/).first()).toBeVisible({ timeout: 10_000 })
  await expect(pane(old).getByText(second.split("\n")[0]).first()).toBeVisible()
  await notes.at(old, "it is not saved, and still on the screen")
  await old.evaluate(() => (window as unknown as { tc258Room(): void }).tc258Room())
  await pane(old).getByRole("button", { name: "Retry saving", exact: true }).click()
  await expect.poll(() => onDevice(old, second)).not.toEqual([])

  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 1)
  await openCopy(page)
  await expect.poll(() => unsent(page)).toEqual([`Not sent: ${second}`])
  await notes.at(page, "the row of the copy was opened")
  notes.end({ [first]: 1, [second]: 0 })
})

const PROJECT = "Projects/Course site.md"

test("the project of a chat is done after the chat was closed, and what waited is read in full", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no copies.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const notes = new Notes("16-project-done", agent, testInfo, [second])
  const { page: old } = obsidian
  await enableAiTasks(old, agent.cli)
  await old.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    Object.assign(plugin.settings, { projectsFolder: "Projects", projectBoardView: "board" })
    await plugin.saveSettings()
  }, PLUGIN_ID)
  await createNotes(old, { [PROJECT]: "---\nstatus: in-progress\n---\n" })
  await openTaskChute(old)
  await openList(old)
  await pane(old).locator(".ai-chat__list-heading").getByRole("button", { name: "New chat" }).click()
  await old.locator(".menu .menu-item", { hasText: "Course site" }).click()
  await expect(box(pane(old))).toBeVisible({ timeout: 20_000 })
  await say(pane(old), first)
  await expect(working(pane(old))).toBeVisible({ timeout: 30_000 })
  await say(pane(old), second)
  await expect(queued(pane(old))).toHaveCount(1)
  await closeChat(old)
  await old.evaluate(async (path) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      fileManager: { processFrontMatter(file: unknown, change: (meta: Record<string, unknown>) => void): Promise<void> }
    }
    await app.fileManager.processFrontMatter(app.vault.getAbstractFileByPath(path), (meta) => { meta.status = "done" })
  }, PROJECT)
  await old.waitForTimeout(1_500)

  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 1)
  await openCopy(page)
  await expect.poll(() => unsent(page)).toEqual([`Not sent: ${second}`])
  await notes.at(page, "the row of the copy was opened")
  notes.end({ [first]: 1, [second]: 0 })
})

test("a message of a copy is sent while the AI of another chat goes on writing", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no copies.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const notes = new Notes("17-other-writes", agent, testInfo, [second])
  const own = await openBusyTask(obsidian, agent)
  await say(pane(obsidian.page), second)
  await expect(queued(pane(obsidian.page))).toHaveCount(1)
  await closeForGood(obsidian.page, obsidian.vaultDir)

  // It says something five times a second for a minute, so the list is drawn all the while.
  const talks = Array.from({ length: 300 }, (_, at) => [reply(`Line ${at}. `), { waitMs: 200 }]).flat()
  strictAgent(home!, { turns: [talks, [reply("Noted.")]] })
  const page = await reopen(obsidian, agent)
  await newChat(page)
  await say(pane(page), other)
  await expect(page.locator(".ai-chat__reply", { hasText: "Line 3." })).toBeVisible({ timeout: 30_000 })
  await openCopyOf(page, second)
  await resume(page, second)
  await notes.at(page, "the other chat goes on")
  await inRow(pane(page), second, "Send now").click()
  await expect.poll(() => reached(agent, second), { timeout: 30_000 }).toEqual([own])
  await page.waitForTimeout(3_000)
  expect(reached(agent, second)).toEqual([own])
  expect(reached(agent, other)).toHaveLength(1)
  await notes.at(page, "it was sent to its own chat")
  notes.end({ [first]: 1, [second]: 1, [other]: 1 })
})

for (const leave of ["×", "■ of the task"] as const) {
  test(`a message with a picture and one without wait while the AI starts, and both are read after a restart: ${leave}`, async ({ obsidian, home }, testInfo) => {
    test.skip(isBefore, "The version before has no copies.")
    test.setTimeout(240_000)
    const agent = strictAgent(home!, { startsWith: path.join(home!, "never") })
    const notes = new Notes(`18-picture-${leave === "×" ? "close" : "stop"}`, agent, testInfo, [first, second])
    const { page: old } = obsidian
    await enableAiTasks(old, agent.cli)
    await makeTask(old)
    await openTaskChute(old)
    await play(old)
    await expect(box(pane(old))).toBeVisible({ timeout: 20_000 })
    await pane(old).locator(".ai-chat__file-input").setInputFiles({ name: "sketch.png", mimeType: "image/png", buffer: Buffer.from(PIXEL, "base64") })
    await say(pane(old), first)
    await say(pane(old), second)
    await old.waitForTimeout(1_000)
    await notes.at(old, "both were sent, and the AI has not started")
    if (leave === "×") await closeChat(old)
    else await stopTask(old)
    await old.waitForTimeout(1_000)

    strictAgent(home!, { turns: [[reply("Noted.")]] })
    const page = await reopen(obsidian, agent)
    await nothingGoesOut(page, agent, 0)
    if (leave === "×") {
      // Nothing of the chat was there to go back to: both are in the box of the next one, in the order they were written.
      expect(await show(page, first)).toBe("in the box")
      expect(await box(pane(page)).inputValue()).toBe(`${first}\n${second}`)
      await notes.at(page, "both are in the box")
      await box(pane(page)).press("Enter")
      await expect.poll(() => deliveries(agent).length, { timeout: 30_000 }).toBe(1)
      await page.waitForTimeout(3_000)
      expect(deliveries(agent)).toHaveLength(1)
      await notes.at(page, "they were sent")
      notes.end({ [first]: 1, [second]: 1 })
      return
    }
    await openCopy(page)
    await expect.poll(async () => (await waits(pane(page))).map((row) => row.replace(/^[^:]*: /, ""))).toEqual([first, second])
    await expect(pane(page).getByText("Attach the image again before sending.").first()).toBeVisible()
    await notes.at(page, "the row of the copy was opened")
    await inRow(pane(page), second, "Send now").click()
    await dialog(page).waitFor({ timeout: 3_000 }).catch(() => undefined)
    if (await dialog(page).isVisible()) await answerDialog(page, "Send")
    await expect.poll(() => reached(agent, second).length, { timeout: 30_000 }).toBe(1)
    await page.waitForTimeout(3_000)
    expect(reached(agent, first)).toEqual([])
    await expect.poll(() => onDevice(page, first)).not.toEqual([])
    await notes.at(page, "the one without a picture was sent")
    notes.end({ [first]: 0, [second]: 1 })
  })
}

test("something is half-written in the chat when the row of its copy is pressed: it stays, and what waits is read and sent beside it", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no copies.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const half = "A half-written line."
  const notes = new Notes("19-half-written", agent, testInfo, [second, third, half])
  const own = await openBusyTask(obsidian, agent)
  await say(pane(obsidian.page), second)
  await say(pane(obsidian.page), third)
  await expect(queued(pane(obsidian.page))).toHaveCount(2)
  await openTaskChute(obsidian.page)
  await stopTask(obsidian.page)
  await expect.poll(() => timers(obsidian.vaultDir), { timeout: 20_000 }).toEqual([])
  await obsidian.page.waitForTimeout(1_000)

  const page = await reopen(obsidian, agent)
  // After ■ the tab of the chat is there again, and that is where a person goes on writing.
  await expect(box(pane(page))).toBeVisible({ timeout: 20_000 })
  expect(await box(pane(page)).inputValue(), "the box of the chat").toBe("")
  await box(pane(page)).fill(half)
  await page.waitForTimeout(1_500)
  const texts = () => waits(pane(page)).then((rows) => rows.filter((row) => row.startsWith("Not sent")))
  for (const [text, stays] of [[second, [third]], [third, []]] as const) {
    await openCopyOf(page, text)
    await expect.poll(texts).toEqual([text, ...stays].map((each) => `Not sent: ${each}`))
    await notes.at(page, "the row was pressed", { screen: await pane(page).innerText() })
    expect(await onDevice(page, half)).not.toEqual([])
    await sendShown(page, text, "waits: Not sent")
    await expect.poll(() => reached(agent, text), { timeout: 30_000 }).toEqual([own])
    await page.waitForTimeout(3_000)
    for (const left of stays) expect(reached(agent, left)).toEqual([])
  }
  const left = await everywhere(page, half)
  await notes.at(page, "both were sent", { left })
  expect(left.filter(({ how }) => how === "in the box").length, "the written line is in a box").toBeGreaterThan(0)
  expect(deliveries(agent).slice(1)).toEqual([second, third].map((text) => ({ session: own, text })))
  notes.end({ [first]: 1, [second]: 1, [third]: 1, [half]: 0 })
})

test("messages wait in the chat with a Bot and in one on the right, and neither shows up in the other", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no copies.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const notes = new Notes("20-bot", agent, testInfo, [second, other])
  const { page: old } = obsidian
  await enableAiTasks(old, agent.cli)
  await makeBot(old)
  await botView(old).getByRole("button", { name: "Talk to the bot" }).click()
  const bot = (page: Page) => botView(page).locator(".ai-chat")
  await say(bot(old), "How are things?")
  await expect(working(bot(old))).toBeVisible({ timeout: 30_000 })
  await say(bot(old), other)
  await expect(queued(bot(old))).toHaveCount(1)
  await openList(old)
  await newChat(old)
  await say(pane(old), first)
  await expect(working(pane(old))).toBeVisible({ timeout: 30_000 })
  await say(pane(old), second)
  await expect(queued(pane(old))).toHaveCount(1)
  await notes.at(old, "one waits in each")

  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 2)
  await openWaiting(page, second)
  await expect.poll(() => unsent(page)).toEqual([`Not sent: ${second}`])
  // The row of the chat with the Bot opens that chat, so what waits in it is there too. It is in no other one, and in no copy.
  const ofBot = await readable(page, other)
  expect(ofBot.filter(({ row }) => !row.includes("How are things?")), "the message of the Bot in another chat on the right").toEqual([])
  expect(ofBot.length, "times it is offered on the right").toBeLessThanOrEqual(1)
  await openList(page)
  for (const text of await copies(pane(page)).allTextContents()) expect(text).not.toContain("(other)")
  await notes.at(page, "every row on the right was opened", { ofBot })
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  await expect(botView(page)).toBeVisible()
  await page.waitForTimeout(1_500)
  expect(await botView(page).evaluate((el) => `${el.textContent}${Array.from(el.querySelectorAll("textarea")).map(({ value }) => value).join()}`)).not.toContain("(second)")
  await notes.at(page, "the screen of the Bot")
  notes.end({ [first]: 1, [second]: 0, [other]: 0 })
})

// ---- the note says another AI than the one that was talked with ----

const setHost = (page: Page, host: string) =>
  page.evaluate(async ([path, wanted]) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      fileManager: { processFrontMatter(file: unknown, change: (meta: Record<string, unknown>) => void): Promise<void> }
    }
    await app.fileManager.processFrontMatter(app.vault.getAbstractFileByPath(path), (meta) => { meta.ai_task_host = wanted })
  }, [TASK, host] as const)

test("the AI of the note is changed after its chat was closed, and what waited is read and sent to the AI it was written to", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no copies.")
  test.setTimeout(240_000)
  const cursor = writeFakeAgent(home!, { host: "cursor" })
  const agent = strictAgent(home!, { turns: BUSY })
  const notes = new Notes("22-note-changes-ai", agent, testInfo, [second])
  const own = await openBusyTask(obsidian, agent)
  await say(pane(obsidian.page), second)
  await expect(queued(pane(obsidian.page))).toHaveCount(1)
  await closeChat(obsidian.page)
  await setHost(obsidian.page, "cursor")
  await obsidian.page.waitForTimeout(1_500)

  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 1)
  await openCopy(page)
  await expect.poll(() => unsent(page)).toEqual([`Not sent: ${second}`])
  await notes.at(page, "the row of the copy was opened")
  await resume(page, second)
  await inRow(pane(page), second, "Send now").click()
  await expect.poll(() => reached(agent, second), { timeout: 30_000 }).toEqual([own])
  await page.waitForTimeout(3_000)
  expect(reached(agent, second)).toEqual([own])
  expect(cursor.messages(), "what the AI of the note got").toEqual([])
  await notes.at(page, "it was sent to the chat it is of")
  notes.end({ [first]: 1, [second]: 1 })
})

for (const leave of ["×", "■ of the task", "Obsidian is closed"] as const) {
  test(`a task is started with another AI than its note says, and what waits is read and sent there: ${leave}`, async ({ obsidian, home }, testInfo) => {
    test.skip(isBefore, "The version before has no copies.")
    test.setTimeout(240_000)
    const cursor = writeFakeAgent(home!, { host: "cursor" })
    const agent = strictAgent(home!, { turns: BUSY })
    const notes = new Notes(`23-other-ai-${{ "×": "close", "■ of the task": "stop", "Obsidian is closed": "quit" }[leave]}`, agent, testInfo, [second])
    const { page: old } = obsidian
    await enableAiTasks(old, agent.cli)
    await old.evaluate(([id, cli]) => {
      const { settings } = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      Object.assign(settings, { aiTaskCursorPath: cli, goalFeatureEnabled: true, goalsFolder: "Goals", goalTreeFilter: { states: ["todo", "in-progress", "done"], due: [], kind: [] } })
    }, [PLUGIN_ID, cursor.cli] as const)
    await createNotes(old, {
      "Goals/Launch the course.md": "---\nstatus: in-progress\n---\n",
      [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(old)}"`, 'goal: "[[Launch the course]]"', ...taskIdLines(TASK), "ai_task: true", "ai_task_host: cursor", "---", "", "## Prompt", "", "Write the page itself.", ""].join("\n"),
    })
    await openTaskChute(old)
    await old.locator('.taskchute-view-root .taskchute-screen-buttons [data-screen="tree"]').click()
    const row = old.locator(".goal-tree__row--task", { hasText: "Write the page" })
    await expect(row).toBeVisible()
    await row.hover()
    await row.locator(".goal-tree__ai").click()
    await startFromAiMenu(old, { mode: "Advance", ai: "Claude Code" })
    await expect(working(pane(old))).toBeVisible({ timeout: 30_000 })
    const started = agent.received().filter(({ method }) => method === "session/prompt")
    const own = String(started[0].params.sessionId)
    await say(pane(old), second)
    await expect(queued(pane(old))).toHaveCount(1)
    expect(fs.readFileSync(path.join(obsidian.vaultDir, TASK), "utf8")).toContain("ai_task_host: cursor")
    await notes.at(old, "one waits behind the reply")
    if (leave === "×") await closeChat(old)
    if (leave === "■ of the task") {
      await openTaskChute(old)
      await stopTask(old)
    }
    await old.waitForTimeout(1_000)

    const page = await reopen(obsidian, agent)
    await nothingGoesOut(page, agent, 1)
    const how = await show(page, second)
    await notes.at(page, "where it waits was opened", { how })
    if (how === "in the box") expect(await box(pane(page)).inputValue()).toBe(second)
    else expect(await unsent(page)).toEqual([`Not sent: ${second}`])
    await sendShown(page, second, how)
    await expect.poll(() => reached(agent, second), { timeout: 30_000 }).toEqual([own])
    await page.waitForTimeout(3_000)
    expect(reached(agent, second)).toEqual([own])
    expect(cursor.messages(), "what the AI of the note got").toEqual([])
    // From the box of the chat it is only written on in that chat: the timer that ■ ended stays so, in the version before too (quick.spec.ts, 45).
    await expect(measured(page)).toHaveCount(how === "in the box" ? 0 : 1)
    expect((await everywhere(page, second)).filter(isUnsent), "offered once more").toEqual([])
    await notes.at(page, "it was sent to the chat it is of")
    notes.end({ [second]: 1 })
  })
}
