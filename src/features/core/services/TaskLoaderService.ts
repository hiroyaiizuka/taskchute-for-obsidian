import { ambiguousSlot, settleOwner, unverifiedRun, keepPathSlot, slotPathForDay, linkedRun } from '@/services/observedRename'
import { Notice, TFile, TAbstractFile } from 'obsidian'
import type { App, CachedMetadata } from 'obsidian'
import { parseFrontmatterFromContent, readTaskFrontmatter } from '@/utils/taskFrontmatter'
import { DayListReading, LoadAbandonedError, type UnreadNote } from './DayListReading'
import { NoteReads } from './NoteReads'
import { copyTaskProject, taskProjectFields, type TaskProjectContext } from '@/features/project/taskProject'
import RoutineService from '@/features/routine/services/RoutineService'
import { getScheduledTime } from '@/utils/fieldMigration'
import { normalizeEstimate } from '@/features/estimate/estimateMinutes'
import { normalizeReminderTime } from '@/features/reminder/services/ReminderFrontmatterService'
import {
  DayState,
  DeletedInstance,
  DuplicatedInstance,
  PathManagerLike,
  RoutineFrontmatter,
  TaskData,
  TaskInstance,
} from '@/types'
import type { RoutineWeek, RoutineMonthday } from '@/types/TaskFields'
import DayStateStoreService from '@/services/DayStateStoreService'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { isDeleted as isDeletedEntry, isHidden as isHiddenEntry, isLegacyDeletionEntry, getEffectiveDeletedAt } from '@/services/dayState/conflictResolver'
import type { SectionConfigService } from '@/services/SectionConfigService'
import { normalizeRecipeReference } from '@/features/recipe/services/RecipeService'
import { t } from '@/i18n'
import { isFileInFolder, listFilesInFolder } from '@/utils/vaultFiles'
import { resolveTaskDisplayTitle } from '@/utils/taskDisplayTitle'
import { readAiTaskConfig } from '@/features/ai-task/services/AiTaskFrontmatterReader'
import { readObsidianTaskLinkConfig } from '@/features/ai-task/services/ObsidianTaskLinkConfig'

interface TaskFrontmatterWithLegacy extends RoutineFrontmatter {
  estimatedMinutes?: number
  target_date?: string
  taskId?: string
  taskchuteId?: string
  tags?: string | string[]
  reminder_time?: string
}

interface TaskExecutionEntry {
  taskTitle?: string
  taskName?: string
  taskPath?: string
  instanceId?: string
  slotKey?: string
  startTime?: string
  stopTime?: string
  executionComment?: string
  comment?: string
  focusLevel?: number
  energyLevel?: number
  estimatedMinutes?: number
  [key: string]: unknown
}

interface NormalizedExecution {
  taskId?: string
  taskTitle: string
  taskPath: string
  slotKey: string
  startTime?: string
  stopTime?: string
  instanceId?: string
  executionComment?: string
  focusLevel?: number
  energyLevel?: number
  estimatedMinutes?: number
}

interface DuplicatedRecord extends DuplicatedInstance {
  slotKey?: string
  originalSlotKey?: string
  scheduledTime?: string | null
  reminderTime?: string | null
}

interface VaultStat {
  ctime?: number | Date
  mtime?: number | Date
}

interface ListedNote {
  path: string
  frontmatter: TaskFrontmatterWithLegacy | undefined
}

export interface TaskLoaderHost {
  app: Pick<App, 'vault' | 'metadataCache'> & {
    vault: App['vault'] & {
      getAbstractFileByPath: (path: string) => TAbstractFile | null
      getMarkdownFiles?: () => TFile[]
      adapter: {
        stat: (path: string) => Promise<VaultStat | null | undefined>
      }
    }
    metadataCache: App['metadataCache'] & {
      getFileCache: (file: TFile) => CachedMetadata | null | undefined
    }
  }
  plugin: {
    settings: { slotKeys?: Record<string, string> }
    pathManager: PathManagerLike
    saveSettings?: () => Promise<void>
  }
  dayStateManager: DayStateStoreService
  tasks: TaskData[]
  taskInstances: TaskInstance[]
  /** What the list misses of its day; see DayListReading. */
  listReading?: DayListReading
  noteReads?: NoteReads
  /** What each task note said when the list was last made; only while the view does not listen for changes yet. */
  listedFrom?: { notes?: Map<TFile, ListedNote> }
  /** The log and the day are read, or one more note is. `moves`: nothing held the place of its rows. */
  onNoteRead?: (moves: boolean) => void
  /** Non-due linked AI routines kept out of the visible daily list. */
  linkedAiTaskCandidates?: TaskInstance[]
  renderTaskList: () => void
  getCurrentDateString: () => string
  generateInstanceId: (task: TaskData, dateKey: string) => string
  isInstanceHidden?: (instanceId?: string, path?: string, dateKey?: string) => boolean
  isInstanceDeleted?: (instanceId?: string, path?: string, dateKey?: string, taskId?: string) => boolean
  getSectionConfig: () => SectionConfigService
}

// A separate idle row observed beside a detached timer can stay visible.
// This never identifies the owner of the timer or its eventual execution.
type SeparateRow = { paths: PathManagerLike; folder: TAbstractFile; id: string }
const separateRows = new WeakMap<TFile, Map<string, SeparateRow>>()

export function rememberSeparateRow(app: App, paths: PathManagerLike, row: TaskInstance) {
  const { file, path, taskId } = row.task
  const base = paths.peekGroupFolderPath?.('log')
  const folder = base && app.vault.getAbstractFileByPath(base)
  if (!folder || !file || !taskId || app.vault.getAbstractFileByPath(path) !== file) return
  const rows = separateRows.get(file) ?? new Map<string, SeparateRow>()
  rows.set(row.instanceId, { paths, folder, id: taskId })
  separateRows.set(file, rows)
}

const DEFAULT_SLOT_KEY = 'none'

function resolveTaskId(metadata?: TaskFrontmatterWithLegacy): string | undefined {
  return extractTaskIdFromFrontmatter(metadata)
}

function promoteDeletedEntriesToTaskId(
  entries: DeletedInstance[],
  taskId: string,
  path: string,
): DeletedInstance[] | null {
  if (!taskId || !path) {
    return null
  }
  let mutated = false
  const promoted = entries.map((entry) => {
    if (!entry) return entry
    if (entry.taskId || entry.path !== path || entry.deletionType !== 'permanent') {
      return entry
    }
    mutated = true
    return { ...entry, taskId }
  })

  if (!mutated) {
    return null
  }

  const seen = new Set<string>()
  const deduped: DeletedInstance[] = []
  for (const entry of promoted) {
    if (!entry) continue
    if (entry.taskId && entry.deletionType === 'permanent') {
      if (seen.has(entry.taskId)) {
        continue
      }
      seen.add(entry.taskId)
    }
    deduped.push(entry)
  }
  return deduped
}

function getSlotOverrideValue(
  state: DayState,
  taskId: string | undefined,
  path: string,
  preservePath: boolean,
): { value?: string; migrated: boolean } {
  const overrides = state.slotOverrides
  if (!overrides) {
    return { migrated: false }
  }
  if (taskId && typeof overrides[taskId] === 'string') {
    return { value: overrides[taskId], migrated: false }
  }
  const legacy = overrides[path]
  if (legacy === undefined) {
    return { migrated: false }
  }
  if (taskId && preservePath) {
    // An explicit reset to the scheduled time wins over the path fallback.
    return { value: state.slotOverridesMeta?.[taskId] ? undefined : legacy, migrated: false }
  }
  if (taskId) {
    overrides[taskId] = legacy
    delete overrides[path]
    return { value: overrides[taskId], migrated: true }
  }
  return { value: legacy, migrated: false }
}

function migrateSlotOverrideMetaKey(
  dayState: DayState,
  taskId: string | undefined,
  path: string,
  slotKey: string | undefined,
): void {
  if (!taskId || !slotKey) {
    return
  }

  const legacyUpdatedAt = dayState.slotOverridesMeta?.[path]?.updatedAt
  const existingTaskUpdatedAt = dayState.slotOverridesMeta?.[taskId]?.updatedAt
  const migratedUpdatedAt = typeof legacyUpdatedAt === 'number' && Number.isFinite(legacyUpdatedAt)
    ? legacyUpdatedAt
    : (typeof existingTaskUpdatedAt === 'number' && Number.isFinite(existingTaskUpdatedAt) ? existingTaskUpdatedAt : 0)

  if (!dayState.slotOverridesMeta) {
    dayState.slotOverridesMeta = {}
  }
  dayState.slotOverridesMeta[taskId] = {
    slotKey,
    updatedAt: migratedUpdatedAt,
  }

  if (taskId !== path) {
    delete dayState.slotOverridesMeta[path]
  }
}

