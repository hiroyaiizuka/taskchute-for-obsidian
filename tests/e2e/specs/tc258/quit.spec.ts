import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { reply } from "../../helpers/fakeAgent"
import {
  Notes, TEXTS, box, closeChat, deliveries, everywhere, inRow, isBefore, makeTask, nothingGoesOut, openCopy, pane, play, queued, reached, reopen, say,
  stopTask, strictAgent,
} from "../../helpers/tc258"

// Obsidian ends while a message waits. Its window is closed, or its processes
// are ended: 6 seconds later, when what was written has to be on the disk, or at
// once, where only what waited for long has to be.

const { first, second, third } = TEXTS
const REQUEST = "Write the page itself."

const ENDS = [
  { end: "its window is closed", by: "closed", killed: false, wait: 2_000 },
  { end: "its processes are ended 6 seconds later", by: "killed", killed: true, wait: 6_000 },
  { end: "its processes are ended at once", by: "at-once", killed: true, wait: 0 },
] as const

type Found = Awaited<ReturnType<typeof everywhere>>

/** Where each text is read after the restart. */
async function findAll(page: Page, texts: readonly string[]): Promise<Record<string, Found>> {
  const found: Record<string, Found> = {}
  for (const text of texts) found[text] = await everywhere(page, text)
  return found
}
/** Those that are in one and the same chat more than once. */
const twice = (found: Found) => found.filter(({ row }, at) => found.findIndex((each) => each.row === row) !== at)

const CASES = [
  { name: "one waits while the AI starts", op: "starting", sent: [second] },
  { name: "one waits behind a reply", op: "working", sent: [second] },
  { name: "two were sent while the AI starts, and the task is stopped", op: "stopped", sent: [first, second] },
] as const

for (const { name, op, sent } of CASES) {
  for (const { end, by, killed, wait } of ENDS) {
    test(`${name}, and ${end}: it is read in full, once, and nothing goes out`, async ({ obsidian, home }, testInfo) => {
      test.setTimeout(180_000)
      const { page: old } = obsidian
      const agent = strictAgent(home!, op === "working" ? { turns: [[reply("Working on it."), "until-stopped"], [reply("Noted.")]] } : { startsWith: `${home!}/never` })
      const notes = new Notes(`30-${op}-${by}`, agent, testInfo, sent)
      await enableAiTasks(old, agent.cli)
      await makeTask(old, op === "stopped" ? {} : { prompt: REQUEST })
      await openTaskChute(old)
      await play(old)
      await expect(box(pane(old))).toBeVisible({ timeout: 20_000 })
      if (op === "working") await expect(old.locator(".ai-chat__reply", { hasText: "Working on it." })).toBeVisible({ timeout: 30_000 })
      for (const text of sent) await say(pane(old), text)
      await expect(queued(pane(old)).filter({ hasText: "(second)" })).toBeVisible()
      if (op === "stopped") await stopTask(old)
      await old.waitForTimeout(wait)
      if (wait) await notes.at(old, "it waits")

      if (op !== "working") strictAgent(home!, { turns: [[reply("Noted.")]] })
      const before = deliveries(agent).length
      const page = await reopen(obsidian, agent, { killed })
      await nothingGoesOut(page, agent, before)
      const found = await findAll(page, sent)
      await notes.at(page, "Obsidian was opened again", { found })
      if (!isBefore && by !== "at-once") {
        for (const text of sent) {
          expect(found[text], `where "${text}" is read`).not.toEqual([])
          expect(found[text].filter(({ how }) => how !== "waits: Not sent" && how !== "in the box"), "said otherwise").toEqual([])
          expect(twice(found[text]), "more than once in one chat").toEqual([])
        }
      }
      expect(deliveries(agent)).toHaveLength(before)
      notes.end({ ...Object.fromEntries(sent.map((text) => [text, 0])), [REQUEST]: op === "working" ? 1 : 0 })
    })
  }
}

