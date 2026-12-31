import { forgetRun, rememberRun, type RenameMatch } from '@/services/observedRename'
import { normalizePath, TFile, TFolder } from 'obsidian'
;
import type { TaskChutePluginLike } from '@/types';
import type { TaskInstance } from '@/types';
import { DeviceIdentityService } from '@/services/DeviceIdentityService';
import type { PathService } from '@/services/PathService';
import { readEstimateMinutes } from '@/features/estimate/estimateMinutes';
import { projectLogFields, refreshTaskProject } from '@/features/project/taskProject';
import {
  createEmptyTaskLogSnapshot,
  isExecutionLogEntryCompleted,
  parseTaskLogSnapshot,
} from '@/utils/executionLogUtils';
import { listFilesInFolder } from '@/utils/vaultFiles';
import type { TaskLogEntry } from '@/types/ExecutionLog';
import {
  ExecutionLogDeltaWriter,
  type ExecutionLogDeltaOperation,
  type StopDestination,
  type ExecutionLogDeltaPayloadEntry,
  type ExecutionLogDeltaRecord,
} from './ExecutionLogDeltaWriter';
import { RecordsRebuilder, type RecordsRebuildStats } from './RecordsRebuilder';
import { LogReconciler } from './LogReconciler';
import { MonthSyncCoordinator } from './MonthSyncCoordinator';
import {
  buildExecutionEntryKey,
  parseDeltaFilePath,
  resolveEffectiveRenameTargetsForMonth,
  type DeltaFileSource,
  type MonthSnapshotSource,
} from './ExecutionLogRenameResolver';
import { LOG_INBOX_FOLDER, LOG_INBOX_LEGACY_FOLDER } from '../constants';
import { isMissingPathError } from '@/utils/missingPath';

/**
 * The daily total each plugin last wrote, kept per plugin rather than per
 * service. Every TaskChute view builds its own service, so a cache on the
 * service let a freshly opened view write the same total again. A host that
 * rebuilds the view whenever a note changes (Hearth's plugin-view card) then
 * looped: the write changed a note, the note change rebuilt the view, and the
 * new view wrote again (LEV-408).
 */
const summaryTotalsWritten = new WeakMap<TaskChutePluginLike, Map<string, number>>();

function summaryTotalsFor(plugin: TaskChutePluginLike): Map<string, number> {
  let totals = summaryTotalsWritten.get(plugin);
  if (!totals) {
    totals = new Map<string, number>();
    summaryTotalsWritten.set(plugin, totals);
  }
  return totals;
}

/** One execution of a task as the logs have it. */
export interface LoggedRun {
  taskId?: string;
  /** The day of its list, `YYYY-MM-DD`. */
  date: string;
  /** `HH:mm:ss`, or empty when the entry has none. */
  start: string;
  stop: string;
  completed: boolean;
  instanceId?: string;
  /** What was written about it afterwards. */
  comment?: string;
  /** Its ratings, 1 to 5; 0 or none when not rated. */
  focusLevel?: number;
  energyLevel?: number;
}

export class ExecutionLogService {
  private readonly deviceIdentity: DeviceIdentityService;
  private readonly deltaWriter: ExecutionLogDeltaWriter;
  private readonly logReconciler: LogReconciler;
  private readonly recordsRebuilder: RecordsRebuilder;
  private reconcilePromise: Promise<void> | null = null;
  private reconcilePending = false;

  private runsCache: { signature: string; runs: Map<string, LoggedRun[]> } | null = null;

  constructor(private plugin: TaskChutePluginLike) {
    this.deviceIdentity = new DeviceIdentityService(plugin);
    this.deltaWriter = new ExecutionLogDeltaWriter(plugin, this.deviceIdentity);
    this.logReconciler = new LogReconciler(plugin);
    this.recordsRebuilder = new RecordsRebuilder(plugin);
    this.enqueueReconcile();
  }

  private toHMS(d: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  private getMonthKey(date: Date): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
  }

  private getDateKey(date: Date): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  private resolveTaskTitle(inst: TaskInstance): string {
    const candidates = [inst.executedTitle, inst.task.displayTitle, inst.task.name];
    for (const candidate of candidates) {
      if (typeof candidate === 'string') {
        const trimmed = candidate.trim();
        if (trimmed.length > 0) {
          return trimmed;
        }
      }
    }
    return 'Untitled task';
  }