function consumeStoredSlotKey(
  slotKeys: Record<string, string> | undefined,
  taskId: string | undefined,
  path: string,
) : { value?: string; mutated: boolean } {
  if (!slotKeys) return { mutated: false }

  if (taskId && typeof slotKeys[taskId] === 'string') {
    const value = slotKeys[taskId]
    delete slotKeys[taskId]
    if (taskId !== path && typeof slotKeys[path] === 'string') {
      delete slotKeys[path]
    }
    return { value, mutated: true }
  }

  if (typeof slotKeys[path] === 'string') {
    const value = slotKeys[path]
    delete slotKeys[path]
    return { value, mutated: true }
  }

  return { mutated: false }
}

function resolveCreatedMillis(file: TFile | null | undefined, fallback?: number): number | undefined {
  if (!file) {
    return fallback
  }
  const { ctime, mtime } = file.stat ?? {}
  if (typeof ctime === 'number' && Number.isFinite(ctime)) {
    return ctime
  }
  if (typeof mtime === 'number' && Number.isFinite(mtime)) {
    return mtime
  }
  return fallback
}

function resolveExecutionCreatedMillis(executions: NormalizedExecution[], dateKey: string): number | undefined {
  for (const execution of executions) {
    const start = parseDateTime(execution.startTime, dateKey)
    if (start) {
      return start.getTime()
    }
    const stop = parseDateTime(execution.stopTime, dateKey)
    if (stop) {
      return stop.getTime()
    }
  }
  return undefined
}

export class TaskLoaderService {
  async load(context: TaskLoaderHost): Promise<void> {
    await loadTasksForContext(context)
  }
}

export async function loadTasksForContext(context: TaskLoaderHost): Promise<void> {
  context.tasks = []
  context.taskInstances = []
  context.linkedAiTaskCandidates = []

  const dateKey = context.getCurrentDateString()
  const reading = context.listReading ??= new DayListReading()
  if (!reading.isReadingOf(dateKey)) reading.begin(dateKey)
  const reads = context.noteReads ??= new NoteReads((file) => context.app.vault.read(file))
  reads.begin()

  try {
    const executions = await loadTodayExecutions(context, dateKey, reading)
    const taskFiles = getTaskFiles(context)
    const listed = context.listedFrom &&
      new Map(taskFiles.map((file) => [file, { path: file.path, frontmatter: getFrontmatter(context, file) }]))
    if (context.listedFrom) context.listedFrom.notes = listed

    const filesByPath = new Map(taskFiles.map(file => [file.path, file]))
    const processedPaths = new Set<string>()
    const groups = new Map<string, NormalizedExecution[]>()
    for (const execution of executions) {
      const local = !execution.taskId && linkedRun(context.app, execution.taskPath, dateKey, execution.instanceId)
      const key = JSON.stringify([execution.taskPath, execution.taskId, execution.taskTitle, local])
      const group = groups.get(key)
      if (group) group.push(execution)
      else groups.set(key, [execution])
    }

    const dayState = await reading.until(ensureDayState(context, dateKey))
    const { deletedInstances } = dayState
    const records = (Array.isArray(dayState.duplicatedInstances) ? dayState.duplicatedInstances : []) as DuplicatedRecord[]
    // The original may be saved among its copies, under the id it was given before any rename.
    const originalSuffix = baseInstanceId('', dateKey)
    const copies = new Set(records
      .map(({ instanceId }) => instanceId)
      .filter((instanceId) => !instanceId?.endsWith(originalSuffix)))
    const areCopies = (group: NormalizedExecution[]) =>
      group.every(({ instanceId }) => instanceId && copies.has(instanceId))

    // Notes come in in any order. The rows keep their seats: the runs, then the notes, then the copies.
    const seats = new WeakMap<object, number>()
    const seated = async <T>(seat: number, make: () => Promise<T>): Promise<T> => {
      const lists = [context.tasks, context.taskInstances, context.linkedAiTaskCandidates ?? []]
      const lengths = lists.map((list) => list.length)
      const made = await make()
      lists.forEach((list, i) => list.slice(lengths[i]).forEach((item) => {
        if (!seats.has(item)) seats.set(item, seat)
      }))
      return made
    }
    const inSeats = (a: object, b: object) =>
      (seats.get(a) ?? Number.MAX_SAFE_INTEGER) - (seats.get(b) ?? Number.MAX_SAFE_INTEGER)
    const noteSeats = new Map(taskFiles.map((file, i) => [file, groups.size + i]))
    const copySeat = (record: DuplicatedRecord) => groups.size + taskFiles.length + records.indexOf(record)

    const addRuns = async (group: NormalizedExecution[], note: TFile | null): Promise<void> => {
      const { taskPath, taskId } = group[0]
      const local = !taskId && linkedRun(context.app, taskPath, dateKey, group[0].instanceId)
      const unverified = !local && unverifiedRun(context.app, taskId)
      const owner = local || !taskPath ? 'own' : await reading.until(settleOwner(context.app, taskPath, taskId, !unverified))
      const matchedFile = owner === 'other' ? null : note
      const hadVisibleInstance = await createTaskFromExecutions(context, group, matchedFile, dateKey, (file) => fieldsOf(context, file, reading, reads))
      // Even if the path has been reused, another base row for that path
      // would share the completed instanceId and overwrite its execution.
      // Runs of its copies leave the base row to do; an unknown run may be its own.
      const onlyCopies = areCopies(group)
      if (hadVisibleInstance && matchedFile && !onlyCopies) {
        processedPaths.add(matchedFile.path)
      } else if (hadVisibleInstance && unverified && !onlyCopies) {
        // Reserve the occupied base row without assigning its history to this note.
        const file = filesByPath.get(taskPath)
        const metadata = file && getFrontmatter(context, file)
        const instance = baseInstanceId(taskPath, dateKey)
        const other = file && separateRows.get(file)?.get(instance + '2')
        const paths = context.plugin.pathManager
        const base = other && paths.peekGroupFolderPath?.('log')
        const currentId = resolveTaskId(metadata)
        if (other && base && other.paths === paths && other.id === currentId &&
            context.app.vault.getAbstractFileByPath(base) === other.folder) return
        if (!file || !currentId || ambiguousSlot(context.app, taskPath, file)) return
        const past = dateKey < formatDate(new Date())
        if (metadata?.isRoutine && !past) return
        // An explicit restore identifies a separate base row, never the owner of the run.
        let maxDeletedAt = 0
        let maxRestoredAt = 0
        let hasActiveDeletion = false
        if (past) {
          for (const entry of deletedInstances) {
            if (entry.deletionType !== 'temporary' || entry.path !== taskPath ||
                entry.taskId !== currentId || entry.instanceId !== instance) continue
            if (isDeletedEntry(entry) || isLegacyDeletionEntry(entry)) hasActiveDeletion = true
            maxDeletedAt = Math.max(maxDeletedAt, getEffectiveDeletedAt(entry))
            maxRestoredAt = Math.max(maxRestoredAt, entry.restoredAt ?? 0)
          }
        }
        const restored = past && !hasActiveDeletion && maxDeletedAt > 0 && maxRestoredAt > maxDeletedAt
        if (group.some(({ instanceId: id }) => id === instance ||
          (past && !restored && id && occupiesPastBase(id, dateKey, copies.has(id))))) processedPaths.add(taskPath)
      }
    }

    const runs = new Map<TFile, Array<[seat: number, group: NormalizedExecution[]]>>()
    for (const [seat, group] of [...groups.values()].entries()) {
      const { taskPath, taskTitle, taskId } = group[0]
      const note = filesByPath.get(taskPath) ??
        (taskId && taskPath ? null : taskFiles.find(file => file.basename === taskTitle) ?? null)
      if (note) runs.set(note, [...(runs.get(note) ?? []), [seat, group]])
      else await seated(seat, () => addRuns(group, null))
    }

    // What the cache knows settles most notes: only those with a row, or unknown to it, are read.
    const placeOf = async (file: TFile): Promise<Place | undefined> => {
      const cached = getFrontmatter(context, file)
      return cached && isTaskFile('', cached) ? placeOnDay(context, file, cached, dateKey) : undefined
    }
    const places = new Map<TFile, Place | undefined>()
    for (const file of taskFiles) {
      if (processedPaths.has(file.path)) continue
      // A run most likely leaves no other row, which shows once its note is read.
      if (runs.get(file)?.some(([, group]) => !areCopies(group))) continue
      const place = await placeOf(file)
      if (place !== 'none') places.set(file, place)
    }
    const runNotes = new Map([...runs].flatMap(([file, groups]) =>
      groups.flatMap(([, group]) => group.map(({ instanceId }) => [instanceId, file] as const))))
    const copiesOf = new Map<TFile, DuplicatedRecord[]>()
    for (const record of records) {
      const file = record.originalPath ? context.app.vault.getAbstractFileByPath(record.originalPath) : null
      const run = runNotes.get(record.instanceId)
      if (file instanceof TFile && (!run || run === file)) copiesOf.set(file, [...(copiesOf.get(file) ?? []), record])
    }

    const addNote = async (file: TFile, known: Place | undefined): Promise<'missed' | 'done'> => {
      let content: string
      try {
        content = await reading.until(reads.text(file))
      } catch (error) {
        if (error instanceof LoadAbandonedError) throw error
        console.error('Failed to read a task note', file.path, error)
        const cached = getFrontmatter(context, file)
        const taskId = resolveTaskId(cached)
        const place = known ?? (cached ? await placeOnDay(context, file, cached, dateKey) : 'row')
        return place === 'row' &&
          isVisibleInstance(context, freeBaseId(context, file.path, dateKey, taskId), file.path, dateKey, taskId)
          ? 'missed' : 'done'
      }
      const cached = getFrontmatter(context, file)
      const frontmatter = cached ?? parseFrontmatterFromContent(content)
      const entry = listed?.get(file)
      if (entry) entry.frontmatter ??= frontmatter
      if (!isTaskFile(content, frontmatter)) return 'done'

      const place = known ?? await placeOnDay(context, file, frontmatter, dateKey)
      if (place === 'none') return 'done'
      const note = cached ? parseFrontmatterFromContent(content) : frontmatter
      if (frontmatter && isActiveRoutine(frontmatter)) {
        await createRoutineTask(context, file, frontmatter, dateKey, { candidateOnly: place === 'candidate', note })
      } else {
        await createNonRoutineTask(context, file, frontmatter, dateKey, { note })
      }
      return 'done'
    }

    const awaited = new Map<TFile, UnreadNote>()
    for (const file of new Set([...runs.keys(), ...places.keys(), ...copiesOf.keys()])) {
      const frontmatter = getFrontmatter(context, file)
      const unknown = places.has(file) && places.get(file) === undefined
      awaited.set(file, {
        frontmatter,
        rows: unknown ? undefined : () => unreadRows(context, file, dateKey, {
          runs: (runs.get(file) ?? []).flatMap(([, group]) => group),
          isListed: places.get(file) === 'row',
          copies: copiesOf.get(file) ?? [],
          since: reading.startedAt,
        }),
      })
    }
    reading.expect([...awaited].map(([file, note]) => [file.path, note]))
    context.onNoteRead?.(false)

    const next = reads.arrivals(awaited.keys())
    const copied = new Set<DuplicatedRecord>()
    for (let left = awaited.size; left > 0; left--) {
      const file = await reading.until(next())
      const before = context.taskInstances.length
      for (const [seat, group] of runs.get(file) ?? []) await seated(seat, () => addRuns(group, file))
      let known = places.get(file)
      let isListed = places.has(file) && !processedPaths.has(file.path)
      if (!isListed && runs.has(file) && !processedPaths.has(file.path)) {
        known = await placeOf(file)
        isListed = known !== 'none'
      }
      const outcome = isListed ? await seated(noteSeats.get(file) ?? 0, () => addNote(file, known)) : 'done'
      let missed = outcome === 'missed'
      for (const record of copiesOf.get(file) ?? []) {
        copied.add(record)
        missed = !await seated(copySeat(record), () => addDuplicatedInstance(context, dateKey, record, executions, reading, reads)) || missed
      }
      const entry = listed?.get(file)
      if (entry && !entry.frontmatter) entry.frontmatter = await fieldsOf(context, file, reading, reads)
      if (missed) reading.miss(file.path)
      else reading.arrive(file.path, context.taskInstances.slice(before))
      context.onNoteRead?.(awaited.get(file)?.rows === undefined)
    }
    for (const record of records) {
      if (copied.has(record)) continue
      await seated(copySeat(record), () => addDuplicatedInstance(context, dateKey, record, executions, reading, reads))
    }
    context.tasks.sort(inSeats)
    context.taskInstances.sort(inSeats)
    context.linkedAiTaskCandidates?.sort(inSeats)
    reading.end()
    context.renderTaskList()
    if (reading.misses(dateKey, '')) notifyLoadFailed()
  } catch (error) {
    reads.stop()
    if (error instanceof LoadAbandonedError) throw error
    reading.fail()
    console.error('Failed to load tasks', error)
    notifyLoadFailed()
  }
}

