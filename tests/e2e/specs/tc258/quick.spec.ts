import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import type { ObsidianSession } from "../../obsidian/launch"
import { enableAiTasks, openTaskChute, rowState, taskRow } from "../../helpers/aiTask"
import { reply, type FakeAgent } from "../../helpers/fakeAgent"
import {
  Notes, TASK, TEXTS, answerDialog, box, closeChat, deliveries, dialog, everywhere, inRow, isBefore, isUnsent, makeTask, measured, newChat, nothingGoesOut, onDevice, openCopy,
  openList, pane, play, queued, reached, reopen, say, sendShown, stopTask, strictAgent, timers, waits,
} from "../../helpers/tc258"

// × on the chat of a task that runs, and Obsidian is closed right behind it. The
// timer that ended may not be in the vault yet, and then the task still runs
// after the restart. How long that takes is measured, in both versions, and a
// person gets the message back by the screen alone.

const { first, second, third } = TEXTS
const BUSY = [[reply("Working on it."), "until-stopped"], [reply("Noted.")]] as const
/** From the answer to "Stop and close" to the moment Obsidian is told to close. */
const DELAYS = [0, 50, 100, 250, 500, 1_000, 2_000]

async function openBusyTask({ page }: ObsidianSession, agent: FakeAgent): Promise<string> {
  await enableAiTasks(page, agent.cli)
  await makeTask(page)
  await openTaskChute(page)
  await play(page)
  await expect(box(pane(page))).toBeVisible({ timeout: 20_000 })
  await say(pane(page), first)
  await expect(pane(page).locator(".ai-chat__reply", { hasText: "Working on it." })).toBeVisible({ timeout: 30_000 })
  await say(pane(page), second)
  await expect(queued(pane(page))).toHaveCount(1)
  return reached(agent, first)[0]
}

const timerFile = (vaultDir: string) => path.join(vaultDir, "TaskChute", "Logs", "running-task.json")
const runsAgain = async (page: Page) => (await rowState(taskRow(page, TASK))) === "running"

for (const delay of DELAYS) {
  test(`Obsidian is closed ${delay} ms after ×: whether the task still runs after the restart`, async ({ obsidian, home }, testInfo) => {
    test.setTimeout(180_000)
    const agent = strictAgent(home!, { turns: BUSY })
    const notes = new Notes(`40-quick-${delay}-${testInfo.repeatEachIndex}`, agent, testInfo, [second])
    await openBusyTask(obsidian, agent)
    const { page: old } = obsidian
    await closeChat(old, pane(old), false)
    const yes = dialog(old).getByRole("button", { name: "Stop and close", exact: true })
    await yes.waitFor()
    await yes.click()
    const since = Date.now()
    await old.waitForTimeout(delay)
    const atClose = { ms: Date.now() - since, timers: (await timers(obsidian.vaultDir)).length }
    const page = await reopen(obsidian, agent)
    await page.waitForTimeout(3_000)
    const stays = await runsAgain(page)
    await notes.at(page, "Obsidian was opened again", { quick: { delay, ...atClose, stays, kept: await onDevice(page, second) } })
    await nothingGoesOut(page, agent, 1)
    if (!isBefore) await expect.poll(() => onDevice(page, second), "the message on this device").not.toEqual([])
    if (delay >= 1_000) expect(stays, "a task that was stopped a second before still runs").toBe(false)
    notes.end({ [first]: 1, [second]: 0 })
  })
}

