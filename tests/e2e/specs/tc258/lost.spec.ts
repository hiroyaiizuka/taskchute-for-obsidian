import fs from "node:fs"
import path from "node:path"
import type { Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import type { ObsidianSession } from "../../obsidian/launch"
import { PLUGIN_ID, enableAiTasks, openTaskChute, rowState, taskRow } from "../../helpers/aiTask"
import { reply, type FakeAgent } from "../../helpers/fakeAgent"
import {
  Notes, TASK, TEXTS, answerDialog, box, closeChat, copies, deliveries, dialog, everywhere, inRow, isBefore, makeTask, measured, newChat, nothingGoesOut,
  isUnsent, onDevice, openCopy, openList, openWaiting, pane, play, queued, reached, readable, reopen, running, say, sendShown, settingsAtRest, watchSettings, show, stopTask, strictAgent,
  survey, timers, waits,
} from "../../helpers/tc258"

// Operations 1 to 7, 10, 12, 14 and 15 of the device check, and Continue from
// the screen of a copy. The words of a person are read in full after Obsidian
// was opened again, and reach the AI once, only when the person sends them.

const { first, second, third } = TEXTS
const REQUEST = "Write the page itself."
const never = (home: string) => path.join(home, "never")

/** A task that asks nothing itself: its chat is empty until the person writes in it. */
async function openBlankChat({ page }: ObsidianSession, agent: FakeAgent): Promise<void> {
  await enableAiTasks(page, agent.cli)
  await makeTask(page)
  await openTaskChute(page)
  await play(page)
  await expect(box(pane(page))).toBeVisible({ timeout: 20_000 })
}

/** A task that asks something, and its AI works on it. */
async function startWorking({ page }: ObsidianSession, agent: FakeAgent): Promise<void> {
  await enableAiTasks(page, agent.cli)
  await makeTask(page, { prompt: REQUEST })
  await openTaskChute(page)
  await play(page)
  await expect(page.locator(".ai-chat__reply", { hasText: "Working on it." })).toBeVisible({ timeout: 30_000 })
}

const isKept = (page: Page, text: string) => expect.poll(() => onDevice(page, text)).not.toEqual([])

/** What becomes of it in the version before: nothing is asked of it, only written down. */
async function writeDown(notes: Notes, page: Page, agent: FakeAgent, texts: readonly string[], expected: Record<string, number>): Promise<void> {
  const left: Record<string, unknown> = {}
  for (const text of texts) left[text.split("\n")[0]] = { device: await onDevice(page, text), readable: await readable(page, text), sent: reached(agent, text).length }
  await notes.at(page, "every row was opened", { left })
  notes.end(expected)
}

// ---- 1 to 5: its AI has put nothing of the chat down ----

const LEAVES: Record<string, { op: string; leave: (page: Page) => Promise<void> }> = {
  "its chat is closed with ×": { op: "01-close", leave: (page) => closeChat(page) },
  "the reply is stopped with ■ of the chat": {
    op: "03-stop-chat",
    leave: async (page) => {
      await pane(page).locator(".ai-chat__send[aria-label='Stop']").click()
      await expect(pane(page).locator(".ai-chat__working")).toHaveCount(0)
    },
  },
  "the task is stopped with ■ of its row": { op: "04-stop-task", leave: (page) => stopTask(page) },
  "Obsidian is closed": { op: "05-quit", leave: () => Promise.resolve() },
}

test.describe("One message was sent in the chat of a task, and its AI has put nothing down", () => {
  for (const [name, { op, leave }] of Object.entries(LEAVES)) {
    test(`${name}, and it is read in full after Obsidian is opened again${op === "01-close" ? ", and sent again only once that is confirmed" : ""}`, async ({ obsidian, home }, testInfo: TestInfo) => {
      test.setTimeout(240_000)
      const agent = strictAgent(home!, { forgets: true, turns: [["until-stopped"]] })
      const notes = new Notes(op, agent, testInfo, [first])
      await openBlankChat(obsidian, agent)
      await say(pane(obsidian.page), first)
      await expect.poll(() => reached(agent, first).length, { timeout: 30_000 }).toBe(1)
      const [old] = reached(agent, first)
      await notes.at(obsidian.page, "it is with its AI")
      await leave(obsidian.page)
      await obsidian.page.waitForTimeout(1_000)
      await notes.at(obsidian.page, name)

      strictAgent(home!, { forgets: true, turns: [[reply("Noted.")]] })
      const page = await reopen(obsidian, agent)
      await nothingGoesOut(page, agent, 1)
      await notes.at(page, "Obsidian was opened again", { rows: await copies(pane(page)).count() })
      if (isBefore) return writeDown(notes, page, agent, [first], { [first]: 1 })

      if (op === "04-stop-task") {
        expect(await rowState(taskRow(page, TASK)), "the stopped task").toBe("done")
        expect(await running(page), "AIs that started by themselves").toBe(0)
      }
      if (op === "03-stop-chat" || op === "05-quit") {
        // The chat itself comes back, with the message in it or beside it as unconfirmed. It is never offered as not sent.
        const found = await everywhere(page, first)
        await notes.at(page, "every tab and row was opened", { found })
        expect(found, "where it is read in full").not.toEqual([])
        expect(found.filter(({ how }) => how !== "in the conversation" && how !== "waits: Delivery unconfirmed")).toEqual([])
        await nothingGoesOut(page, agent, 1)
        notes.end({ [first]: 1 })
        return
      }
      await openCopy(page)
      await expect.poll(() => waits(pane(page))).toEqual([`Delivery unconfirmed: ${first}`])
      await nothingGoesOut(page, agent, 1)
      await notes.at(page, "the row of the copy was opened")
      if (op !== "01-close") {
        notes.end({ [first]: 1 })
        return
      }

      // Operation 2: the warning, Cancel, and only then once more.
      await inRow(pane(page), first, "Resend").click()
      await expect(dialog(page)).toContainText("duplicate")
      await notes.at(page, "Resend was pressed")
      await answerDialog(page, "Cancel")
      await nothingGoesOut(page, agent, 1)
      await expect.poll(() => waits(pane(page))).toEqual([`Delivery unconfirmed: ${first}`])
      await inRow(pane(page), first, "Resend").click()
      await answerDialog(page, "Resend")
      await expect.poll(() => reached(agent, first).length, { timeout: 30_000 }).toBe(2)
      await page.waitForTimeout(3_000)
      const all = reached(agent, first)
      expect(all).toHaveLength(2)
      expect(all[1], "its AI knows nothing of the old chat: it goes to a new one").not.toBe(old)
      expect(deliveries(agent)).toHaveLength(2)
      await notes.at(page, "it was sent again")
      notes.end({ [first]: 2 })
    })
  }
})

// ---- 6: before the chat has a number ----

test("two messages are sent while the AI starts, the task is stopped, and after a restart only the chosen one goes out", async ({ obsidian, home }, testInfo) => {
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { startsWith: never(home!) })
  const notes = new Notes("06-starting", agent, testInfo, [first, second])
  await openBlankChat(obsidian, agent)
  await say(pane(obsidian.page), first)
  await say(pane(obsidian.page), second)
  await obsidian.page.waitForTimeout(1_000)
  await notes.at(obsidian.page, "both were sent, and the AI has not started")
  await stopTask(obsidian.page)
  await obsidian.page.waitForTimeout(1_000)
  await notes.at(obsidian.page, "the task was stopped")
  expect(deliveries(agent)).toEqual([])

  strictAgent(home!, { turns: [[reply("Noted.")]] })
  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 0)
  if (isBefore) return writeDown(notes, page, agent, [first, second], { [first]: 0, [second]: 0 })
  await openCopy(page)
  await expect.poll(() => waits(pane(page))).toEqual([`Not sent: ${first}`, `Not sent: ${second}`])
  await notes.at(page, "the row of the copy was opened")
  await inRow(pane(page), second, "Send now").click()
  if (await dialog(page).isVisible().catch(() => false)) await answerDialog(page, "Send")
  else {
    await expect(dialog(page)).toBeVisible({ timeout: 3_000 }).catch(() => undefined)
    if (await dialog(page).isVisible()) await answerDialog(page, "Send")
  }
  await expect.poll(() => reached(agent, second).length, { timeout: 30_000 }).toBe(1)
  await page.waitForTimeout(3_000)
  expect(reached(agent, first)).toEqual([])
  expect(reached(agent, second)).toHaveLength(1)
  await isKept(page, first)
  await openCopy(page)
  await expect.poll(async () => (await waits(pane(page))).filter((row) => row.includes(first))).toEqual([`Not sent: ${first}`])
  await notes.at(page, "one was sent, and the other is still there")
  notes.end({ [first]: 0, [second]: 1 })
})

