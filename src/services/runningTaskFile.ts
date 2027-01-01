import { type DataAdapter, TFile } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import type { RunningTaskRecord } from '@/features/core/services/RunningTasksService'
import { readTaskFrontmatter } from '@/utils/taskFrontmatter'
import { extractTaskIdFromFrontmatter } from './taskIdFields'
import { couldHaveStartedHere, protectedPath, replacedLegacyNote } from './observedRename'
import type { PathService } from './PathService'

/**
 * Every mounted TaskChute view owns a RunningTasksService instance, but they
 * share one vault file. Serialize read-modify-write mutations by adapter/path
 * so recovery in two leaves cannot overwrite each other's result.
 */
const runningTaskMutationTails = new WeakMap<
  object,
  Map<string, Promise<void>>
>()

export async function serializeRunningTaskMutation<T>(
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

export function isRunningTaskRecord(value: unknown): value is RunningTaskRecord {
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

type Startup = Pick<TaskChutePluginLike, 'app' | 'pathManager' | '_log'>

// A view can read the new note before running-task.json has caught up.
const assigning = new WeakMap<TFile, { id: string; snapshots: Set<string>; current: () => boolean }>()

export function assigningTimerId(plugin: Startup, row: RunningTaskRecord, renamed?: TFile) {
  if (row.taskId || row.noteId) return
  const vault = plugin.app?.vault
  const occupant = vault?.getAbstractFileByPath?.(row.taskPath)
  if (renamed && (occupant || vault.getAbstractFileByPath(renamed.path) !== renamed)) return
  const file = renamed ?? occupant
  const pending = file instanceof TFile && assigning.get(file)
  if (pending && pending.snapshots.has(JSON.stringify(row)) && pending.current()) return pending.id
}

async function pathPredatesTimer(adapter: DataAdapter, path: string, start: number) {
  const existedAtStart = (time: number) => time > 0 && time <= start
  const note = await adapter.stat(path)
  if (!note || !existedAtStart(note.ctime)) return false

  // Restarting Obsidian can change the vault root's mtime even without a replacement.
  const parts = path.split('/')
  while (parts.length > 1) {
    parts.pop()
    const folder = await adapter.stat(parts.join('/'))
    if (!folder || !existedAtStart(folder.mtime)) return false
  }
  return true
}

export async function startupTimers(plugin: Startup) {
  const { app, pathManager: paths } = plugin
  const { vault } = app
  const { adapter } = vault
  const base = paths.peekGroupFolderPath?.('log')
  if (!base || paths.hasConflictingFolders?.('log')) return
  const [topFolder] = base.split('/')
  if (!topFolder) return
  const folder = vault.getAbstractFileByPath(base)
  const path = `${base}/running-task.json`
  const timerFile = vault.getAbstractFileByPath(path)
  if (!folder || !timerFile) return
  const current = () => plugin.pathManager === paths && app.vault === vault && vault.adapter === adapter &&
    (paths as PathService).canVerify?.() !== false && paths.peekGroupFolderPath?.('log') === base &&
    !paths.hasConflictingFolders?.('log') && vault.getAbstractFileByPath(base) === folder &&
    vault.getAbstractFileByPath(path) === timerFile

  const snapshots = new Map<TFile, { path: string; rows: Set<string> }>()
  try {
    const entries: unknown = JSON.parse(await adapter.read(path))
    if (!Array.isArray(entries) || !current()) return
    for (const row of entries as unknown[]) {
      if (!isRunningTaskRecord(row) || row.taskId || row.noteId || !row.instanceId) continue
      const { taskPath } = row
      if (!taskPath.startsWith(`${topFolder}/`)) continue
      const file = vault.getAbstractFileByPath(taskPath)
      if (!(file instanceof TFile) || file.basename !== row.taskTitle) continue
      const start = Date.parse(row.startTime)
      if (!couldHaveStartedHere(app, file, start)) continue
      if (!await pathPredatesTimer(adapter, taskPath, start)) continue
      const fields = await readTaskFrontmatter(app, file)
      if (!fields || extractTaskIdFromFrontmatter(fields) ||
          (row.isRoutine !== undefined && row.isRoutine !== (fields.isRoutine === true))) continue
      const saved = snapshots.get(file) ?? { path: taskPath, rows: new Set<string>() }
      saved.rows.add(JSON.stringify(row))
      snapshots.set(file, saved)
    }
  } catch (error) {
    plugin._log?.('warn', '[TaskIdManager] Could not check running timers', error)
    return
  }

  if (!snapshots.size) return
  return async (file: TFile, assign: (generated?: (id: string) => void) => Promise<unknown>) => {
    const saved = snapshots.get(file)
    if (!saved) return assign()
    const { path: taskPath, rows } = saved
    const sameFile = () => {
      const occupant = vault.getAbstractFileByPath(taskPath)
      if (vault.getAbstractFileByPath(file.path) === file && (!occupant || occupant === file)) return true
      replacedLegacyNote(app, taskPath)
      return false
    }
    try {
      await assign(id => {
        if (current() && sameFile()) assigning.set(file, { id, snapshots: rows, current })
      })
      const pending = assigning.get(file)
      if (!pending || !current() || !sameFile()) return
      await serializeRunningTaskMutation(adapter, path, async () => {
        if (extractTaskIdFromFrontmatter(await readTaskFrontmatter(app, file)) !== pending.id) return
        await adapter.process(path, raw => {
          if (!current() || !sameFile() || protectedPath(app, taskPath)) return raw
          const latest: unknown = JSON.parse(raw)
          if (!Array.isArray(latest)) return raw
          const matches = (latest as unknown[]).filter(isRunningTaskRecord)
            .filter(entry => rows.has(JSON.stringify(entry)))
          if (!matches.length) return raw
          for (const entry of matches) {
            entry.taskId = pending.id
            if (file.path !== taskPath) {
              entry.taskPath = file.path
              entry.taskTitle = file.basename
            }
          }
          return JSON.stringify(latest, null, 2)
        })
      })
    } finally {
      assigning.delete(file)
    }
  }
}