test("how long the timer that ended takes to be in the vault", async ({ obsidian, home }, testInfo) => {
  test.setTimeout(180_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const notes = new Notes(`41-timer-${testInfo.repeatEachIndex}`, agent, testInfo, [second])
  await openBusyTask(obsidian, agent)
  const { page } = obsidian
  await expect.poll(() => timers(obsidian.vaultDir)).toHaveLength(1)
  await closeChat(page, pane(page), false)
  const yes = dialog(page).getByRole("button", { name: "Stop and close", exact: true })
  await yes.waitFor()
  await yes.click()
  const since = Date.now()
  let ms = -1
  while (Date.now() - since < 20_000) {
    if (/^\s*\[\s*\]\s*$/.test(fs.readFileSync(timerFile(obsidian.vaultDir), "utf8"))) { ms = Date.now() - since; break }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  await notes.at(page, "the timer ended", { timerEndedAfterMs: ms })
  expect(ms, "it ended").toBeGreaterThanOrEqual(0)
  notes.end({ [first]: 1, [second]: 0 })
})

test("Obsidian is closed at once after ×, and by the screen alone the message is read and sent once", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no copies.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const notes = new Notes(`42-quick-back-${testInfo.repeatEachIndex}`, agent, testInfo, [second])
  const own = await openBusyTask(obsidian, agent)
  await closeChat(obsidian.page)
  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 1)
  const stays = await runsAgain(page)
  await openCopy(page)
  await expect.poll(async () => (await waits(pane(page))).filter((row) => row.startsWith("Not sent"))).toEqual([`Not sent: ${second}`])
  await notes.at(page, "the row of the copy was opened", { stays })
  const resume = pane(page).getByRole("button", { name: "Resume conversation", exact: true })
  if (stays) {
    // The task still runs, so the chat is not started beside it, and that is said.
    await resume.click()
    await page.waitForTimeout(3_000)
    await notes.at(page, "Resume conversation was pressed while the task runs", { isEnabled: await inRow(pane(page), second, "Send now").isEnabled() })
    expect(reached(agent, second)).toEqual([])
    await expect.poll(() => onDevice(page, second)).not.toEqual([])
    await openTaskChute(page)
    await stopTask(page)
    await notes.at(page, "the task was stopped with ■")
    await openCopy(page)
  }
  await resume.click()
  const now = inRow(pane(page), second, "Send now")
  await expect(now).toBeEnabled({ timeout: 30_000 })
  await notes.at(page, "it was resumed")
  await now.click()
  await expect.poll(() => reached(agent, second), { timeout: 30_000 }).toEqual([own])
  await page.waitForTimeout(3_000)
  expect(reached(agent, second)).toEqual([own])
  expect((await everywhere(page, second)).filter(isUnsent), "offered once more").toEqual([])
  await notes.at(page, "it was sent", { stays })
  notes.end({ [first]: 1, [second]: 1 })
})

for (const leave of ["×", "■ of the task"] as const) {
  test(`two wait when the chat is left with ${leave}: each has a row of its own, and goes out alone`, async ({ obsidian, home }, testInfo) => {
    test.skip(isBefore, "The version before has no copies.")
    test.setTimeout(240_000)
    const agent = strictAgent(home!, { turns: BUSY })
    const notes = new Notes(`43-two-${leave === "×" ? "close" : "stop"}-${testInfo.repeatEachIndex}`, agent, testInfo, [second, third])
    const own = await openBusyTask(obsidian, agent)
    const { page: old } = obsidian
    await say(pane(old), third)
    await expect(queued(pane(old))).toHaveCount(2)
    if (leave === "×") await closeChat(old)
    else { await openTaskChute(old); await stopTask(old) }
    await expect.poll(() => timers(obsidian.vaultDir), { timeout: 20_000 }).toEqual([])
    await old.waitForTimeout(1_000)

    const page = await reopen(obsidian, agent)
    await nothingGoesOut(page, agent, 1)
    // What the person has before them, and what leads from there to the row of the copy.
    await notes.at(page, "as Obsidian opened", { screen: await pane(page).innerText() })
    await openList(page)
    await notes.at(page, "the list", { screen: await pane(page).innerText() })
    const row = pane(page).locator(`.ai-chat__list .ai-chat__row[data-session="${own}"]:visible`)
    if (await row.count()) {
      await row.locator(".ai-chat__row-self").click()
      await expect(box(pane(page))).toBeVisible({ timeout: 20_000 })
      await page.waitForTimeout(1_500)
      expect(await box(pane(page)).inputValue(), "the box of the chat").toBe("")
      await notes.at(page, "the chat itself was opened", { screen: await pane(page).innerText() })
    }
    const back = pane(page).locator(".ai-chat__back")
    await notes.at(page, "the way back to the list", { hasBack: await back.isVisible() })
    for (const [text, stays] of [[second, [third]], [third, []]] as const) {
      await openCopy(page)
      await expect.poll(async () => (await waits(pane(page))).filter((each) => each.startsWith("Not sent"))).toEqual([text, ...stays].map((each) => `Not sent: ${each}`))
      await notes.at(page, "the row of the copy was opened")
      await sendShown(page, text, "waits: Not sent")
      await expect.poll(() => reached(agent, text), { timeout: 30_000 }).toEqual([own])
      await page.waitForTimeout(3_000)
      for (const left of stays) expect(reached(agent, left)).toEqual([])
    }
    expect(deliveries(agent).map((each) => each.text).filter((text) => text.includes("(second)") && text.includes("(third)")), "joined in one").toEqual([])
    expect([reached(agent, second), reached(agent, third)]).toEqual([[own], [own]])
    await notes.at(page, "both were sent")
    notes.end({ [first]: 1, [second]: 1, [third]: 1 })
  })
}