function notifyLoadFailed(): void {
  new Notice(t('taskChuteView.notices.taskLoadFailed', 'Failed to load tasks'))
}

/** Where a note goes on a day: in the list, beside it as a linked AI routine, or nowhere. */
type Place = 'row' | 'candidate' | 'none'

async function placeOnDay(
  context: TaskLoaderHost,
  file: TFile,
  frontmatter: TaskFrontmatterWithLegacy | undefined,
  dateKey: string,
): Promise<Place> {
  if (frontmatter && isActiveRoutine(frontmatter)) {
    if (shouldShowRoutineTask(frontmatter, dateKey)) return 'row'
    return isObsidianLinkedAiRoutine(frontmatter) ? 'candidate' : 'none'
  }
  const shouldShow = frontmatter?.isRoutine === true ? shouldShowDisabledRoutineTask : shouldShowNonRoutineTask
  return await shouldShow(context, file, frontmatter, dateKey) ? 'row' : 'none'
}

function isActiveRoutine(frontmatter: TaskFrontmatterWithLegacy): boolean {
  return frontmatter.isRoutine === true && (frontmatter as Record<string, unknown>).routine_enabled !== false
}

/**
 * Whether a task note came, went, or says something else in its properties than
 * when the list was made. What the metadata cache has not read says nothing.
 * Reads no file.
 */
export function haveNotesChanged(context: TaskLoaderHost): boolean {
  const notes = context.listedFrom?.notes
  if (!notes) return false
  const files = getTaskFiles(context)
  return files.length !== notes.size || files.some((file) => {
    const listed = notes.get(file)
    if (listed?.path !== file.path) return true
    const cache = context.app.metadataCache.getFileCache(file)
    return !!cache && cache.frontmatter !== listed.frontmatter && propertiesOf(cache.frontmatter) !== propertiesOf(listed.frontmatter)
  })
}

/** Older versions of Obsidian add where the properties stand in the note. */
function propertiesOf(frontmatter: object | undefined): string {
  return JSON.stringify(frontmatter ?? null, (key, value: unknown) =>
    key === 'position' && typeof value === 'object' && value !== null && 'start' in value ? undefined : value)
}

/** What a note says of itself, read once per load. Undefined when it cannot be read; see readTaskFrontmatter. */
async function fieldsOf(
  context: TaskLoaderHost,
  file: TFile,
  reading: DayListReading,
  reads: NoteReads,
): Promise<TaskFrontmatterWithLegacy | undefined> {
  try {
    const content: unknown = await reading.until(reads.text(file))
    return typeof content === 'string' ? parseFrontmatterFromContent(content) : getFrontmatter(context, file)
  } catch (error) {
    if (error instanceof LoadAbandonedError) throw error
    return undefined
  }
}

async function loadTodayExecutions(
  context: TaskLoaderHost,
  dateKey: string,
  reading: DayListReading,
): Promise<NormalizedExecution[]> {
  try {
    const logDataPath = context.plugin.pathManager.peekGroupFolderPath
      ? context.plugin.pathManager.peekGroupFolderPath('log')
      : context.plugin.pathManager.getLogDataPath()
    if (!logDataPath) return []
    const [year, month] = dateKey.split('-')
    const logFilePath = `${logDataPath}/${year}-${month}-tasks.json`
    const abstract = context.app.vault.getAbstractFileByPath(logFilePath)
    if (!abstract || !(abstract instanceof TFile)) {
      return []
    }

    const raw = await reading.until(context.app.vault.read(abstract)).catch((error: unknown) => {
      if (!(error instanceof LoadAbandonedError)) reading.missRuns()
      throw error
    })
    if (!raw) {
      return []
    }

    const parsed = JSON.parse(raw) as {
      taskExecutions?: Record<string, TaskExecutionEntry[]>
    } | null

    const entries = Array.isArray(parsed?.taskExecutions?.[dateKey])
      ? parsed.taskExecutions[dateKey]
      : []
    const sectionConfig = context.getSectionConfig()

    return entries.map((entry): NormalizedExecution => {
      const instanceId = toStringField(entry.instanceId)
      const taskPath = toStringField(entry.taskPath) ?? derivePathFromInstanceId(instanceId)
      const taskTitle =
        toStringField(entry.taskTitle ?? entry.taskName) ??
        deriveTitleFromPath(taskPath) ??
        'Untitled task'
      const rawSlotKey = toStringField(entry.slotKey)
      const slotKey = (rawSlotKey && sectionConfig.isValidSlotKey(rawSlotKey))
        ? rawSlotKey
        : sectionConfig.calculateSlotKeyFromTime(toStringField(entry.startTime)) ?? DEFAULT_SLOT_KEY
      const executionComment = entry.executionComment !== undefined
        ? toStringField(entry.executionComment)
        : toStringField(entry.comment)
      const focusLevel = typeof entry.focusLevel === 'number' && Number.isFinite(entry.focusLevel)
        ? entry.focusLevel
        : undefined
      const energyLevel = typeof entry.energyLevel === 'number' && Number.isFinite(entry.energyLevel)
        ? entry.energyLevel
        : undefined
      return {
        taskId: toStringField(entry.taskId),
        taskTitle,
        taskPath: taskPath ?? '',
        slotKey,
        startTime: toStringField(entry.startTime),
        stopTime: toStringField(entry.stopTime),
        instanceId,
        executionComment,
        focusLevel,
        energyLevel,
        estimatedMinutes: normalizeEstimate(entry.estimatedMinutes) ?? undefined,
      }
    })
  } catch (error) {
    if (error instanceof LoadAbandonedError) throw error
    console.warn('Failed to load today executions', error)
    return []
  }
}

