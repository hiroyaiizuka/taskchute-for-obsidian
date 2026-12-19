import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { PLUGIN_ID, openTaskChute, todayKey } from "../helpers/aiTask"

// LEV-604: a state file another program has only half written must not be
// written over with an empty month plus today's change.

const logsDir = (vaultDir: string) => path.join(vaultDir, "TaskChute", "Logs")
const statePath = (vaultDir: string, monthKey: string) => path.join(logsDir(vaultDir), `${monthKey}-state.json`)

function otherDayOf(today: string): string {
  const day = today.slice(8) === "01" ? "02" : "01"
  return `${today.slice(0, 8)}${day}`
}

function fullFile(otherDay: string): string {
  return JSON.stringify(
    {
      days: {
        [otherDay]: {
          hiddenRoutines: [],
          deletedInstances: [{ path: "TaskChute/Tasks/a.md", instanceId: "i-a", deletionType: "temporary", deletedAt: 1000 }],
          duplicatedInstances: [],
          slotOverrides: {},
          orders: {},
          comments: [{ id: "c-1", at: 1000, text: "kept comment", updatedAt: 1000 }],
        },
      },
      metadata: { version: "1.0", lastUpdated: "2026-01-01T00:00:00.000Z" },
    },
    null,
    2,
  )
}

const halfOf = (text: string) => text.slice(0, Math.floor(text.length / 2))

function readDays(file: string): Record<string, { comments?: Array<{ text: string }>; deletedInstances?: Array<{ instanceId?: string }> }> | null {
  try {
    return (JSON.parse(fs.readFileSync(file, "utf8")) as { days: Record<string, never> }).days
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
      const file = window.app.vault.getAbstractFileByPath(p) as { stat?: { size: number } } | null
      return file?.stat?.size === size
    },
    [`TaskChute/Logs/${monthKey}-state.json`, Buffer.byteLength(content)] as const,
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

/** Only the errors this scenario expects (the parse failure and the skipped save) may be logged. */
function takeExpectedErrors(errors: string[]) {
  const unexpected = errors.filter(
    (line) => !/Failed to parse day state file|Skipped saving the day state/.test(line),
  )
  expect(unexpected, "unexpected console errors").toEqual([])
  errors.splice(0)
}

test("a comment added while the state file cannot be read leaves the file as it is and says so", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await enableDayComments(page)
  const today = await todayKey(page)
  const monthKey = today.slice(0, 7)
  const half = halfOf(fullFile(otherDayOf(today)))
  await writeOutside(page, vaultDir, monthKey, half)

  await openTaskChute(page)
  await addDayComment(page, "comment while broken")

  const noticeShown = await page
    .locator(".notice", { hasText: `TaskChute/Logs/${monthKey}-state.json` })
    .waitFor({ timeout: 3000 })
    .then(() => true, () => false)
  await page.waitForTimeout(2000)
  const onDisk = fs.readFileSync(statePath(vaultDir, monthKey), "utf8")
  expect(onDisk === half ? "unchanged" : `written over with:\n${onDisk}`).toBe("unchanged")
  expect(noticeShown, "notice naming the file").toBe(true)
  takeExpectedErrors(obsidian.errors)
})

test("once the outside writer finishes, a comment is saved with the other days kept", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await enableDayComments(page)
  const today = await todayKey(page)
  const monthKey = today.slice(0, 7)
  const otherDay = otherDayOf(today)
  const full = fullFile(otherDay)
  await writeOutside(page, vaultDir, monthKey, halfOf(full))
  await openTaskChute(page)

  await writeOutside(page, vaultDir, monthKey, full)
  // The view merges an outside change after a 500 ms pause.
  await page.waitForTimeout(3000)
  await addDayComment(page, "comment after sync")

  await expect
    .poll(() => readDays(statePath(vaultDir, monthKey))?.[today]?.comments?.map((c) => c.text) ?? [])
    .toEqual(["comment after sync"])
  const days = readDays(statePath(vaultDir, monthKey))
  expect(days?.[otherDay]?.comments?.map((c) => c.text)).toEqual(["kept comment"])
  expect(days?.[otherDay]?.deletedInstances?.map((d) => d.instanceId)).toEqual(["i-a"])
  takeExpectedErrors(obsidian.errors)
})
