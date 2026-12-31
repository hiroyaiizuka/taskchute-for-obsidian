import { belongs, lateIds, protectedPath, settleOwner, type Owner, type RenameMatch } from '@/services/observedRename'
import { registerCompletedNoteCheck } from '@/services/taskNoteIdentity'
import type { PathService } from '@/services/PathService'
import { TFile } from 'obsidian'
import type {
  DeletedInstance,
  HiddenRoutine,
  TaskChutePluginLike,
  TaskData,
  TaskInstance,
} from '@/types'
import { applyDuplicatedRecordOverrides, taskDataFromNote } from './TaskLoaderService'
import { extractTaskIdFromFrontmatter, TaskIdManager } from '@/services/TaskIdManager'
import { readTaskFrontmatter } from '@/utils/taskFrontmatter'
import { refreshTaskProject } from '@/features/project/taskProject'
import { isDeleted as isDeletedEntry, isHidden as isHiddenEntry, isLegacyDeletionEntry } from '@/services/dayState/conflictResolver'
import { getCurrentTimeSlot } from '@/utils/time'
import { formatDate } from '@/utils/date'
import type { SectionConfigService } from '@/services/SectionConfigService'
import type { ScopedTranslator } from '@/i18n'
import { sleepWithStableTimer } from '@/utils/stableTimer'

export class InvalidRunningTasksDataError extends Error {}

export interface RunningTaskRecord {
  date: string;
  taskTitle: string;
  taskPath: string;
  startTime: string; // ISO
  slotKey?: string;
  originalSlotKey?: string;
  instanceId?: string;
  taskDescription?: string;
  isRoutine?: boolean;
  taskId?: string;
  /** The ID its note got after the start. It counts once the file it was started on is not known. */
  noteId?: string;
}

export interface RunningTaskDeletion {
  instanceId?: string
  taskPath?: string
  taskId?: string
  stoppedTimer?: { date: string; startMs: number }
  resetRow?: TaskInstance
  /** Refuse to hide a row that still owns a different live timer. */
  rejectChanged?: boolean
  deleteNote?: () => Promise<void>
  stop?: {
    prepare: (base: string, row: RunningTaskRecord) => Promise<boolean>
    current: () => boolean
    instance: TaskInstance
    finish: (startedFile?: TFile) => Promise<void>
  }
}

/** The timer may be on disk after all: the file could not be read back. */
export class TimerWriteUnconfirmedError extends Error {}

/** The saved timers no longer match the row, which is not a storage failure. */
class TimerChangedError extends Error {}

/** How long to leave an unreadable timer file before the last look at it. */
const CONFIRM_DELAY_MS = 500

export class TimerSaveFailedError extends Error {
  constructor(
    error: unknown,
    /** The save before this one failed too. */
    readonly repeated: boolean,
  ) {
    super(error instanceof Error ? error.message : String(error))
  }
}

/** What to tell the user, or undefined when the error is not about saving. */
export function timerSaveErrorMessage(tv: ScopedTranslator<'taskChuteView'>, error: unknown): string | undefined {
  if (error instanceof TimerWriteUnconfirmedError) {
    return tv('notices.timerWriteUnconfirmed', 'Could not confirm the timer change. Reload before retrying.')
  }
  if (!(error instanceof TimerSaveFailedError)) return undefined
  return error.repeated
    ? tv('notices.timerSaveFailedAgain', 'Failed to save. Restart Obsidian.')
    : tv('notices.timerSaveFailed', 'Failed to save.')
}

function parseTimers(raw: string): unknown[] {
  let parsed: unknown
  try {
    parsed = raw ? JSON.parse(raw) : [] // an empty file holds no timers
  } catch {
    throw new InvalidRunningTasksDataError('Invalid JSON in running-task.json')
  }
  if (!Array.isArray(parsed)) throw new InvalidRunningTasksDataError('running-task.json must contain an array')
  return parsed
}

function selectTimer(records: RunningTaskRecord[], options: RunningTaskDeletion): RunningTaskRecord | undefined {
  const { instanceId, stoppedTimer, taskId, taskPath } = options
  if (!instanceId || !stoppedTimer) return undefined
  const day = records.filter(record => record.date === stoppedTimer.date)
  const exact = day.filter(record => record.instanceId === instanceId)
  const candidates = exact.length ? exact : day.filter(record => !record.instanceId)
  const matches = candidates.filter(record =>
    Date.parse(record.startTime) === stoppedTimer.startMs &&
    (record.taskId ? record.taskId === taskId : record.taskPath === taskPath),
  )
  return matches.length === 1 ? matches[0] : undefined
}

// Two views may see the same timer. A new start can reuse even its exact time.
// Keep an identity only for detached rows, until their timer is removed.
const restoredTimers = new WeakMap<object, Map<string, object>>()
const timerKey = (base: string, row: RunningTaskRecord) =>
  JSON.stringify([base, row.date, row.instanceId ?? [row.taskPath, row.startTime]])

// Only a confirmed start can link a timer to a particular file.
// Reopening the vault or replacing the note cannot recreate this evidence.
type LiveTimer = { file: TFile; record: RunningTaskRecord; current: () => boolean }
const liveTimers = new WeakMap<object, Map<string, LiveTimer>>()
// Deletion follows confirmed edits even after replacement. Keep that history
// separate from the evidence used to adopt a timer without an ID.
const deletionOrigins = new WeakMap<object, Map<string, LiveTimer>>()

function followSavedEdit(plugin: TaskChutePluginLike, base: string, before: RunningTaskRecord, after: RunningTaskRecord) {
  const paths = plugin.pathManager
  const origins = deletionOrigins.get(paths)
  const id = before.taskId ?? before.noteId
  if (!origins || paths.peekGroupFolderPath?.('log') !== base) return
  // The note can already have an ID while its timer still awaits the write.
  // A time edit changes only the timer. Its note may move during the write.
  // A rename still needs proof that the same file arrived at the new path.
  const pending = !id && before.date === after.date
    ? before.taskPath === after.taskPath ? startedHere(plugin, before) : liveTimer(plugin, before, after.taskPath)
    : undefined
  const match = (row: RunningTaskRecord) => {
    const origin = origins.get(timerKey(base, row))
    if (!origin?.current() || origin.record.startTime !== row.startTime || origin.record.taskPath !== row.taskPath) return
    if (id) return (origin.record.taskId ?? lateIds.get(origin.file)) === id ? origin : undefined
    if (row === before && !origin.record.taskId && !origin.record.noteId && pending?.file === origin.file) return origin
  }
  const origin = match(before)
  if (origin) {
    origins.delete(timerKey(base, before))
    origins.set(timerKey(base, after), { ...origin, record: { ...after } })
  } else if (match(after)) {
    // The edit made a different timer look like an old start.
    origins.delete(timerKey(base, after))
  }
}

function startedHere(plugin: TaskChutePluginLike, row: RunningTaskRecord) {
  if (row.taskId || !row.instanceId) return
  const paths = plugin.pathManager
  const base = paths?.peekGroupFolderPath?.('log')
  if (!base) return
  const live = liveTimers.get(paths)?.get(timerKey(base, row))
  if (live?.current() && live.record.taskPath === row.taskPath && live.record.startTime === row.startTime) return live
}

/** The timer, while its note is the same file it was started on here. */
export function liveTimer(plugin: TaskChutePluginLike, row: RunningTaskRecord, destination = row.taskPath) {
  const live = startedHere(plugin, row)
  if (live?.file.path === destination && plugin.app.vault.getAbstractFileByPath(destination) === live.file) return live
}

