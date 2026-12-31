import { Notice } from 'obsidian';
import { t } from '../i18n';
import { DayComment, DayState, DeletedInstance, HiddenRoutine, DayStateServiceAPI, RecipeProgressEntry } from '../types';
import { generateCommentId, mergeDayComments, visibleComments } from './dayState/comments';
import { renamePathsInDayState } from './dayState/pathRename';
import { ChangedElsewhereError } from '../utils/changedElsewhere';
import { type DayStatePersistenceService, UnconfirmedDayWrite } from './DayStatePersistenceService';
import { DayStateUnreadableError } from './dayState/DayStateUnreadableError';
import { AmbiguousFolderError, isAmbiguousFolderError } from './folderNames';
import { getEffectiveDeletedAt, isDeleted as isDeletedEntry, isHidden as isHiddenEntry, isLegacyDeletionEntry, mergeDeletedInstances } from './dayState/conflictResolver';

export interface DayStateStoreServiceOptions {
  dayStateService: DayStateServiceAPI & Partial<Pick<DayStatePersistenceService, 'updateDay' | 'inheritDayRead'>>;
  getCurrentDateString: () => string;
  parseDateString: (dateKey: string) => Date;
  cache?: Map<string, DayState>;
  /** The save of a log folder just chosen, while it runs. */
  logFolderSaving?: () => Promise<unknown> | null;
  getLogDataPath?: () => string;
  /** A day was not saved because the log folder changed: the comments left in no file, and whether the day in use is still of the other folder. */
  onFolderMoved?: (dateKey: string, unsaved: UnsavedComment[], stale: boolean) => void;
}

export interface UnsavedComment {
  comment: DayComment;
  rewritten: boolean;
}

type CommentWrite = { folder: string; original?: DayComment };
type CommentListener = (folder: string, key: string, comments: DayComment[]) => void;
/** A save that does not end must not keep the list from being read. */
const CHOSEN_SAVE_WAIT_MS = 3_000;
const commentListeners = new WeakMap<DayStateServiceAPI, Set<CommentListener>>();
const monthOperationQueues = new WeakMap<DayStateServiceAPI, Map<string, Promise<void>>>();

export class DayStateStoreService {
  private cache: Map<string, DayState>;
  /** Days made up before the file was read, never taken for the stored day; see `ensure`. */
  private unread = new Map<string, DayState>();
  private currentKey: string | null = null;
  private currentState: DayState | null = null;
  private cacheGeneration = 0;

  /** Reference-counted write barrier depth. persist/persistAsync are suppressed while > 0. */
  private barrierDepth = 0;
  /** Month keys that have pending writes accumulated during barrier. */
  private pendingWriteMonthKeys = new Set<string>();
  /** Date keys that have pending writes during barrier (to collect DayState from cache). */
  private pendingWriteDateKeys = new Set<string>();
  /** Snapshots captured at persist-time during barrier to survive later cache clear/reload. */
  private pendingWriteSnapshots = new Map<string, DayState>();
  /** The log folder each cached day was read from, and each day waiting for the barrier. */
  private readonly readFrom = new Map<string, string | null>();
  private readonly pendingFrom = new Map<string, string | null>();
  private readonly unconfirmed = new WeakMap<DayComment, DayComment | undefined>();
  private readonly commentSaves = new WeakMap<DayComment, Promise<boolean>>();
  private readonly heldSaves = new Map<string, Array<(error?: Error) => void>>();
  private readonly uncertain = new Map<string, DayComment>();
  private movedToldAt = 0;
  /** From a choice of the log folder to the end of the read it starts. */
  private folderJustChosen = false;

  constructor(private readonly options: DayStateStoreServiceOptions) {
    this.cache = options.cache ?? new Map<string, DayState>();
  }

  private async enqueueMonthOperation<T>(
    monthKey: string,
    operation: (folder: string) => Promise<T>,
    anyFolder = false,
  ): Promise<T> {
    const service = this.options.dayStateService;
    if (this.logFolder() === null) await service.requireFolder?.();
    const folder = this.options.getLogDataPath?.() ?? '';
    const file = `${folder}/${monthKey}-state.json`;
    const queues = monthOperationQueues.get(service) ?? new Map<string, Promise<void>>();
    monthOperationQueues.set(service, queues);
    const previous = queues.get(file) ?? Promise.resolve();
    const current = previous
      .catch(() => undefined)
      .then(() => {
        if (!anyFolder && this.logFolder() !== folder) throw this.folderMoved(folder);
        return operation(folder);
      });
    const queueTail = current.then(
      () => undefined,
      () => undefined,
    );
    queues.set(file, queueTail);

    try {
      return await current;
    } finally {
      if (queues.get(file) === queueTail) {
        queues.delete(file);
      }
    }
  }

  private logFolder(): string | null {
    return this.options.dayStateService.isFolderHeld?.() ? null : this.options.getLogDataPath?.() ?? '';
  }

  /** The log folder a day was read from: a rewrite of its comments is saved only there. */
  folderOf(dateKey: string): string {
    return this.readFrom.get(dateKey) ?? this.logFolder() ?? '';
  }

  /** Tells that a change was not saved: its day is of another log folder than the one now in use. */
  private folderMoved(from: string): AmbiguousFolderError {
    if (Date.now() - this.movedToldAt > 1000) {
      this.movedToldAt = Date.now();
      new Notice(t('dayState.folderMovedSkipWrite', 'The log folder has changed, so this change was not saved. Check the list and make it again.'), 10_000);
    }
    return new AmbiguousFolderError('log', [from, this.logFolder() ?? '']);
  }

