import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, openTaskChute, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"

// LEV-609: the pruning trashes backups older than the retention (1 day). When
// the day state file breaks while Obsidian is closed, the backups from before
// are all older than that by the time it opens, and the pruning runs when the
// view opens. The newest backup whose day state can be read is kept for that.

const DAY = 24 * 60 * 60 * 1000
const logsDir = (vaultDir: string) => path.join(vaultDir, "TaskChute", "Logs")
const backupsDir = (vaultDir: string, monthKey: string) => path.join(logsDir(vaultDir), "backups", monthKey)
const statePath = (vaultDir: string, monthKey: string) => path.join(logsDir(vaultDir), `${monthKey}-state.json`)
const tasksPath = (vaultDir: string, monthKey: string) => path.join(logsDir(vaultDir), `${monthKey}-tasks.json`)
const BROKEN = '{"days": {"'

const stampOf = (time: number) => new Date(time).toISOString().replace(/[:.]/g, "-")

function stateWith(dateKey: string, comment: string): string {
  return JSON.stringify({
    days: {
      [dateKey]: {
        hiddenRoutines: [],
        deletedInstances: [],
        duplicatedInstances: [],
        slotOverrides: {},
        orders: {},
        comments: [{ id: "c-1", at: 1000, text: comment, updatedAt: 1000 }],
      },
    },
    metadata: { version: "1.0", lastUpdated: "2026-01-01T00:00:00.000Z" },
  })
}

const emptyLog = () => JSON.stringify({ taskExecutions: {}, dailySummary: {}, meta: { revision: 0, processedCursor: {} } })

function logWith(dateKey: string, title: string): string {
  return JSON.stringify({
    taskExecutions: { [dateKey]: [{ instanceId: "i-1", taskTitle: title, startTime: "09:00", stopTime: "10:00" }] },
    dailySummary: {},
    meta: { revision: 0, processedCursor: {} },
  })
}

const readIfThere = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "")

function backupFiles(vaultDir: string, monthKey: string): string[] {
  const dir = backupsDir(vaultDir, monthKey)
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []
}

async function readComments(vaultDir: string, monthKey: string, dateKey: string): Promise<string[] | null> {
  const parsed = await readJsonFile<{ days?: Record<string, { comments?: Array<{ text: string }> }> }>(
    statePath(vaultDir, monthKey),
  ).catch(() => null)
  return parsed ? (parsed.days?.[dateKey]?.comments ?? []).map((c) => c.text) : null
}

/**
 * Puts a backup set made `age` ago into the vault, its files dated then. They
 * are written next to the vault and moved in, so Obsidian sees the old date.
 */
async function putOldSet(page: Page, vaultDir: string, monthKey: string, age: number, halves: { tasks: string; state: string }) {
  const time = Date.now() - age
  const stamp = stampOf(time)
  const staging = fs.mkdtempSync(path.join(path.dirname(vaultDir), "staging-"))
  const dir = backupsDir(vaultDir, monthKey)
  fs.mkdirSync(dir, { recursive: true })
  for (const [name, content] of [[`${stamp}.json`, halves.tasks], [`${stamp}.state.json`, halves.state]] as const) {
    const staged = path.join(staging, name)
    fs.writeFileSync(staged, content)
    fs.utimesSync(staged, new Date(time), new Date(time))
    fs.renameSync(staged, path.join(dir, name))
  }
  for (const name of [`${stamp}.json`, `${stamp}.state.json`]) {
    await page.waitForFunction(
      ([p, before]) => {
        const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): { stat?: { mtime: number } } | null }
        const file = vault.getAbstractFileByPath(p)
        return typeof file?.stat?.mtime === "number" && file.stat.mtime < before
      },
      [`TaskChute/Logs/backups/${monthKey}/${name}`, Date.now() - age / 2] as const,
    )
  }
  return stamp
}

/** Writes the file from outside Obsidian and waits until the vault knows it. */
async function writeOutside(page: Page, file: string, vaultPath: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  await page.waitForFunction(
    ([p, size]) => {
      const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): { stat?: { size: number } } | null }
      return vault.getAbstractFileByPath(p)?.stat?.size === size
    },
    [vaultPath, Buffer.byteLength(content)] as const,
  )
}