export async function timerOwner(plugin: TaskChutePluginLike, row: RunningTaskRecord, metadataOnly = false): Promise<Owner> {
  if (liveTimer(plugin, row)) return 'own'
  const replaced = startedHere(plugin, row) && plugin.app.vault.getAbstractFileByPath(row.taskPath) instanceof TFile
  // Also of a replaced note: its finished run stays apart from the new one by this.
  const owner = await settleOwner(plugin.app, row.taskPath, row.taskId, metadataOnly)
  return replaced ? 'other' : owner
}

/** The timers that are certainly of the note at their path now. */
export async function timersOfNotes(plugin: TaskChutePluginLike, rows: RunningTaskRecord[]): Promise<RunningTaskRecord[]> {
  const owners = await Promise.all(rows.map((row) => timerOwner(plugin, row)))
  return rows.filter((_, i) => owners[i] === 'own')
}

export function rowBelongs(plugin: TaskChutePluginLike, inst: TaskInstance) {
  const { path, taskId, file } = inst.task
  if (!path || belongs(plugin.app, path, taskId)) return true
  if (!file || !inst.date || !inst.startTime || inst.state !== 'running') return false
  return liveTimer(plugin, { date: inst.date, instanceId: inst.instanceId, taskId, taskPath: path,
    taskTitle: inst.task.name, startTime: inst.startTime.toISOString() })?.file === file
}

// A restored timer may predate task IDs. Its source identifies the timer only,
// never a note to edit or delete.
const timerSources = new WeakMap<TaskInstance, {
  detached: boolean
  replacedNote?: () => boolean
  newCopy?: boolean
  savedStart: (row: RunningTaskRecord) => void
  sameLocation: (path: string) => boolean
  matches: (base: string, row: RunningTaskRecord) => boolean
}>()

export function isDetachedTimer(inst: TaskInstance): boolean {
  return timerSources.get(inst)?.detached === true
}

// A note ID write can succeed without returning. Keep the ID read from the
// original file for this stop only, without adopting it for other timers.
const stopNoteIds = new WeakMap<RunningTaskRecord, string>()

export async function readStopNoteId(plugin: TaskChutePluginLike, row: RunningTaskRecord) {
  const live = liveTimer(plugin, row)
  const fields = live && await readTaskFrontmatter(plugin.app, live.file)
  if (!fields) return row.noteId
  const id = extractTaskIdFromFrontmatter(fields)
  if (id && !row.noteId && liveTimer(plugin, row) === live) stopNoteIds.set(row, id)
  return id
}

// A completed row can be selected again after the original file is replaced.
const stoppedOrigins = new WeakMap<object, Map<string, {
  file: WeakRef<TFile>; current: () => boolean; protectedTimes: Set<string>; taskId?: string; replacedAtStop: boolean
  rowBeforeReload?: WeakRef<TaskInstance>
}>>()
// A moved timer is still logged on the day it started.
const completionKey = (base: string, inst: TaskInstance) =>
  JSON.stringify([base, inst.startTime && formatDate(inst.startTime), inst.instanceId])
const pendingReplacements = new WeakMap<TaskInstance, () => boolean>()
// The log stores local time to the second, including for runs that cross midnight.
const completionTimes = (inst: TaskInstance) =>
  JSON.stringify([inst.startTime?.toTimeString().slice(0, 8), inst.stopTime?.toTimeString().slice(0, 8)])

function matchingCompletion(paths: object, base: string, inst: TaskInstance, editing?: TaskInstance) {
  const origin = stoppedOrigins.get(paths)?.get(completionKey(base, inst))
  if (!origin?.current() || !origin.protectedTimes.has(completionTimes(inst))) return
  const { taskId, file } = inst.task
  if (origin.taskId === taskId) return origin
  if (origin.replacedAtStop || taskId || !file || origin.file.deref() !== file) return
  const assigned = lateIds.get(file)
  // A lost ID write response leaves only the exact row stopped on this file as evidence.
  if (assigned === origin.taskId || (!assigned && editing && origin.rowBeforeReload?.deref() === editing)) return origin
}

export function timerNoteReplaced(
  inst: TaskInstance, paths: { peekGroupFolderPath?: (kind: 'log') => string | null }, operation: 'delete' | 'settings' = 'delete',
): boolean {
  if (inst.state === 'running') return operation === 'delete' && timerSources.get(inst)?.replacedNote?.() === true
  if (inst.state !== 'done') return false
  if (pendingReplacements.get(inst)?.()) return true
  const base = paths.peekGroupFolderPath?.('log')
  const origin = base && matchingCompletion(paths, base, inst)
  return !!origin && origin.file.deref() !== inst.task.file
}

/** Capture the saved times before the popup changes the row in place. */
export function trackCompletionEdit(inst: TaskInstance) {
  const before = { ...inst }
  let pending: (() => boolean) | undefined
  return {
    prepare: (paths: TaskChutePluginLike['pathManager']) => {
      const base = paths.peekGroupFolderPath?.('log')
      if (!base) return
      const origin = matchingCompletion(paths, base, before, inst)
      if (!origin || (origin.replacedAtStop && origin.file.deref() === before.task.file)) return
      const times = completionTimes(inst)
      // A rejected append can still reach another view later. Settings follow
      // the edit even if the note is replaced only after the edit.
      origin.protectedTimes.add(times)
      if (!origin.replacedAtStop) return
      const key = completionKey(base, before)
      pending = () => paths.peekGroupFolderPath?.('log') === base && origin.current() &&
        stoppedOrigins.get(paths)?.get(key) === origin && completionKey(base, inst) === key &&
        inst.task.taskId === origin.taskId && completionTimes(inst) === times
      pendingReplacements.set(inst, pending)
      return () => {
        if (!pending?.() || pendingReplacements.get(inst) !== pending) return
        pendingReplacements.delete(inst)
        pending = undefined
      }
    },
    finish() {
      if (!pending) return true
      if (pendingReplacements.get(inst) !== pending) return false
      if (pending()) Object.assign(inst, { startTime: before.startTime, stopTime: before.stopTime, slotKey: before.slotKey })
      pendingReplacements.delete(inst)
      return false
    },
  }
}

export function isNewDetachedCopy(inst: TaskInstance): boolean {
  return timerSources.get(inst)?.newCopy === true
}

// A copy of a restored row can start its own timer at the same location.
// It never inherits permission to edit or stop the original timer.
export function detachCopy(original: TaskInstance, copy: TaskInstance) {
  const source = timerSources.get(original)
  if (!source?.detached) return
  const { path, taskId } = original.task
  timerSources.set(copy, {
    detached: true,
    newCopy: true,
    sameLocation: base => source.sameLocation(base) && !copy.task.file &&
      copy.task.path === path && copy.task.taskId === taskId,
    savedStart: () => {},
    matches: () => false,
  })
}

export function timerSelector(inst: TaskInstance, board: string): RunningTaskDeletion {
  return {
    instanceId: inst.instanceId,
    taskPath: inst.task.path,
    taskId: inst.task.taskId,
    stoppedTimer: { date: inst.date ?? board, startMs: inst.startTime?.getTime() ?? NaN },
  }
}

/** Keep the timer usable without granting access to an unverified note. */
export function taskFromRunningRecord(record: RunningTaskRecord): TaskData {
  return {
    file: null,
    frontmatter: {},
    path: record.taskPath,
    name: record.taskTitle,
    displayTitle: record.taskTitle,
    isRoutine: record.isRoutine === true,
    taskId: record.taskId,
    description: record.taskDescription,
  }
}