// ---- 7: what waits is only in its own chat ----

test("two messages wait behind a reply, the chat is closed, and they are only in the copy of that chat", async ({ obsidian, home }, testInfo) => {
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: [[reply("Working on it."), "until-stopped"], [reply("Noted.")]] })
  const notes = new Notes("07-own-chat", agent, testInfo, [second, third])
  await openBlankChat(obsidian, agent)
  await say(pane(obsidian.page), first)
  await expect(obsidian.page.locator(".ai-chat__reply", { hasText: "Working on it." })).toBeVisible({ timeout: 30_000 })
  const [own] = reached(agent, first)
  await say(pane(obsidian.page), second)
  await say(pane(obsidian.page), third)
  await expect(queued(pane(obsidian.page))).toHaveCount(2)
  await notes.at(obsidian.page, "two wait")
  await closeChat(obsidian.page)
  await newChat(obsidian.page)
  await obsidian.page.waitForTimeout(1_500)
  const elsewhere = { box: await box(pane(obsidian.page)).inputValue(), waits: await waits(pane(obsidian.page)) }
  await notes.at(obsidian.page, "another chat was opened", { elsewhere })
  if (!isBefore) expect(elsewhere, "the other chat").toEqual({ box: "", waits: [] })

  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 1)
  if (isBefore) return writeDown(notes, page, agent, [second, third], { [first]: 1, [second]: 0, [third]: 0 })
  await openList(page)
  await expect(copies(pane(page))).toHaveCount(1)
  await openCopy(page)
  await expect.poll(async () => (await waits(pane(page))).filter((row) => row.startsWith("Not sent"))).toEqual([`Not sent: ${second}`, `Not sent: ${third}`])
  await notes.at(page, "the row of the copy was opened")
  await newChat(page)
  await page.waitForTimeout(1_500)
  expect({ box: await box(pane(page)).inputValue(), waits: await waits(pane(page)) }, "a new chat").toEqual({ box: "", waits: [] })

  await openCopy(page)
  await pane(page).getByRole("button", { name: "Resume conversation", exact: true }).click()
  await expect(inRow(pane(page), second, "Send now")).toBeEnabled({ timeout: 30_000 })
  await nothingGoesOut(page, agent, 1)
  await inRow(pane(page), second, "Send now").click()
  await expect.poll(() => reached(agent, second), { timeout: 30_000 }).toEqual([own])
  await page.waitForTimeout(3_000)
  expect(reached(agent, second)).toEqual([own])
  expect(reached(agent, third)).toEqual([])
  await isKept(page, third)
  await notes.at(page, "one was sent to its own chat")
  notes.end({ [first]: 1, [second]: 1, [third]: 0 })
})

