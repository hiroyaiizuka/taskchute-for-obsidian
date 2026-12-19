import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, todayKey } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"

// Pictures for the pull request only, not a test of behaviour. Each picture is
// taken after a fixed wait, so the version before the fix shows what it shows.

const OUT = process.env.LEV609_SHOTS_DIR ?? ""
const VERSION = process.env.VERSION ?? "unknown"
const DAY = 24 * 60 * 60 * 1000
const BROKEN = '{"days": {"'
const MAIL = "朝のメールを返す"
const INVOICE = "請求書を送る"

const logsDir = (vaultDir: string) => path.join(vaultDir, "TaskChute", "Logs")
const backupsDir = (vaultDir: string, monthKey: string) => path.join(logsDir(vaultDir), "backups", monthKey)
const stampOf = (time: number) => new Date(time).toISOString().replace(/[:.]/g, "-")
const notePath = (title: string) => `${TASK_FOLDER}/${title}.md`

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

function logWith(dateKey: string, runs: Array<[title: string, start: string, stop: string]>): string {
  return JSON.stringify({
    taskExecutions: {
      [dateKey]: runs.map(([title, start, stop], i) => ({
        instanceId: `i-${i}`,
        taskTitle: title,
        taskPath: notePath(title),
        startTime: start,
        stopTime: stop,
      })),
    },
    dailySummary: {},
    meta: { revision: 0, processedCursor: {} },
  })
}

function backupFiles(vaultDir: string, monthKey: string): string[] {
  const dir = backupsDir(vaultDir, monthKey)
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []
}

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

async function writeOutside(page: Page, vaultDir: string, monthKey: string, content: string) {
  const vaultPath = `TaskChute/Logs/${monthKey}-state.json`
  const file = path.join(vaultDir, vaultPath)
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

async function setUp(page: Page) {
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    plugin.settings.dayCommentsEnabled = true
    await plugin.saveSettings()
  }, PLUGIN_ID)
  const today = await todayKey(page)
  const note = (minutes: number) => ["---", "tags:", "  - task", `target_date: "${today}"`, `estimatedMinutes: ${minutes}`, "---", "", "# Note", ""].join("\n")
  await createNotes(page, { [notePath(MAIL)]: note(20), [notePath(INVOICE)]: note(30) })
  return { today, monthKey: today.slice(0, 7) }
}

async function shoot(target: Locator, name: string): Promise<void> {
  await target.page().waitForTimeout(3000)
  await target.screenshot({ path: path.join(OUT, `${VERSION}-${name}.png`) })
}

const view = (page: Page) => page.locator('.workspace-leaf-content[data-type="taskchute-view"]').first()
const restoreModal = (page: Page) => page.locator(".modal.backup-restore-modal")

async function openRestore(page: Page) {
  await page.locator(".taskchute-view-root .drawer-toggle").click()
  await page.locator('.navigation-nav-item[data-section="log"]').click()
  await page.locator(".taskchute-log-modal .restore-button").click()
  await restoreModal(page).waitFor()
}

/** Drops the errors a broken day state file is expected to log; any other still fails the run. */
function dropExpectedErrors(errors: string[]) {
  const expected = /Failed to parse day state file|Skipped saving the day state|\[BackupRestoreModal\] Failed to restore/
  const rest = errors.filter((line) => !expected.test(line))
  errors.splice(0, errors.length, ...rest)
}

function note(name: string, lines: string[]) {
  fs.appendFileSync(path.join(OUT, `${VERSION}-notes.txt`), [`## ${name}`, ...lines, ""].join("\n"))
}