/**
 * Every mounted TaskChute view owns a RunningTasksService instance, but they
 * share one vault file. Serialize read-modify-write mutations by adapter/path
 * so recovery in two leaves cannot overwrite each other's result.
 */
const runningTaskMutationTails = new WeakMap<
  object,
  Map<string, Promise<void>>
>()

async function serializeRunningTaskMutation<T>(
  adapter: object,
  dataPath: string,
  operation: () => Promise<T>,
): Promise<T> {
  let byPath = runningTaskMutationTails.get(adapter)
  if (!byPath) {
    byPath = new Map()
    runningTaskMutationTails.set(adapter, byPath)
  }
  const previous = byPath.get(dataPath) ?? Promise.resolve()
  const run = previous.then(operation, operation)
  const tail = run.then(
    () => undefined,
    () => undefined,
  )
  byPath.set(dataPath, tail)
  try {
    return await run
  } finally {
    if (byPath.get(dataPath) === tail) byPath.delete(dataPath)
  }
}

export class RunningTasksService {
  private sectionConfig: SectionConfigService | null = null
  private readonly memoryOnlyTimers = new Set<string>()
  private lastSaveFailed = false

  rememberUnsavedStart(inst: TaskInstance, board: string): void {
    this.memoryOnlyTimers.add(JSON.stringify([inst.date ?? board, inst.instanceId, inst.startTime?.getTime()]))
  }

  constructor(private plugin: TaskChutePluginLike) {}

  /** Tells a failure to save apart from other refusals, and one that keeps happening. */
  private async trackSave(save: () => Promise<void>): Promise<void> {
    try {
      await save()
      this.lastSaveFailed = false
    } catch (error) {
      if (error instanceof InvalidRunningTasksDataError || error instanceof TimerChangedError ||
        error instanceof TimerWriteUnconfirmedError) throw error
      const repeated = this.lastSaveFailed
      this.lastSaveFailed = true
      throw new TimerSaveFailedError(error, repeated)
    }
  }

  setSectionConfig(config: SectionConfigService): void {
    this.sectionConfig = config
  }

  getSectionConfig(): SectionConfigService | null {
    return this.sectionConfig
  }

  private isRunningTaskRecord(value: unknown): value is RunningTaskRecord {
    if (!value || typeof value !== 'object') {
      return false;
    }
    const record = value as Record<string, unknown>;
    return (
      typeof record.date === 'string' &&
      typeof record.taskTitle === 'string' &&
      typeof record.taskPath === 'string' &&
      typeof record.startTime === 'string'
    );
  }

  private captureTimerSource(base?: string | null) {
    // Not a default parameter: esbuild 0.25 breaks this `?.` chain there for ES2018.
    if (base === undefined) base = this.plugin.pathManager?.peekGroupFolderPath?.('log')
    const paths = this.plugin.pathManager
    const vault = this.plugin.app?.vault
    const folder = base && vault?.getAbstractFileByPath?.(base)
    if (!base || !folder) return
    const adapter = vault.adapter
    return (inst: TaskInstance, record: RunningTaskRecord, restored?: Owner) => {
      const previous = restored ? undefined : timerSources.get(inst)
      const fileAtStart = inst.task.file
      if (!restored && !previous?.detached && record.instanceId &&
          fileAtStart instanceof TFile && vault.getAbstractFileByPath(record.taskPath) === fileAtStart) {
        const origin = {
          record, file: fileAtStart,
          current: () => vault === this.plugin.app.vault && adapter === vault.adapter && vault.getAbstractFileByPath(base) === folder,
        }
        if (!record.taskId) {
          if (!liveTimers.has(paths)) liveTimers.set(paths, new Map())
          liveTimers.get(paths)?.set(timerKey(base, record), origin)
        }
        if (!deletionOrigins.has(paths)) deletionOrigins.set(paths, new Map())
        deletionOrigins.get(paths)?.set(timerKey(base, record), { ...origin, record: { ...record } })
      }
      const live = liveTimer(this.plugin, record)
      // An identified new start on a disputed legacy path owns only its timer.
      const ownStart = !live && !restored && !record.taskId && !!record.instanceId && protectedPath(this.plugin.app, record.taskPath)
      const occupant = (restored || ownStart) && vault.getAbstractFileByPath(record.taskPath)
      // Show the saved timer itself when its path now leads to an unverified note.
      const detached = previous?.detached || ownStart || (!!restored && restored !== 'own') ||
        (!live && occupant instanceof TFile && (record.taskId !== inst.task.taskId || (!!record.taskId && !inst.task.file)))
      if (detached && restored) inst.task = taskFromRunningRecord(record)
      const file = inst.task.file
      let key = timerKey(base, record)
      const token = restoredTimers.get(adapter)?.get(key) ?? {}
      if (detached) {
        if (!restoredTimers.has(adapter)) restoredTimers.set(adapter, new Map())
        restoredTimers.get(adapter)?.set(key, token)
      }
      let start = record.startTime
      const sameLocation = previous?.detached ? previous.sameLocation : (path: string) =>
        path === base && paths === this.plugin.pathManager &&
        vault === this.plugin.app.vault && vault.adapter === adapter && vault.getAbstractFileByPath(base) === folder &&
        file === inst.task.file && (!detached || (vault.getAbstractFileByPath(record.taskPath) === occupant &&
          inst.task.path === record.taskPath && inst.task.taskId === record.taskId))
      timerSources.set(inst, {
        detached, sameLocation,
        replacedNote: () => {
          const original = deletionOrigins.get(paths)?.get(key)
          return !!original?.current() && !!file && original.file !== file && !!record.taskId &&
            (original.record.taskPath === file.path || original.file.path === file.path) &&
            (original.record.taskId ?? lateIds.get(original.file)) === record.taskId &&
            original.record.startTime === start && inst.startTime?.getTime() === Date.parse(start) &&
            paths.peekGroupFolderPath?.('log') === base && sameLocation(base)
        },
        savedStart: row => {
          if (live) live.record.startTime = row.startTime
          start = row.startTime
          if (!detached) return
          // Legacy rows without an instance ID can share a path at different times.
          restoredTimers.get(adapter)?.delete(key)
          key = timerKey(base, row)
          restoredTimers.get(adapter)?.set(key, token)
        },
        matches: (path, row) => sameLocation(path) && row.instanceId === record.instanceId && row.taskId === record.taskId &&
          (live ? liveTimer(this.plugin, row) === live : row.taskId !== undefined || row.taskPath === record.taskPath) &&
          (!detached || (restoredTimers.get(adapter)?.get(key) === token &&
            row.taskPath === record.taskPath && row.taskTitle === record.taskTitle &&
            row.date === record.date && row.startTime === start)),
      })
    }
  }

