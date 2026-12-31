import { TFile, TFolder, normalizePath } from 'obsidian'
import { VIEW_TYPE_TASKCHUTE, type TaskChutePluginLike } from '@/types'
import type { TaskLogSnapshot, TaskLogEntry, TaskLogSnapshotMeta } from '@/types/ExecutionLog'
import { SnapshotCorruptedError } from '@/types/ExecutionLog'
import {
  LOG_BACKUP_FOLDER,
  LOG_BACKUP_LEGACY_FOLDER,
  LOG_INBOX_FOLDER,
  LOG_INBOX_LEGACY_FOLDER,
  LOG_HEATMAP_FOLDER,
  LOG_HEATMAP_LEGACY_FOLDER,
} from '../constants'
import { LogSnapshotWriter } from './LogSnapshotWriter'
import { RecordsWriter } from './RecordsWriter'
import { parseCursorSnapshotRevision, parseTaskLogSnapshot } from '@/utils/executionLogUtils'
import { MonthSyncCoordinator } from './MonthSyncCoordinator'
import { isStateBackupPath, isWholeJson, stateBackupPathFor } from './MonthBackupSet'
import { t } from '@/i18n'
import { isMissingPathError } from '@/utils/missingPath'

// A listing may omit hidden folders, so these known access failures never count as absence.
const ACCESS_FAILURE = /\bE(?:ACCES|PERM|IO|BUSY|AGAIN|MFILE|NFILE|TIMEDOUT)\b/

export interface BackupEntry {
  path: string
  timestamp: Date
  label: string
  monthKey: string
}

export interface TaskExecutionPreview {
  taskName: string
  startTime: string
  endTime: string
}

export interface BackupPreview {
  targetDate: string
  executions: TaskExecutionPreview[]
}

interface QuarantinedDeltaFile {
  originalPath: string
  quarantinePath: string
  retained: string
}

export class BackupRestoreService {
  private readonly snapshotWriter: LogSnapshotWriter

  constructor(private readonly plugin: TaskChutePluginLike) {
    this.snapshotWriter = new LogSnapshotWriter(plugin)
  }

  listBackups(): Map<string, BackupEntry[]> {
    const result = new Map<string, BackupEntry[]>()
    const roots = this.getBackupRoots()

    for (const root of roots) {
      this.collectBackupsFromRoot(root, result)
    }

    // Sort each month's backups by timestamp descending (newest first)
    for (const [monthKey, entries] of result) {
      entries.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
      result.set(monthKey, entries)
    }

    return result
  }

  /**
   * Restores one backup set: the execution log and, when the set has it, the
   * day state (comments and the rest) taken at the same moment. A set of a
   * month with no execution log has only the day state.
   */
  async restoreFromBackup(monthKey: string, backupPath: string): Promise<void> {
    const state = isStateBackupPath(backupPath)
      ? await this.readDayStateBackup(backupPath)
      : await this.restoreExecutionLog(monthKey, backupPath)
    if (state !== null) {
      await this.restoreDayState(monthKey, state)
    }
    await this.reloadOpenTaskViews()
  }

  private async readDayStateBackup(path: string): Promise<string> {
    const raw = await this.plugin.app.vault.adapter.read(path)
    if (!isWholeJson(raw)) {
      throw new Error(`The day state in ${path} cannot be read`)
    }
    return raw
  }

  private async fileExists(path: string): Promise<boolean> {
    const adapter = this.plugin.app.vault.adapter as { exists?: (path: string) => Promise<boolean> }
    if (typeof adapter.exists === 'function') return adapter.exists(path)
    return this.plugin.app.vault.getAbstractFileByPath(path) instanceof TFile
  }

  private async restoreDayState(monthKey: string, raw: string): Promise<void> {
    const service = this.plugin.dayStateService
    if (typeof service?.restoreMonth !== 'function') {
      throw new Error('Day state restore is unavailable')
    }
    await service.restoreMonth(monthKey, raw)
  }