  /** Forgets the days for the folder just chosen. What waited for the choice is saved now, and the next read must hold it. */
  forgetForChosenFolder(): void {
    this.folderJustChosen = true;
    this.clear();
  }

  private async savesOf(monthKey: string): Promise<void> {
    const saves = monthOperationQueues.get(this.options.dayStateService)?.get(`${this.logFolder()}/${monthKey}-state.json`);
    if (!saves) return;
    let timer = 0;
    await Promise.race([saves, new Promise<void>((resolve) => { timer = window.setTimeout(resolve, CHOSEN_SAVE_WAIT_MS); })]);
    window.clearTimeout(timer);
  }

  async ensure(dateKey?: string, makeCurrent = true): Promise<DayState> {
    const key = dateKey ?? this.options.getCurrentDateString();
    if (this.options.dayStateService.isFolderHeld?.()) {
      const provisional = this.getStateFor(key);
      return makeCurrent ? this.setCurrent(key, provisional) : provisional;
    }
    const cached = this.cache.get(key);
    if (cached && !this.unread.has(key)) {
      return makeCurrent ? this.setCurrent(key, cached) : cached;
    }

    const generation = this.cacheGeneration;
    if (!cached && this.folderJustChosen) await this.savesOf(key.slice(0, 7));
    const from = this.logFolder();
    const loaded = cached ?? (await this.options.dayStateService.loadDay(this.options.parseDateString(key)));
    if (generation !== this.cacheGeneration) {
      return this.ensure(key, makeCurrent);
    }
    const normalized = this.normalizeState(loaded);
    const liveState = this.withUnread(key, this.cache.get(key) ?? normalized);
    if (!cached) this.readFrom.set(key, from);
    this.cache.set(key, liveState);
    return makeCurrent ? this.setCurrent(key, liveState) : liveState;
  }

  /** The stored day with what was added to it before it was read, as the object already handed out for the day. */
  private withUnread(key: string, stored: DayState): DayState {
    const made = this.unread.get(key);
    this.unread.delete(key);
    if (!made) return stored;
    const live = Object.assign(this.cache.get(key) ?? made, this.normalizeState({
      hiddenRoutines: [...stored.hiddenRoutines, ...made.hiddenRoutines],
      deletedInstances: mergeDeletedInstances(made.deletedInstances, stored.deletedInstances).merged,
      duplicatedInstances: [...stored.duplicatedInstances, ...made.duplicatedInstances],
      slotOverrides: { ...Object.fromEntries(Object.entries(stored.slotOverrides).filter(([task]) => !made.slotOverridesMeta?.[task])), ...made.slotOverrides },
      slotOverridesMeta: made.slotOverridesMeta ? { ...stored.slotOverridesMeta, ...made.slotOverridesMeta } : stored.slotOverridesMeta,
      orders: { ...stored.orders, ...made.orders },
      ordersMeta: made.ordersMeta ? { ...stored.ordersMeta, ...made.ordersMeta } : stored.ordersMeta,
      recipeProgress: { ...stored.recipeProgress, ...made.recipeProgress },
      comments: [...(stored.comments ?? []), ...(made.comments ?? [])],
    }));
    return this.inheritDayRead(stored, live);
  }

  /**
   * Atomically update one date without changing the store's shared current
   * date. The persistence layer performs the read-modify-write; afterward the
   * same idempotent mutation is applied to whichever live cache object won any
   * concurrent view load, preserving its object identity.
   */
  async mutateSnapshot(
    dateKey: string,
    mutator: (state: DayState) => DayState | void,
    confirmWrite?: 'recipe',
  ): Promise<DayState> {
    const generation = this.cacheGeneration;
    // Day states are persisted in one file per month, so different dates in
    // the same month must share a queue as well.
    const monthKey = dateKey.slice(0, 7);
    return await this.enqueueMonthOperation(
      monthKey,
      () => this.performSnapshotMutation(dateKey, generation, mutator, confirmWrite),
      true,
    );
  }

  private async performSnapshotMutation(
    dateKey: string,
    generation: number,
    mutator: (state: DayState) => DayState | void,
    confirmWrite?: 'recipe',
  ): Promise<DayState> {
    const date = this.options.parseDateString(dateKey);
    let persisted: DayState;
    if (typeof this.options.dayStateService.updateDay === 'function') {
      persisted = await this.options.dayStateService.updateDay(date, mutator, confirmWrite);
    } else {
      const loaded = await this.options.dayStateService.loadDay(date);
      const working = this.cloneState(this.normalizeState(loaded));
      persisted = this.inheritDayRead(working, this.normalizeState(mutator(working) ?? working));
      await this.options.dayStateService.saveDay(date, persisted);
    }

    const liveState = this.cache.get(dateKey);
    const pendingSnapshot = this.pendingWriteSnapshots.get(dateKey);
    if (pendingSnapshot) {
      const pendingResult = mutator(pendingSnapshot);
      if (pendingResult && pendingResult !== pendingSnapshot) {
        this.pendingWriteSnapshots.set(dateKey, this.inheritDayRead(pendingSnapshot, pendingResult));
      }
    }
    if (liveState) {
      const result = mutator(liveState);
      if (result && result !== liveState) {
        this.cache.set(dateKey, this.inheritDayRead(liveState, result));
        if (this.currentKey === dateKey) this.currentState = result;
        return result;
      }
      return liveState;
    }

    const normalized = this.cloneState(this.normalizeState(persisted));
    // A clear() during persistence deliberately invalidates all live objects.
    // Keep the persisted result on disk, but do not resurrect a cleared cache.
    if (generation !== this.cacheGeneration) {
      return normalized;
    }
    this.readFrom.set(dateKey, this.logFolder());
    this.cache.set(dateKey, normalized);
    if (this.currentKey === dateKey) this.currentState = normalized;
    return normalized;
  }