  async save(
    runningInstances: TaskInstance[],
    viewDateString?: string,
    mode: 'replace-day' | 'upsert' | 'start' = 'replace-day',
    resumedRow?: TaskInstance,
  ): Promise<void> {
    const records: RunningTaskRecord[] = runningInstances.map((inst) => {
      const base = inst.startTime ? new Date(inst.startTime) : new Date();
      const y = base.getFullYear();
      const m = String(base.getMonth() + 1).padStart(2, '0');
      const d = String(base.getDate()).padStart(2, '0');
      // A task can keep yesterday's startTime after it is explicitly moved to
      // today's board. The board date is authoritative when the caller
      // supplies it; otherwise a later save would silently move the persisted
      // record back to the start date.
      const dateString = viewDateString ?? `${y}-${m}-${d}`;
      const descriptionField = inst.task?.description;
      const taskDescription =
        typeof descriptionField === 'string' ? descriptionField : undefined;
      return {
        date: dateString,
        taskTitle: inst.task.name,
        taskPath: inst.task.path,
        startTime: (inst.startTime ? inst.startTime : new Date()).toISOString(),
        slotKey: inst.slotKey,
        originalSlotKey: inst.originalSlotKey,
        instanceId: inst.instanceId,
        taskDescription,
        isRoutine: inst.task.isRoutine === true,
        taskId: inst.task.taskId,
      };
    });

    const datesToReplace = new Set(records.map((r) => r.date));
    if (viewDateString) datesToReplace.add(viewDateString);

    const logDataPath = this.plugin.pathManager.requireGroupFolderPath
      ? await this.plugin.pathManager.requireGroupFolderPath('log')
      : this.plugin.pathManager.getLogDataPath();
    const dataPath = `${logDataPath}/running-task.json`;

    const adapter = this.plugin.app.vault.adapter;
    const remember = mode === 'start' ? this.captureTimerSource(logDataPath) : undefined
    await this.trackSave(() => serializeRunningTaskMutation(adapter, dataPath, async () => {
      let existing: unknown[] = [];
      if (await adapter.exists(dataPath)) {
        existing = this.byNoteId(parseTimers(await adapter.read(dataPath)))
      }

      const original = resumedRow ?? runningInstances[0]
      if (mode === 'start' && original && isDetachedTimer(original) &&
          (!remember || !timerSources.get(original)?.sameLocation(logDataPath) ||
            original.task !== runningInstances[0].task || original.instanceId !== records[0].instanceId)) {
        throw new TimerChangedError('Timer changed before restart')
      }
      if (mode === 'start' && existing.some(entry => this.isRunningTaskRecord(entry) &&
        records.some(next => next.date === entry.date && next.instanceId === entry.instanceId))) {
        throw new TimerChangedError('Timer already running on this board')
      }
      // A start only owns its instance. Merge under the same lock
      // as deletes, without reconstructing the other view's timers.
      const preserved = existing.filter((r) => {
        if (mode === 'start') return true
        if (!this.isRunningTaskRecord(r)) return mode === 'upsert'
        if (!datesToReplace.has(r.date)) return true
        return mode === 'upsert' && !records.some(next => next.date === r.date && next.instanceId && next.instanceId === r.instanceId)
      })
      const merged = [...preserved, ...records];

      if (mode === 'replace-day') await adapter.write(dataPath, JSON.stringify(merged, null, 2))
      else await this.writeAndConfirm(dataPath, merged, records.length === 1 ? records[0] : undefined)
      // The row took its ID from the note, which the index may not have yet.
      if (mode === 'start') await Promise.all(records.filter(({ taskId }) => taskId)
        .map(({ taskPath, taskId }) => settleOwner(this.plugin.app, taskPath, taskId)))
      if (mode === 'start') runningInstances.forEach((inst, i) => {
        restoredTimers.get(adapter)?.delete(timerKey(logDataPath, records[i]))
        liveTimers.get(this.plugin.pathManager)?.delete(timerKey(logDataPath, records[i]))
        deletionOrigins.get(this.plugin.pathManager)?.delete(timerKey(logDataPath, records[i]))
        // The time editor saves a copy, then updates the displayed object in place.
        remember?.(resumedRow ?? inst, records[i])
      })
    }))
    if (mode !== 'start') return
    for (const record of records) {
      const live = liveTimer(this.plugin, record)
      if (live) void this.addNoteId(live, dataPath)
    }
  }

  /** The saved timer never waits for its note, and stays as it is when the note cannot get an ID. */
  private async addNoteId(live: LiveTimer, dataPath: string): Promise<void> {
    const { app } = this.plugin
    const { file } = live
    const current = () => live.current() && app.vault.getAbstractFileByPath(file.path) === file
    try {
      const id = await new TaskIdManager(this.plugin).ensureIdInNote(file, current)
      if (!id) return
      lateIds.set(file, id)
      // Remembers this file as the one with the ID.
      await settleOwner(app, file.path, id)
      const { adapter } = app.vault
      await serializeRunningTaskMutation(adapter, dataPath, async () => {
        const entries = parseTimers(await adapter.read(dataPath))
        // Stopped, deleted or started anew meanwhile: that timer is not this one.
        const record = entries.find((entry): entry is RunningTaskRecord =>
          this.isRunningTaskRecord(entry) && startedHere(this.plugin, entry) === live)
        if (!record) return
        record.noteId = id
        await adapter.write(dataPath, JSON.stringify(entries, null, 2))
      })
    } catch (error) {
      console.warn('[RunningTasksService] Failed to give the note of a timer an ID', error)
    }
  }

  private byNoteId<T>(entries: T): T {
    if (!Array.isArray(entries)) return entries
    for (const entry of entries as unknown[]) {
      if (!this.isRunningTaskRecord(entry)) continue
      const live = liveTimer(this.plugin, { ...entry, taskId: undefined })
      // Another device saves the ID as the timer's own. Here it is still the timer of this file.
      if (live && entry.taskId && lateIds.get(live.file) === entry.taskId) {
        entry.noteId = entry.taskId
        delete entry.taskId
      } else if (!live && !entry.taskId && entry.noteId) {
        entry.taskId = entry.noteId
        delete entry.noteId
      }
    }
    return entries
  }

  private async writeAndConfirm(path: string, entries: unknown[], started?: RunningTaskRecord): Promise<void> {
    const adapter = this.plugin.app.vault.adapter
    const data = JSON.stringify(entries, null, 2)
    try {
      await adapter.write(path, data)
    } catch (error) {
      // A late rejection can follow a committed write. Retry the read, never the start.
      let actual: string
      try {
        actual = await adapter.read(path)
      } catch {
        // Another program can hold the file for a moment, so look once more later.
        await sleepWithStableTimer(CONFIRM_DELAY_MS)
        try {
          actual = await adapter.read(path)
        } catch {
          throw new TimerWriteUnconfirmedError()
        }
      }
      if (actual === data) return
      const latest: unknown = JSON.parse(actual)
      if (!Array.isArray(latest)) throw error
      if (started?.instanceId) {
        const matches = latest.filter((entry): entry is RunningTaskRecord => this.isRunningTaskRecord(entry) &&
          entry.date === started.date && entry.instanceId === started.instanceId)
        if (matches.length === 1 && matches[0].startTime === started.startTime &&
          matches[0].taskPath === started.taskPath && matches[0].taskId === started.taskId) return
      }
      if (JSON.stringify(latest, null, 2) !== data) throw error
    }
  }