  /** Open TaskChute views reload so they show the restored day state. */
  private async reloadOpenTaskViews(): Promise<void> {
    const workspace = this.plugin.app.workspace as unknown as {
      getLeavesOfType?: (type: string) => Array<{ view?: unknown }>
    }
    const leaves = typeof workspace?.getLeavesOfType === 'function' ? workspace.getLeavesOfType(VIEW_TYPE_TASKCHUTE) : []
    for (const leaf of leaves) {
      const view = leaf.view as {
        reloadTasksAndRestore?: (options?: { clearDayStateCache?: 'all' }) => Promise<void>
      } | undefined
      try {
        await view?.reloadTasksAndRestore?.({ clearDayStateCache: 'all' })
      } catch (error) {
        console.warn('[BackupRestoreService] Failed to reload a view after restore', error)
      }
    }
  }

  private async restoreExecutionLog(monthKey: string, backupPath: string): Promise<string | null> {
    return MonthSyncCoordinator.withRestore(monthKey, async lines => {
      const statePath = stateBackupPathFor(backupPath)
      const state = await this.fileExists(statePath) ? await this.readDayStateBackup(statePath) : null
      if (state !== null) await this.plugin.dayStateService?.assertRestorable?.(monthKey, state)
      const adapter = this.plugin.app.vault.adapter
      const backupContent = await adapter.read(backupPath)
      const snapshot = this.parseBackupSnapshot(backupContent, backupPath)
      const expectedRevision = await this.resolveExpectedRevision(monthKey, snapshot.meta?.revision ?? 0)
      const quarantineId = this.createRestoreQuarantineId(monthKey)
      const files: QuarantinedDeltaFile[] = []
      try {
        await this.quarantineDeltaFilesForMonth(monthKey, quarantineId, lines, files)
        // The backup's offsets address streams that have just been replaced.
        if (snapshot.meta) snapshot.meta.processedCursor = {}
        try {
          await this.snapshotWriter.writeWithConflictDetection(monthKey, snapshot, expectedRevision)
        } catch (error) {
          if (error instanceof SnapshotCorruptedError) {
            console.warn('[BackupRestoreService] Corrupted current snapshot detected, forcing restore write', monthKey)
            await this.snapshotWriter.write(monthKey, snapshot)
          } else {
            throw error
          }
        }

        // Clear heatmap cache for the year to ensure UI shows restored data
        const year = monthKey.split('-')[0]
        await this.clearHeatmapCacheForYear(year)

        // Rebuild records for all dates in the restored snapshot
        await this.rebuildRecordsForMonth(snapshot)
      } catch (error) {
        await MonthSyncCoordinator.withInboxLock(monthKey, () => this.restoreQuarantinedDeltaFiles(files))
        throw error
      }
      await this.cleanupQuarantinedDeltaFiles(files)
      return state
    })
  }

  /**
   * Get the latest date that has execution records in a backup
   * Used to show meaningful preview when opening restore modal
   */
  async getLatestDateInBackup(backupPath: string): Promise<string | undefined> {
    try {
      const adapter = this.plugin.app.vault.adapter
      const content = await adapter.read(backupPath)
      const parsed: unknown = JSON.parse(content)
      const snapshot = parsed as TaskLogSnapshot

      const dates = Object.keys(snapshot.taskExecutions ?? {})
        .filter(d => {
          const entries = snapshot.taskExecutions?.[d]
          return Array.isArray(entries) && entries.length > 0
        })
        .sort()
        .reverse()

      return dates[0] // Return the most recent date with data
    } catch (error) {
      console.warn('[BackupRestoreService] Failed to get latest date from backup', backupPath, error)
      return undefined
    }
  }

  private async rebuildRecordsForMonth(snapshot: TaskLogSnapshot): Promise<void> {
    const recordsWriter = new RecordsWriter(this.plugin)
    const taskExecutions = snapshot.taskExecutions ?? {}
    const dailySummary = snapshot.dailySummary ?? {}

    // Collect all unique dates from both taskExecutions and dailySummary
    // (summary-only dates should also have records regenerated)
    const allDates = new Set([
      ...Object.keys(taskExecutions),
      ...Object.keys(dailySummary),
    ])

    for (const dateKey of allDates) {
      const entries = Array.isArray(taskExecutions[dateKey]) ? taskExecutions[dateKey] : []
      const summary = dailySummary[dateKey]

      try {
        await recordsWriter.writeDay({
          dateKey,
          entries,
          summary,
          canonicalRevision: snapshot.meta?.revision ?? 0,
          snapshotMeta: snapshot.meta,
        })
      } catch (error) {
        console.warn('[BackupRestoreService] Failed to rebuild record for date', dateKey, error)
      }
    }
  }