  snapshot(dateKey: string): DayState | null {
    return this.cache.get(dateKey) ?? null;
  }

  getCurrent(): DayState {
    if (this.currentState) {
      return this.currentState;
    }
    const key = this.options.getCurrentDateString();
    const cached = this.cache.get(key);
    if (cached) {
      return this.setCurrent(key, cached);
    }
    return this.getStateFor(key);
  }

  clear(dateKey?: string): void {
    this.cacheGeneration += 1;
    if (dateKey) {
      this.cache.delete(dateKey);
      if (this.currentKey === dateKey) {
        this.currentKey = null;
        this.currentState = null;
      }
      if (typeof this.options.dayStateService.clearCacheForDate === 'function') {
        void this.options.dayStateService.clearCacheForDate(dateKey);
      }
      return;
    }
    this.cache.clear();
    this.currentKey = null;
    this.currentState = null;
    // Also clear the persistence layer's month-level cache to pick up external changes
    if (typeof this.options.dayStateService.clearCache === 'function') {
      void this.options.dayStateService.clearCache();
    }
  }

  getCurrentKey(): string | null {
    return this.currentKey;
  }

  persist(dateKey?: string): Promise<void> {
    const key = dateKey ?? this.options.getCurrentDateString();
    const saving = this.persistRead(key);
    void saving.catch((error: unknown) => {
      if (isAmbiguousFolderError(error)) this.reportMoved(key, []);
    });
    return saving;
  }

  /** Saves a day into the log folder it was read from, never into another one chosen since. */
  private persistRead(key: string, comment?: DayComment): Promise<void> {
    const day = this.cache.get(key);
    const from = day && this.readFrom.get(key);
    if (day && typeof from === 'string' && this.logFolder() !== from) return this.persistElsewhere(key, day, from, comment);
    if (this.barrierDepth > 0) {
      const held = this.pendingFrom.get(key);
      if (typeof held === 'string' && held !== this.logFolder()) this.dropPending(key, held);
      this.pendingFrom.set(key, from ?? null);
    }
    return this.persistChange(key, comment);
  }

  /** Lets go of what a day of another log folder left for the end of the barrier. */
  private dropPending(key: string, from: string): void {
    this.endHeldSaves(key, this.folderMoved(from));
    this.clearPendingForDateKey(key);
    this.reportMoved(key, []);
  }

  private reportMoved(key: string, unsaved: UnsavedComment[]): void {
    this.options.onFolderMoved?.(key, unsaved, this.isOfOtherFolder(key));
  }

  private isOfOtherFolder(key: string): boolean {
    const folder = this.logFolder();
    return folder !== null && this.cache.has(key) && this.folderOf(key) !== folder;
  }

  private async persistElsewhere(key: string, day: DayState, from: string, comment?: DayComment): Promise<void> {
    if (this.logFolder() === null) await this.options.dayStateService.requireFolder?.();
    if (this.logFolder() !== from) throw this.folderMoved(from);
    if (this.cache.get(key) === day) return this.persistChange(key, comment);
    // The choice made the list forget the day, with this change in it.
    this.pendingWriteDateKeys.add(key);
    this.setPendingDay(key, day, comment);
    this.pendingFrom.set(key, from);
    if (this.barrierDepth === 0) await this.flushPendingWrites();
    else if (comment) await this.holdComment(key);
  }

  private setPendingDay(key: string, day: DayState, comment?: DayComment): void {
    // A separate write still in flight must not be retried by this flush.
    const pending = this.pendingWriteSnapshots.get(key)?.comments;
    const confirmed = day.comments?.flatMap(entry => this.confirmedVersion(entry) ?? []);
    const held = mergeDayComments(pending, comment ? [comment] : undefined).merged;
    if (held.length) day.comments = mergeDayComments(day.comments, held).merged;
    const comments = day.comments ? mergeDayComments(confirmed, held).merged : undefined;
    this.pendingWriteSnapshots.set(key, this.cloneState(this.inheritDayRead(day, { ...day, comments })));
  }

  private async persistChange(dateKey?: string, comment?: DayComment, check?: CommentWrite): Promise<void> {
    const key = dateKey ?? this.options.getCurrentDateString();
    if (!comment && !this.cache.has(key) && !this.unread.has(key)) return;
    if (this.options.dayStateService.isFolderHeld?.()) {
      await this.options.dayStateService.requireFolder?.();
    }
    const requestedState = this.unread.has(key) ? await this.ensure(key, false) : this.cache.get(key);
    if (check && comment) {
      if (this.isBarrierActive()) throw new Error('Comment save deferred');
      return this.enqueueMonthOperation(key.slice(0, 7), folder => this.writeCheckedComment(key, folder, comment, check));
    }
    if (!requestedState) {
      if (comment) throw new Error('Comment day was cleared');
      return;
    }

    // When barrier is active, defer the write
    if (this.barrierDepth > 0) {
      const monthKey = key.substring(0, 7); // "2026-02-19" → "2026-02"
      this.pendingWriteMonthKeys.add(monthKey);
      this.pendingWriteDateKeys.add(key);
      this.setPendingDay(key, requestedState, comment);
      if (comment) await this.holdComment(key);
      return;
    }

    const pending = this.pendingWriteSnapshots.get(key);
    const monthKey = key.substring(0, 7);
    await this.enqueueMonthOperation(monthKey, async (folder) => {
      const service = this.options.dayStateService;
      const date = this.options.parseDateString(key);
      if (comment && service.updateDay) {
        await this.writeCheckedComment(key, folder, comment);
        return;
      }
      const state = this.cache.get(key) ?? requestedState;
      if (!comment && state.comments?.some(entry => this.unconfirmed.has(entry))) {
        const comments = state.comments.flatMap(entry => this.confirmedVersion(entry) ?? []);
        const filtered = this.inheritDayRead(state, { ...state, comments });
        await service.saveDay(date, filtered);
        this.inheritDayRead(filtered, state);
      } else {
        await service.saveDay(date, state);
      }
      if (pending && pending === this.pendingWriteSnapshots.get(key) && !this.heldSaves.has(key)) {
        this.clearPendingForDateKey(key);
      }
    });
  }