async function createTaskFromExecutions(
  context: TaskLoaderHost,
  executions: NormalizedExecution[],
  file: TFile | null,
  dateKey: string,
  read: (file: TFile) => Promise<TaskFrontmatterWithLegacy | undefined>,
): Promise<boolean> {
  if (executions.length === 0) {
    return false
  }

  // A completed row is also the template for a new run.
  const { taskId, taskPath, taskTitle } = executions[0]
  const loaded = file ? loadRecordedTask(context, file, await read(file), taskId) : undefined
  const taskData: TaskData = loaded ?? {
    file: null,
    frontmatter: {},
    path: taskPath || `${taskTitle}.md`,
    name: taskTitle,
    displayTitle: deriveDisplayTitle(null, undefined, taskTitle),
    isRoutine: false,
    taskId,
  }
  const createdMillis = resolveCreatedMillis(taskData.file, resolveExecutionCreatedMillis(executions, dateKey))
  taskData.createdMillis = createdMillis

  let created = 0
  for (const execution of executions) {
    const instance: TaskInstance = {
      task: taskData,
      instanceId: execution.instanceId ?? context.generateInstanceId(taskData, dateKey),
      state: 'done',
      slotKey: execution.slotKey,
      date: dateKey,
      startTime: parseDateTime(execution.startTime, dateKey),
      stopTime: parseDateTime(execution.stopTime, dateKey),
      executedTitle: execution.taskTitle,
      createdMillis,
      ...(execution.executionComment !== undefined ? { comment: execution.executionComment } : {}),
      ...(execution.focusLevel !== undefined ? { focusLevel: execution.focusLevel } : {}),
      ...(execution.energyLevel !== undefined ? { energyLevel: execution.energyLevel } : {}),
      ...(execution.estimatedMinutes !== undefined ? { estimatedMinutes: execution.estimatedMinutes } : {}),
    }

    if (isVisibleInstance(context, instance.instanceId, taskData.path, dateKey, taskData.taskId)) {
      context.taskInstances.push(instance)
      created += 1
    }
  }

  if (created > 0) {
    context.tasks.push(taskData)
  }

  return created > 0
}

/** A timer can outlive the day on which its note was scheduled. */
export function taskDataFromNote(
  context: TaskProjectContext,
  file: TFile,
  metadata: TaskFrontmatterWithLegacy | undefined,
  fromNote = false,
): TaskData {
  const isRoutineTask = metadata?.isRoutine === true
  return {
    file,
    frontmatter: metadata ?? {},
    path: file.path,
    name: file.basename,
    displayTitle: deriveDisplayTitle(file, metadata, file.basename),
    ...taskProjectFields(context, file.path, metadata, fromNote),
    recipePath: normalizeRecipeReference(metadata?.recipe),
    isRoutine: isRoutineTask,
    createdMillis: resolveCreatedMillis(file, Date.now()),
    routine_type: isRoutineTask ? metadata?.routine_type : undefined,
    routine_interval: isRoutineTask && typeof metadata?.routine_interval === 'number'
      ? metadata.routine_interval
      : undefined,
    routine_enabled: isRoutineTask ? metadata?.routine_enabled : undefined,
    scheduledTime: getScheduledTime(metadata) || undefined,
    reminder_time: normalizeReminderTime(metadata?.reminder_time),
    taskId: resolveTaskId(metadata),
  }
}

// Keep scheduling and duplicate overrides separate from the verified project.
function listedTaskData(
  context: TaskProjectContext,
  file: TFile,
  metadata?: TaskFrontmatterWithLegacy,
  note?: TaskFrontmatterWithLegacy,
): TaskData {
  const taskId = resolveTaskId(metadata)
  const noteId = resolveTaskId(note)
  if (!note || (taskId && taskId !== noteId)) {
    return taskDataFromNote(context, file, metadata)
  }
  // Bind the timer to the same note as the link, even before the cache
  // indexes its ID. Keep the cached schedule and any per-row overrides.
  const current = { ...(metadata ?? note) }
  if (!taskId && noteId) current.taskId = noteId
  copyTaskProject(current, note)
  return taskDataFromNote(context, file, current, true)
}

function loadRecordedTask(
  context: TaskLoaderHost,
  file: TFile,
  note: TaskFrontmatterWithLegacy | undefined,
  recordedId?: string,
): TaskData | undefined {
  const cached = getFrontmatter(context, file)
  if (recordedId && recordedId !== resolveTaskId(note ?? cached)) return undefined
  // A stale cache can still describe a different task at the same path.
  const metadata = recordedId && recordedId !== resolveTaskId(cached) ? note : cached
  return listedTaskData(context, file, metadata, note)
}

async function createNonRoutineTask(
  context: TaskLoaderHost,
  file: TFile,
  metadata: TaskFrontmatterWithLegacy | undefined,
  dateKey: string,
  options: { candidateOnly?: boolean; note?: TaskFrontmatterWithLegacy } = {},
): Promise<void> {
  const taskData = listedTaskData(context, file, metadata, options.note)
  const { createdMillis, taskId, isRoutine: isRoutineTask } = taskData

  if (!options.candidateOnly) context.tasks.push(taskData)

  const slotPath = slotPathForDay(context.app, context.plugin.pathManager, dateKey, file.path)
  let rawStoredSlot: string | undefined
  if (isRoutineTask) {
    const dayState = await ensureDayState(context, dateKey)
    const { value: dayStateSlot, migrated } = getSlotOverrideValue(dayState, taskId, slotPath, keepPathSlot(context.app, taskId))
    rawStoredSlot = dayStateSlot
    if (migrated) {
      migrateSlotOverrideMetaKey(dayState, taskId, file.path, dayStateSlot)
      await context.dayStateManager?.persist(dateKey)
    }
  } else {
    const dayState = await ensureDayState(context, dateKey)
    const { value: dayStateSlot, migrated } = getSlotOverrideValue(dayState, taskId, slotPath, keepPathSlot(context.app, taskId))
    rawStoredSlot = dayStateSlot
    if (migrated) {
      migrateSlotOverrideMetaKey(dayState, taskId, file.path, dayStateSlot)
    }

    let shouldPersistDayState = migrated
    let shouldPersistSettings = false

    if (!rawStoredSlot) {
      const legacyStoredSlot = consumeStoredSlotKey(context.plugin.settings.slotKeys, taskId, slotPath)
      if (legacyStoredSlot.value) {
        const sectionConfig = context.getSectionConfig()
        const normalizedLegacySlot = sectionConfig.isValidSlotKey(legacyStoredSlot.value)
          ? legacyStoredSlot.value
          : sectionConfig.migrateSlotKey(legacyStoredSlot.value)
        const overrideKey = taskId ?? file.path
        dayState.slotOverrides[overrideKey] = normalizedLegacySlot
        if (taskId && slotPath && overrideKey !== file.path) {
          delete dayState.slotOverrides[file.path]
        }
        if (!dayState.slotOverridesMeta) {
          dayState.slotOverridesMeta = {}
        }
        dayState.slotOverridesMeta[overrideKey] = {
          slotKey: normalizedLegacySlot,
          updatedAt: Date.now(),
        }
        if (taskId && slotPath && overrideKey !== file.path) {
          delete dayState.slotOverridesMeta[file.path]
        }
        rawStoredSlot = normalizedLegacySlot
        shouldPersistDayState = true
      }
      shouldPersistSettings = legacyStoredSlot.mutated
    }

    if (shouldPersistDayState) {
      await context.dayStateManager?.persist(dateKey)
    }
    if (shouldPersistSettings && typeof context.plugin.saveSettings === 'function') {
      await context.plugin.saveSettings()
    }
  }
  const storedSlot = rawStoredSlot && context.getSectionConfig().isValidSlotKey(rawStoredSlot) ? rawStoredSlot : undefined
  const slotKey = storedSlot ?? context.getSectionConfig().calculateSlotKeyFromTime(getScheduledTime(metadata) || undefined) ?? DEFAULT_SLOT_KEY
  const instance: TaskInstance = {
    task: taskData,
    instanceId: freeBaseId(context, file.path, dateKey, resolveTaskId(options.note) ?? taskId),
    state: 'idle',
    slotKey,
    date: dateKey,
    createdMillis,
  }

  if (isVisibleInstance(context, instance.instanceId, file.path, dateKey, taskData.taskId)) {
    if (options.candidateOnly) {
      context.linkedAiTaskCandidates?.push(instance)
    } else {
      context.taskInstances.push(instance)
    }
  }
}