  async saveTaskLog(inst: TaskInstance, durationSec: number, options?: { preserveProject?: boolean; stop?: StopDestination; timeEdit?: (paths: TaskChutePluginLike['pathManager']) => (() => void) | undefined }): Promise<void> {
    if (!inst.startTime || !inst.stopTime) return;
    const confirmed = options?.timeEdit?.(this.plugin.pathManager)
    const deviceId = await this.deviceIdentity.getOrCreateDeviceId();
    const start = new Date(inst.startTime);
    const monthKey = this.getMonthKey(start);
    const dateKey = this.getDateKey(start);
    const wasLinked = !!inst.task.projectPath || !!options?.stop?.unlinked;
    const verified = options?.stop ? wasLinked : !options?.preserveProject &&
      await refreshTaskProject({ app: this.plugin.app, plugin: this.plugin }, inst.task);

    // Editing a finished run keeps the estimate it was finished with.
    if (!options?.preserveProject) inst.estimatedMinutes = readEstimateMinutes(inst) ?? undefined;

    const exec: TaskLogEntry = {
      ...(verified && (wasLinked || inst.task.projectPath) ? projectLogFields(inst.task) : {}),
      taskTitle: this.resolveTaskTitle(inst),
      taskPath: inst.task.path,
      taskId: inst.task.taskId,
      instanceId: inst.instanceId,
      slotKey: inst.slotKey,
      startTime: this.toHMS(start),
      stopTime: this.toHMS(inst.stopTime),
      durationSec,
      ...(inst.estimatedMinutes !== undefined ? { estimatedMinutes: inst.estimatedMinutes } : {}),
      deviceId,
    };

    const appended = await this.appendDeltaRecord({ monthKey, dateKey, entry: exec }, undefined, options?.stop);
    if (appended && confirmed && this.plugin.app.vault.adapter) confirmed()
    if (options?.stop && ((this.plugin.pathManager as Partial<PathService>).canVerify?.() === false ||
        this.plugin.pathManager.peekGroupFolderPath?.('log') !== options.stop.base)) return;
    this.enqueueReconcile();
    if (!appended && confirmed && exec.instanceId) {
      // The adapter can reject after writing. Only follow the edit if it reached this run.
      const saved = await this.loggedEntry(exec.instanceId, start).catch(() => null)
      if (saved && saved.taskId === exec.taskId && saved.taskPath === exec.taskPath &&
          saved.startTime === exec.startTime && saved.stopTime === exec.stopTime && saved.durationSec === durationSec) {
        confirmed()
      }
    }
  }

  /** A run's record as it is in the log of the day it started; null when there is none to read. */
  async loggedEntry(instanceId: string, startTime: Date): Promise<TaskLogEntry | null> {
    await this.ensureReconciled();
    const path = `${this.plugin.pathManager.getLogDataPath()}/${this.getMonthKey(startTime)}-tasks.json`;
    const file = this.plugin.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return null;
    const entries = parseTaskLogSnapshot(await this.plugin.app.vault.read(file)).taskExecutions[this.getDateKey(startTime)];
    return Array.isArray(entries) ? entries.find((entry) => entry.instanceId === instanceId) ?? null : null;
  }

  /** Writes a record taken out of the log back, as the latest change of it. */
  async restoreEntry(entry: TaskLogEntry, startTime: Date): Promise<void> {
    const restored = { ...entry };
    delete restored.entryId;
    delete restored.deviceId;
    delete restored.recordedAt;
    await this.appendCommentDelta(this.getDateKey(startTime), restored);
    await this.ensureReconciled();
  }

  async appendCommentDelta(dateKey: string, entry: TaskLogEntry): Promise<void> {
    if (!dateKey || typeof dateKey !== 'string') {
      return;
    }
    const [year, month] = dateKey.split('-');
    if (!year || !month) {
      return;
    }
    const monthKey = `${year}-${month}`;
    await this.appendDeltaRecord({ monthKey, dateKey, entry, operation: 'upsert' });
    this.enqueueReconcile();
  }

  async rebuildFromRecords(): Promise<RecordsRebuildStats> {
    const stats = await this.recordsRebuilder.rebuildAllFromRecords();
    await this.ensureReconciled();
    return stats;
  }

  async removeTaskLogForInstanceOnDate(
    instanceId: string,
    dateKey: string,
    taskId?: string,
    taskPath?: string,
  ): Promise<void> {
    if (!instanceId && !taskId) {
      return
    }
    try {
      const [y, m] = dateKey.split('-')
      const monthKey = `${y}-${m}`
      const entry: TaskLogEntry = {}
      if (instanceId) {
        entry.instanceId = instanceId
      }
      if (taskId) {
        entry.taskId = taskId
      }
      if (taskPath) {
        entry.taskPath = taskPath
      }

      await this.appendDeltaRecord({
        monthKey,
        dateKey,
        entry,
        operation: 'delete',
      })
      this.enqueueReconcile()
    } catch (error) {
      console.warn('[ExecutionLogService] Failed to remove task log entry', error)
    }
  }

