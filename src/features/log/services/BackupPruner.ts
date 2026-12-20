import { normalizePath, TFile, TFolder, type TAbstractFile } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { LOG_BACKUP_FOLDER, LOG_BACKUP_LEGACY_FOLDER } from '../constants'
import { isStateBackupPath, isWholeJson, parseBackupTimestamp, tasksBackupPathFor } from './MonthBackupSet'

const DAY_IN_MS = 24 * 60 * 60 * 1000
const PRUNE_INTERVAL_MS = 60 * 60 * 1000

/**
 * Kept per vault, not per pruner: every view reconciles through a pruner of
 * its own, and each would otherwise prune and read the backups again.
 */
interface VaultPruneState {
  lastPrunedAt: number
  /** Whether each backup file parses. Backups are written once under their own timestamp. */
  readable: Map<string, boolean>
}

const vaultStates = new WeakMap<object, VaultPruneState>()

export class BackupPruner {
  constructor(private readonly plugin: TaskChutePluginLike) {}

  private get vault(): VaultPruneState {
    let state = vaultStates.get(this.plugin.app)
    if (!state) {
      state = { lastPrunedAt: 0, readable: new Map() }
      vaultStates.set(this.plugin.app, state)
    }
    return state
  }

  /** Prunes at most once an hour for the whole vault. */
  async pruneIfDue(): Promise<void> {
    const now = Date.now()
    if (now - this.vault.lastPrunedAt < PRUNE_INTERVAL_MS) return
    this.vault.lastPrunedAt = now
    await this.prune()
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
        keeps ??= this.keepsLastRestorableSet(children)
        if ((await keeps)(child.path)) continue
        await this.deleteEntry(child)
        this.vault.readable.delete(child.path)
      }
    }
  }

  /**
   * Keeps the newest set of a month whose halves can all be read, however old
   * it is: while the day state file is broken (or arrives broken by sync
   * after this runs), it is the one backup that can still put it back. With
   * no such set, the newest set is kept. When a backup cannot be read at all,
   * the month keeps everything this time.
   */
  private async keepsLastRestorableSet(children: TAbstractFile[]): Promise<(path: string) => boolean> {
    const files = new Map(children.filter((child): child is TFile => child instanceof TFile).map((file) => [file.path, file]))
    const sets = [...files.values()]
      .filter((file) => isStateBackupPath(file.path))
      .map((state) => ({ state, time: parseBackupTimestamp(state.name), tasks: files.get(tasksBackupPathFor(state.path)) }))
      .filter((set): set is { state: TFile; time: number; tasks: TFile | undefined } => set.time !== null)
      .sort((a, b) => b.time - a.time)
    const keep = (set: { state: TFile }) => {
      const kept = new Set([set.state.path, tasksBackupPathFor(set.state.path)])
      return (path: string) => kept.has(path)
    }
    try {
      for (const set of sets) {
        if ((await this.isReadable(set.state)) && (!set.tasks || (await this.isReadable(set.tasks)))) return keep(set)
      }
      return sets.length > 0 ? keep(sets[0]) : () => false
    } catch (error) {
      console.warn('[BackupPruner] Failed to read a backup; keeping the month as it is', error)
      return () => true
    }
  }

  private async isReadable(file: TFile): Promise<boolean> {
    const known = this.vault.readable.get(file.path)
    if (known !== undefined) return known
    const readable = isWholeJson(await this.plugin.app.vault.read(file))
    this.vault.readable.set(file.path, readable)
    return readable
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