// ---- 10: signed out ----

test("the AI is signed out, the chat is closed, and the message is read before signing in and sent after it", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before is compared in 1, 3, 4, 5, 7 and 9.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { signedIn: false })
  const notes = new Notes("10-signed-out", agent, testInfo, [first])
  await openBlankChat(obsidian, agent)
  await say(pane(obsidian.page), first)
  await expect(obsidian.page.locator(".ai-chat__card.is-sign-in")).toBeVisible({ timeout: 30_000 })
  const asked = deliveries(agent).length
  await notes.at(obsidian.page, "it asks to sign in")
  await closeChat(obsidian.page)
  await obsidian.page.waitForTimeout(1_000)

  let page = await reopen(obsidian, agent)
  // In the box, where the person can send it, or among what waits.
  const found = await everywhere(page, first)
  await notes.at(page, "it is read, still signed out", { found })
  expect(found, "where it is read in full").not.toEqual([])
  await nothingGoesOut(page, agent, asked)

  // The person signs in, as in a terminal, and Obsidian is opened again.
  strictAgent(home!, { turns: [[reply("Noted.")]] })
  page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, asked)
  if ((await show(page, first)) === "in the box") await box(pane(page)).press("Enter")
  else await inRow(pane(page), first, "Send now").click()
  await expect(dialog(page)).toBeVisible({ timeout: 5_000 }).catch(() => undefined)
  if (await dialog(page).isVisible()) await answerDialog(page, "Send")
  await expect(page.locator(".ai-chat__reply", { hasText: "Noted." }).first()).toBeAttached({ timeout: 30_000 }).catch(() => undefined)
  await expect.poll(() => reached(agent, first).length, { timeout: 30_000 }).toBe(asked + 1)
  await page.waitForTimeout(3_000)
  expect(reached(agent, first)).toHaveLength(asked + 1)
  await notes.at(page, "it was sent once, signed in")
  notes.end({ [first]: asked + 1 })
})