  async updateTimer(inst: TaskInstance, board: string, changes: { slotKey: string; startTime?: string }): Promise<void> {
    const selector = timerSelector(inst, board)
    const logDataPath = this.plugin.pathManager.requireGroupFolderPath
      ? await this.plugin.pathManager.requireGroupFolderPath('log')
      : this.plugin.pathManager.getLogDataPath()
    const path = `${logDataPath}/running-task.json`
    const adapter = this.plugin.app.vault.adapter
    await this.trackSave(() => serializeRunningTaskMutation(adapter, path, async () => {
      const entries = this.byNoteId(parseTimers(await adapter.read(path)))
      const records = entries.filter((entry): entry is RunningTaskRecord => this.isRunningTaskRecord(entry))
      const target = selectTimer(records, selector)
      const source = timerSources.get(inst)
      if (!target) throw new TimerChangedError('Timer changed before update')
      if (source?.detached) {
        const conflict = records.some(r => r !== target && r.date === target.date && (
          r.instanceId === inst.instanceId ||
          (!target.instanceId && !r.instanceId && r.taskPath === target.taskPath && r.startTime === changes.startTime)
        ))
        if (conflict || !source.matches(logDataPath, target)) throw new TimerChangedError('Timer changed before update')
      }
      target.slotKey = changes.slotKey
      const before = { ...target }
      if (changes.startTime) target.startTime = changes.startTime
      await this.writeAndConfirm(path, entries)
      if (changes.startTime) {
        followSavedEdit(this.plugin, logDataPath, before, target)
        source?.savedStart(target)
      }
    }))
  }

  async deleteByInstanceOrPath(options: RunningTaskDeletion): Promise<number> {
    try {
      return await this.deleteByInstanceOrPathStrict(options)
    } catch (error) {
      console.warn('[RunningTasksService] Failed to delete running task record', error);
      return 0;
    }
  }

  /**
   * Resolve a persisted timer even when its originating board date is not
   * mounted in the current TaskChute view.
   *
   * instanceId is the primary identity. A stale/missing id may fall back to
   * taskId/path only when that selector has exactly one persisted match, so
   * one duplicated task can never complete a sibling by accident.
   */
  async findByInstanceOrPathStrict(options: {
    instanceId?: string
    taskPath?: string
    taskId?: string
  }): Promise<RunningTaskRecord | undefined> {
    const { instanceId, taskPath, taskId } = options
    if (!instanceId && !taskPath && !taskId) return undefined

    const logDataPath = this.plugin.pathManager.peekGroupFolderPath
      ? this.plugin.pathManager.peekGroupFolderPath('log')
      : this.plugin.pathManager.getLogDataPath()
    if (!logDataPath) return undefined
    const dataPath = `${logDataPath}/running-task.json`
    const adapter = this.plugin.app.vault.adapter

    return await serializeRunningTaskMutation(adapter, dataPath, async () => {
      if (!(await adapter.exists(dataPath))) return undefined
      const raw = await adapter.read(dataPath)
      if (!raw) return undefined
      const parsed: unknown = this.byNoteId(JSON.parse(raw))
      if (!Array.isArray(parsed)) {
        throw new TypeError('running-task.json must contain an array')
      }
      const records = parsed.filter(
        (entry): entry is RunningTaskRecord =>
          this.isRunningTaskRecord(entry),
      )
      if (instanceId) {
        const exact = records.find(
          (record) => record.instanceId === instanceId,
        )
        if (exact) return { ...exact }
      }
      const fallback = taskId
        ? records.filter((record) => record.taskId === taskId)
        : records.filter((record) => record.taskPath === taskPath)
      return fallback.length === 1 ? { ...fallback[0] } : undefined
    })
  }

  /**
   * Move persisted running-task records to another board date.
   *
   * This is a strict storage boundary:
   * - a missing file or unmatched selector returns 0;
   * - malformed JSON / an invalid top-level value rejects;
   * - write failures reject.
   *
   * An instanceId, when supplied, is always the selector. This deliberately
   * avoids falling back to taskId/path and moving a sibling duplicate.
   */
  async moveRunningTaskToDateStrict(options: RunningTaskDeletion & { targetDate: string }): Promise<number> {
    const { targetDate, instanceId, taskPath, taskId } = options
    if (!this.isValidDateKey(targetDate)) {
      throw new TypeError(`Invalid running-task target date: ${targetDate}`)
    }
    if (!instanceId && !taskPath && !taskId) return 0

    const logDataPath = this.plugin.pathManager.requireGroupFolderPath
      ? await this.plugin.pathManager.requireGroupFolderPath('log')
      : this.plugin.pathManager.getLogDataPath()
    const dataPath = `${logDataPath}/running-task.json`
    const adapter = this.plugin.app.vault.adapter

    return await serializeRunningTaskMutation(adapter, dataPath, async () => {
      if (!(await adapter.exists(dataPath))) return 0
      const raw = await adapter.read(dataPath)
      if (!raw) return 0

      const parsed: unknown = this.byNoteId(JSON.parse(raw))
      if (!Array.isArray(parsed)) {
        throw new TypeError('running-task.json must contain an array')
      }

      if (options.stoppedTimer) {
        const records = parsed.filter((entry): entry is RunningTaskRecord => this.isRunningTaskRecord(entry))
        const target = selectTimer(records, options)
        if (!target || target.date === targetDate || records.some(record =>
          record.date === targetDate && record.instanceId === instanceId)) return 0
        const before = { ...target }
        target.date = targetDate
        await this.writeAndConfirm(dataPath, parsed)
        followSavedEdit(this.plugin, logDataPath, before, target)
        this.lastSaveFailed = false
        return 1
      }

      const matches = (record: RunningTaskRecord): boolean => {
        if (instanceId) return record.instanceId === instanceId
        if (taskId) return record.taskId === taskId
        return record.taskPath === taskPath
      }

      let moved = 0
      const entries: unknown[] = parsed
      const updated = entries.map((entry): unknown => {
        if (
          !this.isRunningTaskRecord(entry) ||
          !matches(entry) ||
          entry.date === targetDate
        ) {
          return entry
        }
        moved += 1
        return { ...entry, date: targetDate }
      })

      if (moved === 0) return 0
      await adapter.write(dataPath, JSON.stringify(updated, null, 2))
      return moved
    })
  }