async function enableDayComments(page: Page) {
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    plugin.settings.dayCommentsEnabled = true
    await plugin.saveSettings()
  }, PLUGIN_ID)
}

/** Opens the view afresh, which reconciles the logs and so prunes the backups. */
async function reopenTaskChute(page: Page) {
  await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
  await openTaskChute(page)
}

/** Log → 🔄 Restore data, with its backups listed. */
async function openRestore(page: Page) {
  await page.locator(".taskchute-view-root .drawer-toggle").click()
  await page.locator('.navigation-nav-item[data-section="log"]').click()
  await page.locator(".taskchute-log-modal .restore-button").click()
  return page.locator(".backup-entry")
}

async function restoreEntry(page: Page, index: number) {
  await (await openRestore(page)).nth(index).click()
  await page.locator(".backup-restore-button").click()
  await page.locator(".backup-confirm-button").click()
}

/** Counts the backup files the plugin reads from here on. */
async function countBackupReads(page: Page) {
  await page.evaluate(() => {
    const vault = window.app.vault as unknown as { read(file: { path: string }): Promise<string> }
    const read = vault.read.bind(vault)
    const counter = window as unknown as { backupReads: number }
    counter.backupReads = 0
    vault.read = (file) => {
      if (file.path.includes("/backups/")) counter.backupReads += 1
      return read(file)
    }
  })
  return () => page.evaluate(() => (window as unknown as { backupReads: number }).backupReads)
}

/** Only the errors this scenario expects may be logged. */
function takeExpectedErrors(errors: string[], expected: RegExp) {
  expect(errors.filter((line) => !expected.test(line)), "unexpected console errors").toEqual([])
  errors.splice(0)
}

