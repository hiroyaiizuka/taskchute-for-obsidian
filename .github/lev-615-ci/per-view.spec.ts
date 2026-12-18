import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { PLUGIN_ID, openTaskChute, todayKey } from "../helpers/aiTask"

// LEV-615: a TaskChute view opened in the background (an AI task run, a URI
// request) must not free the month the visible view read half written, or the
// visible view's next save replaces the day another device wrote.

const logsDir = (vaultDir: string) => path.join(vaultDir, "TaskChute", "Logs")
const statePath = (vaultDir: string, monthKey: string) => path.join(logsDir(vaultDir), `${monthKey}-state.json`)

function otherDayOf(today: string): string {
  const day = today.slice(8) === "01" ? "02" : "01"
  return `${today.slice(0, 8)}${day}`
}

const dayWith = (text: string, instanceId: string) => ({
  hiddenRoutines: [],
  deletedInstances: [{ path: `TaskChute/Tasks/${instanceId}.md`, instanceId, deletionType: "temporary", deletedAt: 1000 }],
  duplicatedInstances: [],
  slotOverrides: {},
  orders: {},
  comments: [{ id: `c-${instanceId}`, at: 1000, text, updatedAt: 1000 }],
})

/** The month once another device's change to today has synced in. */
function syncedFile(today: string, otherDay: string): string {
  return JSON.stringify(
    {
      days: { [otherDay]: dayWith("kept comment", "i-a"), [today]: dayWith("other device today", "i-t") },
      metadata: { version: "1.0", lastUpdated: "2026-01-01T00:00:00.000Z" },
    },
    null,
    2,
  )
}

const halfOf = (text: string) => text.slice(0, Math.floor(text.length / 2))

type SavedDay = { comments?: Array<{ text: string }>; deletedInstances?: Array<{ instanceId?: string }> }

function readDays(file: string): Record<string, SavedDay> | null {
  try {
    return (JSON.parse(fs.readFileSync(file, "utf8")) as { days: Record<string, SavedDay> }).days
  } catch {
    return null
  }
}

async function enableDayComments(page: Page) {
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    plugin.settings.dayCommentsEnabled = true
    await plugin.saveSettings()
  }, PLUGIN_ID)
}

/** Writes the file from outside Obsidian and waits until the vault knows it. */
async function writeOutside(page: Page, vaultDir: string, monthKey: string, content: string) {
  fs.mkdirSync(logsDir(vaultDir), { recursive: true })
  fs.writeFileSync(statePath(vaultDir, monthKey), content)
  await page.waitForFunction(
    ([p, size]) => {
      const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): { stat?: { size: number } } | null }
      return vault.getAbstractFileByPath(p)?.stat?.size === size
    },
    [`TaskChute/Logs/${monthKey}-state.json`, Buffer.byteLength(content)] as const,
  )
}

/**
 * Opens a TaskChute view in the background the way an AI task run does, waits
 * until it has loaded today, and closes it, all before the visible view merges
 * the change (500 ms after it). Returns how long that took.
 */
async function openBackgroundViewOnce(page: Page, today: string): Promise<number> {
  return page.evaluate(
    async ([id, day]) => {
      const started = performance.now()
      type Session = { view: { dayStateManager: { snapshot(key: string): unknown } }; close(): void }
      const plugin = window.app.plugins.plugins[id] as {
        viewController: { createBackgroundView(): Promise<Session | null> }
      }
      const session = await plugin.viewController.createBackgroundView()
      if (!session) throw new Error("no background view")
      for (let i = 0; i < 100 && !session.view.dayStateManager.snapshot(day); i += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 5))
      }
      const loaded = Boolean(session.view.dayStateManager.snapshot(day))
      session.close()
      if (!loaded) throw new Error("the background view did not load today")
      return performance.now() - started
    },
    [PLUGIN_ID, today] as const,
  )
}

const dayButton = (page: Page) => page.locator(".taskchute-day-comments-button")
const dayWindow = (page: Page) => page.locator(".taskchute-day-comments-window")
const dayInput = (page: Page) => dayWindow(page).locator(".taskchute-day-comments-window__input textarea")

async function addDayComment(page: Page, text: string) {
  if (!(await dayWindow(page).isVisible())) await dayButton(page).click()
  await dayInput(page).fill(text)
  await dayInput(page).press("Enter")
  await expect(dayWindow(page).locator(".taskchute-comment-text", { hasText: text })).toBeVisible()
}

/** Only the errors a half-written file is expected to log may be logged. */
function takeExpectedErrors(errors: string[]) {
  const unexpected = errors.filter(
    (line) => !/Failed to parse day state file|Skipped saving the day state/.test(line),
  )
  expect(unexpected, "unexpected console errors").toEqual([])
  errors.splice(0)
}

test("a view opened in the background keeps the day another device wrote from being replaced", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await enableDayComments(page)
  const today = await todayKey(page)
  const monthKey = today.slice(0, 7)
  const otherDay = otherDayOf(today)
  const synced = syncedFile(today, otherDay)
  await writeOutside(page, vaultDir, monthKey, halfOf(synced))
  await openTaskChute(page)

  await writeOutside(page, vaultDir, monthKey, synced)
  const backgroundViewMs = await openBackgroundViewOnce(page, today)
  console.log(`background view opened, loaded today, and closed in ${Math.round(backgroundViewMs)} ms`)
  // The visible view merges an outside change after a 500 ms pause.
  await page.waitForTimeout(3000)
  await addDayComment(page, "mine")

  await expect
    .poll(() => readDays(statePath(vaultDir, monthKey))?.[today]?.comments?.map((c) => c.text).sort() ?? [])
    .toEqual(["mine", "other device today"])
  const days = readDays(statePath(vaultDir, monthKey))
  expect(days?.[today]?.deletedInstances?.map((d) => d.instanceId), "today's temporary deletion").toEqual(["i-t"])
  expect(days?.[otherDay]?.comments?.map((c) => c.text)).toEqual(["kept comment"])
  expect(days?.[otherDay]?.deletedInstances?.map((d) => d.instanceId)).toEqual(["i-a"])
  takeExpectedErrors(obsidian.errors)
})
