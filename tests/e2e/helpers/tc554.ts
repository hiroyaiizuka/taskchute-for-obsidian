import fs from "node:fs"
import path from "node:path"
import { expect, type Locator, type Page, type TestInfo } from "@playwright/test"
import { PLUGIN_ID, TASK_FOLDER } from "./aiTask"
import { readJsonFile } from "./readJsonFile"

/**
 * Sentinel task note seeded on a past date (`2000-01-01`, so it never appears on
 * today's list) before Obsidian launches. `bootstrap.ts` runs `ensureRequiredFolders`
 * followed by `new TaskIdManager(plugin).ensureAllTaskIds()`, which in both
 * `0f080324` and `caf84845` builds its file list once at entry and assigns a
 * `taskId` to every note present at startup. Once this sole seeded note has its
 * `taskId` on disk and in `metadataCache`, startup ID assignment is finished and
 * any note created afterwards stays without a `taskId` until ▶ is pressed.
 */
export const STARTUP_ID_SENTINEL_PATH = `${TASK_FOLDER}/_startup-id-sentinel.md`

export const STARTUP_ID_SENTINEL_SEED: Record<string, string> = {
  [STARTUP_ID_SENTINEL_PATH]: '---\ntags:\n  - task\ntarget_date: "2000-01-01"\n---\n',
}

/**
 * Chromium notice logged when Obsidian's own save-on-close `beforeunload` guard
 * runs in a frame where Chromium recorded no sticky user gesture (for example
 * `caf84845` operation 3 or `reopen()`'s initial reload). Not a plugin error.
 */
export const CHROMIUM_BLOCKED_BEFOREUNLOAD_ERROR =
  "[error] Blocked attempt to show a 'beforeunload' confirmation panel for a frame that never had a user gesture since its load. https://www.chromestatus.com/feature/5082396709879808"

export function stripChromiumBlockedBeforeUnloadError(
  errors: string[],
  testInfo?: TestInfo,
): number {
  let strippedCount = 0
  for (let i = errors.length - 1; i >= 0; i -= 1) {
    if (errors[i] === CHROMIUM_BLOCKED_BEFOREUNLOAD_ERROR) {
      errors.splice(i, 1)
      strippedCount += 1
    }
  }
  emitObservation({
    kind: "stripped-chromium-beforeunload",
    ...(testInfo ? { test: testInfo.title } : {}),
    strippedCount,
  })
  return strippedCount
}

/**
 * When comparing against caf84845 (before notes without an ID received one on
 * timer start), assertions that check for a newly assigned taskId are skipped
 * and logged so the behavioural comparison focuses on rows and saved records.
 */
export const SKIP_TASK_ID_CHECKS = process.env.TC554_SKIP_TASK_ID_CHECKS === "1"

export function emitObservation(entry: Record<string, unknown>): void {
  const out = process.env.TC554_OBSERVATIONS
  if (!out) return
  const commit = process.env.TC554_TARGET_SHA?.trim()
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.appendFileSync(
    out,
    `${JSON.stringify({ at: new Date().toISOString(), ...(commit ? { commit } : {}), ...entry })}\n`,
  )
}

export async function recordObservation(
  testInfo: TestInfo,
  name: string,
  entry: Record<string, unknown>,
): Promise<void> {
  emitObservation({ test: testInfo.title, name, ...entry })
  await testInfo.attach(name, {
    body: JSON.stringify(entry, null, 2),
    contentType: "application/json",
  })
}

export async function checkTaskId(
  testInfo: TestInfo,
  description: string,
  assertion: () => void | Promise<void>,
): Promise<void> {
  if (SKIP_TASK_ID_CHECKS) {
    emitObservation({
      kind: "skipped-task-id-check",
      test: testInfo.title,
      check: description,
    })
    return
  }
  await assertion()
}

export function assetsDir(): string | undefined {
  const dir = process.env.TC554_ASSETS_DIR?.trim()
  return dir ? dir : undefined
}

/** Extracts every `taskId` value from a note's YAML frontmatter block. */
export function extractNoteTaskIds(noteContent: string): string[] {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(noteContent)
  if (!match) return []
  const ids: string[] = []
  for (const line of match[1].split(/\r?\n/)) {
    const field = /^taskId:\s*(?:"([^"]+)"|'([^']+)'|(\S+))\s*$/.exec(line)
    if (field) {
      const value = (field[1] ?? field[2] ?? field[3] ?? "").trim()
      if (value) ids.push(value)
    }
  }
  return ids
}