  private parseBackupSnapshot(raw: string, backupPath: string): TaskLogSnapshot {
    try {
      const parsed = JSON.parse(raw) as Partial<TaskLogSnapshot>
      const meta: TaskLogSnapshotMeta = {
        revision: typeof parsed.meta?.revision === 'number' ? parsed.meta.revision : 0,
        lastProcessedAt: typeof parsed.meta?.lastProcessedAt === 'string' ? parsed.meta.lastProcessedAt : undefined,
        processedCursor: parsed.meta?.processedCursor && typeof parsed.meta.processedCursor === 'object'
          ? { ...parsed.meta.processedCursor }
          : {},
        cursorSnapshotRevision: parseCursorSnapshotRevision(parsed.meta?.cursorSnapshotRevision),
        lastBackupAt: typeof parsed.meta?.lastBackupAt === 'string' ? parsed.meta.lastBackupAt : undefined,
      }

      return {
        ...parsed,
        taskExecutions: this.normalizeTaskExecutions(parsed.taskExecutions),
        dailySummary: this.normalizeDailySummary(parsed.dailySummary),
        meta,
      }
    } catch (error) {
      console.warn('[BackupRestoreService] Failed to parse backup snapshot', backupPath, error)
      throw error
    }
  }

  private async resolveExpectedRevision(monthKey: string, fallbackRevision: number): Promise<number> {
    const logBase = this.plugin.pathManager.getLogDataPath()
    const logPath = normalizePath(`${logBase}/${monthKey}-tasks.json`)
    const file = this.plugin.app.vault.getAbstractFileByPath(logPath)
    if (!(file instanceof TFile)) {
      return Math.max(0, fallbackRevision - 1)
    }

    try {
      const raw = await this.plugin.app.vault.read(file)
      const current = parseTaskLogSnapshot(raw, { throwOnError: true })
      const revision = current.meta?.revision
      return typeof revision === 'number' ? revision : 0
    } catch (error) {
      console.warn('[BackupRestoreService] Failed to read current revision, using fallback revision', monthKey, error)
      return Math.max(0, fallbackRevision - 1)
    }
  }

  private async quarantineDeltaFilesForMonth(
    monthKey: string,
    quarantineId: string,
    lines: ReadonlySet<string>,
    files: QuarantinedDeltaFile[],
  ): Promise<void> {
    const { adapter } = this.plugin.app.vault
    const base = this.plugin.pathManager.getLogDataPath()
    for (const folder of [LOG_INBOX_FOLDER, LOG_INBOX_LEGACY_FOLDER]) {
      const inbox = normalizePath(`${base}/${folder}`)
      for (const originalPath of await this.monthDeltaPaths(inbox, monthKey)) {
        await MonthSyncCoordinator.withInboxLock(monthKey, async () => {
          const content = await this.unlessMissing(originalPath, () => adapter.read(originalPath))
          if (content === null) return
          const retained = lines.size ? content.split(/\r?\n/u).filter(line => lines.has(line)).join('\n') : ''
          const remaining = retained ? retained + '\n' : ''
          if (remaining && remaining === content) return
          const quarantinePath = this.buildQuarantinePath(quarantineId, originalPath)
          await this.ensureParentFolderExists(quarantinePath)
          await adapter.write(quarantinePath, content)
          files.push({ originalPath, quarantinePath, retained: remaining })
          if (remaining) await adapter.write(originalPath, remaining)
          else await this.unlessMissing(originalPath, () => this.trashDelta(originalPath))
        })
      }
    }
  }