/**
 * Loads one task note as a hidden candidate for `dateKey` (LEV-338): the
 * instance it would have on that date, kept in `linkedAiTaskCandidates`
 * instead of the visible list. Resolves null when the note is not a task, is
 * a disabled routine (unless `paused` ones are asked for), or is deleted/hidden on that date.
 */
export async function loadTaskCandidateForDate(
  context: TaskLoaderHost,
  file: TFile,
  dateKey: string,
  { paused = false }: { paused?: boolean } = {},
): Promise<TaskInstance | null> {
  const frontmatter = getFrontmatter(context, file)
  if (!frontmatter) return null
  context.linkedAiTaskCandidates ??= []
  const candidates = context.linkedAiTaskCandidates
  const before = candidates.length
  const options = { candidateOnly: true, paused, note: await readTaskFrontmatter(context.app, file) }
  if (frontmatter.isRoutine === true) {
    await createRoutineTask(context, file, frontmatter, dateKey, options)
  } else {
    await createNonRoutineTask(context, file, frontmatter, dateKey, options)
  }
  return candidates.length > before ? candidates[candidates.length - 1] : null
}

function normalizeRoutineWeeks(metadata: TaskFrontmatterWithLegacy): RoutineWeek[] | undefined {
  const routineWeeksRaw = (metadata as Record<string, unknown>).routine_weeks
  const monthlyWeeksRaw = (metadata as Record<string, unknown>).monthly_weeks
  const seen = new Set<string>()
  const result: RoutineWeek[] = []

  const pushWeek = (week: RoutineWeek): void => {
    const key = String(week)
    if (seen.has(key)) return
    seen.add(key)
    result.push(week)
  }

  if (Array.isArray(routineWeeksRaw)) {
    routineWeeksRaw.forEach((value) => {
      if (value === 'last') {
        pushWeek('last')
      } else {
        const num = Number(value)
        if (Number.isInteger(num) && num >= 1 && num <= 5) {
          pushWeek(num as RoutineWeek)
        }
      }
    })
  } else if (Array.isArray(monthlyWeeksRaw)) {
    monthlyWeeksRaw.forEach((value) => {
      if (value === 'last') {
        pushWeek('last')
      } else {
        const num = Number(value)
        if (Number.isInteger(num)) {
          const normalized = (num + 1)
          if (normalized >= 1 && normalized <= 5) {
            pushWeek(normalized as RoutineWeek)
          }
        }
      }
    })
  }

  return result.length ? result : undefined
}

function normalizeRoutineWeekdays(metadata: TaskFrontmatterWithLegacy): number[] | undefined {
  const routineWeekdaysRaw = (metadata as Record<string, unknown>).routine_weekdays
  const monthlyWeekdaysRaw = (metadata as Record<string, unknown>).monthly_weekdays
  const raw = Array.isArray(routineWeekdaysRaw) ? routineWeekdaysRaw : Array.isArray(monthlyWeekdaysRaw) ? monthlyWeekdaysRaw : undefined
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<number>()
  const result: number[] = []
  raw.forEach((value) => {
    const num = Number(value)
    if (Number.isInteger(num) && num >= 0 && num <= 6 && !seen.has(num)) {
      seen.add(num)
      result.push(num)
    }
  })
  return result.length ? result : undefined
}

function normalizeRoutineMonthday(metadata: TaskFrontmatterWithLegacy): RoutineMonthday | undefined {
  const raw = (metadata as Record<string, unknown>).routine_monthday
  if (raw === 'last') return 'last'
  const num = Number(raw)
  if (Number.isInteger(num) && num >= 1 && num <= 31) {
    return num as RoutineMonthday
  }
  return undefined
}

function normalizeRoutineMonthdays(metadata: TaskFrontmatterWithLegacy): RoutineMonthday[] | undefined {
  const raw = (metadata as Record<string, unknown>).routine_monthdays
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<string>()
  const result: RoutineMonthday[] = []
  raw.forEach((value) => {
    if (value === 'last') {
      if (!seen.has('last')) {
        seen.add('last')
        result.push('last')
      }
      return
    }
    const num = Number(value)
    if (Number.isInteger(num) && num >= 1 && num <= 31) {
      const key = String(num)
      if (!seen.has(key)) {
        seen.add(key)
        result.push(num as RoutineMonthday)
      }
    }
  })
  return result.length ? result : undefined
}

async function createRoutineTask(
  context: TaskLoaderHost,
  file: TFile,
  metadata: TaskFrontmatterWithLegacy,
  dateKey: string,
  options: { candidateOnly?: boolean; paused?: boolean; note?: TaskFrontmatterWithLegacy } = {},
): Promise<void> {
  const rule = RoutineService.parseFrontmatter(metadata)
  if (!rule || (rule.enabled === false && !options.paused)) return

  const dayState = await ensureDayState(context, dateKey)
  const taskData: TaskData = {
    ...listedTaskData(context, file, metadata, options.note),
    routine_type: rule.type,
    routine_interval: rule.interval,
    routine_enabled: rule.enabled,
    routine_start: metadata.routine_start,
    routine_end: metadata.routine_end,
    routine_week: metadata.routine_week,
    routine_weekday: metadata.routine_weekday,
    routine_monthday: normalizeRoutineMonthday(metadata),
    routine_monthdays: normalizeRoutineMonthdays(metadata),
    weekdays: Array.isArray(metadata.weekdays)
      ? metadata.weekdays.filter((value): value is number => Number.isInteger(value))
      : undefined,
    routine_weeks: normalizeRoutineWeeks(metadata),
    routine_weekdays: normalizeRoutineWeekdays(metadata),
  }
  const { createdMillis, taskId } = taskData

  const slotPath = slotPathForDay(context.app, context.plugin.pathManager, dateKey, file.path)
  const { value: rawStoredSlot } = getSlotOverrideValue(dayState, taskId, slotPath, keepPathSlot(context.app, taskId))
  const storedSlot = rawStoredSlot && context.getSectionConfig().isValidSlotKey(rawStoredSlot) ? rawStoredSlot : undefined
  const slotKey = storedSlot ?? context.getSectionConfig().calculateSlotKeyFromTime(getScheduledTime(metadata) || undefined) ?? DEFAULT_SLOT_KEY
  const instance: TaskInstance = {
    task: taskData,
    instanceId: freeBaseId(context, file.path, dateKey, resolveTaskId(options.note) ?? taskId),
    state: 'idle',
    slotKey,
    date: dateKey,
    createdMillis,
  }

  if (options.candidateOnly) {
    if (isVisibleInstance(context, instance.instanceId, file.path, dateKey, taskData.taskId)) {
      context.linkedAiTaskCandidates?.push(instance)
    }
    return
  }

  context.tasks.push(taskData)

  if (isVisibleInstance(context, instance.instanceId, file.path, dateKey, taskData.taskId)) {
    context.taskInstances.push(instance)
  }
}

function shouldShowRoutineTask(
  metadata: TaskFrontmatterWithLegacy,
  dateKey: string,
): boolean {
  // target_date is deprecated but still used for backwards compatibility with existing data
  // Using record access to read legacy target_date field
  const metaRecord = metadata as Record<string, unknown>
  const targetDateValue = metaRecord['target_date'] as string | undefined
  const movedTargetDate = targetDateValue && targetDateValue !== metadata.routine_start
    ? targetDateValue
    : undefined
  const rule = RoutineService.parseFrontmatter(metadata)
  return RoutineService.isDue(dateKey, rule, movedTargetDate)
}

/**
 * A linked AI routine is an event hook as well as a scheduled task. Keep a
 * non-visible candidate addressable on non-due days so a matching human-task
 * click can materialize it without affecting daily totals or reminders.
 */
function isObsidianLinkedAiRoutine(
  metadata: TaskFrontmatterWithLegacy,
): boolean {
  const record = metadata as Record<string, unknown>
  return readAiTaskConfig(record) !== null && readObsidianTaskLinkConfig(record) !== null
}