for (const { end, by, killed, wait } of ENDS) {
  test(`two wait, the first goes to the AI, and ${end}: neither is lost, and neither is sent again`, async ({ obsidian, home }, testInfo) => {
    test.setTimeout(180_000)
    const { page: old } = obsidian
    const agent = strictAgent(home!, { turns: [[reply("Working on it."), { waitMs: 15_000 }], [reply("I read it."), "until-stopped"], [reply("Noted.")]] })
    const notes = new Notes(`31-handed-${by}`, agent, testInfo, [second, third])
    await enableAiTasks(old, agent.cli)
    await makeTask(old, { prompt: REQUEST })
    await openTaskChute(old)
    await play(old)
    await expect(old.locator(".ai-chat__reply", { hasText: "Working on it." })).toBeVisible({ timeout: 30_000 })
    await say(pane(old), second)
    await say(pane(old), third)
    await expect(queued(pane(old))).toHaveCount(2)
    await expect.poll(() => reached(agent, second).length, { timeout: 30_000, intervals: [20] }).toBe(1)
    if (wait) await old.waitForTimeout(wait)
    const page = await reopen(obsidian, agent, { killed })
    await nothingGoesOut(page, agent, 2)
    const found = await findAll(page, [second, third])
    await notes.at(page, "Obsidian was opened again", { found })
    if (!isBefore) {
      // Both waited for more than 5 seconds before, so neither is lost, whenever it ends.
      for (const text of [second, third]) {
        expect(found[text], `where "${text}" is read`).not.toEqual([])
        expect(twice(found[text]), "more than once in one chat").toEqual([])
      }
      expect(found[third].filter(({ how }) => how !== "waits: Not sent"), "the one that waited").toEqual([])
      if (by !== "at-once") expect(found[second].filter(({ how }) => how !== "waits: Delivery unconfirmed" && how !== "in the conversation"), "the one the AI has").toEqual([])
    }
    notes.end({ [REQUEST]: 1, [second]: 1, [third]: 0 })
  })
}

for (const signedOut of [false, true]) {
  test(`Resume conversation, and then Send now, ${signedOut ? "signed out" : "signed in"}`, async ({ obsidian, home }, testInfo) => {
    test.skip(isBefore, "The version before has no copies.")
    test.setTimeout(180_000)
    const agent = strictAgent(home!, { turns: [[reply("Working on it."), "until-stopped"], [reply("Noted.")]] })
    const notes = new Notes(`32-resume-${signedOut ? "out" : "in"}`, agent, testInfo, [second])
    await enableAiTasks(obsidian.page, agent.cli)
    await makeTask(obsidian.page, { prompt: REQUEST })
    await openTaskChute(obsidian.page)
    await play(obsidian.page)
    await expect(obsidian.page.locator(".ai-chat__reply", { hasText: "Working on it." })).toBeVisible({ timeout: 30_000 })
    const [own] = reached(agent, REQUEST)
    await say(pane(obsidian.page), second)
    await expect(queued(pane(obsidian.page))).toHaveCount(1)
    await closeChat(obsidian.page)
    await obsidian.page.waitForTimeout(1_500)
    if (signedOut) strictAgent(home!, { signedIn: false })
    const page = await reopen(obsidian, agent)
    await nothingGoesOut(page, agent, 1)
    await openCopy(page)
    await pane(page).getByRole("button", { name: "Resume conversation", exact: true }).click()
    await expect(inRow(pane(page), second, "Send now")).toBeEnabled({ timeout: 30_000 })
    await nothingGoesOut(page, agent, 1)
    await notes.at(page, "it was resumed", { notices: await page.locator(".notice").allTextContents() })
    if (!signedOut) {
      await inRow(pane(page), second, "Send now").click()
      await expect.poll(() => reached(agent, second), { timeout: 30_000 }).toEqual([own])
      await page.waitForTimeout(3_000)
    }
    expect(reached(agent, second)).toEqual(signedOut ? [] : [own])
    notes.end({ [REQUEST]: 1, [second]: signedOut ? 0 : 1 })
  })
}
