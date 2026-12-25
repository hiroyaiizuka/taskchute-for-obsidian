import { normalizePath, TFile, TFolder } from 'obsidian'
;
import type { TaskChutePluginLike } from '@/types';
import type { TaskInstance } from '@/types';
import { DeviceIdentityService } from '@/services/DeviceIdentityService';
import { projectLogFields, refreshTaskProject } from '@/features/project/taskProject';
import {
  createEmptyTaskLogSnapshot,
  parseTaskLogSnapshot,
} from '@/utils/executionLogUtils';
import { listFilesInFolder } from '@/utils/vaultFiles';
import type { TaskLogEntry } from '@/types/ExecutionLog';
import {
  ExecutionLogDeltaWriter,
  type ExecutionLogDeltaOperation,
  type ExecutionLogDeltaPayloadEntry,
  type ExecutionLogDeltaRecord,
} from './ExecutionLogDeltaWriter';
import { RecordsRebuilder, type RecordsRebuildStats } from './RecordsRebuilder';
import { LogReconciler } from './LogReconciler';
import { MonthSyncCoordinator } from './MonthSyncCoordinator';
import {
  parseDeltaFilePath,
  resolveEffectiveRenameTargetsForMonth,
  type DeltaFileSource,
  type EffectiveRenameTarget,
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

export class ExecutionLogService {
  private readonly deviceIdentity: DeviceIdentityService;
  private readonly deltaWriter: ExecutionLogDeltaWriter;
  private readonly logReconciler: LogReconciler;
  private readonly recordsRebuilder: RecordsRebuilder;
  private reconcilePromise: Promise<void> | null = null;
  private reconcilePending = false;

  private executedCache: { signature: string; paths: Set<string> } | null = null;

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

  async saveTaskLog(inst: TaskInstance, durationSec: number, options?: { preserveProject?: boolean }): Promise<void> {
    if (!inst.startTime || !inst.stopTime) return;
    const deviceId = await this.deviceIdentity.getOrCreateDeviceId();
    const start = new Date(inst.startTime);
    const monthKey = this.getMonthKey(start);
    const dateKey = this.getDateKey(start);
    const wasLinked = !!inst.task.projectPath;
    const verified = !options?.preserveProject &&
      await refreshTaskProject({ app: this.plugin.app, plugin: this.plugin }, inst.task);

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
      deviceId,
    };

    await this.appendDeltaRecord({ monthKey, dateKey, entry: exec });
    this.enqueueReconcile();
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

  async renameTaskPath(oldPath: string, newPath: string): Promise<void> {
    const normalizedOld = typeof oldPath === 'string' ? oldPath.trim() : '';
    const normalizedNew = typeof newPath === 'string' ? newPath.trim() : '';
    if (!normalizedOld || !normalizedNew || normalizedOld === normalizedNew) {
      return;
    }

    await MonthSyncCoordinator.withRenameLock(() => this.renameLogEntries(normalizedOld, normalizedNew));
  }

  /** Skips a file it cannot read, or fails on it when asked for a single month, unless the file is gone. */
  private async readRenameTargets(normalizedOld: string, seen: Map<string, boolean>, month?: string): Promise<Map<string, EffectiveRenameTarget[]>> {
    const snapshotsByMonth = new Map<string, MonthSnapshotSource>();
    const logBase = this.plugin.pathManager.getLogDataPath();
    const files = this.collectLogFiles();
    for (const file of files) {
      if (month && normalizePath(file.path) !== normalizePath(`${logBase}/${month}-tasks.json`)) continue;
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
        if (month && !isMissingPathError(error)) throw error;
        console.warn('[ExecutionLogService] Failed to rename task path in log', file.path, error);
      }
    }

    const deltasByMonth = new Map<string, DeltaFileSource[]>();
    const deltaFiles = new Set([...(await this.collectDeltaFiles()), ...seen.keys()]);
    for (const deltaPath of deltaFiles) {
      const { monthKey, deviceId, isArchived } = parseDeltaFilePath(deltaPath);
      if (!monthKey || (month && monthKey !== month)) {
        continue;
      }
      const records = await this.readDeltaRecords(deltaPath, seen, !!month);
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

    const targetsByMonth = new Map<string, EffectiveRenameTarget[]>();
    for (const monthKey of allMonths) {
      const targets = resolveEffectiveRenameTargetsForMonth(
        snapshotsByMonth.get(monthKey),
        deltasByMonth.get(monthKey) ?? [],
        normalizedOld,
      );
      if (targets.length > 0) targetsByMonth.set(monthKey, targets);
    }
    return targetsByMonth;
  }

  private async renameLogEntries(normalizedOld: string, normalizedNew: string): Promise<void> {
    // Each delta, and whether every read found it missing. One that was there may hold a newer comment, so its month must wait.
    const seen = new Map<string, boolean>();
    // Read each month again just before its rows, so that a save made since is not put back.
    const readAgain = async (monthKey: string) => {
      const targets = (await this.readRenameTargets(normalizedOld, seen, monthKey)).get(monthKey) ?? [];
      return targets.map((target) => {
        const updatedEntry: TaskLogEntry = {
          ...target.entry,
          taskPath: normalizedNew,
        };
        delete updatedEntry.entryId;
        delete updatedEntry.deviceId;
        delete updatedEntry.recordedAt;
        return { monthKey, dateKey: target.dateKey, entry: updatedEntry };
      });
    };

    let appended = 0;
    const months = [...(await this.readRenameTargets(normalizedOld, seen)).keys()];
    for (const [index, monthKey] of months.entries()) {
      try {
        appended += await this.deltaWriter.append(monthKey, () => readAgain(monthKey), normalizedOld);
      } catch (error) {
        if (months.indexOf(monthKey) === index) months.push(monthKey); // Try once more after the other months.
        console.warn('[ExecutionLogService] Failed to rename task path in log', monthKey, error);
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
    const normalized = taskPath.trim();
    for (const file of this.collectLogFiles()) {
      if ((await this.readLoggedTaskPaths(file)).has(normalized)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Every task path with at least one execution, read in one pass over the
   * logs. Reuses the last answer while no log file has changed.
   */
  async executedTaskPaths(): Promise<Set<string>> {
    const files = this.collectLogFiles();
    const signature = files.map((file) => `${file.path}:${file.stat?.mtime ?? 0}`).join('|');
    if (this.executedCache && this.executedCache.signature === signature) {
      return new Set(this.executedCache.paths);
    }
    const paths = new Set<string>();
    for (const file of files) {
      for (const path of await this.readLoggedTaskPaths(file)) paths.add(path);
    }
    this.executedCache = { signature, paths };
    return new Set(paths);
  }

  /** The task paths one log file has executions for; empty when it can't be read. */
  private async readLoggedTaskPaths(file: TFile): Promise<Set<string>> {
    const paths = new Set<string>();
    try {
      const raw = await this.plugin.app.vault.read(file);
      if (!raw) return paths;
      const snapshot = parseTaskLogSnapshot(raw);
      for (const entries of Object.values(snapshot.taskExecutions)) {
        if (!Array.isArray(entries)) continue;
        for (const entry of entries) {
          if (entry && typeof entry === 'object' && typeof entry.taskPath === 'string' && entry.taskPath) {
            paths.add(entry.taskPath);
          }
        }
      }
    } catch (error) {
      console.warn('[ExecutionLogService] Failed to inspect log file', file.path, error);
    }
    return paths;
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
    const logBase = this.plugin.pathManager.getLogDataPath();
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
    const logBase = this.plugin.pathManager.getLogDataPath();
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

  private async readDeltaRecords(path: string, seen: Map<string, boolean>, strict: boolean): Promise<ExecutionLogDeltaRecord[]> {
    const adapter = this.plugin.app.vault.adapter as
      | { read?: (path: string) => Promise<string> }
      | undefined;
    if (!adapter || typeof adapter.read !== 'function') {
      return [];
    }
    const missingSoFar = seen.get(path) ?? !strict;
    seen.set(path, false);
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
      if (missingSoFar && isMissingPathError(error)) seen.set(path, true);
      else if (strict) throw error;
      console.warn('[ExecutionLogService] Failed to read delta file', path, error);
      return [];
    }
  }

  private async appendDeltaRecord(payload: {
    monthKey: string;
    dateKey: string;
    entry: ExecutionLogDeltaPayloadEntry;
    operation?: ExecutionLogDeltaOperation;
  }): Promise<void> {
    try {
      await this.deltaWriter.appendEntry({
        monthKey: payload.monthKey,
        dateKey: payload.dateKey,
        entry: payload.entry,
        operation: payload.operation,
      });
    } catch (error) {
      console.warn('[ExecutionLogService] Failed to append delta record', error);
    }
  }

  private enqueueReconcile(): void {
    if (this.reconcilePromise) {
      this.reconcilePending = true;
      return;
    }
    this.reconcilePromise = this.logReconciler
      .reconcilePendingDeltas()
      .then(() => { /* return void */ })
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