  /** For `since` and `until`, see renamePathsInDayState. */
  async renameTaskPath(oldPath: string, newPath: string, ...when: [since?: number, until?: number]): Promise<void> {
    const normalizedOld = typeof oldPath === 'string' ? oldPath.trim() : '';
    const normalizedNew = typeof newPath === 'string' ? newPath.trim() : '';
    if (!normalizedOld || !normalizedNew || normalizedOld === normalizedNew) {
      return;
    }

    for (const state of [...this.cache.values(), ...this.unread.values()]) {
      if (!state) continue;
      renamePathsInDayState(state, normalizedOld, normalizedNew, ...when);
    }

    if (this.currentState) {
      renamePathsInDayState(this.currentState, normalizedOld, normalizedNew, ...when);
    }

    await this.options.dayStateService.renameTaskPath(normalizedOld, normalizedNew, ...when);
  }

  getHidden(dateKey?: string): HiddenRoutine[] {
    const state = this.getStateFor(dateKey);
    return state.hiddenRoutines ?? [];
  }

  setHidden(entries: HiddenRoutine[], dateKey?: string): void {
    const state = this.getStateFor(dateKey);
    state.hiddenRoutines = entries.filter(Boolean);
    this.persistAsync(dateKey);
  }

  isHidden(target: { instanceId?: string; path?: string; dateKey?: string }): boolean {
    const { instanceId, path } = target;
    const hiddenEntries = this.getHidden(target.dateKey);
    return hiddenEntries.some((hidden) => {
      if (!hidden) return false;
      if (typeof hidden === 'string') {
        return hidden === path;
      }
      if (!isHiddenEntry(hidden)) {
        return false;
      }
      if (hidden.instanceId && hidden.instanceId === instanceId) return true;
      if (hidden.instanceId === null && hidden.path && hidden.path === path) return true;
      return false;
    });
  }

  getDeleted(dateKey?: string): DeletedInstance[] {
    const state = this.getStateFor(dateKey);
    return state.deletedInstances ?? [];
  }

  setDeleted(entries: DeletedInstance[], dateKey?: string): void {
    const state = this.getStateFor(dateKey);
    const normalized = entries
      .filter(Boolean)
      .map((entry) => {
        if (!entry) return entry;
        const trimmedId = typeof entry.taskId === 'string' ? entry.taskId.trim() : '';
        if (trimmedId.length > 0 && entry.taskId !== trimmedId) {
          return { ...entry, taskId: trimmedId };
        }
        return entry;
      });

    const deduped: DeletedInstance[] = [];
    const permanentIndexByTaskId = new Map<string, number>();
    const getLatestOperation = (entry: DeletedInstance): number =>
      Math.max(getEffectiveDeletedAt(entry), entry.restoredAt ?? 0);
    for (const entry of normalized) {
      if (!entry) continue;
      if (entry.taskId && entry.deletionType === 'permanent') {
        const existingIndex = permanentIndexByTaskId.get(entry.taskId);
        if (existingIndex === undefined) {
          permanentIndexByTaskId.set(entry.taskId, deduped.length);
          deduped.push(entry);
          continue;
        }
        const existing = deduped[existingIndex];
        if (!existing) {
          deduped[existingIndex] = entry;
          continue;
        }
        const existingLatest = getLatestOperation(existing);
        const entryLatest = getLatestOperation(entry);
        if (entryLatest > existingLatest) {
          deduped[existingIndex] = entry;
        }
        continue;
      }
      deduped.push(entry);
    }

    state.deletedInstances = deduped;
    this.persistAsync(dateKey);
  }

  getRecipeProgress(dateKey?: string): Record<string, RecipeProgressEntry> {
    const state = this.getStateFor(dateKey);
    return state.recipeProgress ?? {};
  }

  setRecipeProgress(key: string, entry: RecipeProgressEntry, dateKey?: string): void {
    const normalizedKey = typeof key === 'string' ? key.trim() : '';
    if (!normalizedKey) return;
    const state = this.getStateFor(dateKey);
    state.recipeProgress = {
      ...(state.recipeProgress ?? {}),
      [normalizedKey]: entry,
    };
    this.persistAsync(dateKey);
  }

  watchComments(redraw: (dateKey: string) => void): () => void {
    const service = this.options.dayStateService;
    const listeners = commentListeners.get(service) ?? new Set<CommentListener>();
    const receive: CommentListener = (folder, key, comments) => {
      if (folder !== this.folderOf(key)) return;
      const day = this.cache.get(key);
      if (!day) return;
      const { merged } = mergeDayComments(day.comments, comments);
      if (!merged.some((comment, i) => comment !== day.comments?.[i])) return;
      day.comments = merged;
      redraw(key);
    };
    listeners.add(receive);
    commentListeners.set(service, listeners);
    return () => listeners.delete(receive);
  }