  /**
   * Strict recovery boundary: unlike the public best-effort wrapper, storage
   * failures reject so the caller can roll back in-memory state and retry.
   */
  async deleteByInstanceOrPathStrict(options: RunningTaskDeletion & {
    /**
     * With instanceId: when no record has it, delete the records of taskPath
     * that carry no instanceId. Restore gives such an older record a fresh id
     * on screen, so the id alone never finds it again.
     */
    legacyPathFallback?: boolean
  }): Promise<number> {
    const { instanceId, taskPath, taskId, legacyPathFallback, stoppedTimer } = options
    if (stoppedTimer && !instanceId) return 0
    if (stoppedTimer) {
      const key = JSON.stringify([stoppedTimer.date, instanceId, stoppedTimer.startMs])
      if (this.memoryOnlyTimers.delete(key)) {
        try { await options.deleteNote?.() } catch (error) {
          this.memoryOnlyTimers.add(key)
          throw error
        }
        return 1
      }
    }
    if (!instanceId && !taskPath && !taskId) return 0

    const logDataPath = this.plugin.pathManager.requireGroupFolderPath
      ? await this.plugin.pathManager.requireGroupFolderPath('log')
      : this.plugin.pathManager.getLogDataPath();
    const dataPath = `${logDataPath}/running-task.json`;
    const adapter = this.plugin.app.vault.adapter;
    let startedFile: TFile | undefined
    let attempted: RunningTaskRecord | undefined
    let attemptedWrite: string | undefined
    let beforeRemoval: string | undefined
    const remove = async (retry: boolean): Promise<number> => {
      if (!(await adapter.exists(dataPath))) return 0
      const raw = await adapter.read(dataPath)
      if (!raw) return 0
      const parsed: unknown = this.byNoteId(JSON.parse(raw))
      if (!Array.isArray(parsed)) return 0

      const records = parsed.filter(
        (entry): entry is RunningTaskRecord => this.isRunningTaskRecord(entry),
      )
      let filtered = records
      if (instanceId && stoppedTimer) {
        const target = selectTimer(records, options)
        // Only the exact snapshot confirms a deletion after a late write error.
        if (!target) {
          if (retry && raw === attemptedWrite) {
            this.lastSaveFailed = false
            return 1
          }
          if (options.rejectChanged && records.some(record =>
            record.date === stoppedTimer.date && (record.instanceId === instanceId ||
              (!record.instanceId && record.taskPath === taskPath)),
          )) throw new Error('Timer changed before row deletion')
          return 0
        }
        if (options.resetRow && (!timerSources.get(options.resetRow)?.matches(logDataPath, target) ||
          records.some(r => r !== target && r.date === target.date && r.instanceId === instanceId))) return 0
        if (options.stop) {
          const { instance, prepare, current } = options.stop
          const source = timerSources.get(instance)
          const live = liveTimer(this.plugin, target)
          // The note of a live timer may have got its ID after the start.
          if ((target.taskId !== taskId && !live) || (source && !source.matches(logDataPath, target))) return 0
          // An explicitly selected row may have siblings at that path. selectTimer
          // already required a unique start on that day for a legacy row.
          if (source?.detached || live) {
            if (records.some(r => r !== target && r.date === target.date && r.instanceId === instanceId)) return 0
          } else if (!target.taskId && records.some(r => r !== target && r.date === target.date &&
            (r.instanceId === instanceId || r.taskPath === taskPath))) return 0
          startedFile = startedHere(this.plugin, target)?.file
          if (!await prepare(logDataPath, target) || await adapter.read(dataPath) !== raw || !current()) return 0
        }
        if (attempted && attempted.instanceId !== target.instanceId) return 0
        attempted = target
        filtered = records.filter(record => record !== target)
      } else if (instanceId) {
        filtered = records.filter((record) => record.instanceId !== instanceId)
        if (filtered.length === records.length && legacyPathFallback && taskPath) {
          filtered = records.filter(
            (record) => record.instanceId || record.taskPath !== taskPath,
          )
        }
      } else if (taskId) {
        filtered = records.filter((record) => record.taskId !== taskId)
      } else if (taskPath) {
        filtered = records.filter((record) => record.taskPath !== taskPath)
      }
      if (filtered.length === records.length) return 0

      const kept = new Set(filtered)
      const retained = (parsed as unknown[]).filter(entry => !this.isRunningTaskRecord(entry) || kept.has(entry))
      beforeRemoval = raw
      attemptedWrite = JSON.stringify(retained, null, 2)
      await adapter.write(dataPath, attemptedWrite)
      this.lastSaveFailed = false
      return records.length - filtered.length
    }
    return await serializeRunningTaskMutation(adapter, dataPath, async () => {
      let count: number
      try {
        count = await remove(false)
      } catch (error) {
        // Only a normal stop gets a second attempt.
        if (!stoppedTimer || !instanceId) throw error
        count = await remove(true)
      }
      // Keep a later start behind this append. An append failure must never retry deletion.
      const paths = this.plugin.pathManager
      const origin = count === 1 && attempted && options.stop
        ? deletionOrigins.get(paths)?.get(timerKey(logDataPath, attempted)) : undefined
      const replaced = !!origin && !!options.stop && timerSources.get(options.stop.instance)?.replacedNote?.() === true
      if (count === 1 && attempted) {
        if (options.deleteNote) {
          try {
            await options.deleteNote()
          } catch (error) {
            // The note changed during removal. Do not undo a later timer write.
            const latest = await adapter.read(dataPath)
            if (beforeRemoval && latest === attemptedWrite) {
              await adapter.write(dataPath, beforeRemoval)
            } else if (latest && attempted.instanceId) {
              const removed = attempted
              const timers = parseTimers(latest)
              if (timers.every(t => this.isRunningTaskRecord(t) && (t.date !== removed.date ||
                  (t.instanceId ? t.instanceId !== removed.instanceId : t.taskPath !== removed.taskPath)))) {
                await adapter.write(dataPath, JSON.stringify([...timers, removed], null, 2))
              }
            }
            throw error
          }
        }
        restoredTimers.get(adapter)?.delete(timerKey(logDataPath, attempted))
        liveTimers.get(this.plugin.pathManager)?.delete(timerKey(logDataPath, attempted))
        deletionOrigins.get(this.plugin.pathManager)?.delete(timerKey(logDataPath, attempted))
      }
      if (count === 1 && options.stop) {
        const { instance } = options.stop
        // A different timer can reuse the same day and row ID.
        const startedOnOriginal = startedFile && startedFile === origin?.file
        const assignedId = origin && (lateIds.get(origin.file) ??
          (startedOnOriginal && attempted ? stopNoteIds.get(attempted) : undefined))
        const noteId = attempted?.taskId ?? attempted?.noteId ?? (startedOnOriginal ? assignedId : undefined)
        const sameStart = attempted && noteId && origin?.current() && origin.file === instance.task.file &&
          (origin.record.taskId ?? assignedId) === noteId && origin.record.startTime === attempted.startTime &&
          origin.record.taskPath === attempted.taskPath
        if (!isDetachedTimer(instance)) timerSources.delete(instance)
        // The same row can be deleted while finish is still appending its log.
        if (replaced) pendingReplacements.set(instance, options.stop.current)
        try {
          await options.stop.finish(startedFile)
        } finally {
          pendingReplacements.delete(instance)
        }
        const key = completionKey(logDataPath, instance)
        if (origin && (replaced || sameStart)) {
          if (!stoppedOrigins.has(paths)) stoppedOrigins.set(paths, new Map())
          stoppedOrigins.get(paths)?.set(key, {
            file: new WeakRef(origin.file), current: origin.current, replacedAtStop: replaced,
            rowBeforeReload: attempted && noteId && !instance.task.taskId && stopNoteIds.get(attempted) === noteId
              ? new WeakRef(instance) : undefined,
            protectedTimes: new Set([completionTimes(instance)]), taskId: replaced ? instance.task.taskId : noteId,
          })
          registerCompletedNoteCheck(this.plugin.app.vault, (row, target) => {
            if (pendingReplacements.get(row)?.()) return true
            const currentPaths = this.plugin.pathManager
            const currentBase = currentPaths?.peekGroupFolderPath?.('log')
            const matched = currentBase && matchingCompletion(currentPaths, currentBase, row)
            return !!matched && matched.file.deref() !== (target ?? row.task.file)
          })
        } else stoppedOrigins.get(paths)?.delete(key)
      }
      return count
    })
  }

  async loadForDate(dateString: string): Promise<RunningTaskRecord[]> {
    return (await this.loadAll()).filter((record) => record.date === dateString)
  }

  /** Every persisted timer, whatever board date it belongs to. */
  async loadAll(): Promise<RunningTaskRecord[]> {
    try {
      const logDataPath = this.plugin.pathManager.getLogDataPath();
      const dataPath = `${logDataPath}/running-task.json`;
      const file = this.plugin.app.vault.getAbstractFileByPath(dataPath);
      if (!file || !(file instanceof TFile)) return [];
      const raw = await this.plugin.app.vault.read(file);
      const parsed: unknown = this.byNoteId(JSON.parse(raw));
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((entry): entry is RunningTaskRecord => this.isRunningTaskRecord(entry));
    } catch {
      return [];
    }
  }