test.describe("Keep a backup to restore a broken day state file", () => {
  test("a day state file that broke while Obsidian was closed can still be restored from the last backup before it", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await enableDayComments(page)
    const today = await todayKey(page)
    const monthKey = today.slice(0, 7)
    const older = await putOldSet(page, vaultDir, monthKey, 4 * DAY, { tasks: emptyLog(), state: stateWith(today, "Older") })
    const last = await putOldSet(page, vaultDir, monthKey, 3 * DAY, { tasks: emptyLog(), state: stateWith(today, "Written before it broke") })
    await writeOutside(page, statePath(vaultDir, monthKey), `TaskChute/Logs/${monthKey}-state.json`, BROKEN)

    await reopenTaskChute(page)

    // The older set goes as before; the last one that can be read stays.
    await expect.poll(() => backupFiles(vaultDir, monthKey).includes(`${older}.state.json`)).toBe(false)
    expect(backupFiles(vaultDir, monthKey)).toEqual([`${last}.json`, `${last}.state.json`])

    await restoreEntry(page, 0)
    await expect(page.locator(".notice", { hasText: "Log data restored successfully" })).toBeVisible()
    await expect.poll(() => readComments(vaultDir, monthKey, today)).toEqual(["Written before it broke"])
    await page.locator(".taskchute-day-comments-button").click()
    await expect(page.locator(".taskchute-day-comments-window .taskchute-comment-text")).toHaveText(["Written before it broke"])
    takeExpectedErrors(obsidian.errors, /Failed to parse day state file|Skipped saving the day state/)
  })

  test("a backup whose day state cannot be read is not restored, and nothing changes", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await enableDayComments(page)
    const today = await todayKey(page)
    const monthKey = today.slice(0, 7)
    // Both within the retention, so the pruning leaves them alone.
    await putOldSet(page, vaultDir, monthKey, 2 * 60 * 60 * 1000, { tasks: emptyLog(), state: stateWith(today, "Written before it broke") })
    // A backup taken while the file was broken: the newest one in the list.
    await putOldSet(page, vaultDir, monthKey, 60 * 1000, { tasks: logWith(today, "From the broken backup"), state: BROKEN })
    await writeOutside(page, statePath(vaultDir, monthKey), `TaskChute/Logs/${monthKey}-state.json`, BROKEN)
    await openTaskChute(page)

    await restoreEntry(page, 0)

    // The dialog stays open, and neither file is touched.
    await page.waitForTimeout(2_000)
    await expect(page.locator(".backup-entry")).toHaveCount(2)
    expect(readIfThere(tasksPath(vaultDir, monthKey))).not.toContain("From the broken backup")
    expect(fs.readFileSync(statePath(vaultDir, monthKey), "utf8")).toBe(BROKEN)
    takeExpectedErrors(obsidian.errors, /Failed to parse day state file|Skipped saving the day state|Failed to restore/)
  })

  test("a month still in use loses its backups older than the retention, as before", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const today = await todayKey(page)
    const monthKey = today.slice(0, 7)
    await writeOutside(page, statePath(vaultDir, monthKey), `TaskChute/Logs/${monthKey}-state.json`, stateWith(today, "Fine"))
    await putOldSet(page, vaultDir, monthKey, 3 * DAY, { tasks: emptyLog(), state: stateWith(today, "Three days ago") })
    const recent = await putOldSet(page, vaultDir, monthKey, 60 * 60 * 1000, { tasks: emptyLog(), state: stateWith(today, "An hour ago") })

    await reopenTaskChute(page)

    await expect.poll(() => backupFiles(vaultDir, monthKey)).toEqual([`${recent}.json`, `${recent}.state.json`])
  })

  test("a month whose only backup cannot be read keeps it", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const today = await todayKey(page)
    const lone = await putOldSet(page, vaultDir, "2020-01", 3 * DAY, { tasks: emptyLog(), state: BROKEN })
    // Another stopped month whose older set goes, to tell that the pruning ran.
    const gone = await putOldSet(page, vaultDir, "2020-02", 4 * DAY, { tasks: emptyLog(), state: stateWith(today, "Older") })
    await putOldSet(page, vaultDir, "2020-02", 3 * DAY, { tasks: emptyLog(), state: stateWith(today, "Newer") })

    await openTaskChute(page)

    await expect.poll(() => backupFiles(vaultDir, "2020-02").includes(`${gone}.json`)).toBe(false)
    expect(backupFiles(vaultDir, "2020-01")).toEqual([`${lone}.json`, `${lone}.state.json`])
  })

  test("a backup whose execution log cannot be read stays as the newest, next to an older one that can be restored", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const today = await todayKey(page)
    await putOldSet(page, vaultDir, "2020-03", 5 * DAY, { tasks: emptyLog(), state: stateWith(today, "Oldest") })
    const whole = await putOldSet(page, vaultDir, "2020-03", 4 * DAY, { tasks: emptyLog(), state: stateWith(today, "Whole") })
    const halfBroken = await putOldSet(page, vaultDir, "2020-03", 3 * DAY, { tasks: '{"taskExecutions": {', state: stateWith(today, "Log broken") })

    await openTaskChute(page)

    await expect.poll(() => backupFiles(vaultDir, "2020-03")).toEqual([
      `${whole}.json`,
      `${whole}.state.json`,
      `${halfBroken}.json`,
      `${halfBroken}.state.json`,
    ])
  })

  test("opening the view again reads no backups again", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const today = await todayKey(page)
    const months = ["2020-04", "2020-05", "2020-06"]
    for (const month of months) {
      await putOldSet(page, vaultDir, month, 4 * DAY, { tasks: emptyLog(), state: stateWith(today, "Older") })
      await putOldSet(page, vaultDir, month, 3 * DAY, { tasks: emptyLog(), state: stateWith(today, "Kept") })
    }
    await openTaskChute(page)
    for (const month of months) await expect.poll(() => backupFiles(vaultDir, month)).toHaveLength(2)

    const backupReads = await countBackupReads(page)
    await reopenTaskChute(page)
    await page.waitForTimeout(3_000)

    expect(await backupReads()).toBe(0)
  })
})