  private async monthDeltaPaths(inbox: string, monthKey: string): Promise<Set<string>> {
    const { vault } = this.plugin.app
    const paths = new Set<string>()
    const collect = (path: string) => {
      if (path.endsWith(`/${monthKey}.jsonl`) || path.endsWith(`/${monthKey}.archived.jsonl`)) paths.add(path)
    }
    const root = vault.getAbstractFileByPath(inbox)
    if (root instanceof TFolder) {
      for (const device of root.children) {
        if (!(device instanceof TFolder)) continue
        for (const file of device.children) {
          if (file instanceof TFile) collect(file.path)
        }
      }
    }

    // Reconciliation also sees unindexed files, including the legacy hidden inbox.
    const { adapter } = vault
    if (typeof adapter.list !== 'function') return paths
    const listing = await this.unlessMissing(inbox, () => adapter.list(inbox))
    for (const folder of listing?.folders ?? []) {
      const device = await this.unlessMissing(folder, () => adapter.list(folder))
      for (const path of device?.files ?? []) collect(path)
    }
    return paths
  }

  /** Runs `action`, or returns null when it failed because `path` is confirmed to be gone. */
  private async unlessMissing<T>(path: string, action: () => Promise<T>): Promise<T | null> {
    try {
      return await action()
    } catch (error) {
      if (await this.isConfirmedMissing(path, error)) return null
      throw error
    }
  }

  private async isConfirmedMissing(path: string, error: unknown): Promise<boolean> {
    const adapter = this.plugin.app.vault.adapter as { exists?: (path: string) => Promise<boolean> }
    if (typeof adapter.exists !== 'function') return isMissingPathError(error)
    const { code, message } = error as { code?: unknown; message?: unknown }
    if (ACCESS_FAILURE.test(`${String(code)} ${String(message)}`)) return false
    if (await adapter.exists(path)) return false
    // exists() also answers false when the access itself fails, so that alone proves nothing.
    return isMissingPathError(error) || this.isGoneFromListing(path)
  }

  /** Whether the nearest readable folder above `path`, up to the log folder, no longer lists it. */
  private async isGoneFromListing(path: string): Promise<boolean> {
    if (!path.startsWith(`${normalizePath(this.plugin.pathManager.getLogDataPath())}/`)) return false
    const parent = path.slice(0, path.lastIndexOf('/'))
    const nameOf = (entry: string) => entry.slice(entry.lastIndexOf('/') + 1).toLowerCase()
    try {
      const { files, folders } = await this.plugin.app.vault.adapter.list(parent)
      return ![...files, ...folders].some(entry => nameOf(entry) === nameOf(path))
    } catch {
      return this.isGoneFromListing(parent)
    }
  }

  private async trashDelta(path: string): Promise<void> {
    const { vault, fileManager } = this.plugin.app
    const file = vault.getAbstractFileByPath(path)
    if (file instanceof TFile) await fileManager.trashFile(file)
    else await vault.adapter.trashLocal(path)
  }

  private async restoreQuarantinedDeltaFiles(files: QuarantinedDeltaFile[]): Promise<void> {
    const { adapter } = this.plugin.app.vault
    for (const file of files) {
      try {
        const original = await adapter.read(file.quarantinePath)
        // exists() also answers false when the access itself fails, so it only counts once the read has failed.
        const current = await adapter.read(file.originalPath).catch(async (error: unknown) => {
          if (await this.fileExists(file.originalPath)) throw error
          return ''
        })
        // The retained rows already occur in the copy. Merge only subsequent appends.
        const tail = !current.startsWith(original) && current.startsWith(file.retained)
          ? current.slice(file.retained.length) : current
        const merged = this.mergeRollbackDeltaContent(original, tail)
        if (merged !== current) {
          await this.ensureParentFolderExists(file.originalPath)
          await adapter.write(file.originalPath, merged)
        }
      } catch (error) {
        console.warn('[BackupRestoreService] Failed to restore quarantined delta file', file.quarantinePath, error)
        continue
      }
      await this.cleanupQuarantinedDeltaFiles([file])
    }
  }

  private mergeRollbackDeltaContent(quarantinedContent: string, currentContent: string | null): string {
    if (!currentContent || currentContent.length === 0) {
      return quarantinedContent
    }
    if (quarantinedContent.length === 0) {
      return currentContent
    }
    if (currentContent === quarantinedContent) {
      return currentContent
    }
    // If another writer appended after quarantine, keep the longer observed stream.
    if (currentContent.startsWith(quarantinedContent)) {
      return currentContent
    }
    if (quarantinedContent.startsWith(currentContent)) {
      return quarantinedContent
    }

    const needsSeparator = !quarantinedContent.endsWith('\n') && !currentContent.startsWith('\n')
    return `${quarantinedContent}${needsSeparator ? '\n' : ''}${currentContent}`
  }