  private publishComments(folder: string, key: string, comments?: DayComment[]): void {
    if (!comments?.length) return;
    for (const listener of commentListeners.get(this.options.dayStateService) ?? []) {
      try {
        listener(folder, key, comments);
      } catch (error) {
        console.warn('[DayStateStoreService] Failed to refresh comments:', key, error);
      }
    }
  }

  /**
   * The day's comments (no `instanceId`) or one instance's, newest first,
   * without deleted ones. Reads only a day already loaded: it never caches an
   * empty state, which would hide the stored one from a later `ensure`.
   */
  getComments(options: { instanceId?: string; dateKey?: string } = {}): DayComment[] {
    const key = options.dateKey ?? this.options.getCurrentDateString();
    return visibleComments(this.cache.get(key)?.comments, options.instanceId);
  }

  /**
   * Adds a comment to a day, loading the day first so the write never
   * replaces a stored day with an empty one. Adds nothing and returns null
   * while no log folder is chosen, also when a choice is undone during the read.
   */
  async addCommentTo(dateKey: string, input: { text: string; instanceId?: string; at?: number }): Promise<DayComment | null> {
    await this.ensure(dateKey);
    return this.isFolderHeld() ? null : this.addComment(input, dateKey);
  }

  /** Whether the log folder is still to be chosen, or its choice to be saved. */
  isFolderHeld(): boolean {
    return Boolean(this.options.dayStateService.isFolderHeld?.() || this.options.logFolderSaving?.());
  }

  /** Waits for a choice being saved, then asks for the log folder if none is chosen. Throws when it is left unchosen or cannot be saved. */
  async requireFolder(): Promise<void> {
    for (let saving = this.options.logFolderSaving?.(); saving; saving = this.options.logFolderSaving?.()) await saving;
    await this.options.dayStateService.requireFolder?.();
  }

  /** Adds a comment; returns it, or null when the text is blank. */
  addComment(input: { text: string; instanceId?: string; at?: number }, dateKey?: string): DayComment | null {
    const text = input.text.trim();
    if (!text) return null;
    const now = Date.now();
    const key = dateKey ?? this.options.getCurrentDateString();
    const retry = this.uncertain.get(this.retryKey(key, input.instanceId, text));
    const comment: DayComment = retry ?? { id: generateCommentId(), at: input.at ?? now, text, updatedAt: now };
    if (input.instanceId) comment.instanceId = input.instanceId;
    const state = this.getStateFor(key);
    state.comments = mergeDayComments(state.comments, [comment]).merged;
    this.saveComment(key, comment);
    return comment;
  }

  async addCommentAndPersist(
    input: { text: string; instanceId?: string; at?: number },
    dateKey: string,
    pending = this.uncertain,
  ): Promise<DayComment | null> {
    const text = input.text.trim();
    if (text && this.isFolderHeld()) await this.requireFolder();
    if (!text || this.isBarrierActive()) return null;
    const now = Date.now();
    const folder = this.options.getLogDataPath?.() ?? '';
    const key = this.retryKey(dateKey, input.instanceId, text, undefined, folder);
    const comment = pending.get(key) ?? { id: generateCommentId(), at: input.at ?? now, text, updatedAt: now };
    if (input.instanceId) comment.instanceId = input.instanceId;
    await this.saveAttempt(dateKey, comment, { check: { folder }, pending });
    return comment;
  }

  /** Null text requests deletion of this exact version. */
  async saveCommentEdit(
    dateKey: string, folder: string, original: DayComment, text: string | null, pending = this.uncertain,
  ): Promise<DayComment | null> {
    const value = text === null ? original.text : text.trim();
    if (!value || this.isBarrierActive()) return null;
    const key = this.retryKey(dateKey, original.instanceId, value, original, folder);
    const updatedAt = Math.max(Date.now(), original.updatedAt + 1);
    const comment = pending.get(key) ?? (text === null
      ? { ...original, deletedAt: updatedAt, updatedAt }
      : { ...original, text: value, updatedAt });
    await this.saveAttempt(dateKey, comment, { check: { folder, original }, pending });
    return comment;
  }

  private matchesComment(entry: DayComment | undefined, expected: DayComment): boolean {
    return entry?.id === expected.id && entry.deletedAt === expected.deletedAt &&
      entry.instanceId === expected.instanceId && entry.at === expected.at &&
      entry.updatedAt === expected.updatedAt && entry.text === expected.text;
  }

  private async writeCheckedComment(key: string, folder: string, comment: DayComment, check?: CommentWrite): Promise<void> {
    const service = this.options.dayStateService;
    const date = this.options.parseDateString(key);
    const checkTarget = () => {
      if (!check) return;
      if (folder !== check.folder || folder !== (this.options.getLogDataPath?.() ?? '') ||
          (check.original && this.options.getCurrentDateString() !== key)) throw new ChangedElsewhereError();
      if (this.isBarrierActive()) throw new Error('Comment save deferred');
    };
    checkTarget();
    if (!service.updateDay) throw new Error('Comment update unavailable');
    const saved = await service.updateDay(date, day => {
      checkTarget();
      const current = day.comments?.find(entry => entry.id === comment.id);
      if (this.matchesComment(current, comment)) return;
      if (check && (check.original ? !this.matchesComment(current, check.original) : current !== undefined)) {
        throw new ChangedElsewhereError();
      }
      day.comments = mergeDayComments(day.comments, [comment]).merged;
    }, 'comment');
    if (!saved.comments?.some(entry => this.matchesComment(entry, comment))) throw new ChangedElsewhereError();
    this.acceptComments(folder, key, saved);
  }