// LEV-619: a month file emptied, deleted or replaced with {} is saved again
// with today alone, and the backups taken after that hold today alone too.
// Past the retention, the set from before it lost its days still has to be
// there to put them back.
test.describe("Keep a backup from before the month file lost its days", () => {
  const HOUR = 60 * 60 * 1000

  function monthWith(days: Array<[string, string]>): string {
    return JSON.stringify({
      days: Object.fromEntries(
        days.map(([dateKey, comment]) => [
          dateKey,
          {
            hiddenRoutines: [],
            deletedInstances: [],
            duplicatedInstances: [],
            slotOverrides: {},
            orders: {},
            comments: [{ id: `c-${dateKey}`, at: 1000, text: comment, updatedAt: 1000 }],
          },
        ]),
      ),
      metadata: { version: "1.0", lastUpdated: "2026-01-01T00:00:00.000Z" },
    })
  }

  /** The restore dialog lists one entry per set, newest first. */
  function entryIndex(vaultDir: string, monthKey: string, stamp: string): number {
    const stamps = [...new Set(backupFiles(vaultDir, monthKey).map((name) => name.replace(/(\.state)?\.json$/u, "")))]
    return stamps.sort().reverse().indexOf(stamp)
  }

  async function deleteOutside(page: Page, file: string, vaultPath: string) {
    fs.unlinkSync(file)
    await page.waitForFunction((p) => {
      const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): unknown }
      return vault.getAbstractFileByPath(p) === null
    }, vaultPath)
  }

  const breaks: Array<[string, (page: Page, file: string, vaultPath: string) => Promise<void>]> = [
    ["emptied to 0 bytes", (page, file, vaultPath) => writeOutside(page, file, vaultPath, "")],
    ["deleted", deleteOutside],
    ["replaced with {}", (page, file, vaultPath) => writeOutside(page, file, vaultPath, "{}")],
  ]

  for (const [how, breakIt] of breaks) {
    test(`a month file ${how}, saved and backed up past the retention, can still be restored from a set from before`, async ({ obsidian }) => {
      const { page, vaultDir } = obsidian
      await enableDayComments(page)
      const today = await todayKey(page)
      const monthKey = today.slice(0, 7)
      const earlier = [`${monthKey}-01`, `${monthKey}-02`, `${monthKey}-03`].filter((dateKey) => dateKey !== today)
      const vaultPath = `TaskChute/Logs/${monthKey}-state.json`
      const full = monthWith([...earlier.map((dateKey): [string, string] => [dateKey, `Before, on ${dateKey}`]), [today, "Before, today"]])
      await writeOutside(page, statePath(vaultDir, monthKey), vaultPath, full)
      const before = await putOldSet(page, vaultDir, monthKey, 3 * DAY, { tasks: emptyLog(), state: full })

      await breakIt(page, statePath(vaultDir, monthKey), vaultPath)
      await openTaskChute(page)
      await page.locator(".taskchute-day-comments-button").click()
      const input = page.locator(".taskchute-day-comments-window .taskchute-day-comments-window__input textarea")
      await input.fill("After it broke")
      await input.press("Enter")
      await expect.poll(() => readComments(vaultDir, monthKey, today)).toEqual(["After it broke"])
      expect(await readComments(vaultDir, monthKey, earlier[0])).toEqual([])
      // Backups taken after it broke, holding today alone, now past the retention too.
      const todayAlone = monthWith([[today, "After it broke"]])
      const goneAfter = await putOldSet(page, vaultDir, monthKey, 2 * DAY, { tasks: emptyLog(), state: todayAlone })
      await putOldSet(page, vaultDir, monthKey, 30 * HOUR, { tasks: emptyLog(), state: todayAlone })

      // Obsidian opened again later: the pruning runs once an hour for the vault.
      await page.evaluate(async (id) => {
        window.app.workspace.detachLeavesOfType("taskchute-view")
        const plugins = window.app.plugins as unknown as {
          disablePlugin(id: string): Promise<void>
          enablePlugin(id: string): Promise<void>
        }
        await plugins.disablePlugin(id)
        await plugins.enablePlugin(id)
      }, PLUGIN_ID)
      await openTaskChute(page)

      await expect.poll(() => backupFiles(vaultDir, monthKey).filter((name) => name.startsWith(goneAfter))).toEqual([])
      expect(backupFiles(vaultDir, monthKey)).toContain(`${before}.state.json`)
      await restoreEntry(page, entryIndex(vaultDir, monthKey, before))
      await expect(page.locator(".notice", { hasText: "Log data restored successfully" })).toBeVisible()
      for (const dateKey of earlier) await expect.poll(() => readComments(vaultDir, monthKey, dateKey)).toEqual([`Before, on ${dateKey}`])
      expect(await readComments(vaultDir, monthKey, today)).toEqual(["Before, today"])
      takeExpectedErrors(obsidian.errors, /Failed to parse day state file|Skipped saving the day state/)
    })
  }

  const shiftKey = (dateKey: string, days: number) => {
    const date = new Date(`${dateKey}T12:00:00`)
    date.setDate(date.getDate() + days)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
  }

  // The Log screen reads a day it shows into the month, as an empty day when
  // it has nothing. The Today view clears the month as it moves between dates.
  test("a month file emptied to 0 bytes, two earlier dates looked at in the Log, then saved and backed up past the retention, can still be restored from a set from before", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await enableDayComments(page)
    const today = await todayKey(page)
    test.skip(Number(today.slice(8)) < 3, "needs two earlier dates in this month")
    const monthKey = today.slice(0, 7)
    const looked = [shiftKey(today, -1), shiftKey(today, -2)]
    const vaultPath = `TaskChute/Logs/${monthKey}-state.json`
    const full = monthWith([...looked.map((dateKey): [string, string] => [dateKey, `Before, on ${dateKey}`]), [today, "Before, today"]])
    await writeOutside(page, statePath(vaultDir, monthKey), vaultPath, full)
    const before = await putOldSet(page, vaultDir, monthKey, 3 * DAY, { tasks: emptyLog(), state: full })

    await writeOutside(page, statePath(vaultDir, monthKey), vaultPath, "")
    await openTaskChute(page)
    const comment = async (text: string) => {
      await page.locator(".taskchute-day-comments-button").click()
      const input = page.locator(".taskchute-day-comments-window .taskchute-day-comments-window__input textarea")
      await input.fill(text)
      await input.press("Enter")
      await page.locator(".taskchute-day-comments-window__close").click()
    }
    await comment("After it broke")
    await expect.poll(() => readComments(vaultDir, monthKey, today)).toEqual(["After it broke"])
    // Looking for the lost comments in the Log.
    await page.locator(".taskchute-view-root .drawer-toggle").click()
    await page.locator('.navigation-nav-item[data-section="log"]').click()
    const log = page.locator(".taskchute-log-modal")
    for (const dateKey of looked) {
      await log.locator(`.heatmap-cell[data-date="${dateKey}"]`).click()
      await expect(log.locator(`.heatmap-cell[data-date="${dateKey}"]`)).toHaveAttribute("data-selected", "true")
      await expect(log.locator(".heatmap-detail-loading")).toHaveCount(0)
      await expect(log.locator(".heatmap-detail-header")).toBeVisible()
    }
    await page.keyboard.press("Escape")
    await expect(log).toHaveCount(0)
    await comment("Looked for the rest")
    await expect.poll(() => readComments(vaultDir, monthKey, today)).toEqual(["After it broke", "Looked for the rest"])
    // The dates opened are saved with the month, holding nothing.
    const saved = fs.readFileSync(statePath(vaultDir, monthKey), "utf8")
    expect(Object.keys((JSON.parse(saved) as { days: object }).days).sort()).toEqual([...looked, today].sort())
    for (const dateKey of looked) expect(await readComments(vaultDir, monthKey, dateKey)).toEqual([])
    // Backups taken after it broke hold the month as saved, now past the retention too.
    const goneAfter = await putOldSet(page, vaultDir, monthKey, 2 * DAY, { tasks: emptyLog(), state: saved })
    await putOldSet(page, vaultDir, monthKey, 30 * HOUR, { tasks: emptyLog(), state: saved })

    await page.evaluate(async (id) => {
      window.app.workspace.detachLeavesOfType("taskchute-view")
      const plugins = window.app.plugins as unknown as {
        disablePlugin(id: string): Promise<void>
        enablePlugin(id: string): Promise<void>
      }
      await plugins.disablePlugin(id)
      await plugins.enablePlugin(id)
    }, PLUGIN_ID)
    await openTaskChute(page)

    await expect.poll(() => backupFiles(vaultDir, monthKey).filter((name) => name.startsWith(goneAfter))).toEqual([])
    expect(backupFiles(vaultDir, monthKey)).toContain(`${before}.state.json`)
    await restoreEntry(page, entryIndex(vaultDir, monthKey, before))
    await expect(page.locator(".notice", { hasText: "Log data restored successfully" })).toBeVisible()
    for (const dateKey of looked) await expect.poll(() => readComments(vaultDir, monthKey, dateKey)).toEqual([`Before, on ${dateKey}`])
    expect(await readComments(vaultDir, monthKey, today)).toEqual(["Before, today"])
    takeExpectedErrors(obsidian.errors, /Failed to parse day state file|Skipped saving the day state/)
  })
})