test("pictures of the restore list after a day state file broke while Obsidian was closed", async ({ obsidian }) => {
  test.skip(!OUT, "Set LEV609_SHOTS_DIR to take the pictures.")
  fs.mkdirSync(OUT, { recursive: true })
  const { page, vaultDir } = obsidian
  const { today, monthKey } = await setUp(page)
  const older = await putOldSet(page, vaultDir, monthKey, 4 * DAY, {
    tasks: logWith(today, [[MAIL, "08:00", "08:20"]]),
    state: stateWith(today, "4 日前の控えのコメント"),
  })
  await putOldSet(page, vaultDir, monthKey, 3 * DAY, {
    tasks: logWith(today, [[MAIL, "08:00", "08:20"], [INVOICE, "08:30", "09:00"]]),
    state: stateWith(today, "壊れる前に書いたコメント"),
  })
  await writeOutside(page, vaultDir, monthKey, BROKEN)

  // Opening the view reconciles the logs, which prunes the backups.
  await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
  await openTaskChute(page)
  for (let i = 0; i < 40 && backupFiles(vaultDir, monthKey).includes(`${older}.state.json`); i++) await page.waitForTimeout(500)
  await shoot(view(page), "1-broken-view")

  await openRestore(page)
  await shoot(restoreModal(page), "2-restore-list")
  const entries = restoreModal(page).locator(".backup-entry")
  note("restore list", [`backups on disk: ${backupFiles(vaultDir, monthKey).join(", ") || "none"}`, `entries: ${await entries.count()}`])
  if ((await entries.count()) === 0) {
    dropExpectedErrors(obsidian.errors)
    return
  }

  await entries.first().click()
  await restoreModal(page).locator(".backup-restore-button").click()
  const confirm = page.locator(".modal.backup-confirm-modal")
  await confirm.waitFor()
  await shoot(confirm, "3-confirm")
  await confirm.locator(".backup-confirm-button").click()
  await page.locator(".notice", { hasText: "Log data restored successfully" }).waitFor({ timeout: 10_000 }).catch(() => undefined)
  await shoot(view(page), "4-restored-view")

  await page.locator(".taskchute-day-comments-button").click()
  await page.locator(".taskchute-day-comments-window").waitFor({ timeout: 10_000 }).catch(() => undefined)
  await shoot(view(page), "5-restored-comments")
  dropExpectedErrors(obsidian.errors)
})

test("pictures of choosing a backup whose day state cannot be read", async ({ obsidian }) => {
  test.skip(!OUT, "Set LEV609_SHOTS_DIR to take the pictures.")
  fs.mkdirSync(OUT, { recursive: true })
  const { page, vaultDir } = obsidian
  const { today, monthKey } = await setUp(page)
  await putOldSet(page, vaultDir, monthKey, 2 * 60 * 60 * 1000, {
    tasks: logWith(today, [[MAIL, "08:00", "08:20"]]),
    state: stateWith(today, "壊れる前に書いたコメント"),
  })
  // A backup taken while the file was broken: the newest one in the list.
  await putOldSet(page, vaultDir, monthKey, 60 * 1000, {
    tasks: logWith(today, [[MAIL, "08:00", "08:20"], [INVOICE, "08:30", "09:00"]]),
    state: BROKEN,
  })
  await writeOutside(page, vaultDir, monthKey, BROKEN)
  await openTaskChute(page)
  await shoot(view(page), "6-broken-view")

  await openRestore(page)
  await restoreModal(page).locator(".backup-entry").first().click()
  await restoreModal(page).locator(".backup-restore-button").click()
  const confirm = page.locator(".modal.backup-confirm-modal")
  await confirm.waitFor()
  await confirm.locator(".backup-confirm-button").click()
  await shoot(page.locator("body"), "7-picked-broken-window")

  const tasksFile = path.join(logsDir(vaultDir), `${monthKey}-tasks.json`)
  const tasks = fs.existsSync(tasksFile) ? fs.readFileSync(tasksFile, "utf8") : ""
  note("picked the broken backup", [
    `execution log has ${INVOICE}: ${tasks.includes(INVOICE)}`,
    `day state file still broken: ${fs.readFileSync(path.join(logsDir(vaultDir), `${monthKey}-state.json`), "utf8") === BROKEN}`,
  ])

  await page.keyboard.press("Escape")
  await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
  await openTaskChute(page)
  await shoot(view(page), "8-picked-broken-reopened")
  dropExpectedErrors(obsidian.errors)
})