test("two wait after ■ of the task, and what is written anew in the chat goes out alone", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no copies.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const fresh = "Read it once more (new)."
  const notes = new Notes(`44-new-beside-two-${testInfo.repeatEachIndex}`, agent, testInfo, [second, third, fresh])
  const own = await openBusyTask(obsidian, agent)
  await say(pane(obsidian.page), third)
  await expect(queued(pane(obsidian.page))).toHaveCount(2)
  await openTaskChute(obsidian.page)
  await stopTask(obsidian.page)
  await expect.poll(() => timers(obsidian.vaultDir), { timeout: 20_000 }).toEqual([])
  await obsidian.page.waitForTimeout(1_000)
  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 1)
  // The tab of the chat is there again. In the list the row of the copy stands for it.
  await expect(box(pane(page))).toBeVisible({ timeout: 20_000 })
  expect(await box(pane(page)).inputValue(), "the box of the chat").toBe("")
  await notes.at(page, "its tab is there again", { screen: await pane(page).innerText() })
  await say(pane(page), fresh)
  await expect.poll(() => reached(agent, fresh), { timeout: 30_000 }).toEqual([own])
  await page.waitForTimeout(5_000)
  expect(deliveries(agent).slice(1)).toEqual([{ session: own, text: fresh }])
  await openCopy(page)
  await expect.poll(async () => (await waits(pane(page))).filter((each) => each.startsWith("Not sent"))).toEqual([`Not sent: ${second}`, `Not sent: ${third}`])
  await notes.at(page, "the two still wait")
  notes.end({ [first]: 1, [second]: 0, [third]: 0, [fresh]: 1 })
})

// Written in the chat itself once its task was stopped: the timer of the task stays as it was, in the version before too.
test("what is written in the chat after ■ of the task goes to that chat, and starts no timer", async ({ obsidian, home }, testInfo) => {
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const fresh = "Read it once more (new)."
  const notes = new Notes(`45-timer-after-stop-${testInfo.repeatEachIndex}`, agent, testInfo, [fresh])
  await enableAiTasks(obsidian.page, agent.cli)
  await makeTask(obsidian.page)
  await openTaskChute(obsidian.page)
  await play(obsidian.page)
  await expect(box(pane(obsidian.page))).toBeVisible({ timeout: 20_000 })
  await say(pane(obsidian.page), first)
  await expect(pane(obsidian.page).locator(".ai-chat__reply", { hasText: "Working on it." })).toBeVisible({ timeout: 30_000 })
  const [own] = reached(agent, first)
  await openTaskChute(obsidian.page)
  await stopTask(obsidian.page)
  await expect.poll(() => timers(obsidian.vaultDir), { timeout: 20_000 }).toEqual([])
  await obsidian.page.waitForTimeout(1_000)
  const page = await reopen(obsidian, agent)
  await expect(box(pane(page))).toBeVisible({ timeout: 20_000 })
  await say(pane(page), fresh)
  await expect.poll(() => reached(agent, fresh), { timeout: 30_000 }).toEqual([own])
  await page.waitForTimeout(3_000)
  const [counted, inFile] = [await measured(page).count(), (await timers(obsidian.vaultDir)).length]
  await notes.at(page, "it was sent in the chat", { counted, inFile })
  expect([counted, inFile]).toEqual([0, 0])
  notes.end({ [first]: 1, [fresh]: 1 })
})