  async renameTaskPath(oldPath: string, newPath: string, options: { newTitle?: string; matches?: RenameMatch; file?: TFile } = {}): Promise<void> {
    const normalizedOld = typeof oldPath === 'string' ? oldPath.trim() : '';
    const normalizedNew = typeof newPath === 'string' ? newPath.trim() : '';
    if (!normalizedOld || !normalizedNew || normalizedOld === normalizedNew) {
      return;
    }

    try {
      const logDataPath = this.plugin.pathManager.getLogDataPath();
      const dataPath = `${logDataPath}/running-task.json`;
      const adapter = this.plugin.app.vault.adapter;
      await serializeRunningTaskMutation(adapter, dataPath, async () => {
        if (!(await adapter.exists(dataPath))) {
          return;
        }

        const raw = await adapter.read(dataPath);
        if (!raw) {
          return;
        }

        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
          return;
        }

        const moved: LiveTimer[] = []
        const renamed: RunningTaskRecord[] = []
        const updated = (parsed as unknown[]).map((entry) => {
          if (!this.isRunningTaskRecord(entry)) {
            return entry;
          }
          if (entry.taskPath !== normalizedOld) return entry
          const live = liveTimer(this.plugin, entry, normalizedNew)
          if (live && options.file === live.file && (this.plugin.pathManager as Partial<PathService>).canVerify?.() !== false) {
            moved.push(live)
          } else if (options.matches && !options.matches(entry.taskId ?? entry.noteId)) return entry
          renamed.push(entry)
          const next: RunningTaskRecord = { ...entry, taskPath: normalizedNew };
          if (options.newTitle && typeof options.newTitle === 'string' && options.newTitle.trim().length > 0) {
            next.taskTitle = options.newTitle.trim();
          }
          return next;
        });

        if (renamed.length) {
          await adapter.write(dataPath, JSON.stringify(updated, null, 2));
          if (options.file && this.plugin.app.vault.getAbstractFileByPath(normalizedNew) === options.file) {
            for (const entry of renamed) followSavedEdit(this.plugin, logDataPath, entry, { ...entry, taskPath: normalizedNew })
          }
          for (const live of moved) live.record.taskPath = normalizedNew
        }
      });
    } catch (error) {
      console.warn('[RunningTasksService] Failed to rename task path', error);
    }
  }

  /**
   * An id is made from the note's path. A note renamed at work keeps its id, so a
   * new note under the old name would share it: with a row here that is at work or
   * done, with a timer, which may be of another day, or with the AI of that note.
   * A duplicate keeps the id the day's state knows it by, which is never shared.
   */
  giveFreeIds(idle: TaskInstance[], rows: TaskInstance[], timers: RunningTaskRecord[]): void {
    const taken = new Set([...rows.filter((row) => row.state !== 'idle'), ...timers].map((owner) => owner.instanceId))
    const { aiTaskManager } = this.plugin
    for (const inst of idle) {
      if (inst.isDuplicate) continue
      while (taken.has(inst.instanceId) || aiTaskManager?.hasRunOfOtherNote?.(inst.instanceId, inst.task.path)) {
        inst.instanceId += '2'
      }
    }
  }

  async restoreForDate(options: {
    dateString: string
    instances: TaskInstance[]
    deletedPaths: string[]
    hiddenRoutines: Array<HiddenRoutine | string>
    deletedInstances: DeletedInstance[]
    findTaskByPath: (path: string) => TaskData | undefined
    generateInstanceId: (task: TaskData) => string
  }): Promise<TaskInstance[]> {
    const {
      dateString,
      instances,
      deletedPaths,
      hiddenRoutines,
      deletedInstances,
      findTaskByPath,
      generateInstanceId,
    } = options
    const remember = this.captureTimerSource()
    const [records, all] = await Promise.all([this.loadForDate(dateString), this.loadAll()])
    // Today's are the ones read first: a timer only the second read saw would cost its own row the id.
    const timers = [...records, ...all.filter((record) => record.date !== dateString)]
    const restoredInstances: TaskInstance[] = []
    let didMigrateSlotKeys = false
    const hiddenEntries = hiddenRoutines ?? []
    const deletedEntries = deletedInstances ?? []

    const isHiddenRecord = (record: RunningTaskRecord): boolean => {
      const hasVisibleInstance =
        typeof record.instanceId === 'string' &&
        record.instanceId.length > 0 &&
        instances.some((inst) => inst.instanceId === record.instanceId)
      return hiddenEntries.some((entry) => {
        if (!entry) return false
        if (typeof entry === 'string') {
          if (hasVisibleInstance) {
            return false
          }
          return entry === record.taskPath
        }
        if (!isHiddenEntry(entry)) {
          return false
        }
        const entryInstanceId =
          typeof entry.instanceId === 'string' && entry.instanceId.trim().length > 0
            ? entry.instanceId
            : null
        if (entryInstanceId) {
          if (record.instanceId) {
            return entryInstanceId === record.instanceId
          }
          return entry.path === record.taskPath
        }
        if (hasVisibleInstance) {
          return false
        }
        return entry.path === record.taskPath
      })
    }

    const isDeletedRecord = (record: RunningTaskRecord): boolean => {
      return deletedEntries.some((entry) => {
        if (!entry) return false
        if (!isDeletedEntry(entry) && !(entry.deletionType === 'permanent' && isLegacyDeletionEntry(entry))) {
          return false
        }
        const hasInstanceId = typeof entry.instanceId === 'string' && entry.instanceId.length > 0
        const instanceMatches = hasInstanceId && record.instanceId && entry.instanceId === record.instanceId
        if (instanceMatches) {
          return true
        }

        const pathMatches = entry.path && record.taskPath && entry.path === record.taskPath
        if (!pathMatches) {
          return false
        }

        if (hasInstanceId) {
          // Instance-scoped deletions should not suppress other instances for the same path
          if (!record.instanceId) {
            return true
          }
          return false
        }

        if (entry.deletionType === 'permanent') {
          return true
        }

        if (entry.deletionType === 'temporary' && record.isRoutine === true) {
          return true
        }

        return false
      })
    }

    for (const record of records) {
      if (record.date !== dateString) continue

      // Migrate slot keys when section boundaries are customized
      if (this.sectionConfig) {
        if (record.slotKey && !this.sectionConfig.isValidSlotKey(record.slotKey)) {
          // ISO string → Date → getCurrentTimeSlot for local time conversion
          const startDate = new Date(record.startTime)
          record.slotKey = !isNaN(startDate.getTime())
            ? this.sectionConfig.getCurrentTimeSlot(startDate)
            : 'none'
          didMigrateSlotKeys = true
        }
        if (record.originalSlotKey && !this.sectionConfig.isValidSlotKey(record.originalSlotKey)) {
          record.originalSlotKey = undefined
          didMigrateSlotKeys = true
        }
      }

      if (record.taskPath && deletedPaths.includes(record.taskPath)) continue
      if (isHiddenRecord(record)) continue
      if (isDeletedRecord(record)) continue

      // An id is made from the note's path, so a new note under a timer's old
      // name has the id of that timer: the timer's own note comes first.
      const sameId = instances.filter((inst) => inst.instanceId === record.instanceId)
      const owner = await timerOwner(this.plugin, record, !remember)
      const separate = owner === 'other'
      // A copy started from yesterday already has its own row in today's day state.
      const copy = sameId[0]
      const detachedCopy = record.instanceId && sameId.length === 1 && copy.isDuplicate &&
        copy.state === 'idle' && !copy.task.file && copy.date === record.date &&
        copy.task.path === record.taskPath && copy.task.taskId === record.taskId &&
        timers.filter(timer => timer.instanceId === record.instanceId).length === 1 ? copy : undefined
      // While the note cannot tell, its row is most likely this task: keep one row, without the note.
      const runningInstance = separate ? detachedCopy : owner === 'unknown' ?
        sameId.find((inst) => inst.task.path === record.taskPath) ??
        instances.find((inst) => inst.task.path === record.taskPath && inst.state === 'idle' && !inst.isDuplicate) :
        sameId.find((inst) => inst.task.path === record.taskPath) ??
        instances.find((inst) => inst.task.path === record.taskPath && inst.state === 'idle') ??
        sameId.find((inst) => !record.taskId || !inst.task.taskId || inst.task.taskId === record.taskId) ??
        // Fallback: match by taskId (stable across file renames)
        instances.find(
          (inst) => record.taskId && inst.task.taskId === record.taskId && inst.state === 'idle',
        )

      if (runningInstance) {
        runningInstance.task = owner !== 'own' ? taskFromRunningRecord(record)
          : await this.refreshRunningTask(runningInstance.task, record, runningInstance.isDuplicate)
        try {
          const desiredSlot = record.slotKey || (this.sectionConfig?.getCurrentTimeSlot(new Date()) ?? getCurrentTimeSlot(new Date()))
          if (runningInstance.slotKey !== desiredSlot) {
            if (!runningInstance.originalSlotKey) {
              runningInstance.originalSlotKey = runningInstance.slotKey
            }
            runningInstance.slotKey = desiredSlot
          }
        } catch {
          /* ignore slot errors */
        }

        runningInstance.date = record.date
        runningInstance.state = 'running'
        runningInstance.startTime = new Date(record.startTime)
        runningInstance.stopTime = undefined
        if (record.instanceId && runningInstance.instanceId !== record.instanceId) {
          runningInstance.instanceId = record.instanceId
        }
        if (!runningInstance.originalSlotKey && record.originalSlotKey) {
          runningInstance.originalSlotKey = record.originalSlotKey
        }
        if (!restoredInstances.includes(runningInstance)) {
          remember?.(runningInstance, record, owner)
          restoredInstances.push(runningInstance)
        }
        continue
      }

      const taskData = record.taskPath ? findTaskByPath(record.taskPath) : undefined
      let resolvedTask = owner !== 'own' ? taskFromRunningRecord(record) : taskData
        ? await this.refreshRunningTask(taskData, record)
        : await this.resolveTaskDataFromPath(record.taskPath, record.taskId)
      if (!resolvedTask) {
        // Dropping a timer here would also delete it on the next daily save.
        // Keep the existing skip for deleted notes and day-state exclusions.
        if (!record.taskId || !(this.plugin.app?.vault.getAbstractFileByPath(record.taskPath) instanceof TFile)) continue
        resolvedTask = taskFromRunningRecord(record)
      }

      // Retain the old screen identifier for a legacy timer, but never take the note.
      const idle = separate && !record.instanceId
        ? instances.find(i => i.state === 'idle' && i.task.path === record.taskPath)
        : undefined
      const recreated: TaskInstance = {
        task: resolvedTask,
        date: record.date,
        instanceId: record.instanceId || idle?.instanceId || generateInstanceId(resolvedTask),
        state: 'running',
        slotKey: record.slotKey || (this.sectionConfig?.getCurrentTimeSlot(new Date()) ?? getCurrentTimeSlot(new Date())),
        originalSlotKey: record.originalSlotKey,
        startTime: new Date(record.startTime),
        stopTime: undefined,
        createdMillis: resolvedTask.createdMillis,
      }
      instances.push(recreated)
      remember?.(recreated, record, owner)
      restoredInstances.push(recreated)
    }

    this.giveFreeIds(instances.filter((inst) => inst.state === 'idle'), instances, timers)

    if (didMigrateSlotKeys) {
      await this.persistRecordsForDate(dateString)
    }

    return restoredInstances
  }

  private async persistRecordsForDate(dateString: string): Promise<void> {
    try {
      const logDataPath = this.plugin.pathManager?.getLogDataPath?.()
      const adapter = this.plugin.app?.vault?.adapter
      if (!logDataPath || !adapter?.exists || !adapter?.read || !adapter?.write) {
        return
      }
      const dataPath = `${logDataPath}/running-task.json`

      await serializeRunningTaskMutation(adapter, dataPath, async () => {
        if (!(await adapter.exists(dataPath))) {
          return
        }

        const raw = await adapter.read(dataPath)
        const parsed: unknown = JSON.parse(raw)
        if (!Array.isArray(parsed)) {
          return
        }

        let mutated = false
        const updated = (parsed as unknown[]).map((entry) => {
          if (
            !this.isRunningTaskRecord(entry) ||
            entry.date !== dateString ||
            !this.sectionConfig
          ) {
            return entry
          }

          let next = entry
          if (entry.slotKey && !this.sectionConfig.isValidSlotKey(entry.slotKey)) {
            const startDate = new Date(entry.startTime)
            next = {
              ...next,
              slotKey: !isNaN(startDate.getTime())
                ? this.sectionConfig.getCurrentTimeSlot(startDate)
                : 'none',
            }
            mutated = true
          }
          if (
            entry.originalSlotKey &&
            !this.sectionConfig.isValidSlotKey(entry.originalSlotKey)
          ) {
            next = { ...next, originalSlotKey: undefined }
            mutated = true
          }
          return next
        })

        if (mutated) {
          await adapter.write(dataPath, JSON.stringify(updated, null, 2))
        }
      })
    } catch (error) {
      console.warn('[RunningTasksService] Failed to persist migrated running-task records', error)
    }
  }

  private async refreshRunningTask(task: TaskData, record: RunningTaskRecord, isDuplicate = false): Promise<TaskData> {
    if (record.taskId ? record.taskId !== task.taskId || !task.file : task.file === null) {
      // A stale cache and a replacement note look alike until the note is read, and
      // the task found by the path may be the past run of another note.
      const verified = await this.resolveTaskDataFromPath(task.path, record.taskId)
      const current = verified ?? taskFromRunningRecord(record)
      // A copy without a note has only the times saved with the copy itself.
      return isDuplicate && (verified || task.file === null) ? applyDuplicatedRecordOverrides(current, {
        scheduledTime: task.scheduledTime ?? null,
        reminderTime: task.reminder_time ?? null,
      }) : current
    }
    if (!this.plugin.app?.vault) return task
    const verified = await refreshTaskProject({ app: this.plugin.app, plugin: this.plugin }, task)
    return record.taskId && !verified ? taskFromRunningRecord(record) : task
  }

  async resolveTaskDataFromPath(path: string, taskId?: string): Promise<TaskData | undefined> {
    if (!path) return undefined
    const app = this.plugin?.app
    if (!app?.vault || !app.metadataCache) {
      return undefined
    }

    const file = app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) {
      return undefined
    }

    const metadata = await readTaskFrontmatter(app, file)
    if (taskId && taskId !== extractTaskIdFromFrontmatter(metadata)) return undefined
    return taskDataFromNote({ app, plugin: this.plugin }, file, metadata, true)
  }

  private isValidDateKey(value: string): boolean {
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/u)
    if (!match) return false
    const [, yearText, monthText, dayText] = match
    const year = Number(yearText)
    const month = Number(monthText)
    const day = Number(dayText)
    const date = new Date(year, month - 1, day)
    return (
      date.getFullYear() === year &&
      date.getMonth() === month - 1 &&
      date.getDate() === day
    )
  }
}