// ---- 14, 15 and Continue: the task goes on ----

test("Obsidian is closed while the AI starts, and Continue sends the request once, while the message after it waits", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before is compared in 1, 3, 4, 5, 7 and 9.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { startsWith: never(home!) })
  const notes = new Notes("14-continue-start", agent, testInfo, [second])
  await enableAiTasks(obsidian.page, agent.cli)
  await makeTask(obsidian.page, { prompt: REQUEST })
  await openTaskChute(obsidian.page)
  await play(obsidian.page)
  await expect.poll(() => agent.received().filter(({ method }) => method === "initialize").length, { timeout: 30_000 }).toBe(1)
  await say(pane(obsidian.page), second)
  await expect(queued(pane(obsidian.page)).filter({ hasText: "(second)" })).toBeVisible()
  await expect.poll(() => timers(obsidian.vaultDir)).toHaveLength(1)
  const before = await timers(obsidian.vaultDir)
  await notes.at(obsidian.page, "the AI starts, and one waits", { timers: before })

  strictAgent(home!, { turns: [[reply("Noted.")]] })
  const page = await reopen(obsidian, agent)
  await expect.poll(() => rowState(taskRow(page, TASK)), { timeout: 20_000 }).toBe("running")
  await nothingGoesOut(page, agent, 0)
  await openList(page)
  await notes.at(page, "Obsidian was opened again", { rows: await pane(page).locator(".ai-chat__list .ai-chat__row:visible").allTextContents() })
  const go = pane(page).getByRole("button", { name: "Continue", exact: true })
  const rows = pane(page).locator(".ai-chat__list .ai-chat__row[data-run]:visible")
  for (let at = 0; at < (await rows.count()); at += 1) {
    await openList(page)
    await rows.nth(at).locator(".ai-chat__row-self").click()
    await page.waitForTimeout(1_500)
    if (await go.isVisible()) break
  }
  await go.click()
  await expect.poll(() => reached(agent, REQUEST).length, { timeout: 30_000 }).toBe(1)
  await page.waitForTimeout(3_000)
  expect(reached(agent, REQUEST)).toHaveLength(1)
  expect(reached(agent, second)).toEqual([])
  await isKept(page, second)
  expect(await timers(obsidian.vaultDir), "the timer").toEqual(before)
  const found = await everywhere(page, second)
  await notes.at(page, "Continue was pressed", { timers: await timers(obsidian.vaultDir), found, ...(found.length ? {} : { seen: await survey(page) }) })
  expect(found, "where it is read in full").not.toEqual([])
  await expect(pane(page).locator(".ai-chat__open-tab", { hasText: "Write the page" }), "tabs of the one chat").toHaveCount(1)
  expect(found.filter((each) => !isUnsent(each)), "said otherwise").toEqual([])
  expect(reached(agent, second)).toEqual([])
  const [own] = reached(agent, REQUEST)
  // It goes out once, to the chat it was written in, from the one place that offers it.
  const how = await show(page, second)
  await notes.at(page, "where it can be sent", { how })
  await sendShown(page, second, how)
  if (await dialog(page).waitFor({ timeout: 3_000 }).then(() => true, () => false)) await answerDialog(page, "Send")
  await expect.poll(() => reached(agent, second), { timeout: 30_000 }).toEqual([own])
  await page.waitForTimeout(3_000)
  expect(reached(agent, second)).toEqual([own])
  expect((await everywhere(page, second)).filter(isUnsent), "offered once more").toEqual([])
  await notes.at(page, "it was sent")
  expect(reached(agent, REQUEST)).toHaveLength(1)
  notes.end({ [REQUEST]: 1, [second]: 1 })
})

