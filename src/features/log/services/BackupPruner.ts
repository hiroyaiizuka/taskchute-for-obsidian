import { normalizePath, TFile, TFolder, type TAbstractFile } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { LOG_BACKUP_FOLDER, LOG_BACKUP_LEGACY_FOLDER } from '../constants'
import { isStateBackupPath, parseBackupTimestamp, tasksBackupPathFor } from './MonthBackupSet'

const DAY_IN_MS = 24 * 60 * 60 * 1000
const PRUNE_INTERVAL_MS = 60 * 60 * 1000

/**
 * Kept per vault, not per pruner: every view reconciles through a pruner of
 * its own, and each would otherwise prune and read the backups again.
 */
interface VaultPruneState {
  lastPrunedAt: number
  /** The pruning in progress, or the last one. It never rejects. */
  pruning: Promise<void>
  /**
   * The days each backup file holds anything for, or null when it does not
   * parse; an execution-log half holds none. Backups are written once under
   * their own timestamp.
   */
  days: Map<string, number | null>
}

interface BackupSet {
  state: TFile
  time: number
  tasks: TFile | undefined
}

const vaultStates = new WeakMap<object, VaultPruneState>()

export class BackupPruner {
  constructor(private readonly plugin: TaskChutePluginLike) {}

  private get vault(): VaultPruneState {
    let state = vaultStates.get(this.plugin.app)
    if (!state) {
      state = { lastPrunedAt: 0, pruning: Promise.resolve(), days: new Map() }
      vaultStates.set(this.plugin.app, state)
    }
    return state
  }

  /**
   * Prunes at most once an hour for the whole vault. Settles with the
   * vault's pruning in progress, or the last one.
   */
  pruneIfDue(): Promise<void> {
    const vault = this.vault
    const now = Date.now()
    if (now - vault.lastPrunedAt >= PRUNE_INTERVAL_MS) {
      vault.lastPrunedAt = now
      vault.pruning = this.prune()
    }
    return vault.pruning
  }

  async prune(): Promise<void> {
    try {
      const retentionDays = this.getRetentionDays()
      if (retentionDays <= 0) {
        return
      }
      const cutoff = Date.now() - retentionDays * DAY_IN_MS
      for (const root of this.getBackupRoots()) {
        await this.pruneRoot(root, cutoff)
      }
    } catch (error) {
      console.warn('[BackupPruner] Failed to prune backups', error)
    }
  }

  private getBackupRoots(): TFolder[] {
    const roots: TFolder[] = []
    const base = this.plugin.pathManager.getLogDataPath()
    const paths = new Set<string>([
      normalizePath(`${base}/${LOG_BACKUP_FOLDER}`),
      normalizePath(`${base}/${LOG_BACKUP_LEGACY_FOLDER}`),
    ])
    for (const path of paths) {
      const file = this.plugin.app.vault.getAbstractFileByPath(path)
      if (file && file instanceof TFolder) {
        roots.push(file)
      }
    }
    return roots
  }

  private getRetentionDays(): number {
    const value = this.plugin.settings.backupRetentionDays ?? 30
    if (!Number.isFinite(value) || value <= 0) {
      return 0
    }
    return value
  }

  private async pruneRoot(folder: TFolder, cutoff: number): Promise<void> {
    const children = [...folder.children]
    let keeps: Promise<(path: string) => boolean> | null = null
    for (const child of children) {
      if (child instanceof TFolder) {
        await this.pruneRoot(child, cutoff)
        if (child.children.length === 0) {
          await this.deleteEntry(child)
        }
        continue
      }
      if (child instanceof TFile && child.extension === 'json') {
        if (!(await this.shouldDeleteFile(child, cutoff))) continue
        keeps ??= this.keepsRestorableSets(children, cutoff)
        if ((await keeps)(child.path)) continue
        await this.deleteEntry(child)
        this.vault.days.delete(child.path)
      }
    }
  }