  async renameTaskPath(oldPath: string, newPath: string, matches?: RenameMatch): Promise<void> {
    const normalizedOld = typeof oldPath === 'string' ? oldPath.trim() : '';
    const normalizedNew = typeof newPath === 'string' ? newPath.trim() : '';
    if (!normalizedOld || !normalizedNew || normalizedOld === normalizedNew) {
      return;
    }

    await MonthSyncCoordinator.withRenameLock(() => this.renameLogEntries(normalizedOld, normalizedNew, matches));
  }

  private async renameLogEntries(normalizedOld: string, normalizedNew: string, matches?: RenameMatch): Promise<void> {
    const snapshotsByMonth = new Map<string, MonthSnapshotSource>();
    const logBase = this.plugin.pathManager.getLogDataPath();
    const files = this.collectLogFiles();
    for (const file of files) {
      try {
        const raw = await this.plugin.app.vault.read(file);
        const snapshot = raw ? parseTaskLogSnapshot(raw) : createEmptyTaskLogSnapshot();
        let hasMetaInRaw = false;
        if (raw) {
          try {
            const rawParsed = JSON.parse(raw) as { meta?: unknown };
            hasMetaInRaw = rawParsed.meta !== undefined && rawParsed.meta !== null;
          } catch {
            hasMetaInRaw = false;
          }
        }
        const monthKey = (file.path.split('/').pop() ?? '').replace(/-tasks\.json$/, '');
        // The reconciler reads only the month's file at the top of the log
        // folder; a copy in a subfolder must not stand in for it.
        if (monthKey && normalizePath(file.path) === normalizePath(`${logBase}/${monthKey}-tasks.json`)) {
          snapshotsByMonth.set(monthKey, { monthKey, snapshot, hasMetaInRaw });
        }
      } catch (error) {
        console.warn('[ExecutionLogService] Failed to rename task path in log', file.path, error);
      }
    }

    const deltasByMonth = new Map<string, DeltaFileSource[]>();
    const deltaFiles = await this.collectDeltaFiles();
    for (const deltaPath of deltaFiles) {
      const { monthKey, deviceId, isArchived } = parseDeltaFilePath(deltaPath);
      if (!monthKey) {
        continue;
      }
      const records = await this.readDeltaRecords(deltaPath);
      const list = deltasByMonth.get(monthKey);
      const source: DeltaFileSource = {
        filePath: deltaPath,
        monthKey,
        deviceId,
        isArchived,
        records,
      };
      if (list) {
        list.push(source);
      } else {
        deltasByMonth.set(monthKey, [source]);
      }
    }

    const allMonths = new Set<string>([
      ...snapshotsByMonth.keys(),
      ...deltasByMonth.keys(),
    ]);

    let appended = 0;
    const renamedKeys = new Set<string>();
    for (const monthKey of allMonths) {
      const targets = resolveEffectiveRenameTargetsForMonth(
        snapshotsByMonth.get(monthKey),
        deltasByMonth.get(monthKey) ?? [],
        normalizedOld,
      );
      for (const target of targets) {
        const isCurrent = () => !matches || matches(target.entry.taskId, target.dateKey, target.entry.instanceId)
        if (!isCurrent()) continue;
        const key = this.buildRenameKey(target.dateKey, target.entry);
        if (renamedKeys.has(key)) {
          continue;
        }
        const targetMonthKey = target.dateKey.slice(0, 7);
        const updatedEntry: TaskLogEntry = {
          ...target.entry,
          taskPath: normalizedNew,
        };
        delete updatedEntry.entryId;
        delete updatedEntry.deviceId;
        delete updatedEntry.recordedAt;

        await this.appendDeltaRecord({
          monthKey: targetMonthKey,
          dateKey: target.dateKey,
          entry: updatedEntry,
          operation: 'upsert',
        }, 'rename', matches ? { base: logBase, isCurrent } : undefined);
        renamedKeys.add(key);
        appended += 1;
      }
    }

    if (appended > 0) {
      this.enqueueReconcile();
    }
  }

  async hasExecutionHistory(taskPath: string): Promise<boolean> {
    if (!taskPath || !taskPath.trim()) {
      return false;
    }
    return (await this.loggedRuns()).has(taskPath.trim());
  }

