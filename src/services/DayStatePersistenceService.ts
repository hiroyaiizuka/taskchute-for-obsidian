import { Notice, TFile } from 'obsidian'
;
import type { TaskChutePluginLike } from '../types';
import { DayState, MonthlyDayStateFile, HiddenRoutine } from '../types';
import { renamePathsInMonthlyState } from './dayState/pathRename';
import { SectionConfigService } from './SectionConfigService';
import { listFilesInFolder } from '../utils/vaultFiles';
import {
  mergeDeletedInstances,
  mergeDuplicatedInstances,
  mergeHiddenRoutines,
  mergeOrders,
  mergeRecipeProgress,
  mergeSlotOverrides,
  isDeleted as isDeletedEntry,
  isLegacyDeletionEntry,
} from './dayState/conflictResolver';
import { mergeDayComments, normalizeDayComments } from './dayState/comments';
import { DayStateUnreadableError } from './dayState/DayStateUnreadableError';
import { t } from '../i18n';
import {
  type BackupClaim,
  claimBackup,
  readIfExists,
  tasksLogPath,
  writeMonthBackupSet,
} from '@/features/log/services/MonthBackupSet';

const DAY_STATE_VERSION = '1.0';
const LOCAL_WRITE_TTL_MS = 5000;
const MAX_HASHES_PER_PATH = 5;

/** djb2 hash for fast content hashing */
function computeContentHash(content: string): string {
  let hash = 5381;
  for (let i = 0; i < content.length; i++) {
    hash = ((hash << 5) + hash + content.charCodeAt(i)) | 0;
  }
  return hash.toString(36);
}

function cloneDayState(state: DayState): DayState {
  return JSON.parse(JSON.stringify(state)) as DayState;
}

function cloneMonthlyState(state: MonthlyDayStateFile): MonthlyDayStateFile {
  return JSON.parse(JSON.stringify(state)) as MonthlyDayStateFile;
}

function createEmptyDayState(): DayState {
  return {
    hiddenRoutines: [],
    deletedInstances: [],
    duplicatedInstances: [],
    slotOverrides: {},
    orders: {},
  };
}

function isOrderKeyCompatibleWithSections(orderKey: string, sectionConfig: SectionConfigService): boolean {
  const sepIdx = orderKey.indexOf('::');
  if (sepIdx < 0) return true;
  const slotPart = orderKey.slice(sepIdx + 2);
  if (!slotPart || slotPart === 'none') return true;
  return sectionConfig.isValidSlotKey(slotPart);
}

function parseIsoTimestamp(value?: string): number | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined;
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    return undefined;
  }
  return parsed;
}

const SKIPPED_WRITE_NOTICE_INTERVAL_MS = 10_000;

type MonthFileRead =
  | { kind: 'missing' }
  | { kind: 'empty' }
  | { kind: 'unreadable'; error: unknown }
  | { kind: 'parsed'; month: MonthlyDayStateFile; raw: string };

/**
 * What every handle on the day state files shares: the months read, the
 * empty months handed out for a month read unreadable, the writes of each
 * month, and the plugin's own recent writes.
 */
interface SharedDayStateFiles {
  cache: Map<string, MonthlyDayStateFile>;
  /** Last successful write, for merging only if a failed load invalidates the mutable month. */
  committed: Map<string, { payload: string; pendingSince?: number }>;
  /** A failed load can leave every view that already holds days of this month out of date. */
  readFailures: Map<string, number>;
  /** Content hashes of recent local writes, keyed by file path */
  recentLocalWriteHashes: Map<string, { hashes: Map<string, number>; timestamp: number }>;
  provisionalMonths: Map<string, MonthlyDayStateFile>;
  monthWrites: Map<string, Promise<void>>;
  /** Counts the renames written: a month read before one still holds the old name. */
  renames: number;
  /** Renames being written, oldest first, each with the months whose file still holds the old name. */
  renaming: Set<{ from: string; to: string; months: Set<string> }>;
  /** The months being saved: a rename must reach them though a reload dropped them from the cache. */
  writing: Set<{ month: MonthlyDayStateFile }>;
}

export class DayStatePersistenceService {
  private plugin: TaskChutePluginLike;
  private readonly shared: SharedDayStateFiles;
  private cache: SharedDayStateFiles['cache'];
  private recentLocalWriteHashes: SharedDayStateFiles['recentLocalWriteHashes'];
  /** Only this view's own merge or reload brings its cached days up to date. */
  private readonly monthReads = new Map<string, { generation: number; lastNotice?: number }>();
  private readonly rejectedSnapshots = new WeakSet<DayState>();
  /** The month now read again; it redraws the list, so any other change waits for it too. */
  private recovery: Promise<void> | undefined;
  /**
   * The empty month handed out for a month read unreadable (or empty), shared
   * by every load until the file reads whole or a save lands, so two saves
   * made at once both keep their day. A reload (`clearCache`) keeps it, for
   * a save may still be checking the file before writing it.
   */
  private provisionalMonths: SharedDayStateFiles['provisionalMonths'];
  /** The write of each month now running or waiting, so writes of a month run in order. */
  private monthWrites: SharedDayStateFiles['monthWrites'];

  constructor(
    plugin: TaskChutePluginLike,
    shared: SharedDayStateFiles = {
      cache: new Map(),
      committed: new Map(),
      readFailures: new Map(),
      recentLocalWriteHashes: new Map(),
      provisionalMonths: new Map(),
      monthWrites: new Map(),
      renames: 0,
      renaming: new Set(),
      writing: new Set(),
    },
  ) {
    this.plugin = plugin;
    this.shared = shared;
    this.cache = shared.cache;
    this.recentLocalWriteHashes = shared.recentLocalWriteHashes;
    this.provisionalMonths = shared.provisionalMonths;
    this.monthWrites = shared.monthWrites;
  }

  /**
   * A handle for one view's day caches. It shares everything in
   * `SharedDayStateFiles`, so two views saving into one month at once both
   * keep their day, and keeps its own unreadable months, so another view's
   * reload or merge never frees a month this view read half written.
   */
  forView(): DayStatePersistenceService {
    return new DayStatePersistenceService(this.plugin, this.shared);
  }