async function shouldShowDisabledRoutineTask(
  context: TaskLoaderHost,
  file: TFile,
  metadata: TaskFrontmatterWithLegacy | undefined,
  dateKey: string,
): Promise<boolean> {
  const originalEntries = getDeletedInstancesForDate(context, dateKey)
  const taskId = resolveTaskId(metadata)
  let deletedEntries = originalEntries

  if (taskId) {
    const promoted = promoteDeletedEntriesToTaskId(originalEntries, taskId, file.path)
    if (promoted) {
      deletedEntries = promoted
      context.dayStateManager.setDeleted(promoted, dateKey)
    }
  }

  // 1a. taskId-based permanent deletion check
  if (taskId) {
    const hasTaskIdDeletion = deletedEntries.some(
      (entry) =>
        entry.deletionType === 'permanent' &&
        entry.taskId === taskId &&
        (isDeletedEntry(entry) || isLegacyDeletionEntry(entry)),
    )
    if (hasTaskIdDeletion) return false
  }

  // 1b. legacy path-based permanent deletion check (for old data without taskId)
  const legacyPathDeletions = deletedEntries.filter((entry) => {
    if (entry.deletionType !== 'permanent') return false
    if (entry.taskId) return false
    if (entry.path !== file.path) return false
    return isDeletedEntry(entry) || isLegacyDeletionEntry(entry)
  })

  if (legacyPathDeletions.length > 0) {
    let missingDeletionTimestamp = false
    let latestDeletionTimestamp: number | undefined
    for (const entry of legacyPathDeletions) {
      const ts = getEffectiveDeletedAt(entry)
      if (ts > 0) {
        latestDeletionTimestamp =
          latestDeletionTimestamp === undefined
            ? ts
            : Math.max(latestDeletionTimestamp, ts)
      } else {
        missingDeletionTimestamp = true
      }
    }

    if (missingDeletionTimestamp) return false

    try {
      const stats = await context.app.vault.adapter.stat(file.path)
      if (!stats) return false
      const raw = stats.ctime ?? stats.mtime
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return false
      if (latestDeletionTimestamp === undefined || raw <= latestDeletionTimestamp) return false

      // Clean up stale legacy deletion entries
      const remainingEntries = deletedEntries.filter((entry) => {
        if (entry.deletionType !== 'permanent') return true
        if (entry.taskId) return true
        if (!isDeletedEntry(entry)) return true
        return entry.path !== file.path
      })
      if (remainingEntries.length !== deletedEntries.length) {
        context.dayStateManager.setDeleted(remainingEntries, dateKey)
        deletedEntries = remainingEntries
      }
    } catch {
      return false
    }
  }

  // 2. If target_date exists, show only on that date
  const metaRecord = metadata as Record<string, unknown> | undefined
  const targetDate = metaRecord?.['target_date'] as string | undefined
  if (targetDate) {
    return targetDate === dateKey
  }

  const disabledWithoutTargetDate =
    metaRecord?.['routine_disabled_without_target_date'] === true
  if (disabledWithoutTargetDate) {
    return false
  }

  // 3. Fallback for existing data without target_date: show on today only
  // But respect date bounds - don't show expired or not-yet-started routines
  const routineEnd = metaRecord?.['routine_end'] as string | undefined
  if (routineEnd && routineEnd < dateKey) return false
  const routineStart = metaRecord?.['routine_start'] as string | undefined
  if (routineStart && routineStart > dateKey) return false
  const todayKey = formatDate(new Date())
  if (dateKey !== todayKey) return false

  const dueRule = RoutineService.parseFrontmatter({
    ...(metaRecord ?? {}),
    isRoutine: true,
    routine_enabled: true,
  })
  if (!dueRule) return false
  return RoutineService.isDue(dateKey, dueRule)
}

async function shouldShowNonRoutineTask(
  context: TaskLoaderHost,
  file: TFile,
  metadata: TaskFrontmatterWithLegacy | undefined,
  dateKey: string,
): Promise<boolean> {
  const originalEntries = getDeletedInstancesForDate(context, dateKey)
  const taskId = resolveTaskId(metadata)

  let deletedEntries = originalEntries
  if (taskId) {
    const promoted = promoteDeletedEntriesToTaskId(originalEntries, taskId, file.path)
    if (promoted) {
      deletedEntries = promoted
      context.dayStateManager.setDeleted(promoted, dateKey)
    }

    const hasTaskIdDeletion = deletedEntries.some(
      (entry) =>
        entry.deletionType === 'permanent' &&
        entry.taskId === taskId &&
        (isDeletedEntry(entry) || isLegacyDeletionEntry(entry)),
    )

    if (hasTaskIdDeletion) {
      return false
    }
  }

  const legacyPathDeletions = deletedEntries.filter((entry) => {
    if (entry.deletionType !== 'permanent') return false
    if (entry.taskId) return false
    if (entry.path !== file.path) return false
    return isDeletedEntry(entry) || isLegacyDeletionEntry(entry)
  })

  let missingDeletionTimestamp = false
  let latestDeletionTimestamp: number | undefined
  for (const entry of legacyPathDeletions) {
    const ts = getEffectiveDeletedAt(entry)
    if (ts > 0) {
      latestDeletionTimestamp =
        latestDeletionTimestamp === undefined
          ? ts
          : Math.max(latestDeletionTimestamp, ts)
    } else {
      missingDeletionTimestamp = true
    }
  }

  let cachedCreatedMillis: number | null | undefined
  const resolveFileCreatedMillis = async (): Promise<number | null> => {
    if (cachedCreatedMillis !== undefined) {
      return cachedCreatedMillis
    }
    try {
      const stats = await context.app.vault.adapter.stat(file.path)
      if (!stats) {
        cachedCreatedMillis = null
        return cachedCreatedMillis
      }
      const raw = stats.ctime ?? stats.mtime
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        cachedCreatedMillis = raw
        return cachedCreatedMillis
      }
      cachedCreatedMillis = null
      return cachedCreatedMillis
    } catch (error) {
      console.warn('Failed to determine task visibility', error)
      cachedCreatedMillis = null
      return cachedCreatedMillis
    }
  }

  if (legacyPathDeletions.length > 0) {
    if (missingDeletionTimestamp) {
      return false
    }
    const createdMillis = await resolveFileCreatedMillis()
    if (createdMillis === null) {
      return false
    }
    if (latestDeletionTimestamp === undefined || createdMillis <= latestDeletionTimestamp) {
      return false
    }
    const remainingEntries = deletedEntries.filter((entry) => {
      if (entry.deletionType !== 'permanent') {
        return true
      }
      if (entry.taskId) {
        return true
      }
      if (!isDeletedEntry(entry)) {
        return true
      }
      return entry.path !== file.path
    })
    if (remainingEntries.length !== deletedEntries.length) {
      context.dayStateManager.setDeleted(remainingEntries, dateKey)
      deletedEntries = remainingEntries
    }
  }

  // target_date is deprecated but still used for backwards compatibility with existing data
  // Using record access to read legacy target_date field
  const nonRoutineMetaRecord = metadata as Record<string, unknown> | undefined
  const nonRoutineTargetDate = nonRoutineMetaRecord?.['target_date'] as string | undefined
  if (nonRoutineTargetDate) {
    return nonRoutineTargetDate === dateKey
  }

  const createdMillis = await resolveFileCreatedMillis()
  if (createdMillis === null) {
    return false
  }
  const createdKey = formatDate(new Date(createdMillis))
  return createdKey === dateKey
}

/** Tasks made for a copy, which are no template for another one. */
const copyTasks = new WeakSet<TaskData>()