test("Obsidian is closed in the middle of a reply, the task is started anew, and its request goes out once while the message waits", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before is compared in 1, 3, 4, 5, 7 and 9.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: [[reply("Working on it."), "until-stopped"], [reply("Noted.")]] })
  const notes = new Notes("15-start-anew", agent, testInfo, [second])
  await startWorking(obsidian, agent)
  const [own] = reached(agent, REQUEST)
  await say(pane(obsidian.page), second)
  await expect(queued(pane(obsidian.page))).toHaveCount(1)
  await notes.at(obsidian.page, "one waits behind the reply")

  strictAgent(home!, { turns: [[reply("Noted.")]] })
  const page = await reopen(obsidian, agent)
  await expect.poll(() => rowState(taskRow(page, TASK)), { timeout: 20_000 }).toBe("running")
  await nothingGoesOut(page, agent, 1)
  await stopTask(page)
  // A message still waits in the chat before: the task is not started over it, and that chat is shown.
  await play(page)
  await expect(page.locator(".notice", { hasText: "was not sent yet" })).toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(3_000)
  expect(reached(agent, REQUEST)).toHaveLength(1)
  const found = await everywhere(page, second)
  await notes.at(page, "it waits, so the task was not started", { found })
  expect(found, "where it is read in full").not.toEqual([])
  const tabs = pane(page).locator(".ai-chat__open-tab", { hasText: "Write the page" })
  await tabs.first().locator(".ai-chat__open-tab-button").click()
  await page.waitForTimeout(1_000)
  await closeChat(page, pane(page), false)
  await dialog(page).waitFor({ timeout: 3_000 }).catch(() => undefined)
  if (await dialog(page).isVisible()) await answerDialog(page, "Stop and close")
  await page.waitForTimeout(1_500)
  await notes.at(page, "that chat was closed")
  await play(page)
  await expect.poll(() => reached(agent, REQUEST).length, { timeout: 30_000 }).toBe(2)
  await page.waitForTimeout(3_000)
  const all = reached(agent, REQUEST)
  expect(all, "once for each start").toHaveLength(2)
  expect(all[1]).not.toBe(own)
  expect(reached(agent, second)).toEqual([])
  const kept = await everywhere(page, second)
  await notes.at(page, "the task was started anew, and every tab and row was opened", { kept })
  expect(kept, "where it is read in full").not.toEqual([])
  expect(kept.filter((each) => !isUnsent(each)), "said otherwise").toEqual([])
  // It goes out once, to the chat it was written in, from the one place that offers it.
  const how = await show(page, second)
  await notes.at(page, "where it can be sent", { how })
  await sendShown(page, second, how)
  if (await dialog(page).waitFor({ timeout: 3_000 }).then(() => true, () => false)) await answerDialog(page, "Send")
  await expect.poll(() => reached(agent, second), { timeout: 30_000 }).toEqual([own])
  await page.waitForTimeout(3_000)
  expect(reached(agent, second)).toEqual([own])
  expect((await everywhere(page, second)).filter(isUnsent), "offered once more").toEqual([])
  await notes.at(page, "it was sent")
  expect(reached(agent, REQUEST)).toHaveLength(2)
  notes.end({ [REQUEST]: 2, [second]: 1 })
})

test("Continue on the screen of a copy goes on with the chat, and what waits stays", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no such screen.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: [[reply("Working on it."), "until-stopped"], [reply("Noted.")]] })
  const notes = new Notes("24-continue-closed", agent, testInfo, [second])
  await startWorking(obsidian, agent)
  const [own] = reached(agent, REQUEST)
  await say(pane(obsidian.page), second)
  await expect(queued(pane(obsidian.page))).toHaveCount(1)
  await closeChat(obsidian.page)
  await obsidian.page.waitForTimeout(1_500)

  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 1)
  await openCopy(page)
  await expect.poll(() => waits(pane(page))).toEqual([`Not sent: ${second}`])
  await notes.at(page, "the row of the copy was opened")
  await pane(page).getByRole("button", { name: "Continue", exact: true }).click()
  await expect.poll(() => deliveries(agent).length, { timeout: 30_000 }).toBe(2)
  await page.waitForTimeout(4_000)
  expect(deliveries(agent).slice(1)).toEqual([{ session: own, text: "Continue" }])
  await expect(measured(page)).toHaveCount(1)
  await openWaiting(page, second)
  await expect.poll(async () => (await waits(pane(page))).filter((row) => row.includes(second))).toEqual([`Not sent: ${second}`])
  await notes.at(page, "Continue was pressed")
  notes.end({ [REQUEST]: 1, [second]: 0 })
})

