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
import { AmbiguousFolderError, peekLogFolder } from './folderNames';
import { t } from '../i18n';
import {
  type BackupClaim,
  claimBackup,
  isWholeJson,
  readIfExists,
  tasksLogPath,
  withLogFolder,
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
  | { kind: 'unreadable'; error: unknown; raw?: string }
  | { kind: 'parsed'; month: MonthlyDayStateFile; raw: string };

export class UnconfirmedDayWrite extends Error {
  constructor(readonly observed?: MonthlyDayStateFile) {
    super('Could not confirm the day state write');
  }
}

export class DayStatePersistenceService {
  private plugin: TaskChutePluginLike;
  private cache: Map<string, MonthlyDayStateFile> = new Map();
  /** Content hashes of recent local writes, keyed by file path */
  private recentLocalWriteHashes: Map<string, { hashes: Map<string, number>; timestamp: number }> = new Map();
  /**
   * Months whose file could not be read (or read empty) since the view last
   * reloaded them, mapped to when a skipped write was last shown to the user
   * (null until the first one). The view's day caches for these months may
   * come from that empty read.
   */
  private unreadableMonths: Map<string, number | null> = new Map();
  /**
   * The empty month handed out for a month read unreadable (or empty), shared
   * by every load until the file reads whole or a save lands, so two saves
   * made at once both keep their day.
   */
  private provisionalMonths: Map<string, MonthlyDayStateFile> = new Map();
  /** The write of each month now running or waiting, so writes of a month run in order. */
  private monthWrites: Map<string, Promise<void>> = new Map();
  /** Only month is confirmed. The two raw strings are for exact comparisons, never for replay. */
  private readonly recovery = new Map<string, {
    month: MonthlyDayStateFile;
    partial?: string;
    attempted?: string;
  }>();

  constructor(plugin: TaskChutePluginLike) {
    this.plugin = plugin;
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
    const base = this.plugin.pathManager.peekGroupFolderPath
      ? this.plugin.pathManager.peekGroupFolderPath('log')
      : this.plugin.pathManager.getLogDataPath();
    if (!base) return [];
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
    const folder = this.plugin.pathManager.peekGroupFolderPath
      ? this.plugin.pathManager.peekGroupFolderPath('log')
      : this.plugin.pathManager.getLogDataPath();
    if (!folder) return null;
    const base = `${folder}/`;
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

  /** Each month as it was last read or written here. */
  private readonly lastSeen = new Map<string, string>();

  /** Whether nothing else has written the month since. */
  async isCurrent(monthKey: string): Promise<boolean> {
    await this.monthWrites.get(monthKey);
    const file = this.plugin.app.vault.getAbstractFileByPath(this.getStatePath(monthKey));
    return !(file instanceof TFile) || await this.plugin.app.vault.read(file) === this.lastSeen.get(monthKey);
  }

  private async readMonthFile(monthKey: string, path = this.getStatePath(monthKey)): Promise<MonthFileRead> {
    const existing = this.plugin.app.vault.getAbstractFileByPath(path);
    const recovery = this.recovery.get(path);
    if (!existing || !(existing instanceof TFile)) {
      if (recovery) {
        delete recovery.partial;
        delete recovery.attempted;
      }
      return { kind: 'missing' };
    }
    let raw: string | undefined;
    try {
      raw = await this.plugin.app.vault.read(existing);
      if (recovery?.partial && raw !== recovery.partial) delete recovery.partial;
      if (recovery?.attempted && raw !== recovery.attempted) {
        if (raw && recovery.attempted.startsWith(raw)) recovery.partial = raw;
        delete recovery.attempted;
      }
      if (!raw.trim()) {
        return { kind: 'empty' };
      }
      return { kind: 'parsed', month: this.normalizeMonthlyState(JSON.parse(raw)), raw };
    } catch (error) {
      return { kind: 'unreadable', error, raw };
    }
  }

  private confirmedMonth(path: string, read: MonthFileRead): MonthlyDayStateFile | undefined {
    const previous = this.recovery.get(path);
    if (read.kind !== 'parsed') return previous?.month;
    if (!previous) return read.month;
    // Merging a confirmed replacement with its predecessor would undo removals without tombstones.
    if (previous.attempted === read.raw) {
      this.recovery.delete(path);
      return read.month;
    }
    const { merged } = this.combineMonths(previous.month, read.month);
    // The write may have landed even though its reply and first readback failed.
    if (Object.entries(merged.days).every(([key, day]) =>
      read.month.days[key] && this.areDayStatesEqual(day, read.month.days[key]))) {
      this.recovery.delete(path);
      return read.month;
    }
    this.recovery.set(path, { month: merged });
    return merged;
  }

  private async loadMonth(monthKey: string): Promise<MonthlyDayStateFile> {
    const currentFolder = peekLogFolder(this.plugin.pathManager);
    if (!currentFolder) {
      const held = this.normalizeMonthlyState({});
      this.ensureMetadata(held);
      return held;
    }
    if (this.cachedLogFolder !== null && this.cachedLogFolder !== currentFolder) {
      this.clearCache();
    }
    this.cachedLogFolder = currentFolder;
    if (this.cache.has(monthKey)) {
      return this.cache.get(monthKey)!;
    }

    const read = await this.readMonthFile(monthKey);
    if (peekLogFolder(this.plugin.pathManager) !== currentFolder) {
      // Another log folder was chosen meanwhile: this month is kept out of its cache.
      const former = read.kind === 'parsed' ? read.month : this.normalizeMonthlyState({});
      this.ensureMetadata(former);
      this.monthFolders.set(former, read.kind === 'unreadable' ? null : currentFolder);
      return former;
    }
    const path = this.getStatePath(monthKey);
    const previous = this.recovery.get(path);
    if (previous) {
      if (read.kind === 'parsed' || (read.kind === 'unreadable' && read.raw && read.raw === previous.partial)) {
        this.unreadableMonths.delete(monthKey);
      } else if (read.kind === 'unreadable' && !this.unreadableMonths.has(monthKey)) {
        this.unreadableMonths.set(monthKey, null);
      }
      if (read.kind !== 'parsed') {
        this.monthFolders.set(previous.month, currentFolder);
        return previous.month;
      }
    }
    if (read.kind === 'unreadable' || read.kind === 'empty') {
      if (read.kind === 'unreadable') {
        console.error('[TaskChute] Failed to parse day state file:', read.error);
      }
      if (!this.unreadableMonths.has(monthKey)) {
        this.unreadableMonths.set(monthKey, null);
      }
      let provisional = this.provisionalMonths.get(monthKey);
      if (!provisional) {
        provisional = this.normalizeMonthlyState({});
        this.ensureMetadata(provisional);
        this.provisionalMonths.set(monthKey, provisional);
      }
      return provisional;
    }

    this.provisionalMonths.delete(monthKey);
    // Another load or a write may have cached the month while this read ran; two months would let the later write drop the other's days.
    if (this.cache.has(monthKey)) {
      return this.cache.get(monthKey)!;
    }
    const monthly = this.confirmedMonth(path, read) ?? this.normalizeMonthlyState({});
    if (read.kind === 'parsed') this.lastSeen.set(monthKey, read.raw);
    this.ensureMetadata(monthly);
    // Until recovery is saved, check each read for further changes from the other device.
    if (!this.recovery.has(path)) this.cache.set(monthKey, monthly);
    this.monthFolders.set(monthly, currentFolder);
    return monthly;
  }

  /**
   * A month read unreadable (or empty) is written again only once the file is
   * empty or gone, so the write cannot replace days the plugin never read.
   * Otherwise the write is skipped until `mergeExternalChange` or a full
   * reload brings the view's day caches back in line with the file.
   */
  private async assertWritable(monthKey: string): Promise<void> {
    if (!this.unreadableMonths.has(monthKey)) return;
    const read = await this.readMonthFile(monthKey);
    if (read.kind === 'empty' || read.kind === 'missing') {
      this.unreadableMonths.delete(monthKey);
      return;
    }
    this.reportSkippedWrite(monthKey);
    throw new DayStateUnreadableError(monthKey);
  }

  private reportSkippedWrite(monthKey: string): void {
    const lastShownAt = this.unreadableMonths.get(monthKey) ?? null;
    const now = Date.now();
    if (lastShownAt !== null && now - lastShownAt < SKIPPED_WRITE_NOTICE_INTERVAL_MS) return;
    if (this.unreadableMonths.has(monthKey)) this.unreadableMonths.set(monthKey, now);
    const path = this.getStatePath(monthKey);
    if (lastShownAt === null) {
      console.error(
        `[TaskChute] Skipped saving the day state for ${monthKey}: ${path} could not be read. It is read again once the file changes.`,
      );
    }
    new Notice(t('dayState.unreadableSkipWrite', 'Could not read the {month} log file ({path}), so this change was not saved.', { month: monthKey, path }));
  }

  private folderFor(month: MonthlyDayStateFile): string {
    const readFrom = this.monthFolders.get(month);
    if (readFrom === null) {
      new Notice(t('dayState.folderMovedSkipWrite', 'The log folder has changed, so this change was not saved. Check the list and make it again.'), 10_000);
      throw new AmbiguousFolderError('log', ['', this.plugin.pathManager.getLogDataPath()]);
    }
    return readFrom ?? this.plugin.pathManager.getLogDataPath();
  }

  /** Build each candidate only when the previous write to the month has settled. */
  private enqueueMonth<T>(monthKey: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.monthWrites.get(monthKey) ?? Promise.resolve();
    const write = previous.then(operation);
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
    monthKey: string, month: MonthlyDayStateFile, folder: string,
    previous: MonthlyDayStateFile | undefined, mode: 'ordinary' | 'confirm' | 'sync' = 'ordinary',
  ): Promise<void> {
    const path = `${folder}/${monthKey}-state.json`;
    const file = this.plugin.app.vault.getAbstractFileByPath(path);
    const before = this.lastSeen.get(monthKey);
    const payload = JSON.stringify(month, null, 2);
    const recovery = this.recovery.get(path);
    const partial = recovery?.partial;
    const merging = mode === 'sync' || !!recovery;
    await this.assertWritable(monthKey);
    if (file && file instanceof TFile) {
      await this.backUpMonth(monthKey, folder, file);
    }

    let attemptedWrite = !partial;
    this.recordLocalWrite(path, payload);
    try {
      if (file instanceof TFile && partial) {
        // A sync can replace even a matching prefix between the last load and this write.
        const replace = (raw: string) => {
          if (recovery.partial !== partial || raw !== partial) throw new DayStateUnreadableError(monthKey);
          attemptedWrite = true;
          return payload;
        };
        const vault = this.plugin.app.vault;
        if (typeof vault.process === 'function') await vault.process(file, replace);
        else await vault.modify(file, replace(await vault.read(file)));
      } else if (file && file instanceof TFile) {
        await this.plugin.app.vault.modify(file, payload);
      } else {
        await this.plugin.pathManager.ensureFolderExists(folder);
        await this.plugin.app.vault.create(path, payload);
      }
    } catch (error) {
      if (partial && error instanceof DayStateUnreadableError) {
        this.removeRecordedLocalWrite(path, payload);
        delete recovery.partial;
        this.reportSkippedWrite(monthKey);
        throw error;
      }
      const read = await this.readMonthFile(monthKey, path);
      const here = peekLogFolder(this.plugin.pathManager) === folder;
      if (read.kind !== 'parsed' || read.raw !== payload) {
        this.removeRecordedLocalWrite(path, payload);
        if (read.kind === 'parsed') {
          if (previous && (merging || read.raw !== before)) {
            const { merged } = this.combineMonths(previous, read.month);
            this.recovery.set(path, { month: merged });
            if (here) {
              this.cache.delete(monthKey);
              this.lastSeen.set(monthKey, read.raw);
            }
          } else if (here) {
            this.rememberMonth(monthKey, read.month, folder, read.raw);
          }
          if (mode === 'ordinary' || (here && read.raw === before)) throw error;
          throw new UnconfirmedDayWrite(read.month);
        }
        if (here) this.cache.delete(monthKey);
        if (previous) {
          // A failed lock or read before replace ran cannot have produced a new fragment.
          const observed = read.kind === 'unreadable' ? read.raw : undefined;
          this.recovery.set(path, {
            month: previous,
            partial: attemptedWrite && observed && payload.startsWith(observed) ? observed : recovery?.partial,
            attempted: attemptedWrite && read.kind === 'unreadable' && observed === undefined ? payload : undefined,
          });
          if (read.kind === 'unreadable' && read.error instanceof SyntaxError) {
            await this.backUpMonth(monthKey, folder, JSON.stringify(previous, null, 2));
          }
        }
        if (mode !== 'ordinary' && read.kind !== 'missing') throw new UnconfirmedDayWrite();
        throw error;
      }
      if (mode === 'ordinary') {
        if (here) this.rememberMonth(monthKey, month, folder, payload);
        throw error;
      }
    }
    if (peekLogFolder(this.plugin.pathManager) === folder) this.rememberMonth(monthKey, month, folder, payload);
    else this.recovery.delete(path);
  }

  private rememberMonth(monthKey: string, month: MonthlyDayStateFile, folder: string, payload: string): void {
    this.recovery.delete(`${folder}/${monthKey}-state.json`);
    this.provisionalMonths.delete(monthKey);
    this.monthFolders.set(month, folder);
    this.lastSeen.set(monthKey, payload);
    this.cache.set(monthKey, month);
  }

  /**
   * Backs up the month as a set (this day state as it was before the write,
   * and the execution log as it is now) once per backup interval, so comments
   * written on a day nobody stops a task are backed up too. The interval is
   * shared with the execution log's backups (`claimBackup`). After a truncated
   * write, back up the last confirmed contents even within that interval.
   */
  private async backUpMonth(monthKey: string, folder: string, source: TFile | string): Promise<void> {
    const plugin = withLogFolder(this.plugin, folder);
    const now = Date.now();
    let claim: BackupClaim | null = null;
    try {
      claim = claimBackup(plugin, monthKey, { now, force: typeof source === 'string' });
      if (!claim) return;
      const previous = typeof source === 'string' ? source : await this.plugin.app.vault.read(source);
      if (!isWholeJson(previous)) {
        claim.release();
        return;
      }
      const tasks = await readIfExists(plugin, tasksLogPath(plugin, monthKey));
      await writeMonthBackupSet(plugin, monthKey, { tasks, state: previous }, new Date(now));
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
    if (this.plugin.pathManager.requireGroupFolderPath) {
      await this.plugin.pathManager.requireGroupFolderPath('log');
    }
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    const month = this.normalizeMonthlyState(parsed);
    this.ensureMetadata(month);
    month.metadata.lastUpdated = new Date().toISOString();
    const folder = this.folderFor(month);
    await this.enqueueMonth(monthKey, async () => {
      const path = `${folder}/${monthKey}-state.json`;
      const read = await this.readMonthFile(monthKey, path);
      const cached = this.cachedLogFolder === folder ? this.cache.get(monthKey) : undefined;
      const previous = this.confirmedMonth(path, read) ?? cached;
      this.unreadableMonths.delete(monthKey);
      await this.writeMonthNow(monthKey, month, folder, previous);
    });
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

  private cachedLogFolder: string | null = null;
  /** The log folder each month was read from; null when its file there could not be read. */
  private readonly monthFolders = new WeakMap<MonthlyDayStateFile, string | null | undefined>();
  private readonly heldDays = new WeakSet<DayState>();
  private readonly dayReads = new WeakMap<DayState, { dateKey: string; original?: DayState }>();
  /** A copy without a read marker may still refer to the day before a concurrent write. */
  private readonly overlappingDays = new Set<string>();

  inheritDayRead(source: DayState, copy: DayState): DayState {
    const read = this.dayReads.get(source);
    if (read) this.dayReads.set(copy, read);
    return copy;
  }

  isFolderHeld(): boolean {
    return Boolean(this.plugin.pathManager.peekGroupFolderPath && this.plugin.pathManager.peekGroupFolderPath('log') === null);
  }

  async requireFolder(): Promise<void> {
    if (this.plugin.pathManager.requireGroupFolderPath) {
      await this.plugin.pathManager.requireGroupFolderPath('log');
    }
  }

  async loadDay(date: Date): Promise<DayState> {
    const held = this.isFolderHeld();
    const monthKey = this.getMonthKey(date);
    const dateKey = this.getDateKey(date);
    const month = await this.loadMonth(monthKey);
    const original = month.days[dateKey] ?? createEmptyDayState();
    const day = cloneDayState(original);
    const duringWrite = this.monthWrites.has(monthKey);
    if (duringWrite) this.overlappingDays.add(dateKey);
    this.dayReads.set(day, { dateKey, original: duringWrite ? original : undefined });
    if (held) this.heldDays.add(day);
    return day;
  }

  async saveDay(date: Date, state: DayState): Promise<void> {
    if (this.heldDays.has(state) && this.areDayStatesEqual(createEmptyDayState(), state)) {
      return;
    }
    const comments = state.comments;
    const dateKey = this.getDateKey(date);
    const source = this.dayReads.get(state);
    const read = source?.dateKey === dateKey ? source : undefined;
    const detached = !read && this.overlappingDays.has(dateKey);
    let submitted: DayState | undefined;
    await this.changeDay(date, (current, queued) => {
      // A detached copy cannot tell us which entries were deliberately removed.
      const before = detached ? createEmptyDayState() : read?.original ?? queued;
      const next = { ...state };
      if (detached) {
        for (const key of ['orders', 'ordersMeta', 'slotOverrides', 'slotOverridesMeta'] as const) {
          if (current[key]) Object.assign(next, { [key]: { ...current[key], ...state[key] } });
        }
        if (current.recipeProgress) {
          next.recipeProgress = mergeRecipeProgress(current.recipeProgress, state.recipeProgress ?? {}).merged;
        }
      }
      // A task added while a check is being saved must not revert that check.
      if (before) {
        submitted = cloneDayState(state);
        for (const key of Object.keys({ ...before, ...current }) as (keyof DayState)[]) {
          if (key === 'comments') continue;
          const original = JSON.stringify(before[key]);
          if (JSON.stringify(state[key]) === original) {
            Object.assign(next, { [key]: current[key] });
          } else if (key === 'deletedInstances' && JSON.stringify(current[key]) !== original) {
            next.deletedInstances = mergeDeletedInstances(current[key], state[key]).merged;
          } else if (key === 'hiddenRoutines' && JSON.stringify(current[key]) !== original) {
            next.hiddenRoutines = mergeHiddenRoutines(current[key], state[key]).merged;
          }
        }
        const prior = before.duplicatedInstances;
        const requested = state.duplicatedInstances;
        if (requested.length > prior.length && JSON.stringify(requested.slice(0, prior.length)) === JSON.stringify(prior)) {
          const existing = new Set(current.duplicatedInstances.map(item => item.instanceId));
          const additions = requested.slice(prior.length).filter(item => !existing.has(item.instanceId));
          next.duplicatedInstances = [...current.duplicatedInstances, ...additions];
        } else if (JSON.stringify(requested) !== JSON.stringify(prior)) {
          // Removing a duplicate from the view cannot remove one it never saw.
          const seen = new Set([...prior, ...requested].map(item => item.instanceId));
          const unseen = current.duplicatedInstances.filter(item => !seen.has(item.instanceId));
          next.duplicatedInstances = [...unseen, ...requested];
        }
      }
      next.comments = current.comments?.length ? mergeDayComments(current.comments, comments).merged : comments;
      return next;
    }, false);
    // The view still holds what it submitted, not necessarily the merged day.
    this.dayReads.set(state, { dateKey, original: submitted });
  }

  updateDay(
    date: Date, mutator: (state: DayState) => DayState | void, confirmWrite?: 'comment' | 'recipe',
  ): Promise<DayState> {
    return this.changeDay(date, mutator, confirmWrite !== undefined).then(day => {
      this.dayReads.set(day, { dateKey: this.getDateKey(date) });
      return day;
    });
  }

  private async changeDay(
    date: Date, mutator: (state: DayState, before?: DayState) => DayState | void, confirm: boolean,
  ): Promise<DayState> {
    if (this.plugin.pathManager.requireGroupFolderPath) {
      await this.plugin.pathManager.requireGroupFolderPath('log');
    }
    const monthKey = this.getMonthKey(date);
    const dateKey = this.getDateKey(date);
    const loaded = await this.loadMonth(monthKey);
    const folder = this.folderFor(loaded);
    if (this.unreadableMonths.has(monthKey)) await this.assertWritable(monthKey);
    return this.enqueueMonth(monthKey, async () => {
      const path = `${folder}/${monthKey}-state.json`;
      let month: MonthlyDayStateFile;
      if (peekLogFolder(this.plugin.pathManager) === folder) {
        month = await this.loadMonth(monthKey);
      } else {
        const read = await this.readMonthFile(monthKey, path);
        if (read.kind === 'unreadable') throw new DayStateUnreadableError(monthKey);
        month = this.confirmedMonth(path, read) ?? loaded;
      }
      const current = month.days[dateKey] ?? createEmptyDayState();
      const working = cloneDayState(current);
      const before = loaded.days[dateKey] === month.days[dateKey] ? undefined : loaded.days[dateKey] ?? createEmptyDayState();
      const result = mutator(working, before) ?? working;
      if (!this.recovery.has(path) && this.areDayStatesEqual(current, result)) return cloneDayState(current);
      const draft = {
        ...month,
        days: { ...month.days, [dateKey]: cloneDayState(result) },
        metadata: { ...month.metadata, lastUpdated: new Date().toISOString() },
      };
      await this.writeMonthNow(monthKey, draft, folder, month, confirm ? 'confirm' : 'ordinary');
      return cloneDayState(result);
    });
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

  async renameTaskPath(oldPath: string, newPath: string, ...when: [since?: number, until?: number]): Promise<void> {
    const normalizedOld = typeof oldPath === 'string' ? oldPath.trim() : '';
    const normalizedNew = typeof newPath === 'string' ? newPath.trim() : '';
    if (!normalizedOld || !normalizedNew || normalizedOld === normalizedNew) {
      return;
    }

    const files = this.collectStateFiles();
    for (const file of files) {
      let recordedPayload: string | null = null;
      try {
        const raw = await this.plugin.app.vault.read(file);
        const parsed: unknown = raw ? JSON.parse(raw) : {};
        const monthly = this.normalizeMonthlyState(parsed);
        const mutated = renamePathsInMonthlyState(monthly, normalizedOld, normalizedNew, ...when);
        if (!mutated) {
          continue;
        }
        this.ensureMetadata(monthly);
        const payload = JSON.stringify(monthly, null, 2);
        recordedPayload = payload;
        this.recordLocalWrite(file.path, payload);
        await this.plugin.app.vault.modify(file, payload);
        const monthKey = this.extractMonthKeyFromPath(file.path);
        if (monthKey) {
          this.cache.set(monthKey, monthly);
          this.lastSeen.set(monthKey, payload);
        }
      } catch (error) {
        if (recordedPayload !== null) {
          const persistedDespiteError = await this.didPersistPayload(file.path, recordedPayload);
          if (!persistedDespiteError) {
            this.removeRecordedLocalWrite(file.path, recordedPayload);
          }
        }
        console.warn('[DayStatePersistenceService] Failed to rename task path', file.path, error);
      }
    }

    for (const [monthKey, cached] of this.cache.entries()) {
      if (!cached) continue;
      if (renamePathsInMonthlyState(cached, normalizedOld, normalizedNew, ...when)) {
        this.cache.set(monthKey, cached);
      }
    }
    for (const [path, recovery] of this.recovery) {
      if (this.extractMonthKeyFromPath(path)) renamePathsInMonthlyState(recovery.month, normalizedOld, normalizedNew, ...when);
    }
  }

  clearCache(): void {
    this.cachedLogFolder = null;
    this.cache.clear();
    this.overlappingDays.clear();
    this.unreadableMonths.clear();
    this.provisionalMonths.clear();
  }

  clearCacheForDate(dateKey: string): void {
    const date = this.getDateFromKey(dateKey);
    const monthKey = this.getMonthKey(date);
    this.cache.delete(monthKey);
    this.overlappingDays.delete(dateKey);
  }

  /**
   * Merge external changes (from Obsidian Sync) with local cache.
   * Uses OR-Set + Tombstone conflict resolution.
   * - deletedInstances: newer deletedAt/restoredAt wins
   * - hiddenRoutines: newer hiddenAt/restoredAt wins
   * - slotOverrides: newer updatedAt wins
   */
  async mergeExternalChange(monthKey: string): Promise<{
    merged: MonthlyDayStateFile | null
    affectedDateKeys: string[]
  }> {
    const folder = peekLogFolder(this.plugin.pathManager);
    if (!folder) return { merged: null, affectedDateKeys: [] };
    // Capture the incoming file before an in-flight local write replaces it.
    const before = this.lastSeen.get(monthKey);
    const incoming = this.readMonthFile(monthKey);
    return this.enqueueMonth(monthKey, async () => {
      const read = await incoming;
      if (read.kind === 'parsed' && peekLogFolder(this.plugin.pathManager) === folder && this.lastSeen.get(monthKey) === before) {
        this.lastSeen.set(monthKey, read.raw);
      }
      return this.mergeIncoming(monthKey, folder, read);
    });
  }

  private async mergeIncoming(monthKey: string, folder: string, read: MonthFileRead) {
    if (peekLogFolder(this.plugin.pathManager) !== folder) return { merged: null, affectedDateKeys: [] };
    const previous = this.recovery.get(this.getStatePath(monthKey));
    const confirmed = read.kind === 'parsed' && previous?.attempted === read.raw;
    const localCached = confirmed ? undefined : this.cache.get(monthKey) ?? previous?.month;
    if (read.kind === 'missing') {
      return {
        merged: localCached ?? null,
        affectedDateKeys: [],
      };
    }
    if (read.kind === 'unreadable' || read.kind === 'empty') {
      if (read.kind === 'unreadable') {
        console.error('[DayStatePersistenceService] Failed to parse remote state for merge:', read.error);
      } else if (!this.unreadableMonths.has(monthKey)) {
        this.unreadableMonths.set(monthKey, null);
      }
      return {
        merged: localCached ?? null,
        affectedDateKeys: [],
      };
    }
    const remoteState = read.month;

    // A month read unreadable may have left the view's day caches built from
    // nothing, so the view reloads every day in the file.
    const wasUnreadable = this.unreadableMonths.delete(monthKey);
    this.provisionalMonths.delete(monthKey);
    if (!localCached) {
      this.rememberMonth(monthKey, remoteState, folder, read.raw);
      return {
        merged: remoteState,
        affectedDateKeys: Object.keys(remoteState.days),
      };
    }

    const { merged, affectedDateKeys } = this.combineMonths(localCached, remoteState);
    if (affectedDateKeys.length || previous) {
      merged.metadata.lastUpdated = new Date().toISOString();
      try {
        // Both inputs to a sync were saved. Neither contains a draft from the view.
        await this.writeMonthNow(monthKey, merged, folder, merged, 'sync');
      } catch (error) {
        console.warn('[DayStatePersistenceService] Failed to persist merged state:', error);
        new Notice(t('dayState.syncSaveFailed', 'Could not save the combined records for {month}.', { month: monthKey }));
      }
    }

    return {
      merged,
      affectedDateKeys: wasUnreadable
        ? Array.from(new Set([...affectedDateKeys, ...Object.keys(remoteState.days)]))
        : affectedDateKeys,
    };
  }

  private combineMonths(localCached: MonthlyDayStateFile, remoteState: MonthlyDayStateFile) {
    // Merge each day's state
    const mergedMonthly = cloneMonthlyState(localCached);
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
        mergedDiffersFromLocal
      ) {
        affectedDateKeys.push(dateKey);
      }

      mergedMonthly.days[dateKey] = mergedDay;
    }

    return { merged: mergedMonthly, affectedDateKeys };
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

    const folder = peekLogFolder(this.plugin.pathManager);
    await this.enqueueMonth(monthKey, () => {
      if (peekLogFolder(this.plugin.pathManager) !== folder) throw new AmbiguousFolderError('log', [folder ?? '', '']);
      return this.mergeAndSaveNow(monthKey, localDayStates);
    });
  }

  private async mergeAndSaveNow(monthKey: string, localDayStates: Map<string, DayState>): Promise<void> {
    // Clear cache to force a fresh read from disk
    this.cache.delete(monthKey);
    const diskMonth = await this.loadMonth(monthKey);

    const mergedMonthly = cloneMonthlyState(diskMonth);
    const folder = this.folderFor(diskMonth);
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
    await this.writeMonthNow(monthKey, mergedMonthly, folder, diskMonth, 'confirm');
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
    if (monthKey && this.unreadableMonths.has(monthKey)) return false;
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
    return this.inheritDayRead(state, cloneDayState(state));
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