  /**
   * Every execution by its task's path, read in one pass over the logs.
   * Reuses the last answer while no log file has changed.
   */
  async loggedRuns(): Promise<ReadonlyMap<string, readonly LoggedRun[]>> {
    const files = this.collectLogFiles();
    const signature = files.map((file) => `${file.path}:${file.stat?.mtime ?? 0}`).join('|');
    if (this.runsCache && this.runsCache.signature === signature) return this.runsCache.runs;
    const runs = new Map<string, LoggedRun[]>();
    let complete = true;
    for (const file of files) complete = (await this.readLoggedRuns(file, runs)) && complete;
    // One that could not be read this time is tried again next time.
    if (complete) this.runsCache = { signature, runs };
    return runs;
  }

  /** Adds one log file's executions to `runs`; false when it can't be read. */
  private async readLoggedRuns(file: TFile, runs: Map<string, LoggedRun[]>): Promise<boolean> {
    try {
      const raw = await this.plugin.app.vault.read(file);
      if (!raw) return true;
      const snapshot = parseTaskLogSnapshot(raw);
      for (const [date, entries] of Object.entries(snapshot.taskExecutions)) {
        if (!Array.isArray(entries)) continue;
        for (const entry of entries) {
          if (!entry || typeof entry !== 'object' || typeof entry.taskPath !== 'string' || !entry.taskPath) continue;
          const run: LoggedRun = {
            ...(entry.taskId ? { taskId: entry.taskId } : {}),
            date,
            start: typeof entry.startTime === 'string' ? entry.startTime : '',
            stop: typeof entry.stopTime === 'string' ? entry.stopTime : '',
            completed: isExecutionLogEntryCompleted(entry),
            instanceId: entry.instanceId,
            comment: typeof entry.executionComment === 'string' ? entry.executionComment.trim() : '',
            focusLevel: entry.focusLevel,
            energyLevel: entry.energyLevel,
          };
          const known = runs.get(entry.taskPath);
          if (known) known.push(run);
          else runs.set(entry.taskPath, [run]);
        }
      }
      return true;
    } catch (error) {
      console.warn('[ExecutionLogService] Failed to inspect log file', file.path, error);
      return false;
    }
  }

  async updateDailySummaryTotals(dateKey: string, totalTasks: number): Promise<void> {
    if (!dateKey || typeof dateKey !== 'string') {
      return;
    }
    const [year, month] = dateKey.split('-');
    if (!year || !month) {
      return;
    }
    if (!Number.isFinite(totalTasks)) {
      return;
    }
    if (
      this.plugin.pathManager.peekGroupFolderPath &&
      (this.plugin.pathManager.peekGroupFolderPath('log') === null ||
        this.plugin.pathManager.peekGroupFolderPath('task') === null)
    ) {
      return;
    }

    const written = summaryTotalsFor(this.plugin);
    if (written.get(dateKey) === totalTasks) {
      return;
    }
    written.set(dateKey, totalTasks);

    const monthKey = `${year}-${month}`;
    await this.appendDeltaRecord({
      monthKey,
      dateKey,
      entry: { summary: { totalTasks } },
      operation: 'summary',
    });
    this.enqueueReconcile();
  }

  private collectLogFiles(): TFile[] {
    const logBase = this.plugin.pathManager.peekGroupFolderPath
      ? this.plugin.pathManager.peekGroupFolderPath('log')
      : this.plugin.pathManager.getLogDataPath();
    if (!logBase) return [];
    const suffix = '-tasks.json';
    const files = listFilesInFolder(this.plugin.app, logBase, { suffix });
    if (files.length > 0) {
      return files;
    }

    const seen = new Set<string>();
    const now = new Date();
    for (let i = 0; i < 12; i += 1) {
      const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const monthKey = this.getMonthKey(date);
      const path = `${logBase}/${monthKey}${suffix}`;
      if (seen.has(path)) {
        continue;
      }
      seen.add(path);
      const abstract = this.plugin.app.vault.getAbstractFileByPath(path);
      if (abstract && abstract instanceof TFile) {
        files.push(abstract);
      }
    }
    return files;
  }