  private sanitizeOrderEntries(
    orders: Record<string, number>,
    meta: Record<string, { order: number; updatedAt: number }>,
    sectionConfig: SectionConfigService,
  ): {
    orders: Record<string, number>
    meta: Record<string, { order: number; updatedAt: number }>
  } {
    const sanitizedOrders: Record<string, number> = {};
    const sanitizedMeta: Record<string, { order: number; updatedAt: number }> = {};

    for (const [key, value] of Object.entries(orders)) {
      if (!isOrderKeyCompatibleWithSections(key, sectionConfig)) {
        continue;
      }
      sanitizedOrders[key] = value;
    }

    for (const [key, value] of Object.entries(meta)) {
      if (!isOrderKeyCompatibleWithSections(key, sectionConfig)) {
        continue;
      }
      sanitizedMeta[key] = value;
    }

    return { orders: sanitizedOrders, meta: sanitizedMeta };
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

  private getStatePath(monthKey: string): string {
    const base = this.plugin.pathManager.getLogDataPath();
    return `${base}/${monthKey}-state.json`;
  }

  private collectStateFiles(): TFile[] {
    const base = this.plugin.pathManager.getLogDataPath();
    const suffix = '-state.json';
    const files = listFilesInFolder(this.plugin.app, base, { suffix });
    if (files.length > 0) {
      return files;
    }

    const seen = new Set<string>();
    const now = new Date();
    for (let i = 0; i < 12; i += 1) {
      const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const monthKey = this.getMonthKey(date);
      const path = this.getStatePath(monthKey);
      if (seen.has(path)) continue;
      seen.add(path);
      const abstract = this.plugin.app.vault.getAbstractFileByPath(path);
      if (abstract && abstract instanceof TFile) {
        files.push(abstract);
      }
    }
    return files;
  }

  private extractMonthKeyFromPath(path: string): string | null {
    const base = `${this.plugin.pathManager.getLogDataPath()}/`;
    const suffix = '-state.json';
    if (!path.startsWith(base) || !path.endsWith(suffix)) {
      return null;
    }
    return path.slice(base.length, path.length - suffix.length);
  }

  private ensureMetadata(state: MonthlyDayStateFile): void {
    if (!state.metadata) {
      state.metadata = { version: DAY_STATE_VERSION, lastUpdated: new Date().toISOString() };
      return;
    }
    if (!state.metadata.version) {
      state.metadata.version = DAY_STATE_VERSION;
    }
    if (!state.metadata.lastUpdated) {
      state.metadata.lastUpdated = new Date().toISOString();
    }
  }

  private normalizeMonthlyState(state: unknown): MonthlyDayStateFile {
    const normalized: MonthlyDayStateFile = {
      days: {},
      metadata: {
        version: DAY_STATE_VERSION,
        lastUpdated: new Date().toISOString(),
      },
    };

    if (state && typeof state === 'object') {
      const record = state as {
        days?: Record<string, unknown>
        metadata?: Record<string, unknown>
      }
      if (record.days && typeof record.days === 'object') {
        for (const [key, value] of Object.entries(record.days)) {
          normalized.days[key] = this.normalizeDayState(value);
        }
      }
      if (record.metadata && typeof record.metadata === 'object') {
        const meta = record.metadata as {
          version?: unknown
          lastUpdated?: unknown
        }
        normalized.metadata.version =
          typeof meta.version === 'string' && meta.version.trim().length > 0
            ? meta.version
            : DAY_STATE_VERSION;
        normalized.metadata.lastUpdated =
          typeof meta.lastUpdated === 'string' && meta.lastUpdated.trim().length > 0
            ? meta.lastUpdated
            : new Date().toISOString();
      }
    }

    return normalized;
  }

  private normalizeDayState(value: unknown): DayState {
    const day = createEmptyDayState();

    if (!value || typeof value !== 'object') {
      return day;
    }

    const record = value as Record<string, unknown>;

    const hiddenRoutines = record.hiddenRoutines;
    if (Array.isArray(hiddenRoutines)) {
      day.hiddenRoutines = hiddenRoutines.filter(Boolean) as HiddenRoutine[];
    }
    const deletedInstances = record.deletedInstances;
    if (Array.isArray(deletedInstances)) {
      day.deletedInstances = deletedInstances.filter(Boolean) as DayState['deletedInstances'];
    }
    const duplicatedInstances = record.duplicatedInstances;
    if (Array.isArray(duplicatedInstances)) {
      day.duplicatedInstances = duplicatedInstances.filter(Boolean) as DayState['duplicatedInstances'];
    }
    const slotOverrides = record.slotOverrides;
    if (slotOverrides && typeof slotOverrides === 'object') {
      const entries = Object.entries(slotOverrides as Record<string, unknown>).filter(
        ([key, val]) => typeof key === 'string' && typeof val === 'string',
      );
      day.slotOverrides = Object.fromEntries(entries) as Record<string, string>
    }
    const slotOverridesMeta = record.slotOverridesMeta
    if (slotOverridesMeta && typeof slotOverridesMeta === 'object') {
      const entries = Object.entries(slotOverridesMeta as Record<string, unknown>).filter(
        ([key, val]) => {
          if (typeof key !== 'string') return false
          if (!val || typeof val !== 'object') return false
          const meta = val as { slotKey?: unknown; updatedAt?: unknown }
          return typeof meta.slotKey === 'string' && typeof meta.updatedAt === 'number'
        },
      )
      if (entries.length > 0) {
        day.slotOverridesMeta = Object.fromEntries(
          entries.map(([key, val]) => {
            const meta = val as { slotKey?: string; updatedAt?: number }
            return [key, { slotKey: meta.slotKey as string, updatedAt: meta.updatedAt as number }]
          }),
        )
      }
    }
    const orders = record.orders;
    if (orders && typeof orders === 'object') {
      const entries = Object.entries(orders as Record<string, unknown>).filter(
        ([key, val]) => typeof key === 'string' && typeof val === 'number',
      );
      day.orders = Object.fromEntries(entries) as Record<string, number>
    }
    const ordersMeta = record.ordersMeta
    if (ordersMeta && typeof ordersMeta === 'object') {
      const entries = Object.entries(ordersMeta as Record<string, unknown>).filter(
        ([key, val]) => {
          if (typeof key !== 'string') return false
          if (!val || typeof val !== 'object') return false
          const meta = val as { order?: unknown; updatedAt?: unknown }
          return typeof meta.order === 'number' && typeof meta.updatedAt === 'number'
        },
      )
      if (entries.length > 0) {
        day.ordersMeta = Object.fromEntries(
          entries.map(([key, val]) => {
            const meta = val as { order?: number; updatedAt?: number }
            return [key, { order: meta.order as number, updatedAt: meta.updatedAt as number }]
          }),
        )
      }
    }
    const recipeProgress = record.recipeProgress;
    if (recipeProgress && typeof recipeProgress === 'object') {
      const entries = Object.entries(recipeProgress as Record<string, unknown>).filter(
        ([key, val]) => {
          if (typeof key !== 'string') return false;
          if (!val || typeof val !== 'object') return false;
          const progress = val as { recipePath?: unknown; checkedStepIds?: unknown; updatedAt?: unknown };
          return (
            typeof progress.recipePath === 'string' &&
            Array.isArray(progress.checkedStepIds) &&
            typeof progress.updatedAt === 'number'
          );
        },
      );
      if (entries.length > 0) {
        day.recipeProgress = Object.fromEntries(
          entries.map(([key, val]) => {
            const progress = val as NonNullable<DayState['recipeProgress']>[string];
            return [
              key,
              {
                recipePath: progress.recipePath,
                checkedStepIds: Array.isArray(progress.checkedStepIds)
                  ? progress.checkedStepIds.filter((item): item is string => typeof item === 'string')
                  : [],
                stepsUpdatedAt: typeof progress.stepsUpdatedAt === 'number'
                  && Number.isFinite(progress.stepsUpdatedAt)
                  ? progress.stepsUpdatedAt
                  : undefined,
                stepOrder: Array.isArray(progress.stepOrder)
                  ? progress.stepOrder.filter((item): item is string => typeof item === 'string')
                  : undefined,
                completedAtByStepId:
                  progress.completedAtByStepId && typeof progress.completedAtByStepId === 'object'
                    ? Object.fromEntries(
                        Object.entries(progress.completedAtByStepId).filter(
                          ([stepId, completedAt]) => typeof stepId === 'string' && typeof completedAt === 'string',
                        ),
                      )
                    : undefined,
                checkedQualityCheckIds: Array.isArray(progress.checkedQualityCheckIds)
                  ? progress.checkedQualityCheckIds.filter((item): item is string => typeof item === 'string')
                  : undefined,
                qualityChecksUpdatedAt: typeof progress.qualityChecksUpdatedAt === 'number'
                  && Number.isFinite(progress.qualityChecksUpdatedAt)
                  ? progress.qualityChecksUpdatedAt
                  : undefined,
                qualityCheckOrder: Array.isArray(progress.qualityCheckOrder)
                  ? progress.qualityCheckOrder.filter((item): item is string => typeof item === 'string')
                  : undefined,
                completedAtByQualityCheckId:
                  progress.completedAtByQualityCheckId && typeof progress.completedAtByQualityCheckId === 'object'
                    ? Object.fromEntries(
                        Object.entries(progress.completedAtByQualityCheckId).filter(
                          ([qualityCheckId, completedAt]) => (
                            typeof qualityCheckId === 'string' && typeof completedAt === 'string'
                          ),
                        ),
                      )
                    : undefined,
                updatedAt: progress.updatedAt,
              },
            ];
          }),
        );
      }
    }
    const comments = normalizeDayComments(record.comments);
    if (comments) {
      day.comments = comments;
    }

    return day;
  }

  private async readMonthFile(monthKey: string): Promise<MonthFileRead> {
    const existing = this.plugin.app.vault.getAbstractFileByPath(this.getStatePath(monthKey));
    if (!existing || !(existing instanceof TFile)) {
      return { kind: 'missing' };
    }
    try {
      const raw = await this.plugin.app.vault.read(existing);
      if (!raw.trim()) {
        return { kind: 'empty' };
      }
      return { kind: 'parsed', month: this.normalizeMonthlyState(JSON.parse(raw)), raw };
    } catch (error) {
      return { kind: 'unreadable', error };
    }
  }

  /** A month just read takes the new names its file still waits for. */
  private takeNewNames(monthKey: string, month: MonthlyDayStateFile): boolean {
    let renamed = false;
    for (const { from, to, months } of this.shared.renaming) {
      if (months.has(monthKey) && renamePathsInMonthlyState(month, from, to)) renamed = true;
    }
    return renamed;
  }

  /** The payload to merge from once it is in the file: a rename made during the write is not in it yet. */
  private withNamesSince(monthKey: string, payload: string, written: Iterable<{ months: Set<string> }>): string {
    for (const { months } of written) if (months.delete(monthKey)) this.shared.renames += 1;
    const month = this.normalizeMonthlyState(JSON.parse(payload));
    return this.takeNewNames(monthKey, month) ? JSON.stringify(month, null, 2) : payload;
  }

  private readGeneration(monthKey: string): number {
    return this.shared.readFailures.get(monthKey) ?? 0;
  }

  private markReadFailure(monthKey: string): void {
    const generation = this.readGeneration(monthKey);
    // A first-time reader cannot replace a confirmed write that still needs merging.
    const saved = this.shared.committed.get(monthKey);
    if (saved) saved.pendingSince ??= generation;
    // The view may have cleared its cache while the read was in flight.
    if (!this.monthReads.has(monthKey)) this.monthReads.set(monthKey, { generation });
    this.shared.readFailures.set(monthKey, generation + 1);
  }

  // Keep this value with an in-flight save. Clearing the view drops its record,
  // but cannot refresh a day the save already holds.
  private viewGeneration(monthKey: string): number {
    return this.monthReads.get(monthKey)?.generation ??
      this.shared.committed.get(monthKey)?.pendingSince ?? this.readGeneration(monthKey);
  }

  private needsReload(monthKey: string, generation = this.viewGeneration(monthKey)): boolean {
    return generation !== this.readGeneration(monthKey);
  }

  private async loadMonth(monthKey: string, loadingDay = false): Promise<MonthlyDayStateFile> {
    const generation = this.readGeneration(monthKey);
    const firstRead = this.monthReads.has(monthKey) ? undefined : { generation: this.viewGeneration(monthKey) };
    if (firstRead) this.monthReads.set(monthKey, firstRead);
    if (this.cache.has(monthKey)) {
      return this.cache.get(monthKey)!;
    }
    // The file still holds the month as it was before a write now running,
    // so a month read now would be written back over that write. Every write
    // queued meanwhile (a restore, for one) ends before the month is taken.
    while (this.monthWrites.has(monthKey)) {
      await this.monthWrites.get(monthKey);
    }
    if (this.cache.has(monthKey)) return this.cache.get(monthKey)!;

    const committed = loadingDay && firstRead ? this.shared.committed.get(monthKey) : undefined;
    const verifying = committed?.pendingSince !== undefined;
    const read = await this.readMonthFile(monthKey);
    if (read.kind === 'unreadable' || read.kind === 'empty') {
      if (read.kind === 'unreadable') {
        console.error('[TaskChute] Failed to parse day state file:', read.error);
      }
      this.markReadFailure(monthKey);
      // A concurrent save may have cached edits that will now be refused.
      this.cache.delete(monthKey);
      let provisional = this.provisionalMonths.get(monthKey);
      if (!provisional) {
        provisional = this.normalizeMonthlyState({});
        this.ensureMetadata(provisional);
        this.provisionalMonths.set(monthKey, provisional);
      }
      return provisional;
    }

    this.provisionalMonths.delete(monthKey);
    const cached = this.cache.get(monthKey);
    const current = !this.needsReload(monthKey, generation);
    // A concurrent reader can confirm the same file first. Each view still needs its own exact read.
    if (current && verifying && firstRead && this.monthReads.get(monthKey) === firstRead &&
        this.shared.committed.get(monthKey) === committed && (!cached || committed.pendingSince === undefined) &&
        read.kind === 'parsed' && read.raw === committed.payload) {
      firstRead.generation = generation;
      delete committed.pendingSince;
    }
    // Share one month so concurrent saves keep each other's days.
    if (cached) return cached;
    const monthly = read.kind === 'parsed' ? read.month : this.normalizeMonthlyState({});
    this.takeNewNames(monthKey, monthly);
    this.ensureMetadata(monthly);
    // A read started before another view's failure can still return the old file.
    if (current) this.cache.set(monthKey, monthly);
    return monthly;
  }

  /**
   * A month that any view read unreadable (or empty) is written again only once
   * the file is empty or gone, so the write cannot replace days the plugin
   * never read. Otherwise the write is skipped until `mergeExternalChange` or
   * a full reload brings the view's day caches back in line with the file.
   * A day the caller built while the month was unreadable (`saveDay`) stays
   * checked even when a merge frees the month while the save reads the file.
   */
  private async assertWritable(monthKey: string, saveGeneration: number): Promise<void> {
    const generation = this.readGeneration(monthKey);
    const read = await this.readMonthFile(monthKey);
    if ((read.kind === 'empty' || read.kind === 'missing') && this.shared.committed.get(monthKey)?.pendingSince === undefined) {
      this.monthReads.set(monthKey, { generation });
      return;
    }
    // A cache clear can drop the view's record while the save waits. Its
    // individual retries still hold the same day until the view reloads.
    if (!this.monthReads.has(monthKey)) this.monthReads.set(monthKey, { generation: saveGeneration });
    this.reportSkippedWrite(monthKey);
    throw new DayStateUnreadableError(monthKey);
  }

  private reportSkippedWrite(monthKey: string): void {
    const read = this.monthReads.get(monthKey);
    const lastShownAt = read?.lastNotice ?? null;
    const now = Date.now();
    if (lastShownAt !== null && now - lastShownAt < SKIPPED_WRITE_NOTICE_INTERVAL_MS) return;
    if (read && this.needsReload(monthKey)) read.lastNotice = now;
    const path = this.getStatePath(monthKey);
    if (lastShownAt === null) {
      console.error(
        `[TaskChute] Skipped saving the day state for ${monthKey}: ${path} could not be read. It is read again once the file changes.`,
      );
    }
    new Notice(t('dayState.unreadableSkipWrite', 'Could not read the {month} log file ({path}), so this change was not saved.', { month: monthKey, path }));
  }

  /**
   * Writes of one month run one after another, and each turns the month into
   * text only when its turn comes, so a save started later is never written
   * over by an earlier one that took longer (a backup, for one).
   */
  private writeMonth(monthKey: string, month: MonthlyDayStateFile, replaces?: string): Promise<void> {
    const generation = this.readGeneration(monthKey);
    const writing = { month };
    this.shared.writing.add(writing);
    const write = this.inTurn(monthKey, () => this.writeMonthNow(monthKey, month, generation, replaces));
    const settle = () => void this.shared.writing.delete(writing);
    void write.then(settle, settle);
    return write;
  }

  private inTurn(monthKey: string, change: () => Promise<void>): Promise<void> {
    const previous = this.monthWrites.get(monthKey) ?? Promise.resolve();
    const write = previous.then(change);
    const settled = write.then(
      () => undefined,
      () => undefined,
    );
    this.monthWrites.set(monthKey, settled);
    void settled.then(() => {
      if (this.monthWrites.get(monthKey) === settled) this.monthWrites.delete(monthKey);
    });
    return write;
  }

  private async writeMonthNow(
    monthKey: string,
    month: MonthlyDayStateFile,
    generation: number,
    replaces?: string,
  ): Promise<void> {
    if (this.needsReload(monthKey, generation)) await this.assertWritable(monthKey, generation);
    const path = this.getStatePath(monthKey);
    const file = this.plugin.app.vault.getAbstractFileByPath(path);
    const renamed = [...this.shared.renaming];
    const payload = JSON.stringify(month, null, 2);
    if (file && file instanceof TFile) {
      await this.backUpBeforeWrite(monthKey, file);
    }
    if (replaces !== undefined) {
      const read = await this.readMonthFile(monthKey);
      if (read.kind !== 'parsed' || read.raw !== replaces) throw new DayStateUnreadableError(monthKey);
    }

    this.recordLocalWrite(path, payload);
    try {
      if (file && file instanceof TFile) {
        await this.plugin.app.vault.modify(file, payload);
      } else {
        await this.plugin.pathManager.ensureFolderExists(
          this.plugin.pathManager.getLogDataPath(),
        );
        await this.plugin.app.vault.create(path, payload);
      }
    } catch (error) {
      const persistedDespiteError = await this.didPersistPayload(path, payload);
      if (!persistedDespiteError) {
        this.removeRecordedLocalWrite(path, payload);
      }
      throw error;
    }
    const confirmed = this.withNamesSince(monthKey, payload, renamed);
    this.provisionalMonths.delete(monthKey);
    // The shared object can include later edits that never reached the file.
    const stale = this.needsReload(monthKey, generation);
    const pendingSince = stale ? this.shared.committed.get(monthKey)?.pendingSince : undefined;
    this.shared.committed.set(monthKey, { payload: confirmed, pendingSince });
    if (!stale) this.cache.set(monthKey, month);
  }

  /**
   * Backs up the month as a set (this day state as it was before the write,
   * and the execution log as it is now) once per backup interval, so comments
   * written on a day nobody stops a task are backed up too. The interval is
   * shared with the execution log's backups (`claimBackup`). A failed backup
   * never stops the write.
   */
  private async backUpBeforeWrite(monthKey: string, file: TFile): Promise<void> {
    const now = Date.now();
    let claim: BackupClaim | null = null;
    try {
      claim = claimBackup(this.plugin, monthKey, { now });
      if (!claim) return;
      const previous = await this.plugin.app.vault.read(file);
      if (!previous) {
        claim.release();
        return;
      }
      const tasks = await readIfExists(this.plugin, tasksLogPath(this.plugin, monthKey));
      await writeMonthBackupSet(this.plugin, monthKey, { tasks, state: previous }, new Date(now));
    } catch (error) {
      claim?.release();
      console.warn('[DayStatePersistenceService] Failed to back up day state', monthKey, error);
    }
  }

  /**
   * Puts a month's day state back from a backup (the restore of a backup set).
   * Replaces the month as a whole; the cache then holds the restored file.
   */
  async restoreMonth(monthKey: string, raw: string): Promise<void> {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    const month = this.normalizeMonthlyState(parsed);
    this.ensureMetadata(month);
    month.metadata.lastUpdated = new Date().toISOString();
    this.monthReads.set(monthKey, { generation: this.readGeneration(monthKey) });
    await this.writeMonth(monthKey, month);
  }

  private toComparableDayState(state: DayState): DayState {
    const comparable: DayState = {
      hiddenRoutines: state.hiddenRoutines ?? [],
      deletedInstances: state.deletedInstances ?? [],
      duplicatedInstances: state.duplicatedInstances ?? [],
      slotOverrides: state.slotOverrides ?? {},
      orders: state.orders ?? {},
    };
    if (state.recipeProgress && Object.keys(state.recipeProgress).length > 0) {
      comparable.recipeProgress = state.recipeProgress;
    }
    if (state.comments && state.comments.length > 0) {
      comparable.comments = state.comments;
    }
    if (state.slotOverridesMeta && Object.keys(state.slotOverridesMeta).length > 0) {
      comparable.slotOverridesMeta = state.slotOverridesMeta;
    }
    if (state.ordersMeta && Object.keys(state.ordersMeta).length > 0) {
      comparable.ordersMeta = state.ordersMeta;
    }
    return comparable;
  }

  private areDayStatesEqual(a: DayState, b: DayState): boolean {
    return (
      JSON.stringify(this.toComparableDayState(a)) ===
      JSON.stringify(this.toComparableDayState(b))
    );
  }

  async loadDay(date: Date): Promise<DayState> {
    const monthKey = this.getMonthKey(date);
    const dateKey = this.getDateKey(date);
    const month = await this.loadMonth(monthKey, true);
    if (!month.days[dateKey]) {
      month.days[dateKey] = createEmptyDayState();
    }
    return cloneDayState(month.days[dateKey]);
  }

  async saveDay(date: Date, state: DayState): Promise<void> {
    const monthKey = this.getMonthKey(date);
    if (this.rejectedSnapshots.has(state)) throw new DayStateUnreadableError(monthKey);
    const dateKey = this.getDateKey(date);
    const generation = this.viewGeneration(monthKey);
    const month = await this.loadMonth(monthKey);
    const existing = month.days[dateKey] ?? createEmptyDayState();
    if (this.areDayStatesEqual(existing, state)) {
      return;
    }
    await this.writeDay(monthKey, month, dateKey, state, generation);
  }

  /** Checks a month read unreadable before changing it, so a skipped save leaves the cache as it was. */
  private async writeDay(
    monthKey: string,
    month: MonthlyDayStateFile,
    dateKey: string,
    state: DayState,
    generation: number,
  ): Promise<void> {
    // A concurrent updateDay must see this change before it clones the same day.
    if (this.needsReload(monthKey, generation)) await this.assertWritable(monthKey, generation);
    month.days[dateKey] = cloneDayState(state);
    month.metadata.lastUpdated = new Date().toISOString();
    await this.writeMonth(monthKey, month);
  }

  async updateDay(
    date: Date,
    mutator: (state: DayState) => DayState | void,
  ): Promise<DayState> {
    const monthKey = this.getMonthKey(date);
    const dateKey = this.getDateKey(date);
    const generation = this.viewGeneration(monthKey);
    const month = await this.loadMonth(monthKey);
    const current = month.days[dateKey] ?? createEmptyDayState();
    const working = cloneDayState(current);
    const result = (mutator(working) as DayState) || working;
    if (!this.areDayStatesEqual(current, result)) {
      await this.writeDay(monthKey, month, dateKey, result, generation);
    }
    return cloneDayState(month.days[dateKey]);
  }

  async mergeDayState(date: Date, partial: Partial<DayState>): Promise<void> {
    await this.updateDay(date, (state) => {
      if (partial.hiddenRoutines) {
        const existing = new Map(
          state.hiddenRoutines.map((item) => {
            if (typeof item === 'string') {
              return [item, item];
            }
            const key = `${item.path || ''}::${item.instanceId ?? ''}`;
            return [key, item];
          }),
        );
        for (const item of partial.hiddenRoutines) {
          if (typeof item === 'string') {
            existing.set(item, item);
          } else if (item) {
            const key = `${item.path || ''}::${item.instanceId ?? ''}`;
            existing.set(key, item);
          }
        }
        const mergedHiddenRoutines = Array.from(existing.values()).reduce<HiddenRoutine[]>(
          (acc, entry) => {
            if (!entry) return acc;
            if (typeof entry === 'string') {
              acc.push({ path: entry, instanceId: null });
            } else {
              acc.push(entry);
            }
            return acc;
          },
          [],
        );
        state.hiddenRoutines = mergedHiddenRoutines;
      }

      if (partial.deletedInstances) {
        const existing = new Map(
          state.deletedInstances.map((item) => {
            const key = `${item.deletionType || ''}::${item.path || ''}::${
              item.instanceId || ''
            }`;
            return [key, item];
          }),
        );
        for (const item of partial.deletedInstances) {
          if (!item) continue;
          const key = `${item.deletionType || ''}::${item.path || ''}::${
            item.instanceId || ''
          }`;
          existing.set(key, item);
        }
        state.deletedInstances = Array.from(existing.values());
      }

      if (partial.duplicatedInstances) {
        const existing = new Map(
          state.duplicatedInstances.map((item) => [item.instanceId, item]),
        );
        for (const item of partial.duplicatedInstances) {
          if (!item || !item.instanceId) continue;
          existing.set(item.instanceId, item);
        }
        state.duplicatedInstances = Array.from(existing.values());
      }

      if (partial.orders) {
        state.orders = {
          ...state.orders,
          ...partial.orders,
        };
      }

      if (partial.slotOverrides) {
        state.slotOverrides = {
          ...state.slotOverrides,
          ...partial.slotOverrides,
        };
      }

      return state;
    });
  }

  async renameTaskPath(oldPath: string, newPath: string): Promise<void> {
    const normalizedOld = typeof oldPath === 'string' ? oldPath.trim() : '';
    const normalizedNew = typeof newPath === 'string' ? newPath.trim() : '';
    if (!normalizedOld || !normalizedNew || normalizedOld === normalizedNew) {
      return;
    }

    // A month read again meanwhile takes these, so they are renamed at once; the files take their turn among the writes.
    const held = [...this.shared.writing].map(({ month }) => month);
    new Set([...this.cache.values(), ...held]).forEach((month) => renamePathsInMonthlyState(month, normalizedOld, normalizedNew));
    for (const saved of this.shared.committed.values()) {
      const month = this.normalizeMonthlyState(JSON.parse(saved.payload));
      if (renamePathsInMonthlyState(month, normalizedOld, normalizedNew)) saved.payload = JSON.stringify(month, null, 2);
    }
    const files = new Map(this.collectStateFiles().map((file) => [this.extractMonthKeyFromPath(file.path) ?? file.path, file]));
    const renaming = { from: normalizedOld, to: normalizedNew, months: new Set(files.keys()) };
    this.shared.renaming.add(renaming);
    const renameIn = (monthKey: string, file: TFile) => this.inTurn(monthKey, async () => {
      let recordedPayload: string | null = null;
      try {
        const raw = await this.plugin.app.vault.read(file);
        const parsed: unknown = raw ? JSON.parse(raw) : {};
        const monthly = this.normalizeMonthlyState(parsed);
        const renamed = [...this.shared.renaming];
        if (!this.takeNewNames(monthKey, monthly)) return;
        this.ensureMetadata(monthly);
        const payload = JSON.stringify(monthly, null, 2);
        recordedPayload = payload;
        this.recordLocalWrite(file.path, payload);
        await this.plugin.app.vault.modify(file, payload);
        const confirmed = this.withNamesSince(monthKey, payload, renamed);
        // A save still to be merged is not in this file; its payload was renamed above.
        if (this.shared.committed.get(monthKey)?.pendingSince === undefined) {
          this.shared.committed.set(monthKey, { payload: confirmed });
        }
        this.takeNewNames(monthKey, monthly);
        this.cache.set(monthKey, monthly);
      } catch (error) {
        if (recordedPayload !== null) {
          const persistedDespiteError = await this.didPersistPayload(file.path, recordedPayload);
          if (!persistedDespiteError) {
            this.removeRecordedLocalWrite(file.path, recordedPayload);
          }
        }
        console.warn('[DayStatePersistenceService] Failed to rename task path', file.path, error);
      }
    });
    try {
      for (const [monthKey, file] of files) await renameIn(monthKey, file);
    } finally {
      this.shared.renaming.delete(renaming);
    }
  }

  private forgetMergedWrite(monthKey: string): void {
    if (this.shared.committed.get(monthKey)?.pendingSince === undefined) this.shared.committed.delete(monthKey);
  }

  clearCache(): void {
    this.cache.clear();
    for (const key of this.shared.committed.keys()) this.forgetMergedWrite(key);
    this.monthReads.clear();
  }

  clearCacheForDate(dateKey: string): void {
    const date = this.getDateFromKey(dateKey);
    const monthKey = this.getMonthKey(date);
    this.cache.delete(monthKey);
    this.forgetMergedWrite(monthKey);
  }

  /**
   * Reads a month this view could not read once more, before a change the user
   * is making. The month stays protected unless the merge and `redraw` both
   * succeed and the file is then still the one that was merged.
   * Returns undefined when the view is already up to date.
   */
  recoverMonth(monthKey: string, redraw: () => Promise<void>): Promise<void> | undefined {
    if (!this.recovery && !this.needsReload(monthKey)) return undefined;
    const recovery = (this.recovery ?? Promise.resolve())
      .then(() => (this.needsReload(monthKey) ? this.recoverMonthNow(monthKey, redraw) : undefined))
      .finally(() => {
        if (this.recovery === recovery) this.recovery = undefined;
      });
    this.recovery = recovery;
    return recovery;
  }

  private async recoverMonthNow(monthKey: string, redraw: () => Promise<void>): Promise<void> {
    const { renames } = this.shared;
    const stale = this.monthReads.get(monthKey) ?? { generation: this.viewGeneration(monthKey) };
    const { raw } = await this.mergeExternalChange(monthKey, true);
    if (raw === undefined || this.needsReload(monthKey)) return;
    const saved = () => this.shared.committed.get(monthKey)?.payload;
    try {
      await redraw();
      const read = await this.readMonthFile(monthKey);
      if (read.kind === 'parsed' && (read.raw === raw || this.withNamesSince(monthKey, read.raw, []) === saved())) return;
    } catch (error) {
      console.warn('[DayStatePersistenceService] Failed to redraw the month read again:', monthKey, error);
    }
    this.monthReads.set(monthKey, stale);
    // Renamed meanwhile: the file has the new name, and `raw` still the old one.
    if (renames !== this.shared.renames) return this.recoverMonthNow(monthKey, redraw);
    this.shared.committed.set(monthKey, { payload: saved() ?? raw, pendingSince: stale.generation });
  }

  /**
   * Merge external changes (from Obsidian Sync) with local cache.
   * Uses OR-Set + Tombstone conflict resolution.
   * - deletedInstances: newer deletedAt/restoredAt wins
   * - hiddenRoutines: newer hiddenAt/restoredAt wins
   * - slotOverrides: newer updatedAt wins
   *
   * `recovering` writes back only over the file that was read. `raw` is what
   * the file then holds, left out when it was not merged.
   */
  async mergeExternalChange(monthKey: string, recovering = false): Promise<{
    merged: MonthlyDayStateFile | null
    affectedDateKeys: string[]
    wasUnreadable?: boolean
    raw?: string
  }> {
    const cached = this.cache.get(monthKey);
    const generation = this.readGeneration(monthKey);

    let read: MonthFileRead;
    let readAgain: boolean;
    do {
      const { renames } = this.shared;
      const before = this.shared.committed.get(monthKey)?.payload;
      read = await this.readMonthFile(monthKey);
      readAgain = false;
      // A save landing now is confirmed: merge it, not the one before it.
      while (this.needsReload(monthKey) && this.monthWrites.has(monthKey)) {
        await this.monthWrites.get(monthKey);
        readAgain = read.kind !== 'parsed' || read.raw === before;
      }
      if (renames !== this.shared.renames) readAgain = true;
    } while (readAgain);
    // A fresh reader may already have filled the cache with the remote file.
    const committed = this.needsReload(monthKey) ? this.shared.committed.get(monthKey) : undefined;
    const localCached = committed ? this.normalizeMonthlyState(JSON.parse(committed.payload)) : this.cache.get(monthKey) ?? cached;
    if (read.kind === 'missing' && committed?.pendingSince === undefined) {
      return {
        merged: localCached ?? null,
        affectedDateKeys: [],
      };
    }
    if (read.kind === 'unreadable' || read.kind === 'empty') {
      if (read.kind === 'unreadable') {
        console.error('[DayStatePersistenceService] Failed to parse remote state for merge:', read.error);
      } else {
        this.markReadFailure(monthKey);
      }
      return {
        merged: localCached ?? null,
        affectedDateKeys: [],
      };
    }
    const remoteState = read.kind === 'parsed' ? read.month : this.normalizeMonthlyState({});
    this.takeNewNames(monthKey, remoteState);
    let raw = read.kind === 'parsed' ? read.raw : undefined;

    // A month read unreadable may have left the view's day caches built from
    // nothing, so the view reloads every day in the file. The month is freed
    // only once the write-back below ends, so a save from such a day made
    // meanwhile is still checked.
    const wasUnreadable = this.needsReload(monthKey);
    this.provisionalMonths.delete(monthKey);
    if (!localCached) {
      this.cache.set(monthKey, remoteState);
      this.monthReads.set(monthKey, { generation });
      return {
        merged: remoteState,
        affectedDateKeys: Object.keys(remoteState.days),
        wasUnreadable,
        raw,
      };
    }

    // Merge each day's state
    const mergedMonthly = cloneMonthlyState(localCached);
    let hasChanges = false;
    const affectedDateKeys: string[] = [];
    const remoteMonthUpdatedAt = parseIsoTimestamp(remoteState.metadata?.lastUpdated);

    // Get all date keys from both local and remote
    const allDateKeys = new Set([
      ...Object.keys(localCached.days),
      ...Object.keys(remoteState.days),
    ]);

    for (const dateKey of allDateKeys) {
      const localDay = localCached.days[dateKey] ?? createEmptyDayState();
      const remoteDay = remoteState.days[dateKey] ?? createEmptyDayState();

      // Merge deletedInstances
      const deletedResult = mergeDeletedInstances(
        localDay.deletedInstances ?? [],
        remoteDay.deletedInstances ?? [],
      );

      const isActiveDeletion = (entry: DayState['deletedInstances'][number]): boolean =>
        Boolean(entry) && (isDeletedEntry(entry) || isLegacyDeletionEntry(entry));
      const deletedInstanceIds = new Set<string>();
      const deletedPaths = new Set<string>();
      const deletedTaskIds = new Set<string>();
      for (const entry of deletedResult.merged) {
        if (!isActiveDeletion(entry)) continue;
        if (entry.instanceId) {
          deletedInstanceIds.add(entry.instanceId);
        }
        if (entry.deletionType === 'permanent') {
          if (entry.path) {
            deletedPaths.add(entry.path);
          }
          if (entry.taskId) {
            deletedTaskIds.add(entry.taskId);
          }
        }
      }

      // Merge hiddenRoutines
      const hiddenResult = mergeHiddenRoutines(
        localDay.hiddenRoutines ?? [],
        remoteDay.hiddenRoutines ?? [],
      );

      // Merge slotOverrides (using simple timestamp comparison)
      const slotResult = mergeSlotOverrides(
        localDay.slotOverrides ?? {},
        localDay.slotOverridesMeta ?? {},
        remoteDay.slotOverrides ?? {},
        remoteDay.slotOverridesMeta ?? {},
      );

      // Merge orders based on ordersMeta updatedAt
      const ordersResult = mergeOrders(
        localDay.orders ?? {},
        localDay.ordersMeta ?? {},
        remoteDay.orders ?? {},
        remoteDay.ordersMeta ?? {},
        { remoteMonthUpdatedAt },
      );

      // Merge duplicatedInstances (by instanceId, keep both unless deleted)
      const duplicatedResult = mergeDuplicatedInstances(
        localDay.duplicatedInstances ?? [],
        remoteDay.duplicatedInstances ?? [],
        { deletedInstanceIds, deletedPaths, deletedTaskIds },
      );
      const recipeProgressResult = mergeRecipeProgress(
        localDay.recipeProgress ?? {},
        remoteDay.recipeProgress ?? {},
      );
      const commentsResult = mergeDayComments(localDay.comments, remoteDay.comments);

      const mergedDay: DayState = {
        hiddenRoutines: hiddenResult.merged,
        deletedInstances: deletedResult.merged,
        duplicatedInstances: duplicatedResult.merged,
        slotOverrides: slotResult.merged,
        slotOverridesMeta: Object.keys(slotResult.meta).length > 0 ? slotResult.meta : undefined,
        orders: ordersResult.merged,
        ordersMeta: Object.keys(ordersResult.meta).length > 0 ? ordersResult.meta : undefined,
      };
      if (Object.keys(recipeProgressResult.merged).length > 0) {
        mergedDay.recipeProgress = recipeProgressResult.merged;
      }
      if (commentsResult.merged.length > 0) {
        mergedDay.comments = commentsResult.merged;
      }

      const mergedDiffersFromLocal = !this.areDayStatesEqual(mergedDay, localDay);

      // Check if there were actual changes
      if (
        deletedResult.hasConflicts ||
        hiddenResult.hasConflicts ||
        slotResult.hasConflicts ||
        ordersResult.hasConflicts ||
        recipeProgressResult.hasConflicts ||
        commentsResult.hasConflicts ||
        mergedDiffersFromLocal ||
        (committed?.pendingSince !== undefined && !this.areDayStatesEqual(mergedDay, remoteDay))
      ) {
        hasChanges = true;
        affectedDateKeys.push(dateKey);
      }

      mergedMonthly.days[dateKey] = mergedDay;
    }

    // Update cache
    mergedMonthly.metadata.lastUpdated = new Date().toISOString();
    this.cache.set(monthKey, mergedMonthly);

    // Persist merged state if there were changes
    if (hasChanges) {
      try {
        await this.writeMonth(monthKey, mergedMonthly, recovering ? raw : undefined);
        raw = this.shared.committed.get(monthKey)?.payload;
      } catch (error) {
        console.warn('[DayStatePersistenceService] Failed to persist merged state:', error);
        if (recovering || committed?.pendingSince !== undefined) return { merged: null, affectedDateKeys: [] };
      }
    } else if (committed && generation === this.readGeneration(monthKey)) {
      delete committed.pendingSince;
    }
    this.monthReads.set(monthKey, { generation });

    return {
      merged: mergedMonthly,
      affectedDateKeys: wasUnreadable
        ? Array.from(new Set([...affectedDateKeys, ...Object.keys(remoteState.days)]))
        : affectedDateKeys,
      wasUnreadable,
      raw,
    };
  }

  /**
   * Merge local DayState changes with on-disk data and save atomically per month.
   * Used by the write barrier flush to avoid overwriting external sync changes.
   *
   * 1. Clears cache for the month to force a fresh disk read
   * 2. For each dateKey, merges local state with disk state using conflict resolution
   * 3. Writes the merged result back in a single I/O operation
   */
  async mergeAndSaveMonth(
    monthKey: string,
    localDayStates: Map<string, DayState>,
  ): Promise<void> {
    if (localDayStates.size === 0) return;

    // Clear cache to force a fresh read from disk
    const generation = this.viewGeneration(monthKey);
    this.cache.delete(monthKey);
    this.forgetMergedWrite(monthKey);
    const diskMonth = await this.loadMonth(monthKey);

    const mergedMonthly = cloneMonthlyState(diskMonth);
    const sectionConfig = new SectionConfigService(this.plugin.settings.customSections);
    const remoteMonthUpdatedAt = parseIsoTimestamp(diskMonth.metadata?.lastUpdated);

    for (const [dateKey, localDay] of localDayStates) {
      const diskDay = diskMonth.days[dateKey] ?? createEmptyDayState();

      // Merge deletedInstances
      const deletedResult = mergeDeletedInstances(
        localDay.deletedInstances ?? [],
        diskDay.deletedInstances ?? [],
      );

      // Build deleted info for duplicatedInstances suppression
      const isActiveDeletion = (entry: DayState['deletedInstances'][number]): boolean =>
        Boolean(entry) && (isDeletedEntry(entry) || isLegacyDeletionEntry(entry));
      const deletedInstanceIds = new Set<string>();
      const deletedPaths = new Set<string>();
      const deletedTaskIds = new Set<string>();
      for (const entry of deletedResult.merged) {
        if (!isActiveDeletion(entry)) continue;
        if (entry.instanceId) {
          deletedInstanceIds.add(entry.instanceId);
        }
        if (entry.deletionType === 'permanent') {
          if (entry.path) {
            deletedPaths.add(entry.path);
          }
          if (entry.taskId) {
            deletedTaskIds.add(entry.taskId);
          }
        }
      }

      // Merge hiddenRoutines
      const hiddenResult = mergeHiddenRoutines(
        localDay.hiddenRoutines ?? [],
        diskDay.hiddenRoutines ?? [],
      );

      // Merge slotOverrides
      const slotResult = mergeSlotOverrides(
        localDay.slotOverrides ?? {},
        localDay.slotOverridesMeta ?? {},
        diskDay.slotOverrides ?? {},
        diskDay.slotOverridesMeta ?? {},
      );

      const sanitizedLocalOrders = this.sanitizeOrderEntries(
        localDay.orders ?? {},
        localDay.ordersMeta ?? {},
        sectionConfig,
      );
      const sanitizedDiskOrders = this.sanitizeOrderEntries(
        diskDay.orders ?? {},
        diskDay.ordersMeta ?? {},
        sectionConfig,
      );

      // Merge orders
      const ordersResult = mergeOrders(
        sanitizedLocalOrders.orders,
        sanitizedLocalOrders.meta,
        sanitizedDiskOrders.orders,
        sanitizedDiskOrders.meta,
        { preferRemoteWithoutMeta: true, remoteMonthUpdatedAt },
      );

      // In no-meta local-only keys, preserve local values (remote-only remains remote-preferred).
      for (const [key, localOrder] of Object.entries(sanitizedLocalOrders.orders)) {
        const hasAnyMeta = Boolean(sanitizedLocalOrders.meta[key] || sanitizedDiskOrders.meta[key]);
        if (hasAnyMeta) continue;
        if (sanitizedDiskOrders.orders[key] === undefined && typeof localOrder === 'number') {
          ordersResult.merged[key] = localOrder;
        }
      }

      // Merge duplicatedInstances
      const duplicatedResult = mergeDuplicatedInstances(
        localDay.duplicatedInstances ?? [],
        diskDay.duplicatedInstances ?? [],
        { deletedInstanceIds, deletedPaths, deletedTaskIds },
      );
      const recipeProgressResult = mergeRecipeProgress(
        localDay.recipeProgress ?? {},
        diskDay.recipeProgress ?? {},
      );
      const commentsResult = mergeDayComments(localDay.comments, diskDay.comments);

      const mergedDay: DayState = {
        hiddenRoutines: hiddenResult.merged,
        deletedInstances: deletedResult.merged,
        duplicatedInstances: duplicatedResult.merged,
        slotOverrides: slotResult.merged,
        slotOverridesMeta: Object.keys(slotResult.meta).length > 0 ? slotResult.meta : undefined,
        orders: ordersResult.merged,
        ordersMeta: Object.keys(ordersResult.meta).length > 0 ? ordersResult.meta : undefined,
      };
      if (Object.keys(recipeProgressResult.merged).length > 0) {
        mergedDay.recipeProgress = recipeProgressResult.merged;
      }
      if (commentsResult.merged.length > 0) {
        mergedDay.comments = commentsResult.merged;
      }
      mergedMonthly.days[dateKey] = mergedDay;
    }

    mergedMonthly.metadata.lastUpdated = new Date().toISOString();
    try {
      if (this.needsReload(monthKey, generation)) await this.assertWritable(monthKey, generation);
      await this.writeMonth(monthKey, mergedMonthly);
    } catch (error) {
      // The barrier retries these same snapshots individually. A concurrent
      // reload can refresh the view, but cannot refresh those snapshots.
      if (error instanceof DayStateUnreadableError) {
        for (const day of localDayStates.values()) this.rejectedSnapshots.add(day);
      }
      throw error;
    }
  }

  /**
   * Extract month key from state file path
   */
  getMonthKeyFromPath(path: string): string | null {
    return this.extractMonthKeyFromPath(path);
  }

  /**
   * Check if a file change was caused by our own write (content hash comparison).
   * @param path - File path to check
   * @param content - Optional file content for hash comparison. If omitted, returns false (safe side: treat as external).
   * @param maxRecordedAt - Optional event timestamp guard. Hashes recorded after this time are not consumed.
   * @returns true if this was our own write and should be ignored
   */
  consumeLocalStateWrite(path: string, content?: string, maxRecordedAt?: number): boolean {
    // A month read unreadable since is merged even on its own write, so the
    // merge clears the mark and the view reloads the month's days.
    const monthKey = this.getMonthKeyFromPath(path);
    if (monthKey && this.needsReload(monthKey)) return false;
    const now = Date.now();
    const recorded = this.recentLocalWriteHashes.get(path);
    if (!recorded) {
      this.pruneLocalWrites(now);
      return false;
    }
    if (now - recorded.timestamp > LOCAL_WRITE_TTL_MS) {
      this.recentLocalWriteHashes.delete(path);
      return false;
    }

    // If no content provided, cannot verify — treat as external change (safe side)
    if (content === undefined) {
      return false;
    }

    const hash = computeContentHash(content);
    const hashRecordedAt = recorded.hashes.get(hash);
    if (hashRecordedAt === undefined) {
      return false;
    }
    if (typeof maxRecordedAt === 'number' && hashRecordedAt > maxRecordedAt) {
      return false;
    }
    recorded.hashes.delete(hash);
    // Clean up if no more hashes remain
    if (recorded.hashes.size === 0) {
      this.recentLocalWriteHashes.delete(path);
    }
    return true;

  }

  cloneDayState(state: DayState): DayState {
    return cloneDayState(state);
  }

  cloneMonthlyState(state: MonthlyDayStateFile): MonthlyDayStateFile {
    return cloneMonthlyState(state);
  }

  getDateFromKey(dateKey: string): Date {
    const [y, m, d] = dateKey.split('-').map((value) => parseInt(value, 10));
    return new Date(y, m - 1, d);
  }

  private recordLocalWrite(path: string, content: string): void {
    const now = Date.now();
    const hash = computeContentHash(content);
    const existing = this.recentLocalWriteHashes.get(path);
    if (existing) {
      existing.hashes.set(hash, now);
      existing.timestamp = now;
      // Limit stored hashes per path
      if (existing.hashes.size > MAX_HASHES_PER_PATH) {
        let oldestHash: string | null = null;
        let oldestTimestamp = Number.POSITIVE_INFINITY;
        for (const [candidateHash, candidateTimestamp] of existing.hashes.entries()) {
          if (candidateTimestamp < oldestTimestamp) {
            oldestTimestamp = candidateTimestamp;
            oldestHash = candidateHash;
          }
        }
        if (oldestHash) {
          existing.hashes.delete(oldestHash);
        }
      }
    } else {
      this.recentLocalWriteHashes.set(path, {
        hashes: new Map([[hash, now]]),
        timestamp: now,
      });
    }
    this.pruneLocalWrites(now);
  }

  private removeRecordedLocalWrite(path: string, content: string): void {
    const recorded = this.recentLocalWriteHashes.get(path);
    if (!recorded) {
      return;
    }
    const hash = computeContentHash(content);
    if (!recorded.hashes.delete(hash)) {
      return;
    }
    if (recorded.hashes.size === 0) {
      this.recentLocalWriteHashes.delete(path);
      return;
    }
    let latestTimestamp = 0;
    for (const timestamp of recorded.hashes.values()) {
      if (timestamp > latestTimestamp) {
        latestTimestamp = timestamp;
      }
    }
    recorded.timestamp = latestTimestamp;
  }

  private async didPersistPayload(path: string, payload: string): Promise<boolean> {
    const file = this.plugin.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      return false;
    }
    try {
      const actual = await this.plugin.app.vault.read(file);
      return computeContentHash(actual) === computeContentHash(payload);
    } catch {
      return false;
    }
  }

  private pruneLocalWrites(now: number): void {
    for (const [path, entry] of this.recentLocalWriteHashes.entries()) {
      if (now - entry.timestamp > LOCAL_WRITE_TTL_MS) {
        this.recentLocalWriteHashes.delete(path);
      }
    }
  }
}

export default DayStatePersistenceService;