test("Continue in the chat that was cut off goes on with the reply, and what waits stays, with one and the same timer", async ({ obsidian, home }, testInfo) => {
  test.skip(isBefore, "The version before has no such screen.")
  test.setTimeout(240_000)
  const agent = strictAgent(home!, { turns: [[reply("Working on it."), "until-stopped"], [reply("Noted.")]] })
  const notes = new Notes("21-continue-copy", agent, testInfo, [second])
  await startWorking(obsidian, agent)
  const [own] = reached(agent, REQUEST)
  await say(pane(obsidian.page), second)
  await expect(queued(pane(obsidian.page))).toHaveCount(1)
  await expect.poll(() => timers(obsidian.vaultDir)).toHaveLength(1)
  const before = await timers(obsidian.vaultDir)

  const page = await reopen(obsidian, agent)
  await nothingGoesOut(page, agent, 1)
  // How far Obsidian got as it closed decides whether it waits below the chat or stands in it as not sent.
  const read = await everywhere(page, second)
  expect(read, "where it is read in full").not.toEqual([])
  expect(read.filter((each) => !isUnsent(each)), "said otherwise").toEqual([])
  await openList(page)
  await pane(page).locator(".ai-chat__list .ai-chat__row[data-run]:visible", { hasText: "Write the page" }).first().locator(".ai-chat__row-self").click()
  await expect(pane(page).getByRole("button", { name: "Continue", exact: true })).toBeVisible({ timeout: 20_000 })
  await notes.at(page, "the chat was opened", { read, timers: await timers(obsidian.vaultDir) })
  await pane(page).getByRole("button", { name: "Continue", exact: true }).click()
  await expect.poll(() => deliveries(agent).length, { timeout: 30_000 }).toBe(2)
  await page.waitForTimeout(4_000)
  expect(deliveries(agent).slice(1)).toEqual([{ session: own, text: "Continue" }])
  expect(reached(agent, second)).toEqual([])
  await isKept(page, second)
  expect(await timers(obsidian.vaultDir), "the timer").toEqual(before)
  expect(await rowState(taskRow(page, TASK))).toBe("running")
  const found = await everywhere(page, second)
  await notes.at(page, "Continue was pressed", { found, timers: await timers(obsidian.vaultDir) })
  expect(found, "where it is read in full").not.toEqual([])
  expect(found.filter((each) => !isUnsent(each)), "said otherwise").toEqual([])
  // It goes out once, to the chat it was written in, from the one place that offers it.
  const how = await show(page, second)
  await notes.at(page, "where it can be sent", { how })
  await sendShown(page, second, how)
  if (await dialog(page).waitFor({ timeout: 3_000 }).then(() => true, () => false)) await answerDialog(page, "Send")
  await expect.poll(() => reached(agent, second), { timeout: 30_000 }).toEqual([own])
  await page.waitForTimeout(3_000)
  expect(reached(agent, second)).toEqual([own])
  expect((await everywhere(page, second)).filter(isUnsent), "offered once more").toEqual([])
  await notes.at(page, "it was sent")
  notes.end({ [REQUEST]: 1, [second]: 1 })
})

// ---- 12: what an earlier version left ----

const plugin = (from: string | undefined): Record<string, string> =>
  from
    ? Object.fromEntries(["main.js", "manifest.json", "styles.css"].map((file) => [`.obsidian/plugins/${PLUGIN_ID}/${file}`, fs.readFileSync(path.join(from, file), "utf8")]))
    : {}
const update = (vaultDir: string) => {
  for (const [file, text] of Object.entries(plugin(process.env.TASKCHUTE_E2E_PLUGIN_DIR))) fs.writeFileSync(path.join(vaultDir, file), text)
}