  private async cleanupQuarantinedDeltaFiles(files: QuarantinedDeltaFile[]): Promise<void> {
    for (const file of files) {
      try {
        await this.trashDelta(file.quarantinePath)
      } catch (error) {
        console.warn('[BackupRestoreService] Failed to cleanup quarantined delta file after restore', file.quarantinePath, error)
      }
    }
  }

  private createRestoreQuarantineId(monthKey: string): string {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
    return `${monthKey}-${timestamp}`
  }

  private buildQuarantinePath(quarantineId: string, originalPath: string): string {
    const base = normalizePath(this.plugin.pathManager.getLogDataPath())
    const normalizedOriginal = normalizePath(originalPath)
    const relative = normalizedOriginal.startsWith(`${base}/`)
      ? normalizedOriginal.slice(base.length + 1)
      : normalizedOriginal.replace(/[\\/]/g, '_')
    return normalizePath(`${base}/.restore-quarantine/${quarantineId}/${relative}`)
  }

  private async ensureParentFolderExists(path: string): Promise<void> {
    const normalized = normalizePath(path)
    const lastSlash = normalized.lastIndexOf('/')
    if (lastSlash <= 0) {
      return
    }
    const parentPath = normalized.slice(0, lastSlash)
    await this.plugin.pathManager.ensureFolderExists(parentPath)
  }

  private normalizeTaskExecutions(input: unknown): Record<string, TaskLogEntry[]> {
    if (!input || typeof input !== 'object') {
      return {}
    }
    const normalized: Record<string, TaskLogEntry[]> = {}
    for (const [dateKey, entries] of Object.entries(input as Record<string, unknown>)) {
      if (Array.isArray(entries)) {
        normalized[dateKey] = entries.filter((entry): entry is TaskLogEntry => !!entry && typeof entry === 'object')
        continue
      }
      if (!entries || typeof entries !== 'object') {
        normalized[dateKey] = []
        continue
      }

      const asRecord = entries as Record<string, unknown>
      const knownEntryKeys = [
        'instanceId',
        'taskId',
        'taskTitle',
        'taskName',
        'taskPath',
        'startTime',
        'stopTime',
        'durationSec',
        'duration',
        'entryId',
        'deviceId',
        'recordedAt',
      ]
      const hasKnownEntryKey = knownEntryKeys.some((key) => key in asRecord)
      if (hasKnownEntryKey) {
        normalized[dateKey] = [asRecord]
        continue
      }

      const nestedEntries = Object.values(asRecord)
        .filter((value): value is TaskLogEntry => !!value && typeof value === 'object')
      normalized[dateKey] = nestedEntries
      if (normalized[dateKey].length === 0) {
        normalized[dateKey] = []
      }
    }
    return normalized
  }

  private normalizeDailySummary(input: unknown): Record<string, TaskLogSnapshot['dailySummary'][string]> {
    if (!input || typeof input !== 'object') {
      return {}
    }
    const normalized: Record<string, TaskLogSnapshot['dailySummary'][string]> = {}
    for (const [dateKey, summary] of Object.entries(input as Record<string, unknown>)) {
      if (summary && typeof summary === 'object') {
        normalized[dateKey] = summary as TaskLogSnapshot['dailySummary'][string]
      }
    }
    return normalized
  }

  private async clearHeatmapCacheForYear(year: string): Promise<void> {
    const base = this.plugin.pathManager.getLogDataPath()

    // All possible locations of yearly heatmap cache
    const cachePaths = [
      normalizePath(`${base}/${LOG_HEATMAP_FOLDER}/${year}/yearly-heatmap.json`),
      normalizePath(`${base}/${LOG_HEATMAP_LEGACY_FOLDER}/${year}/yearly-heatmap.json`),
    ]

    for (const cachePath of cachePaths) {
      const file = this.plugin.app.vault.getAbstractFileByPath(cachePath)
      if (file && file instanceof TFile) {
        try {
          await this.plugin.app.fileManager.trashFile(file)
        } catch (error) {
          console.warn('[BackupRestoreService] Failed to delete heatmap cache', cachePath, error)
        }
      }
    }
  }