// What was left by ■, and something written in the box of its chat: the row of the copy leads to "Send now", and what was written stays.
test("one waits and another is being written when ■ of the task is pressed: each is there, and the first goes out alone", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no copies.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const half = "A half-written line."
  const notes = new Notes(`46-written-before-stop-${testInfo.repeatEachIndex}`, agent, testInfo, [second, half])
  const own = await openBusyTask(obsidian, agent)
  const { page: old } = obsidian
  await box(pane(old)).fill(half)
  await openTaskChute(old)
  await stopTask(old)
  await expect.poll(() => timers(obsidian.vaultDir), { timeout: 20_000 }).toEqual([])
  await old.waitForTimeout(1_000)

  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 1)
  await expect(pane(page)).toBeVisible({ timeout: 20_000 })
  await notes.at(page, "as Obsidian opened", { screen: await pane(page).innerText(), half: await everywhere(page, half) })
  await openCopy(page)
  await expect.poll(async () => (await waits(pane(page))).filter((each) => each.startsWith("Not sent"))).toEqual([`Not sent: ${second}`])
  await notes.at(page, "the row of the copy was pressed", { screen: await pane(page).innerText() })
  expect(await onDevice(page, half)).not.toEqual([])
  await sendShown(page, second, "waits: Not sent")
  await expect.poll(() => reached(agent, second), { timeout: 30_000 }).toEqual([own])
  await page.waitForTimeout(3_000)
  const left = await everywhere(page, half)
  await notes.at(page, "the one that waited was sent", { left })
  expect(left.length, "places the written line is read in").toBeGreaterThan(0)
  expect(deliveries(agent).slice(1)).toEqual([{ session: own, text: second }])
  notes.end({ [first]: 1, [second]: 1, [half]: 0 })
})

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

/** What a person does to get what waits with a picture: a tab that is still there, or the row of its chat. Says which. */
async function boxOfPicture(page: Page, own: string, text: string): Promise<string> {
  const chat = pane(page)
  const has = async () => (await box(chat).isVisible()) && (await box(chat).inputValue()) !== ""
  const tabs = chat.locator(".ai-chat__open-tab-button")
  for (let at = 0; at < (await tabs.count()); at += 1) {
    await tabs.nth(at).click()
    await page.waitForTimeout(1_000)
    if (await has()) return `tab ${at}`
  }
  await openList(page)
  const row = chat.locator(`.ai-chat__list .ai-chat__row[data-session="${own}"]:visible`)
  await expect(row, `a way to ${text}`).toHaveCount(1, { timeout: 20_000 })
  await row.locator(".ai-chat__row-self").click()
  await expect.poll(has, { timeout: 10_000 }).toBe(true)
  return "the row of the chat"
}

// The words of a message with a picture go out from the box alone. Two of them are never in it together.
test("two with pictures wait after ■ of the task: the words of each are in the box by themselves, and go out alone", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no copies.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const notes = new Notes(`47-pictures-${testInfo.repeatEachIndex}`, agent, testInfo, [second, third])
  const { page: old } = obsidian
  await enableAiTasks(old, agent.cli)
  await makeTask(old)
  await openTaskChute(old)
  await play(old)
  await expect(box(pane(old))).toBeVisible({ timeout: 20_000 })
  await say(pane(old), first)
  await expect(pane(old).locator(".ai-chat__reply", { hasText: "Working on it." })).toBeVisible({ timeout: 30_000 })
  const [own] = reached(agent, first)
  for (const [at, text] of [second, third].entries()) {
    await pane(old).locator(".ai-chat__file-input").setInputFiles({ name: "sketch.png", mimeType: "image/png", buffer: Buffer.from(PIXEL, "base64") })
    await expect(pane(old).locator(".ai-chat__attachments")).toBeVisible()
    await say(pane(old), text)
    await expect(queued(pane(old))).toHaveCount(at + 1)
  }
  await openTaskChute(old)
  await stopTask(old)
  await expect.poll(() => timers(obsidian.vaultDir), { timeout: 20_000 }).toEqual([])
  await old.waitForTimeout(1_000)

  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 1)
  // The tab of the chat is there again, and the first of them is in its box. The other one waits in the copy.
  await expect(box(pane(page))).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => box(pane(page)).inputValue(), { timeout: 10_000 }).toBe(second)
  await notes.at(page, "as Obsidian opened", { screen: await pane(page).innerText() })
  await openCopy(page)
  await expect.poll(async () => (await waits(pane(page))).filter((each) => each.startsWith("Not sent"))).toEqual([`Not sent: ${third}`])
  await notes.at(page, "the row of the copy was opened")
  for (const text of [second, third]) {
    const way = await boxOfPicture(page, own, text)
    expect(await box(pane(page)).inputValue()).toBe(text)
    await notes.at(page, "its words are in the box", { way })
    await box(pane(page)).press("Enter")
    await expect.poll(() => reached(agent, text), { timeout: 30_000 }).toEqual([own])
    await page.waitForTimeout(3_000)
    if (text === third) break
    expect(reached(agent, third)).toEqual([])
    // The next one is put in the box once the chat is opened anew: every tab is closed.
    const close = pane(page).locator(".ai-chat__open-tab.is-active .ai-chat__open-tab-close")
    for (let left = await pane(page).locator(".ai-chat__open-tab").count(); left > 0; left -= 1) {
      if (!(await close.count())) await pane(page).locator(".ai-chat__open-tab-button").first().click()
      await close.click()
      await dialog(page).waitFor({ timeout: 3_000 }).catch(() => undefined)
      if (await dialog(page).isVisible()) await answerDialog(page, "Stop and close")
      await page.waitForTimeout(1_000)
    }
    await notes.at(page, "every tab was closed")
  }
  expect([reached(agent, second), reached(agent, third)]).toEqual([[own], [own]])
  await notes.at(page, "both were sent")
  notes.end({ [first]: 1, [second]: 1, [third]: 1 })
})