/**
 * Polls (up to a 20-second timeout, rather than sleeping a fixed duration) until
 * startup `ensureRequiredFolders` and `TaskIdManager.ensureAllTaskIds()` complete,
 * observed via the seeded sentinel note receiving its `taskId` on disk and in `metadataCache`.
 */
export async function waitForStartupTaskIdsToFinish(page: Page, vaultDir: string): Promise<void> {
  const sentinelDisk = path.join(vaultDir, STARTUP_ID_SENTINEL_PATH)
  let assignedId = ""
  await expect
    .poll(
      () => {
        if (!fs.existsSync(sentinelDisk)) return ""
        const ids = extractNoteTaskIds(fs.readFileSync(sentinelDisk, "utf8"))
        assignedId = ids[0] ?? ""
        return ids.length === 1 ? assignedId : ""
      },
      { timeout: 20_000 },
    )
    .toMatch(/^tc-task-/)

  await page.waitForFunction(
    ([pluginId, sentinelPath, expectedId]) => {
      const app = window.app as unknown as {
        workspace?: { layoutReady?: boolean }
        metadataCache?: { getCache(p: string): { frontmatter?: { taskId?: unknown } } | null }
        plugins?: {
          plugins?: Record<
            string,
            {
              pathManager?: {
                peekGroupFolderPath?: (kind: "task" | "log") => string | null
                getTaskFolderPath?: () => string
              }
            }
          >
        }
      }
      if (!app.workspace?.layoutReady) return false
      const cachedId = app.metadataCache?.getCache(sentinelPath)?.frontmatter?.taskId
      if (cachedId !== expectedId) return false
      const pm = app.plugins?.plugins?.[pluginId]?.pathManager
      if (!pm) return false
      if (typeof pm.peekGroupFolderPath === "function") {
        return pm.peekGroupFolderPath("task") !== null && pm.peekGroupFolderPath("log") !== null
      }
      return Boolean(pm.getTaskFolderPath?.())
    },
    [PLUGIN_ID, STARTUP_ID_SENTINEL_PATH, assignedId] as const,
  )
}

/**
 * Waits until every open TaskChute view finishes any reload cycle currently running.
 * Does NOT wait for debounced 500ms reload timers (`TaskNoteWatcher` / external state
 * watcher) that are scheduled on a timer and have not started running yet.
 */
export async function waitForTaskListSettled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const leaves = window.app.workspace.getLeavesOfType("taskchute-view") as Array<{
      view?: { taskReloadCoordinator?: { settled(): Promise<void> } }
    }>
    for (const leaf of leaves) {
      await leaf.view?.taskReloadCoordinator?.settled()
    }
  })
}

export interface SavedRunningTimer {
  date: string
  taskTitle: string
  taskPath: string
  startTime: string
  slotKey?: string
  instanceId?: string
  taskId?: string
  noteId?: string
}

export async function readRunningTimers(
  vaultDir: string,
  logFolder = "TaskChute/Logs",
): Promise<SavedRunningTimer[]> {
  const file = path.join(vaultDir, logFolder, "running-task.json")
  if (!fs.existsSync(file)) return []
  const parsed = await readJsonFile<unknown>(file)
  return Array.isArray(parsed) ? (parsed as SavedRunningTimer[]) : []
}

export interface SavedExecutionEntry {
  instanceId?: string
  taskId?: string
  taskPath?: string
  taskTitle?: string
  startTime?: string
  stopTime?: string
  durationSec?: number
  executionComment?: string
}

export async function readDayExecutions(
  vaultDir: string,
  dateKey: string,
  logFolder = "TaskChute/Logs",
): Promise<SavedExecutionEntry[]> {
  const file = path.join(vaultDir, logFolder, `${dateKey.slice(0, 7)}-tasks.json`)
  if (!fs.existsSync(file)) return []
  const parsed = await readJsonFile<{
    taskExecutions?: Record<string, SavedExecutionEntry[]>
  }>(file)
  return parsed.taskExecutions?.[dateKey] ?? []
}