  private async collectDeltaFiles(): Promise<string[]> {
    const logBase = this.plugin.pathManager.peekGroupFolderPath
      ? this.plugin.pathManager.peekGroupFolderPath('log')
      : this.plugin.pathManager.getLogDataPath();
    if (!logBase) return [];
    const inboxPaths = [
      normalizePath(`${logBase}/${LOG_INBOX_FOLDER}`),
      normalizePath(`${logBase}/${LOG_INBOX_LEGACY_FOLDER}`),
    ];
    const files = new Set<string>();

    for (const inboxPath of inboxPaths) {
      const root = this.plugin.app.vault.getAbstractFileByPath(inboxPath);
      if (!root || !(root instanceof TFolder)) {
        continue;
      }
      for (const deviceFolder of root.children) {
        if (!(deviceFolder instanceof TFolder)) continue;
        for (const child of deviceFolder.children) {
          if (!(child instanceof TFile)) continue;
          if (!child.path.endsWith('.jsonl')) continue;
          files.add(normalizePath(child.path));
        }
      }
    }

    const adapter = this.plugin.app.vault.adapter as
      | { list?: (path: string) => Promise<{ files: string[]; folders: string[] }> }
      | undefined;
    if (adapter && typeof adapter.list === 'function') {
      for (const inboxPath of inboxPaths) {
        try {
          const listing = await adapter.list(inboxPath);
          const folders = listing.folders ?? [];
          for (const folder of folders) {
            try {
              const inner = await adapter.list(folder);
              const innerFiles = inner.files ?? [];
              for (const filePath of innerFiles) {
                if (filePath.endsWith('.jsonl')) {
                  files.add(normalizePath(filePath));
                }
              }
            } catch (error) {
              console.warn('[ExecutionLogService] Failed to list delta device folder', folder, error);
            }
          }
        } catch (error) {
          // No inbox yet means no deltas, not a failure.
          if (!isMissingPathError(error)) {
            console.warn('[ExecutionLogService] Failed to list delta inbox', inboxPath, error);
          }
        }
      }
    }

    return Array.from(files);
  }

  private async readDeltaRecords(path: string): Promise<ExecutionLogDeltaRecord[]> {
    const adapter = this.plugin.app.vault.adapter as
      | { read?: (path: string) => Promise<string> }
      | undefined;
    if (!adapter || typeof adapter.read !== 'function') {
      return [];
    }
    try {
      const content = await adapter.read(path);
      if (!content) {
        return [];
      }
      const lines = content.split(/\r?\n/).filter((line) => line.trim().length > 0);
      const records: ExecutionLogDeltaRecord[] = [];
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line) as ExecutionLogDeltaRecord;
          records.push(parsed);
        } catch (error) {
          console.warn('[ExecutionLogService] Failed to parse delta line', path, error);
        }
      }
      return records;
    } catch (error) {
      console.warn('[ExecutionLogService] Failed to read delta file', path, error);
      return [];
    }
  }

  private buildRenameKey(dateKey: string, entry: TaskLogEntry): string {
    return buildExecutionEntryKey(dateKey, entry);
  }

  private async appendDeltaRecord(payload: {
    monthKey: string;
    dateKey: string;
    entry: ExecutionLogDeltaPayloadEntry;
    operation?: ExecutionLogDeltaOperation;
  }, source?: 'rename', stop?: StopDestination): Promise<boolean> {
    try {
      await this.deltaWriter.appendEntry({
        monthKey: payload.monthKey,
        dateKey: payload.dateKey,
        entry: payload.entry,
        operation: payload.operation,
      }, source, stop);
      if (stop && 'instanceId' in payload.entry && payload.entry.instanceId) {
        const { instanceId, taskId } = payload.entry
        if (taskId) forgetRun(this.plugin.app, payload.dateKey, instanceId)
        else if (stop.startedFile) rememberRun(this.plugin, stop.startedFile, payload.dateKey, instanceId, stop.base, stop.isCurrent)
      }
      return true
    } catch (error) {
      console.warn('[ExecutionLogService] Failed to append delta record', error);
      return false
    }
  }

  private enqueueReconcile(): void {
    if (this.plugin.app?.workspace?.layoutReady === false) return;
    const paths: Partial<PathService> = this.plugin.pathManager;
    const held = paths?.peekGroupFolderPath?.('log') === null;
    if (held && (paths.hasConflictingFolders?.('log') || typeof paths.verifyGroupFolderPath !== 'function')) return;
    if (this.reconcilePromise) {
      this.reconcilePending = true;
      return;
    }
    this.reconcilePromise = (async () => {
      if (held && (await paths.verifyGroupFolderPath?.('log')) === null) return;
      await this.logReconciler.reconcilePendingDeltas();
    })()
      .catch((error) => {
        console.warn('[ExecutionLogService] Failed to reconcile logs', error);
      })
      .finally(() => {
        this.reconcilePromise = null;
        if (this.reconcilePending) {
          this.reconcilePending = false;
          this.enqueueReconcile();
        }
      });
  }

  async ensureReconciled(): Promise<void> {
    if (!this.reconcilePromise) {
      this.enqueueReconcile();
    }
    while (this.reconcilePromise) {
      try {
        await this.reconcilePromise;
      } catch {
        // already logged in enqueueReconcile
        break;
      }
    }
  }
}
