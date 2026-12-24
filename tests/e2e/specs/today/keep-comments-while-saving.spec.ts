import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, openTaskChute, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"

// LEV-738: the list was read again while a comment was being saved, and the
// comment left the screen, then the file. The two meet for a few milliseconds
// only, so these tests hold the write to the month's file.

const pad = (n: number) => String(n).padStart(2, "0")
const now = new Date()
const MONTH = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`
const TODAY = `${MONTH}-${pad(now.getDate())}`
const STATE = `TaskChute/Logs/${MONTH}-state.json`

interface Store {
  beginWriteBarrier(): void
  endWriteBarrier(): Promise<void>
  setRecipeProgress(key: string, entry: object, dateKey: string): void
}

interface HeldWrites {
  hold: boolean
  waiting: (() => void)[]
  work?: Promise<void>
}

type TestWindow = {
  heldWrites: HeldWrites
  app: {
    vault: { modify(file: { path: string }, ...rest: unknown[]): Promise<void> }
    workspace: {
      getLeavesOfType(type: string): {
        view: { dayStateManager: Store; reloadTasksAndRestore(options: object): Promise<void> }
      }[]
    }
  }
}

test.use({
  isolatedHome: true,
  seedVault: {
    [STATE]: JSON.stringify({
      days: { [TODAY]: { comments: [{ id: "stored", at: 1, updatedAt: 1, text: "Slept well" }] } },
      metadata: { version: "1.0", lastUpdated: now.toISOString() },
    }),
  },
})

const comments = (page: Page) => page.locator(".taskchute-day-comments-window .taskchute-comment-text")

async function savedComments(vaultDir: string): Promise<string[]> {
  const month = await readJsonFile<{ days: Record<string, { comments?: { text: string }[] }> }>(path.join(vaultDir, STATE))
  return (month.days[TODAY]?.comments ?? []).map(({ text }) => text)
}

async function openComments(page: Page): Promise<void> {
  await openTaskChute(page)
  await page.locator(".taskchute-day-comments-button").click()
}

async function writeComment(page: Page, text: string): Promise<void> {
  const input = page.locator(".taskchute-day-comments-window__input textarea")
  await input.fill(text)
  await input.press("Enter")
  await expect(comments(page).filter({ hasText: text })).toHaveCount(1)
}

/** Opens today's comments, then holds every write to the month's file until `finishWrites`. */
async function openAndHoldWrites(page: Page): Promise<void> {
  expect(await todayKey(page)).toBe(TODAY)
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    plugin.settings.dayCommentsEnabled = true
    await plugin.saveSettings()
  }, PLUGIN_ID)
  await openComments(page)
  await expect(comments(page)).toHaveText(["Slept well"])
  await page.evaluate((state) => {
    const w = window as unknown as TestWindow
    const held: HeldWrites = (w.heldWrites = { hold: true, waiting: [] })
    const modify = w.app.vault.modify.bind(w.app.vault)
    w.app.vault.modify = async (file, ...rest) => {
      if (held.hold && file.path === state) await new Promise<void>((resolve) => held.waiting.push(resolve))
      return modify(file, ...rest)
    }
  }, STATE)
}

const expectHeldWrite = (page: Page) =>
  expect.poll(() => page.evaluate(() => (window as unknown as TestWindow).heldWrites.waiting.length)).toBe(1)

/** Reads the list again, as adding a task or changing the day does, without waiting for it. */
const startReadingAgain = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as TestWindow
    const [{ view }] = w.app.workspace.getLeavesOfType("taskchute-view")
    w.heldWrites.work = view.reloadTasksAndRestore({ runBoundaryCheck: false })
  })

const workEnds = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).heldWrites.work)

async function finishWrites(page: Page): Promise<void> {
  await page.evaluate(() => {
    const held = (window as unknown as TestWindow).heldWrites
    held.hold = false
    held.waiting.splice(0).forEach((go) => go())
  })
  await workEnds(page)
}

/** On screen, in the file, and on screen once the list is opened anew. */
async function expectKept(page: Page, vaultDir: string, texts: string[]): Promise<void> {
  await expect(comments(page)).toHaveText([...texts].reverse())
  await expect.poll(() => savedComments(vaultDir)).toEqual(texts)
  await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
  await openComments(page)
  await expect(comments(page)).toHaveText([...texts].reverse())
}

test.describe("Keep comments while the list is read again", () => {
  test("a comment still being saved stays, and so does the next one", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await openAndHoldWrites(page)
    await writeComment(page, "Called the bank")
    await expectHeldWrite(page)
    await startReadingAgain(page)
    // Long enough for the list to read the file, had it not waited for the save.
    await page.waitForTimeout(500)
    await finishWrites(page)
    await expect(comments(page)).toHaveText(["Called the bank", "Slept well"])

    await writeComment(page, "Took a walk")
    await expectKept(page, vaultDir, ["Slept well", "Called the bank", "Took a walk"])
  })

  test("two comments written one after the other both stay", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await openAndHoldWrites(page)
    await writeComment(page, "Called the bank")
    await expectHeldWrite(page)
    await writeComment(page, "Took a walk")
    await startReadingAgain(page)
    await page.waitForTimeout(500)
    await finishWrites(page)

    await expectKept(page, vaultDir, ["Slept well", "Called the bank", "Took a walk"])
  })

  test("a comment written while the end of a reading is saved stays", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await openAndHoldWrites(page)
    // A change made while the list is read is saved once the reading ends.
    await page.evaluate((today) => {
      const w = window as unknown as TestWindow
      const store = w.app.workspace.getLeavesOfType("taskchute-view")[0].view.dayStateManager
      store.beginWriteBarrier()
      store.setRecipeProgress("sample", { recipePath: "Sample.md", checkedStepIds: [], updatedAt: 1 }, today)
      w.heldWrites.work = store.endWriteBarrier()
    }, TODAY)
    await expectHeldWrite(page)
    await writeComment(page, "Called the bank")
    await finishWrites(page)

    await expectKept(page, vaultDir, ["Slept well", "Called the bank"])
  })

  test("comments stay when the list is read after the save", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await openAndHoldWrites(page)
    await writeComment(page, "Called the bank")
    await expectHeldWrite(page)
    await finishWrites(page)
    await expect.poll(() => savedComments(vaultDir)).toEqual(["Slept well", "Called the bank"])
    await startReadingAgain(page)
    await workEnds(page)

    await expectKept(page, vaultDir, ["Slept well", "Called the bank"])
  })

  test("the list still comes when a save does not end", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await openAndHoldWrites(page)
    await writeComment(page, "Called the bank")
    await expectHeldWrite(page)
    await startReadingAgain(page)
    await workEnds(page)
    await expect(comments(page).filter({ hasText: "Slept well" })).toHaveCount(1)

    await finishWrites(page)
    await expect.poll(() => savedComments(vaultDir)).toEqual(["Slept well", "Called the bank"])
  })
})