/** Lists a copy kept in the day state. False when its original could not be read. */
async function addDuplicatedInstance(
  context: TaskLoaderHost,
  dateKey: string,
  record: DuplicatedRecord,
  executions: NormalizedExecution[],
  reading: DayListReading,
  reads: NoteReads,
): Promise<boolean> {
  try {
    const { instanceId, originalPath, slotKey } = record
    if (!instanceId || !originalPath) return true
    const existingInstance = context.taskInstances.find((instance) => instance.instanceId === instanceId)
    if (existingInstance) {
      existingInstance.isDuplicate = true
      const duplicateTaskData = applyDuplicatedRecordOverrides(existingInstance.task, record)
      if (duplicateTaskData !== existingInstance.task) {
        existingInstance.task = duplicateTaskData
        copyTasks.add(duplicateTaskData)
        if (!context.tasks.includes(duplicateTaskData)) {
          context.tasks.push(duplicateTaskData)
        }
      }
      if (!existingInstance.originalSlotKey && record.originalSlotKey) {
        existingInstance.originalSlotKey = record.originalSlotKey
      }
      if (!existingInstance.createdMillis && (record.createdMillis ?? record.timestamp)) {
        existingInstance.createdMillis = record.createdMillis ?? record.timestamp
      }
      if (!existingInstance.task.taskId && record.originalTaskId) {
        existingInstance.task.taskId = record.originalTaskId
      }
      return true
    }

    // Copies saved without a time keep the order of their records, whenever their notes come in.
    const createdMillis = record.createdMillis ?? record.timestamp ?? reading.startedAt

    const linked = await reading.until(settleOwner(context.app, originalPath, record.originalTaskId, true)) !== 'other'
    let taskData = linked
      ? context.tasks.filter((task) => task.path === originalPath && !copyTasks.has(task)).at(-1)
      : undefined
    if (linked && (!taskData || (record.originalTaskId && record.originalTaskId !== taskData.taskId))) {
      const file = context.app.vault.getAbstractFileByPath(originalPath)
      const note = file instanceof TFile ? await fieldsOf(context, file, reading, reads) : undefined
      taskData = file instanceof TFile ? loadRecordedTask(context, file, note, record.originalTaskId) : undefined
      // Not the copy of a lost note: nobody knows yet what it is a copy of.
      if (!taskData && file instanceof TFile && reads.hasFailed(file)) return false
    }

    if (!taskData) {
      const fallbackName = originalPath.split('/').pop()?.replace(/\.md$/u, '') ?? originalPath
      taskData = {
        file: null,
        frontmatter: {},
        path: originalPath,
        name: fallbackName,
        displayTitle: deriveDisplayTitle(null, undefined, fallbackName),
        isRoutine: false,
        taskId: record.originalTaskId,
      }
    }

    const duplicateTaskData = applyDuplicatedRecordOverrides(taskData, record)
    if (duplicateTaskData !== taskData) copyTasks.add(duplicateTaskData)
    context.tasks.push(duplicateTaskData)

    const matchedExecution = executions.find((e) => e.instanceId === instanceId)
    const instance: TaskInstance = {
      task: duplicateTaskData,
      instanceId,
      state: matchedExecution ? 'done' : 'idle',
      slotKey: slotKey
        ?? (matchedExecution?.slotKey)
        ?? context.getSectionConfig().calculateSlotKeyFromTime(duplicateTaskData.scheduledTime)
        ?? DEFAULT_SLOT_KEY,
      date: dateKey,
      createdMillis,
      isDuplicate: true,
      ...(matchedExecution ? {
        startTime: parseDateTime(matchedExecution.startTime, dateKey),
        stopTime: parseDateTime(matchedExecution.stopTime, dateKey),
        executedTitle: matchedExecution.taskTitle,
        ...(matchedExecution.executionComment !== undefined ? { comment: matchedExecution.executionComment } : {}),
        ...(matchedExecution.focusLevel !== undefined ? { focusLevel: matchedExecution.focusLevel } : {}),
        ...(matchedExecution.energyLevel !== undefined ? { energyLevel: matchedExecution.energyLevel } : {}),
        ...(matchedExecution.estimatedMinutes !== undefined ? { estimatedMinutes: matchedExecution.estimatedMinutes } : {}),
      } : {}),
    }

    if (
      isVisibleInstance(
        context,
        instance.instanceId,
        duplicateTaskData.path,
        dateKey,
        duplicateTaskData.taskId,
        { ignorePathHidden: true },
      )
    ) {
      context.taskInstances.push(instance)
    }
  } catch (error) {
    if (error instanceof LoadAbandonedError) throw error
    reading.fail()
    console.error('Failed to restore duplicated instances', error)
  }
  return true
}

/** The rows a note most likely has once it is read: nothing is written or settled by them. */
function unreadRows(
  context: TaskLoaderHost,
  file: TFile,
  dateKey: string,
  known: { runs: NormalizedExecution[]; isListed: boolean; copies: DuplicatedRecord[]; since: number },
): TaskInstance[] {
  const metadata = getFrontmatter(context, file)
  const task = taskDataFromNote(context, file, metadata)
  const { taskId, createdMillis } = task
  const rows: TaskInstance[] = known.runs.map((run) => ({
    task: { ...task, displayTitle: run.taskTitle || task.displayTitle },
    instanceId: run.instanceId ?? '',
    state: 'done',
    slotKey: run.slotKey,
    date: dateKey,
    startTime: parseDateTime(run.startTime, dateKey),
    stopTime: parseDateTime(run.stopTime, dateKey),
    createdMillis,
  }))
  const sections = context.getSectionConfig()
  const scheduled = sections.calculateSlotKeyFromTime(getScheduledTime(metadata) || undefined) ?? DEFAULT_SLOT_KEY
  if (known.isListed) {
    const overrides = context.dayStateManager?.getStateFor?.(dateKey)?.slotOverrides ?? {}
    const slotPath = slotPathForDay(context.app, context.plugin.pathManager, dateKey, file.path)
    const stored = (taskId && overrides[taskId]) ||
      overrides[slotPath] || context.plugin.settings.slotKeys?.[taskId ?? slotPath]
    rows.push({
      task,
      instanceId: freeBaseId(context, file.path, dateKey, taskId),
      state: 'idle',
      slotKey: stored && sections.isValidSlotKey(stored) ? stored : scheduled,
      date: dateKey,
      createdMillis,
    })
  }
  const shown = new Set(rows.map(({ instanceId }) => instanceId))
  const copies = known.copies.flatMap((record): TaskInstance[] => shown.has(record.instanceId ?? '') ? [] : [{
    task,
    instanceId: record.instanceId ?? '',
    state: 'idle',
    slotKey: record.slotKey ?? scheduled,
    date: dateKey,
    createdMillis: record.createdMillis ?? record.timestamp ?? known.since,
    isDuplicate: true,
  }])
  return [
    ...rows.filter(({ instanceId }) => isVisibleInstance(context, instanceId, file.path, dateKey, taskId)),
    ...copies.filter(({ instanceId }) =>
      isVisibleInstance(context, instanceId, file.path, dateKey, taskId, { ignorePathHidden: true })),
  ]
}

export function applyDuplicatedRecordOverrides(
  taskData: TaskData,
  record: Pick<DuplicatedRecord, 'scheduledTime' | 'reminderTime'>,
): TaskData {
  const hasScheduleOverride =
    record.scheduledTime !== undefined || record.reminderTime !== undefined
  if (!hasScheduleOverride) {
    return taskData
  }

  const frontmatter = {
    ...(taskData.frontmatter ?? {}),
  }
  const cloned: TaskData = {
    ...taskData,
    frontmatter,
  }

  if (record.scheduledTime !== undefined) {
    if (record.scheduledTime === null) {
      delete cloned.scheduledTime
      delete frontmatter.scheduled_time
    } else {
      cloned.scheduledTime = record.scheduledTime
      frontmatter.scheduled_time = record.scheduledTime
    }
    delete frontmatter['開始時刻']
  }

  if (record.reminderTime !== undefined) {
    if (record.reminderTime === null) {
      delete cloned.reminder_time
      delete frontmatter.reminder_time
    } else {
      const normalized = normalizeReminderTime(record.reminderTime)
      if (normalized) {
        cloned.reminder_time = normalized
        frontmatter.reminder_time = normalized
      } else {
        delete cloned.reminder_time
        delete frontmatter.reminder_time
      }
    }
  }

  return cloned
}

async function ensureDayState(context: TaskLoaderHost, dateKey: string): Promise<DayState> {
  const manager = context.dayStateManager
  if (manager) {
    const state = await manager.ensure(dateKey)
    if (migrateDayStateSlotKeys(context, state)) {
      await manager.persist(dateKey)
    }
    return state
  }
  return createEmptyDayState()
}