export interface SavedDayState {
  slotOverrides?: Record<string, string>
  slotOverridesMeta?: Record<string, { slotKey: string; updatedAt: number }>
  orders?: Record<string, number>
  ordersMeta?: Record<string, { order: number; updatedAt: number }>
  recipeProgress?: Record<
    string,
    {
      recipePath: string
      checkedStepIds: string[]
      stepOrder?: string[]
      stepsUpdatedAt?: number
      updatedAt: number
    }
  >
  comments?: Array<{ id: string; at: number; text: string; updatedAt: number }>
}

export interface SavedMonthlyState {
  days: Record<string, SavedDayState>
  metadata?: { version?: string; lastUpdated?: string }
}

export function monthStateFilePath(
  vaultDir: string,
  dateKey: string,
  logFolder = "TaskChute/Logs",
): string {
  return path.join(vaultDir, logFolder, `${dateKey.slice(0, 7)}-state.json`)
}

export async function readMonthlyState(
  vaultDir: string,
  dateKey: string,
  logFolder = "TaskChute/Logs",
): Promise<SavedMonthlyState | null> {
  const file = monthStateFilePath(vaultDir, dateKey, logFolder)
  if (!fs.existsSync(file)) return null
  return readJsonFile<SavedMonthlyState>(file)
}

/**
 * Reads `<month>-state.json` directly from disk (with short parse retries via
 * `readJsonFile` in case Obsidian is mid-write), folds `mutate` into it, and
 * writes it back immediately WITHOUT waiting for Obsidian's file watcher to
 * notice. Used to test concurrent local and external writes (operations 6 & 7).
 */
export async function mutateMonthStateOutsideNow(
  vaultDir: string,
  dateKey: string,
  mutate: (monthly: SavedMonthlyState, day: SavedDayState) => void,
  logFolder = "TaskChute/Logs",
): Promise<void> {
  const file = monthStateFilePath(vaultDir, dateKey, logFolder)
  let monthly: SavedMonthlyState = { days: {} }
  if (fs.existsSync(file)) {
    monthly = await readJsonFile<SavedMonthlyState>(file)
  }
  monthly.days ??= {}
  const day = (monthly.days[dateKey] ??= {
    slotOverrides: {},
    orders: {},
  })
  day.slotOverrides ??= {}
  day.orders ??= {}
  mutate(monthly, day)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(monthly, null, 2))
}

/** Drags a task row onto another task row (top or bottom half) via Pointer Events. */
export async function dragRowOntoRow(
  page: Page,
  sourceRow: Locator,
  targetRow: Locator,
  half: "top" | "bottom",
): Promise<void> {
  await waitForTaskListSettled(page)
  await expect(sourceRow).toBeVisible()
  await expect(targetRow).toBeVisible()
  await sourceRow.scrollIntoViewIfNeeded()
  await targetRow.scrollIntoViewIfNeeded()
  const from = await sourceRow.locator(".drag-handle").boundingBox()
  const to = await targetRow.boundingBox()
  if (!from || !to) throw new Error("Could not measure drag row bounding boxes")

  const yRatio = half === "top" ? 0.15 : 0.85
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width / 2, to.y + to.height * yRatio, { steps: 12 })
  await expect(targetRow).toHaveClass(half === "top" ? /dragover-top/ : /dragover-bottom/)
  await page.mouse.up()
}

/** Drags a task row onto a time-slot header via Pointer Events. */
export async function dragRowToSlotHeader(
  page: Page,
  sourceRow: Locator,
  slotLabel: string,
): Promise<void> {
  const header = page.locator(".taskchute-view-root .time-slot-header", { hasText: slotLabel }).first()
  await waitForTaskListSettled(page)
  await expect(sourceRow).toBeVisible()
  await expect(header).toBeVisible()
  await sourceRow.scrollIntoViewIfNeeded()
  await header.scrollIntoViewIfNeeded()
  const from = await sourceRow.locator(".drag-handle").boundingBox()
  const to = await header.boundingBox()
  if (!from || !to) throw new Error(`Could not measure drag boxes for slot ${slotLabel}`)

  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 })
  await expect(header).toHaveClass(/dragover/)
  await page.mouse.up()
}