  async getBackupPreview(backupPath: string, targetDate?: string): Promise<BackupPreview> {
    const adapter = this.plugin.app.vault.adapter
    const content = await adapter.read(backupPath)
    const parsed: unknown = JSON.parse(content)
    const snapshot = parsed as TaskLogSnapshot

    // Use today's date if not specified
    const dateKey = targetDate ?? this.formatDateKey(new Date())

    const executionsRecord: Record<string, TaskLogEntry[]> = snapshot.taskExecutions ?? {}
    const entries: TaskLogEntry[] = executionsRecord[dateKey] ?? []

    // Sort by start time
    const sortedEntries = [...entries].sort((a, b) => {
      const aTime = a.startTime ?? ''
      const bTime = b.startTime ?? ''
      return aTime.localeCompare(bTime)
    })

    // Build executions list with time info
    const executions: TaskExecutionPreview[] = sortedEntries.map((entry) => ({
      taskName: entry.taskTitle ?? entry.taskName ?? t('logView.restore.unknownTaskName', '(Unknown)'),
      startTime: entry.startTime ?? '-',
      endTime: entry.stopTime ?? '-',
    }))

    return {
      targetDate: dateKey,
      executions,
    }
  }

  private formatDateKey(date: Date): string {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }

  formatRelativeTime(date: Date, now: Date = new Date()): string {
    const diffMs = now.getTime() - date.getTime()
    const diffMinutes = Math.floor(diffMs / (60 * 1000))
    const diffHours = Math.floor(diffMs / (60 * 60 * 1000))
    const diffDays = Math.floor(diffMs / (24 * 60 * 60 * 1000))

    if (diffMinutes < 60) {
      return t('logView.restore.minutesAgo', `${diffMinutes} min ago`, { count: diffMinutes })
    } else if (diffHours < 24) {
      return t('logView.restore.hoursAgo', `${diffHours} hours ago`, { count: diffHours })
    } else {
      return t('logView.restore.daysAgo', `${diffDays} days ago`, { count: diffDays })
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

  private collectBackupsFromRoot(
    root: TFolder,
    result: Map<string, BackupEntry[]>
  ): void {
    const now = new Date()

    for (const child of root.children) {
      if (!(child instanceof TFolder)) continue

      const monthKey = child.name
      if (!this.isValidMonthKey(monthKey)) continue

      const entries: BackupEntry[] = []

      const taskBackupNames = new Set(
        child.children
          .filter((file): file is TFile => file instanceof TFile && file.extension === 'json' && !isStateBackupPath(file.path))
          .map((file) => file.basename),
      )

      for (const file of child.children) {
        if (!(file instanceof TFile)) continue
        if (file.extension !== 'json') continue

        // A day-state half is restored with its execution-log half, so it is
        // listed on its own only when the set has no execution log.
        const isState = isStateBackupPath(file.path)
        const stamp = isState ? file.basename.replace(/\.state$/u, '') : file.basename
        if (isState && taskBackupNames.has(stamp)) continue

        const timestamp = this.parseTimestampFromFilename(stamp)
        if (!timestamp) continue

        entries.push({
          path: file.path,
          timestamp,
          label: this.formatRelativeTime(timestamp, now),
          monthKey,
        })
      }

      if (entries.length > 0) {
        const existing = result.get(monthKey) ?? []
        result.set(monthKey, [...existing, ...entries])
      }
    }
  }

  private isValidMonthKey(name: string): boolean {
    return /^\d{4}-\d{2}$/.test(name)
  }

  private parseTimestampFromFilename(basename: string): Date | null {
    // Filename format: 2025-12-08T14-30-00-000Z
    // Need to convert back to ISO format: 2025-12-08T14:30:00.000Z
    try {
      // Replace hyphens back to colons and dots in the time portion
      const isoString = basename
        .replace(/^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, '$1:$2:$3.$4Z')

      const date = new Date(isoString)
      if (isNaN(date.getTime())) return null
      return date
    } catch {
      return null
    }
  }
}