  private acceptComments(folder: string, key: string, saved: DayState): void {
    this.publishComments(folder, key, saved.comments);
    const live = this.cache.get(key);
    if (live && this.folderOf(key) === folder) {
      live.comments = mergeDayComments(live.comments, saved.comments).merged;
    }
  }

  /** Rewrites a comment's text. Blank text deletes it (and returns the deleted comment). */
  updateComment(id: string, text: string, dateKey?: string): DayComment | null {
    const trimmed = text.trim();
    if (!trimmed) return this.deleteComment(id, dateKey);
    return this.changeComment(id, dateKey, (comment, now) =>
      comment.deletedAt !== undefined || comment.text === trimmed ? null : { ...comment, text: trimmed, updatedAt: now },
    );
  }

  /** Resolves once the save of a changed comment has ended: false when the change could not be confirmed. */
  async wasKept(comment: DayComment): Promise<boolean> {
    return (await this.commentSaves.get(comment)) ?? true;
  }

  private holdComment(key: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const held = this.heldSaves.get(key) ?? [];
      held.push(error => error === undefined ? resolve() : reject(error));
      this.heldSaves.set(key, held);
    });
  }

  private endHeldSaves(key: string, error?: Error): void {
    for (const end of this.heldSaves.get(key) ?? []) end(error);
    this.heldSaves.delete(key);
  }

  /** Deletes a comment, keeping a tombstone so other devices drop it too. Returns it for undo. */
  deleteComment(id: string, dateKey?: string): DayComment | null {
    return this.changeComment(id, dateKey, (comment, now) =>
      comment.deletedAt !== undefined ? null : { ...comment, deletedAt: now, updatedAt: now },
    );
  }

  /** Brings back a deleted comment (the undo of `deleteComment`). */
  restoreComment(id: string, dateKey?: string): DayComment | null {
    return this.changeComment(id, dateKey, (comment, now) => {
      if (comment.deletedAt === undefined) return null;
      const restored: DayComment = { ...comment, updatedAt: now };
      delete restored.deletedAt;
      return restored;
    });
  }

  private changeComment(
    id: string,
    dateKey: string | undefined,
    change: (comment: DayComment, now: number) => DayComment | null,
  ): DayComment | null {
    const key = dateKey ?? this.options.getCurrentDateString();
    if (this.isOfOtherFolder(key)) {
      this.folderMoved(this.folderOf(key));
      this.reportMoved(key, []);
      return null;
    }
    const state = this.getStateFor(dateKey);
    const comments = state.comments ?? [];
    const index = comments.findIndex((comment) => comment.id === id);
    if (index < 0) return null;
    // Keep updatedAt moving forward even if this device's clock is behind the last write.
    const now = Math.max(Date.now(), comments[index].updatedAt + 1);
    const previous = comments[index];
    const changed = change(previous, now);
    if (!changed) return null;
    const next = this.uncertain.get(this.retryKey(key, previous.instanceId, changed.text, previous)) ?? changed;
    state.comments = comments.map((comment, i) => (i === index ? next : comment));
    this.saveComment(key, next, previous);
    return next;
  }

  isDeleted(target: { taskId?: string; instanceId?: string; path?: string; dateKey?: string }): boolean {
    const { taskId, instanceId, path } = target;
    const deleted = this.getDeleted(target.dateKey);
    return deleted.some((entry) => {
      // First check if the entry matches
      const matches =
        (entry.instanceId && entry.instanceId === instanceId) ||
        (taskId && entry.taskId && entry.deletionType === 'permanent' && entry.taskId === taskId) ||
        (entry.deletionType === 'permanent' && entry.path === path);

      if (!matches) return false;

      // Check if the entry is actually deleted (not restored)
      // Uses isDeletedEntry from conflictResolver which checks deletedAt vs restoredAt
      if (isDeletedEntry(entry)) {
        return true;
      }

      return isLegacyDeletionEntry(entry);
    });
  }

  getStateFor(dateKey?: string): DayState {
    const key = dateKey ?? this.options.getCurrentDateString();
    const state = this.cache.get(key) ?? this.unread.get(key);
    if (state) {
      return state;
    }
    const emptyState = this.createEmptyState();
    this.unread.set(key, emptyState);
    return emptyState;
  }

  private setCurrent(key: string, state: DayState): DayState {
    this.currentKey = key;
    this.currentState = state;
    return state;
  }

  private persistAsync(dateKey?: string): void {
    const key = dateKey ?? this.options.getCurrentDateString();
    void this.persistRead(key).catch((error: unknown) => {
      if (isAmbiguousFolderError(error)) this.reportMoved(key, []);
      else if (!(error instanceof DayStateUnreadableError)) throw error;
    });
  }

  private retryKey(key: string, instanceId: string | undefined, text: string, original?: DayComment, folder = this.folderOf(key)): string {
    return JSON.stringify([folder, key, instanceId, original?.id, original?.updatedAt, text]);
  }

  private async saveAttempt(
    key: string, comment: DayComment,
    { check, pending = this.uncertain, previous = check?.original }: {
      check?: CommentWrite; pending?: Map<string, DayComment>; previous?: DayComment;
    },
  ): Promise<void> {
    const folder = check?.folder ?? this.folderOf(key);
    const retry = this.retryKey(key, comment.instanceId, comment.text, previous, folder);
    try {
      if (check) await this.persistChange(key, comment, check);
      else await this.persistRead(key, comment);
    } catch (error) {
      if (!(error instanceof UnconfirmedDayWrite)) throw error;
      if (!error.observed) pending.set(retry, comment);
      const saved = error.observed?.days[key];
      if (!saved?.comments?.some(entry => this.matchesComment(entry, comment))) throw error;
      this.acceptComments(folder, key, saved);
    }
    pending.delete(retry);
    if (comment.deletedAt !== undefined) {
      const post = this.retryKey(key, comment.instanceId, comment.text, undefined, folder);
      if (pending.get(post)?.id === comment.id) pending.delete(post);
    }
  }

  private confirmedVersion(entry: DayComment): DayComment | undefined {
    let version: DayComment | undefined = entry;
    while (version && this.unconfirmed.has(version)) version = this.unconfirmed.get(version);
    return version;
  }

  private saveComment(key: string, comment: DayComment, previous?: DayComment): void {
    this.unconfirmed.set(comment, previous);
    const saving = this.saveAttempt(key, comment, { previous }).then(() => {
      this.unconfirmed.delete(comment);
      return true;
    }, (error: unknown) => {
      for (const day of [this.cache.get(key), this.pendingWriteSnapshots.get(key)]) {
        if (!day?.comments) continue;
        day.comments = day.comments.flatMap(entry =>
          this.matchesComment(entry, comment) ? this.confirmedVersion(comment) ?? [] : entry);
      }
      if (error instanceof UnconfirmedDayWrite && !error.observed) {
        new Notice(t('taskChuteView.comments.unknownSave', 'Could not confirm the save. Check the comment before trying again.'));
      } else if (!isAmbiguousFolderError(error) && !(error instanceof DayStateUnreadableError)) {
        new Notice(t('projectScreen.dialog.commentFailed', 'Could not save the comment.'));
      }
      const unsaved = previous?.text === comment.text ? [] : [{ comment, rewritten: !!previous }];
      this.reportMoved(key, unsaved);
      return false;
    });
    this.commentSaves.set(comment, saving);
  }

  private clearPendingForDateKey(dateKey: string): void {
    this.pendingWriteDateKeys.delete(dateKey);
    this.pendingWriteSnapshots.delete(dateKey);
    this.pendingFrom.delete(dateKey);

    const monthKey = dateKey.substring(0, 7);
    const monthPrefix = `${monthKey}-`;
    const hasRemainingInMonth = Array.from(this.pendingWriteDateKeys)
      .some((pendingDateKey) => pendingDateKey.startsWith(monthPrefix));
    if (!hasRemainingInMonth) {
      this.pendingWriteMonthKeys.delete(monthKey);
    }
  }

  private normalizeState(state: DayState | null | undefined): DayState {
    if (!state) {
      return this.createEmptyState();
    }
    const normalized: DayState = {
      hiddenRoutines: state.hiddenRoutines ?? [],
      deletedInstances: state.deletedInstances ?? [],
      duplicatedInstances: state.duplicatedInstances ?? [],
      slotOverrides: state.slotOverrides ?? {},
      slotOverridesMeta: state.slotOverridesMeta,
      orders: state.orders ?? {},
      ordersMeta: state.ordersMeta,
    };
    if (state.recipeProgress && Object.keys(state.recipeProgress).length > 0) {
      normalized.recipeProgress = state.recipeProgress;
    }
    if (state.comments && state.comments.length > 0) {
      normalized.comments = state.comments;
    }
    return this.inheritDayRead(state, normalized);
  }

  private createEmptyState(): DayState {
    return {
      hiddenRoutines: [],
      deletedInstances: [],
      duplicatedInstances: [],
      slotOverrides: {},
      orders: {},
    };
  }

  private inheritDayRead(source: DayState, copy: DayState): DayState {
    return this.options.dayStateService.inheritDayRead?.(source, copy) ?? copy;
  }

  private cloneState(state: DayState): DayState {
    return this.inheritDayRead(state, JSON.parse(JSON.stringify(state)) as DayState);
  }

  private async syncCacheFromService(dateKeys: string[]): Promise<void> {
    for (const dateKey of dateKeys) {
      try {
        const loaded = await this.options.dayStateService.loadDay(
          this.options.parseDateString(dateKey),
        );
        const syncedState = this.cloneState(this.normalizeState(loaded));
        this.readFrom.set(dateKey, this.logFolder());
        this.cache.set(dateKey, syncedState);
        if (this.currentKey === dateKey) {
          this.currentState = syncedState;
        }
      } catch (error) {
        // Avoid retaining stale local cache when post-merge sync fails.
        this.cache.delete(dateKey);
        if (this.currentKey === dateKey) {
          this.currentKey = null;
          this.currentState = null;
        }
        console.warn('[DayStateStoreService] Failed to sync cache after mergeAndSaveMonth:', dateKey, error);
      }
    }
  }

  // ─── Write Barrier ───

  /** Begin a write barrier. While active, persist/persistAsync are deferred. Supports nesting. */
  beginWriteBarrier(): void {
    this.barrierDepth++;
  }

  /**
   * End a write barrier. When depth reaches 0, flush all pending writes using mergeAndSaveMonth
   * to avoid overwriting external sync changes.
   */
  async endWriteBarrier(): Promise<void> {
    if (this.barrierDepth <= 0) {
      this.barrierDepth = 0;
      return;
    }
    this.barrierDepth--;
    if (this.barrierDepth > 0) {
      return; // Still nested — don't flush yet
    }
    this.folderJustChosen = false;
    await this.flushPendingWrites();
  }

  /** Returns true if a write barrier is currently active. */
  isBarrierActive(): boolean {
    return this.barrierDepth > 0;
  }

  /**
   * Flush all pending writes accumulated during barrier.
   * Groups dateKeys by monthKey and calls mergeAndSaveMonth for each group.
   * Falls back to individual saveDay calls if mergeAndSaveMonth is not available.
   */
  private async flushPendingWrites(): Promise<void> {
    const pendingDateKeys = Array.from(this.pendingWriteDateKeys);
    if (pendingDateKeys.length === 0) {
      this.pendingWriteMonthKeys.clear();
      this.pendingWriteSnapshots.clear();
      return;
    }

    const dateKeysByMonth = new Map<string, string[]>();
    for (const dateKey of pendingDateKeys) {
      const monthKey = dateKey.substring(0, 7);
      const existing = dateKeysByMonth.get(monthKey);
      if (existing) {
        existing.push(dateKey);
      } else {
        dateKeysByMonth.set(monthKey, [dateKey]);
      }
    }
    const monthKeys = Array.from(new Set([
      ...this.pendingWriteMonthKeys,
      ...dateKeysByMonth.keys(),
    ]));

    const succeededDateKeys = new Set<string>();
    const failedDateKeys = new Set<string>();

    const svc = this.options.dayStateService;
    for (const monthKey of monthKeys) {
      const monthDateKeys = dateKeysByMonth.get(monthKey) ?? [];
      if (monthDateKeys.length === 0) continue;

      await this.enqueueMonthOperation(monthKey, async (folder) => {
        const localDayStates = new Map<string, DayState>();
        for (const dateKey of monthDateKeys) {
          const from = this.pendingFrom.get(dateKey) ?? this.readFrom.get(dateKey);
          if (typeof from === 'string' && from !== folder) {
            this.dropPending(dateKey, from);
            continue;
          }
          const state = this.pendingWriteSnapshots.get(dateKey) ?? this.cache.get(dateKey);
          if (state) {
            localDayStates.set(dateKey, this.cloneState(state));
          } else {
            failedDateKeys.add(dateKey);
          }
        }

        if (localDayStates.size === 0) return;

        if (typeof svc.mergeAndSaveMonth === 'function') {
          try {
            await svc.mergeAndSaveMonth(monthKey, localDayStates);
            await this.syncCacheFromService(Array.from(localDayStates.keys()));
            for (const dateKey of localDayStates.keys()) {
              // Another log folder may have been chosen since the write: what was read back is then not what was written.
              const written = this.folderOf(dateKey) === folder ? this.cache.get(dateKey) : localDayStates.get(dateKey);
              this.publishComments(folder, dateKey, written?.comments);
              this.endHeldSaves(dateKey);
              succeededDateKeys.add(dateKey);
            }
          } catch (error) {
            console.warn('[DayStateStoreService] mergeAndSaveMonth failed:', error);
            // Fallback: write each day individually
            for (const [dk, st] of localDayStates) {
              if (error instanceof UnconfirmedDayWrite) {
                this.endHeldSaves(dk, error);
                failedDateKeys.add(dk);
                continue;
              }
              if (this.logFolder() !== folder) {
                this.dropPending(dk, folder);
                continue;
              }
              if (this.heldSaves.has(dk)) {
                this.endHeldSaves(dk, error instanceof Error ? error : new Error('Day save failed'));
                failedDateKeys.add(dk);
                continue;
              }
              try {
                await this.options.dayStateService.saveDay(this.options.parseDateString(dk), st);
                succeededDateKeys.add(dk);
              } catch (e) {
                failedDateKeys.add(dk);
                console.error('[DayStateStoreService] saveDay fallback failed:', dk, e);
              }
            }
          }
          return;
        }

        // Fallback: no mergeAndSaveMonth available, write individually.
        for (const [dateKey, state] of localDayStates) {
          try {
            await this.options.dayStateService.saveDay(
              this.options.parseDateString(dateKey),
              state,
            );
            succeededDateKeys.add(dateKey);
          } catch (error) {
            failedDateKeys.add(dateKey);
            console.error('[DayStateStoreService] saveDay fallback failed:', dateKey, error);
          }
        }
      });
    }

    for (const dateKey of succeededDateKeys) {
      if (!failedDateKeys.has(dateKey)) {
        this.pendingWriteDateKeys.delete(dateKey);
        this.pendingWriteSnapshots.delete(dateKey);
        this.pendingFrom.delete(dateKey);
      }
    }
    for (const dateKey of succeededDateKeys) this.endHeldSaves(dateKey);
    for (const dateKey of failedDateKeys) this.endHeldSaves(dateKey, new Error('Day save failed'));
    this.pendingWriteMonthKeys.clear();
    for (const dateKey of this.pendingWriteDateKeys) {
      this.pendingWriteMonthKeys.add(dateKey.substring(0, 7));
    }
    for (const dateKey of Array.from(this.pendingWriteSnapshots.keys())) {
      if (!this.pendingWriteDateKeys.has(dateKey)) {
        this.pendingWriteSnapshots.delete(dateKey);
      }
    }

    if (failedDateKeys.size > 0) {
      throw new Error(
        `[DayStateStoreService] Failed to flush pending day states: ${Array.from(failedDateKeys).join(', ')}`,
      );
    }
  }
}

export default DayStateStoreService;