test.describe("An update from the version whose copies have the earlier form", () => {
  test.use({ seedVault: plugin(process.env.TC258_OLD_DIR) })

  test("the copy it left is read and sent, and stays until then", async ({ obsidian, home }, testInfo) => {
    test.skip(isBefore || !process.env.TC258_OLD_DIR, "Only for the update.")
    test.setTimeout(240_000)
    const agent = strictAgent(home!, { turns: [[reply("Working on it."), "until-stopped"], [reply("Noted.")]] })
    const notes = new Notes("12-update", agent, testInfo, [second, third])
    await openBlankChat(obsidian, agent)
    await say(pane(obsidian.page), first)
    await expect(obsidian.page.locator(".ai-chat__reply", { hasText: "Working on it." })).toBeVisible({ timeout: 30_000 })
    const [own] = reached(agent, first)
    await say(pane(obsidian.page), second)
    await say(pane(obsidian.page), third)
    await expect(queued(pane(obsidian.page))).toHaveCount(2)
    await closeChat(obsidian.page)
    await obsidian.page.waitForTimeout(1_500)
    await notes.at(obsidian.page, "closed in the earlier version")
    if (process.env.TC258_NOTE === "without-id" && !(await onDevice(obsidian.page, second)).length) {
      // That version keeps nothing of a note without a number: there is nothing left to update.
      await nothingGoesOut(obsidian.page, agent, 1)
      notes.end({ [first]: 1, [second]: 0, [third]: 0 })
      return
    }
    await isKept(obsidian.page, second)

    update(obsidian.vaultDir)
    await settingsAtRest(obsidian.vaultDir, obsidian.page)
    const page = await reopen(obsidian, agent)
    await nothingGoesOut(page, agent, 1)
    await isKept(page, second)
    await notes.at(page, "opened in this version")
    await openCopy(page)
    await expect.poll(async () => (await waits(pane(page))).filter((row) => row.startsWith("Not sent"))).toEqual([`Not sent: ${second}`, `Not sent: ${third}`])
    await pane(page).getByRole("button", { name: "Resume conversation", exact: true }).click()
    await expect(inRow(pane(page), second, "Send now")).toBeEnabled({ timeout: 30_000 })
    await isKept(page, second)
    await inRow(pane(page), second, "Send now").click()
    await expect.poll(() => reached(agent, second), { timeout: 30_000 }).toEqual([own])
    await page.waitForTimeout(3_000)
    expect(reached(agent, second)).toEqual([own])
    expect(reached(agent, third)).toEqual([])
    await isKept(page, third)
    await notes.at(page, "one was sent to its own chat")
    notes.end({ [first]: 1, [second]: 1, [third]: 0 })
  })
})

const PAST = "11111111-1111-4111-8111-111111111111"
for (const [from, dir] of [["the released 2.2.16", process.env.TC258_RELEASED_DIR], ["the development version", process.env.TC258_DEV_DIR]] as const) {
  test.describe(`An update from ${from}, which keeps no copies`, () => {
    test.use({ seedVault: plugin(dir) })

    test("the chats are still in the list", async ({ obsidian, home }, testInfo) => {
      test.skip(isBefore || !dir, "Only for the update.")
      test.setTimeout(240_000)
      const agent = strictAgent(home!)
      const notes = new Notes(`12-list-from-${from.includes("2.2.16") ? "released" : "dev"}`, agent, testInfo, [])
      const old = await obsidian.page.evaluate((id) => (window.app.plugins.plugins[id] as { manifest: { version: string } }).manifest.version, PLUGIN_ID)
      const vault = fs.realpathSync(obsidian.vaultDir)
      const file = path.join(home!, ".claude", "projects", "p", `${PAST}.jsonl`)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, [
        { type: "user", cwd: vault, message: { role: "user", content: "List what to do" } },
        { type: "ai-title", aiTitle: "Move house" },
        { type: "assistant", cwd: vault, message: { role: "assistant", content: [{ type: "text", text: "Pack, then clean." }] } },
      ].map((line) => `${JSON.stringify(line)}\n`).join(""))

      update(obsidian.vaultDir)
      const settings = await settingsAtRest(obsidian.vaultDir, obsidian.page)
      const watched = watchSettings(obsidian.vaultDir)
      const [errorsBefore, saidBefore] = [obsidian.errors.length, obsidian.consoleLines.length]
      const page = await reopen(obsidian, agent)
      // Which of the two starts said it, and what was in Obsidian's own files while it started.
      const starts = { ...(await watched.end(page)), inTheFirst: obsidian.errors.slice(0, errorsBefore), inTheSecond: obsidian.errors.slice(errorsBefore), linesInTheFirst: saidBefore }
      await openList(page)
      await expect(pane(page).locator(`.ai-chat__row[data-session="${PAST}"]`)).toContainText("Move house", { timeout: 20_000 })
      await expect(copies(pane(page))).toHaveCount(0)
      await notes.at(page, "the list after the update", { from: old, settings, starts })
      expect(deliveries(agent)).toEqual([])
      // Obsidian's own question as it closes, blocked because nobody clicked in it yet. It comes without the plugin as well.
      const asked = obsidian.errors.findIndex((line) => line.startsWith("[error] Blocked attempt to show a 'beforeunload' confirmation panel for a frame that never had a user gesture since its load."))
      if (asked >= 0) obsidian.errors.splice(asked, 1)
      notes.end({})
    })
  })
}
