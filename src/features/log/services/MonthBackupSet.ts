import { TFile, TFolder, normalizePath } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { LOG_BACKUP_FOLDER } from '../constants'

/**
 * A month's backup is a set taken at one moment: the execution log
 * (`<timestamp>.json`, a copy of `YYYY-MM-tasks.json`) and the day state
 * (`<timestamp>.state.json`, a copy of `YYYY-MM-state.json`, which holds the
 * comments among other things). Either half may be missing: a month with no
 * execution log yet still backs up its day state. Restoring a set puts both
 * halves back together.
 */
export const STATE_BACKUP_SUFFIX = '.state.json'

type BackupPlugin = Pick<TaskChutePluginLike, 'app' | 'pathManager' | 'settings'>

/** The plugin with a month's own log folder: its backup belongs there, whichever folder is in use by now. */
export function withLogFolder(plugin: BackupPlugin, folder: string): BackupPlugin {
  const pathManager = Object.create(plugin.pathManager, { getLogDataPath: { value: () => folder } }) as BackupPlugin['pathManager']
  return { app: plugin.app, settings: plugin.settings, pathManager }
}

export function backupTimestamp(date: Date = new Date()): string {
  return date.toISOString().replace(/[:.]/g, '-')
}

export function monthBackupFolder(plugin: BackupPlugin, monthKey: string): string {
  return normalizePath(`${plugin.pathManager.getLogDataPath()}/${LOG_BACKUP_FOLDER}/${monthKey}`)
}

export function tasksLogPath(plugin: BackupPlugin, monthKey: string): string {
  return normalizePath(`${plugin.pathManager.getLogDataPath()}/${monthKey}-tasks.json`)
}

export function dayStatePath(plugin: BackupPlugin, monthKey: string): string {
  return normalizePath(`${plugin.pathManager.getLogDataPath()}/${monthKey}-state.json`)
}

/** The day-state half that belongs with an execution-log backup at `tasksBackupPath`. */
export function stateBackupPathFor(tasksBackupPath: string): string {
  return tasksBackupPath.replace(/\.json$/u, STATE_BACKUP_SUFFIX)
}

/** The execution-log half that belongs with a day-state backup at `stateBackupPath`. */
export function tasksBackupPathFor(stateBackupPath: string): string {
  return `${stateBackupPath.slice(0, -STATE_BACKUP_SUFFIX.length)}.json`
}

export function isStateBackupPath(path: string): boolean {
  return path.endsWith(STATE_BACKUP_SUFFIX)
}

/** Whether a backup half can be restored: not blank, and parses as JSON. */
export function isWholeJson(raw: string | null): raw is string {
  if (!raw?.trim()) return false
  try {
    JSON.parse(raw)
    return true
  } catch {
    return false
  }
}

/** Reads a vault file as text, or null when it does not exist or cannot be read. */
export async function readIfExists(plugin: BackupPlugin, path: string): Promise<string | null> {
  const file = plugin.app.vault.getAbstractFileByPath(path)
  if (!(file instanceof TFile)) return null
  try {
    return await plugin.app.vault.read(file)
  } catch {
    return null
  }
}

/** Writes one backup set. Halves given as null or empty are left out. */
export async function writeMonthBackupSet(
  plugin: BackupPlugin,
  monthKey: string,
  files: { tasks?: string | null; state?: string | null },
  now: Date = new Date(),
): Promise<void> {
  const adapter = plugin.app.vault.adapter as { write?: (path: string, data: string) => Promise<void> } | undefined
  if (!adapter || typeof adapter.write !== 'function') return
  if (!files.tasks && !files.state) return
  const folder = monthBackupFolder(plugin, monthKey)
  await plugin.pathManager.ensureFolderExists(normalizePath(`${plugin.pathManager.getLogDataPath()}/${LOG_BACKUP_FOLDER}`))
  await plugin.pathManager.ensureFolderExists(folder)
  const stamp = backupTimestamp(now)
  if (files.tasks) await adapter.write(normalizePath(`${folder}/${stamp}.json`), files.tasks)
  if (files.state) await adapter.write(normalizePath(`${folder}/${stamp}${STATE_BACKUP_SUFFIX}`), files.state)
}

/** Time of the newest backup file of a month (either half), or null when there is none. */
export function latestBackupTime(plugin: BackupPlugin, monthKey: string): number | null {
  const folder = plugin.app.vault.getAbstractFileByPath(monthBackupFolder(plugin, monthKey))
  if (!(folder instanceof TFolder)) return null
  let latest: number | null = null
  for (const child of folder.children) {
    if (!(child instanceof TFile)) continue
    const time = parseBackupTimestamp(child.name)
    if (time !== null && (latest === null || time > latest)) latest = time
  }
  return latest
}

/** `2025-12-08T14-30-00-000Z.json` or `….state.json` → its time; null for anything else. */
export function parseBackupTimestamp(fileName: string): number | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z(?:\.state)?\.json$/u.exec(fileName)
  if (!match) return null
  const time = Date.parse(`${match[1]}:${match[2]}:${match[3]}.${match[4]}Z`)
  return Number.isNaN(time) ? null : time
}

/** When this session last took a backup set of each month, shared by every writer of the vault. */
const recentBackups = new WeakMap<object, Map<string, number>>()

function recentBackupsOf(plugin: BackupPlugin): Map<string, number> {
  let recent = recentBackups.get(plugin.app)
  if (!recent) {
    recent = new Map()
    recentBackups.set(plugin.app, recent)
  }
  return recent
}

export interface BackupClaim {
  /** Gives the slot back when no backup ended up written. */
  release(): void
}

/**
 * Decides whether a write is due a backup set, and claims it at once when it
 * is. The day state and the execution log share one interval per month, so a
 * change that writes both (deleting a task, say) makes one set, not one each.
 * The newest of this session's sets, the backups in the folder (also those
 * synced from another device) and `knownLast` (the execution log's own
 * record) counts.
 */
export function claimBackup(
  plugin: BackupPlugin,
  monthKey: string,
  options: { now?: number; knownLast?: number | null; force?: boolean } = {},
): BackupClaim | null {
  const now = options.now ?? Date.now()
  const recent = recentBackupsOf(plugin)
  const previous = recent.get(monthKey)
  if (!options.force) {
    const interval = backupIntervalMillis(plugin)
    const times = [previous, latestBackupTime(plugin, monthKey), options.knownLast].filter(
      (time): time is number => typeof time === 'number' && Number.isFinite(time),
    )
    const last = times.length > 0 ? Math.max(...times) : null
    if (interval > 0 && last !== null && now - last < interval) return null
  }
  recent.set(monthKey, now)
  return {
    release: () => {
      if (recent.get(monthKey) !== now) return
      if (previous === undefined) recent.delete(monthKey)
      else recent.set(monthKey, previous)
    },
  }
}

export function backupIntervalMillis(plugin: BackupPlugin): number {
  const hours = plugin.settings.backupIntervalHours ?? 2
  if (!Number.isFinite(hours) || hours <= 0) return 0
  return hours * 60 * 60 * 1000
}