test("the chat of a copy is resumed and closed with ×, and the row of the copy leads to Send now again", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no copies.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const notes = new Notes(`48-resumed-closed-${testInfo.repeatEachIndex}`, agent, testInfo, [second])
  const own = await openBusyTask(obsidian, agent)
  await closeChat(obsidian.page)
  await expect.poll(() => timers(obsidian.vaultDir), { timeout: 20_000 }).toEqual([])
  await obsidian.page.waitForTimeout(1_000)
  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 1)
  await openCopy(page)
  await pane(page).getByRole("button", { name: "Resume conversation", exact: true }).click()
  await expect(inRow(pane(page), second, "Send now")).toBeEnabled({ timeout: 30_000 })
  await pane(page).locator(".ai-chat__open-tab.is-active .ai-chat__open-tab-close").click()
  await dialog(page).waitFor({ timeout: 3_000 }).catch(() => undefined)
  if (await dialog(page).isVisible()) await answerDialog(page, "Stop and close")
  await page.waitForTimeout(1_000)
  await notes.at(page, "it was resumed, and closed with ×")
  expect(reached(agent, second)).toEqual([])
  await openCopy(page)
  await notes.at(page, "the row of the copy was opened again")
  await sendShown(page, second, "waits: Not sent")
  await expect.poll(() => reached(agent, second), { timeout: 30_000 }).toEqual([own])
  await page.waitForTimeout(3_000)
  await notes.at(page, "it was sent")
  notes.end({ [first]: 1, [second]: 1 })
})

// Its AI never started, so the chat has no number. What is in the box must not decide whether the rest is kept.
for (const [what, written] of [["words", "A half-written line."], ["a blank", "  "]] as const) {
  test(`the AI of a task has not started: ■ of the task with ${what} in the box, then ×, and each is read and goes out alone`, async ({ obsidian, home }, testInfo) => {
    test.skip(isBefore, "The version before has no copies.")
    test.setTimeout(240_000)
    const agent = strictAgent(home!, { startsWith: path.join(home!, "never") })
    const texts = [second, third, ...(written.trim() ? [written] : [])]
    const notes = new Notes(`49-no-number-${what.replace(" ", "-")}-${testInfo.repeatEachIndex}`, agent, testInfo, texts)
    const { page: old } = obsidian
    await enableAiTasks(old, agent.cli)
    await makeTask(old)
    await openTaskChute(old)
    await play(old)
    await expect(box(pane(old))).toBeVisible({ timeout: 20_000 })
    await say(pane(old), second)
    await say(pane(old), third)
    await box(pane(old)).fill(written)
    await old.waitForTimeout(1_000)
    await notes.at(old, "both were sent, the AI has not started, and something is in the box")
    await openTaskChute(old)
    await stopTask(old)
    await expect.poll(() => timers(obsidian.vaultDir), { timeout: 20_000 }).toEqual([])
    await old.waitForTimeout(1_000)
    await notes.at(old, "the task was stopped with ■")
    await pane(old).locator(".ai-chat__open-tab.is-active .ai-chat__open-tab-close").click()
    await old.waitForTimeout(1_000)
    await expect(dialog(old)).toHaveCount(0)
    await expect(pane(old).getByText("Not saved")).toHaveCount(0)
    await notes.at(old, "its tab was closed with ×")

    strictAgent(home!, { turns: [[reply("Noted.")]] })
    const page = await reopen(obsidian, agent)
    await nothingGoesOut(page, agent, 0)
    for (const [at, text] of texts.entries()) {
      await openCopy(page)
      await expect.poll(async () => (await waits(pane(page))).filter((each) => each.startsWith("Not sent"))).toEqual(texts.slice(at).map((each) => `Not sent: ${each}`))
      await notes.at(page, "the row of the copy was opened")
      const now = inRow(pane(page), text, "Send now")
      if (!(await now.isEnabled())) await pane(page).getByRole("button", { name: "Resume conversation", exact: true }).click()
      await expect(now).toBeEnabled({ timeout: 30_000 })
      await now.click()
      await dialog(page).waitFor({ timeout: 3_000 }).catch(() => undefined)
      if (await dialog(page).isVisible()) await answerDialog(page, "Send")
      await expect.poll(() => reached(agent, text).length, { timeout: 30_000 }).toBe(1)
      await page.waitForTimeout(3_000)
      expect(deliveries(agent).map((each) => each.text)).toEqual(texts.slice(0, at + 1))
    }
    expect(new Set(deliveries(agent).map((each) => each.session)).size, "all of it in one chat").toBe(1)
    await notes.at(page, "all were sent")
    notes.end(Object.fromEntries(texts.map((text) => [text, 1])))
  })
}