  /**
   * Keeps up to three sets of a month, however old: the newest; the newest
   * whose halves can all be read, which can still put the day state file
   * back while it is broken (or arrives broken by sync after this runs); and
   * of those that can be read, the one holding the most days. Once the file
   * was emptied, deleted or cut down and then saved with fewer days, the
   * newer sets hold only those, and that one is what can put the rest back.
   * The newest set stays even when it looks unreadable, since a read that
   * came back blank once is not read again. In a month whose days only grow,
   * all three are the same set. A set whose read fails stays this time too:
   * the set holding the most days is then either that one or the one kept
   * from those read, so the others can go. That holds only while the sets
   * read back as they are, so beside a failure no set is taken as
   * unrestorable either.
   */
  private async keepsRestorableSets(children: TAbstractFile[], cutoff: number): Promise<(path: string) => boolean> {
    const files = new Map(children.filter((child): child is TFile => child instanceof TFile).map((file) => [file.path, file]))
    const sets = [...files.values()]
      .filter((file) => isStateBackupPath(file.path))
      .map((state) => ({ state, time: parseBackupTimestamp(state.name), tasks: files.get(tasksBackupPathFor(state.path)) }))
      .filter((set): set is BackupSet => set.time !== null)
      .sort((a, b) => b.time - a.time)
    const keep = (...kept: Array<BackupSet | undefined>) => {
      const paths = new Set(kept.flatMap((set) => (set ? [set.state.path, tasksBackupPathFor(set.state.path)] : [])))
      return (path: string) => paths.has(path)
    }
    const unread: BackupSet[] = []
    const unrestorable: BackupSet[] = []
    let restorable: BackupSet | undefined
    let fullest: { set: BackupSet; days: number } | undefined
    for (const set of sets) {
      // Past the newest restorable set, a set within the retention stays anyway.
      if (restorable && !(await this.shouldDeleteFile(set.state, cutoff))) continue
      let days: number | null
      try {
        days = await this.restorableDays(set)
      } catch (error) {
        console.warn('[BackupPruner] Failed to read a backup; keeping it this time', set.state.path, error)
        unread.push(set)
        continue
      }
      if (days === null) {
        unrestorable.push(set)
        continue
      }
      restorable ??= set
      if (!fullest || days > fullest.days) fullest = { set, days }
    }
    if (unread.length === 0) return keep(sets[0], restorable, fullest?.set)
    // A read that fails and one that comes back blank can share a cause, a
    // sync still writing or a failing disk, so a set read as unrestorable
    // beside a failure stays too, and is read again next time.
    for (const set of unrestorable) {
      this.vault.days.delete(set.state.path)
      if (set.tasks) this.vault.days.delete(set.tasks.path)
    }
    return keep(sets[0], restorable, fullest?.set, ...unread, ...unrestorable)
  }

  /** The days a set restores, or null when either half cannot be read. */
  private async restorableDays(set: BackupSet): Promise<number | null> {
    const days = await this.daysIn(set.state)
    if (days === null || (set.tasks && (await this.daysIn(set.tasks)) === null)) return null
    return days
  }

  private async daysIn(file: TFile): Promise<number | null> {
    const known = this.vault.days.get(file.path)
    if (known !== undefined) return known
    const days = countDays(await this.plugin.app.vault.read(file))
    this.vault.days.set(file.path, days)
    return days
  }

  private async deleteEntry(entry: TFolder | TFile): Promise<void> {
    try {
      await this.plugin.app.fileManager.trashFile(entry)
    } catch (error) {
      console.warn('[BackupPruner] Failed to delete backup entry', entry.path, error)
    }
  }

  private async shouldDeleteFile(file: TFile, cutoff: number): Promise<boolean> {
    let mtime = typeof file.stat?.mtime === 'number' ? file.stat.mtime : null
    if (typeof mtime !== 'number') {
      const adapter = this.plugin.app.vault.adapter as {
        stat?: (path: string) => Promise<{ mtime?: number }>
      }
      if (adapter?.stat) {
        try {
          const stat = await adapter.stat(file.path)
          if (stat && typeof stat.mtime === 'number') {
            mtime = stat.mtime
          }
        } catch (error) {
          console.warn('[BackupPruner] Failed to stat backup file', file.path, error)
        }
      }
    }
    if (typeof mtime !== 'number') {
      return false
    }
    return mtime < cutoff
  }
}

/**
 * The days of a day-state file's `days` that hold anything (0 when it has
 * none), or null when it is blank or does not parse. A date only read for
 * display, as the Log does, is saved into the month as a day holding nothing,
 * so it does not count.
 */
function countDays(raw: string): number | null {
  if (!raw.trim()) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  const days = (parsed as { days?: unknown } | null)?.days
  return days !== null && typeof days === 'object' ? Object.values(days).filter(holdsAnything).length : 0
}

/** Whether a value holds anything but empty lists and empty records, at any depth. */
function holdsAnything(value: unknown): boolean {
  if (value === null) return false
  if (typeof value !== 'object') return true
  return Object.values(value).some(holdsAnything)
}