function migrateDayStateSlotKeys(context: TaskLoaderHost, state: DayState): boolean {
  const config = context.getSectionConfig()
  let mutated = false

  // Migrate slotOverrides – keep manual assignments by mapping old keys to new boundaries
  if (state.slotOverrides) {
    for (const [key, val] of Object.entries(state.slotOverrides)) {
      if (val && val !== 'none' && !config.isValidSlotKey(val)) {
        const migratedSlotKey = config.migrateSlotKey(val)
        state.slotOverrides[key] = migratedSlotKey

        // Update metadata so migrated value is persisted across syncs
        if (!state.slotOverridesMeta) state.slotOverridesMeta = {}
        state.slotOverridesMeta[key] = {
          ...(state.slotOverridesMeta[key] ?? {}),
          slotKey: migratedSlotKey,
          updatedAt: Date.now()
        }
        mutated = true
      }
    }
  }

  // Migrate slotOverridesMeta – map invalid slot keys to current boundaries
  if (state.slotOverridesMeta) {
    for (const [key, entry] of Object.entries(state.slotOverridesMeta)) {
      if (entry?.slotKey && !config.isValidSlotKey(entry.slotKey)) {
        state.slotOverridesMeta[key] = {
          ...entry,
          slotKey: config.migrateSlotKey(entry.slotKey),
          updatedAt: Date.now()
        }
        mutated = true
      }
    }
  }

  // Migrate duplicatedInstances – clear invalid slotKey/originalSlotKey for downstream re-calculation
  if (Array.isArray(state.duplicatedInstances)) {
    for (const dup of state.duplicatedInstances) {
      const dupRecord = dup
      if (dupRecord.slotKey && !config.isValidSlotKey(dupRecord.slotKey)) {
        dupRecord.slotKey = undefined
        mutated = true
      }
      if (dupRecord.originalSlotKey && !config.isValidSlotKey(dupRecord.originalSlotKey)) {
        dupRecord.originalSlotKey = undefined
        mutated = true
      }
    }
  }

  // Migrate orders and ordersMeta – discard entries with invalid slot keys
  if (state.orders && Object.keys(state.orders).length > 0) {
    const newOrders = new Map<string, number>()
    const newOrdersMeta = new Map<string, { order: number; updatedAt: number }>()

    for (const [oldKey, oldOrder] of Object.entries(state.orders)) {
      const sepIdx = oldKey.indexOf('::')
      if (sepIdx >= 0) {
        const slotPart = oldKey.slice(sepIdx + 2)
        if (slotPart && slotPart !== 'none' && !config.isValidSlotKey(slotPart)) {
          mutated = true
          continue // Discard orders with invalid slot keys
        }
      }
      newOrders.set(oldKey, oldOrder)
      const incomingMeta = state.ordersMeta?.[oldKey]
      if (incomingMeta) {
        newOrdersMeta.set(oldKey, { ...incomingMeta })
      }
    }

    if (mutated) {
      state.orders = Object.fromEntries(newOrders)
      if (state.ordersMeta) {
        state.ordersMeta = Object.fromEntries(newOrdersMeta)
      }
    }
  }

  return mutated
}

function getDeletedInstancesForDate(context: TaskLoaderHost, dateKey: string): DeletedInstance[] {
  const manager = context.dayStateManager
  if (manager) {
    return manager.getDeleted(dateKey) ?? []
  }
  return []
}

function isVisibleInstance(
  context: TaskLoaderHost,
  instanceId: string,
  path: string,
  dateKey: string,
  taskId?: string,
  options: { ignorePathHidden?: boolean } = {},
): boolean {
  const manager = context.dayStateManager
  const hasManager = Boolean(manager)
  if (manager?.isDeleted({ instanceId, path, dateKey, taskId })) {
    return false
  }

  if (manager) {
    const hiddenEntries = typeof manager.getHidden === 'function' ? manager.getHidden(dateKey) : null
    if (Array.isArray(hiddenEntries)) {
      const hasInstanceHidden = hiddenEntries.some((entry) => {
        if (!entry || typeof entry === 'string') {
          return false
        }
        if (!isHiddenEntry(entry)) {
          return false
        }
        return entry.instanceId === instanceId
      })
      if (hasInstanceHidden) {
        return false
      }
      const hasPathHidden = hiddenEntries.some((entry) => {
        if (!entry) return false
        if (typeof entry === 'string') {
          return entry === path
        }
        if (!isHiddenEntry(entry)) {
          return false
        }
        return entry.instanceId === null && entry.path === path
      })
      if (hasPathHidden && !options.ignorePathHidden) {
        return false
      }
    } else if (manager.isHidden({ instanceId, path, dateKey })) {
      return false
    }
  }

  if (context.isInstanceDeleted?.(instanceId, path, dateKey, taskId)) {
    return false
  }
  if (!hasManager && !options.ignorePathHidden && context.isInstanceHidden?.(instanceId, path, dateKey)) {
    return false
  }
  return true
}

function getFrontmatter(context: TaskLoaderHost, file: TFile): TaskFrontmatterWithLegacy | undefined {
  const cache = context.app.metadataCache.getFileCache(file)
  return cache?.frontmatter as TaskFrontmatterWithLegacy | undefined
}

export function isTaskFile(
  content: string,
  frontmatter: Pick<TaskFrontmatterWithLegacy, 'tags' | 'estimatedMinutes'> | undefined,
): boolean {
  // Check for #task tag in content (legacy support)
  if (content.includes('#task')) return true
  // Check for 'task' in frontmatter tags (new format)
  if (frontmatter?.tags) {
    const tags = frontmatter.tags
    if (Array.isArray(tags) && tags.includes('task')) return true
    if (typeof tags === 'string' && tags === 'task') return true
  }
  // Legacy: check for estimatedMinutes
  if (frontmatter?.estimatedMinutes) return true
  return false
}

function deriveDisplayTitle(
  file: TFile | null,
  metadata: TaskFrontmatterWithLegacy | undefined,
  fallbackTitle: string | undefined,
): string {
  return resolveTaskDisplayTitle(metadata, file?.basename, fallbackTitle)
    ?? 'Untitled task'
}

const TASK_FILES = { markdownOnly: true }

function getTaskFiles(context: TaskLoaderHost): TFile[] {
  const folder = context.plugin.pathManager.peekGroupFolderPath
    ? context.plugin.pathManager.peekGroupFolderPath('task')
    : context.plugin.pathManager.getTaskFolderPath()
  if (!folder) return []
  return listTaskFolderNotes(context.app, folder)
}

/** The notes the list reads its tasks from. */
export function listTaskFolderNotes(app: Pick<App, 'vault'>, taskFolderPath: string): TFile[] {
  return listFilesInFolder(app, taskFolderPath, TASK_FILES)
}

/** Whether `file` is one of the notes the list reads its tasks from. */
export function isTaskFolderNote(file: TFile, taskFolderPath: string): boolean {
  return isFileInFolder(file, taskFolderPath, TASK_FILES)
}

function toStringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined
}

/**
 * The id of a task's own instance for a day: the one the loader makes for a
 * task that has not run that day. It is the same on every load, so anything
 * keyed by it — comments, a temporary deletion, a hidden instance — still
 * finds it after the view reloads (a random id here lost them on reload).
 * Duplicates, moves and runs keep their own stored ids. The `path_date_` shape
 * matches the ids generated elsewhere, which some readers parse.
 */
export function baseInstanceId(path: string, dateKey: string): string {
  return `${path}_${dateKey}_base`
}

// The deleted run of another note keeps its id out of the list. The note that has the
// name now needs an id of its own, the same on every load.
function freeBaseId(context: TaskLoaderHost, path: string, dateKey: string, taskId?: string): string {
  const deleted = context.dayStateManager?.getDeleted?.(dateKey) ?? []
  let id = baseInstanceId(path, dateKey)
  while (deleted.some(entry => entry.instanceId === id && entry.taskId && entry.taskId !== taskId &&
    (isDeletedEntry(entry) || isLegacyDeletionEntry(entry)))) id += '2'
  return id
}

// Rename keeps the original ID. A timestamp ID can also be a copy, so
// check the day's registrations. This reserves a row, never its ownership.
export function occupiesPastBase(id: string, date: string, registered: boolean): boolean {
  if (id.endsWith(baseInstanceId('', date))) return true
  const legacy = /_(\d{4}-\d{2}-\d{2})_\d{13}_[a-z0-9]{1,9}$/.exec(id)
  return !registered && legacy?.[1] === date
}

function derivePathFromInstanceId(instanceId: string | undefined): string | undefined {
  if (!instanceId) {
    return undefined
  }
  const match = instanceId.match(/^(.*)_\d{4}-\d{2}-\d{2}_/)
  const candidate = match?.[1]
  return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate : undefined
}

function deriveTitleFromPath(path: string | undefined): string | undefined {
  if (!path) {
    return undefined
  }
  const parts = path.split('/')
  const filename = parts[parts.length - 1]
  if (!filename) {
    return undefined
  }
  return filename.endsWith('.md') ? filename.slice(0, -3) : filename
}

function parseDateTime(time: string | undefined, dateKey: string): Date | undefined {
  if (!time) return undefined
  const [year, month, day] = dateKey.split('-').map((value) => Number.parseInt(value, 10))
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return undefined
  }
  const [hours, minutes, seconds] = time.split(':').map((value) => Number.parseInt(value, 10))
  return new Date(
    year,
    month - 1,
    day,
    Number.isFinite(hours) ? hours : 0,
    Number.isFinite(minutes) ? minutes : 0,
    Number.isFinite(seconds) ? seconds : 0,
  )
}

function formatDate(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function createEmptyDayState(): DayState {
  return {
    hiddenRoutines: [],
    deletedInstances: [],
    duplicatedInstances: [],
    slotOverrides: {},
    orders: {},
  }
}