// Nothing is opened again in between: the row is pressed in the same Obsidian, right after × or while the tab is still there.
test("■ of the task, × at once, and the row of the copy: what waited is there, and goes out once", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no copies.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const notes = new Notes(`50-stop-close-row-${testInfo.repeatEachIndex}`, agent, testInfo, [second])
  const own = await openBusyTask(obsidian, agent)
  const { page: old } = obsidian
  await openTaskChute(old)
  await stopTask(old)
  await pane(old).locator(".ai-chat__open-tab.is-active .ai-chat__open-tab-close").click()
  await expect(dialog(old)).toHaveCount(0)
  await openCopy(old)
  await expect.poll(async () => (await waits(pane(old))).filter((each) => each.startsWith("Not sent"))).toEqual([`Not sent: ${second}`])
  await notes.at(old, "the row of the copy was pressed right after ×")
  strictAgent(home!, { turns: [[reply("Noted.")]] })
  await sendShown(old, second, "waits: Not sent")
  await expect.poll(() => reached(agent, second), { timeout: 30_000 }).toEqual([own])
  await old.waitForTimeout(3_000)
  await notes.at(old, "it was sent")
  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 2)
  expect((await everywhere(page, second)).filter(isUnsent)).toEqual([])
  await notes.at(page, "Obsidian was opened again")
  notes.end({ [first]: 1, [second]: 1 })
})

test("■ of the task, another chat, and the row of the copy: its tab comes back, and what waited goes out once", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no copies.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: BUSY })
  const notes = new Notes(`51-stop-other-row-${testInfo.repeatEachIndex}`, agent, testInfo, [second, third])
  const own = await openBusyTask(obsidian, agent)
  const { page: old } = obsidian
  await openTaskChute(old)
  await stopTask(old)
  await old.waitForTimeout(1_000)
  await newChat(old)
  await expect(queued(pane(old))).toHaveCount(0)
  const tabs = await pane(old).locator(".ai-chat__open-tab").count()
  await openCopy(old)
  await expect.poll(async () => (await waits(pane(old))).filter((each) => each.startsWith("Not sent"))).toEqual([`Not sent: ${second}`])
  await expect(pane(old).locator(".ai-chat__open-tab")).toHaveCount(tabs)
  await notes.at(old, "the row of the copy was pressed while another chat was shown")
  strictAgent(home!, { turns: [[reply("Noted.")]] })
  await say(pane(old), third)
  await expect.poll(() => reached(agent, third), { timeout: 30_000 }).toEqual([own])
  await old.waitForTimeout(3_000)
  expect(reached(agent, second)).toEqual([])
  await sendShown(old, second, "waits: Not sent")
  await expect.poll(() => reached(agent, second), { timeout: 30_000 }).toEqual([own])
  await old.waitForTimeout(3_000)
  await notes.at(old, "it was sent")
  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 3)
  expect((await everywhere(page, second)).filter(isUnsent)).toEqual([])
  await notes.at(page, "Obsidian was opened again")
  notes.end({ [first]: 1, [second]: 1, [third]: 1 })
})
