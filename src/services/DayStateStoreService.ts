import { DayComment, DayState, DeletedInstance, HiddenRoutine, DayStateServiceAPI, RecipeProgressEntry } from '../types';
import { generateCommentId, visibleComments } from './dayState/comments';
import { renamePathsInDayState } from './dayState/pathRename';
import { DayStateUnreadableError } from './dayState/DayStateUnreadableError';
import { getEffectiveDeletedAt, isDeleted as isDeletedEntry, isHidden as isHiddenEntry, isLegacyDeletionEntry } from './dayState/conflictResolver';

export interface DayStateStoreServiceOptions {
  dayStateService: DayStateServiceAPI;
  getCurrentDateString: () => string;
  parseDateString: (dateKey: string) => Date;
  cache?: Map<string, DayState>;
}

export class DayStateStoreService {
  private cache: Map<string, DayState>;
  private currentKey: string | null = null;
  private currentState: DayState | null = null;
  private cacheGeneration = 0;
  /** What each day in hand was when this view last loaded or saved it. */
  private readonly known = new WeakMap<DayState, string>();
  /** Days kept for a change not in the file yet, though the file may have news: their next save is merged with it. */
  private readonly behind = new WeakSet<DayState>();
  /** Serializes every write targeting the same monthly persistence file. */
  private monthOperationQueues = new Map<string, Promise<void>>();

  /** Reference-counted write barrier depth. persist/persistAsync are suppressed while > 0. */
  private barrierDepth = 0;
  /** Month keys that have pending writes accumulated during barrier. */
  private pendingWriteMonthKeys = new Set<string>();
  /** Date keys that have pending writes during barrier (to collect DayState from cache). */
  private pendingWriteDateKeys = new Set<string>();
  /** Snapshots captured at persist-time during barrier to survive later cache clear/reload. */
  private pendingWriteSnapshots = new Map<string, DayState>();

  constructor(private readonly options: DayStateStoreServiceOptions) {
    this.cache = options.cache ?? new Map<string, DayState>();
  }

  private async enqueueMonthOperation<T>(
    monthKey: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = this.monthOperationQueues.get(monthKey) ?? Promise.resolve();
    const current = previous
      .catch(() => undefined)
      .then(operation);
    const queueTail = current.then(
      () => undefined,
      () => undefined,
    );
    this.monthOperationQueues.set(monthKey, queueTail);

    try {
      return await current;
    } finally {
      if (this.monthOperationQueues.get(monthKey) === queueTail) {
        this.monthOperationQueues.delete(monthKey);
      }
    }
  }

  async ensure(dateKey?: string): Promise<DayState> {
    const key = dateKey ?? this.options.getCurrentDateString();
    const cached = this.cache.get(key);
    if (cached && !this.isNotLoaded(cached)) {
      return this.setCurrent(key, cached);
    }

    const generation = this.cacheGeneration;
    const loaded = await this.options.dayStateService.loadDay(this.options.parseDateString(key));
    if (generation !== this.cacheGeneration) {
      return this.ensure(key);
    }
    const normalized = this.normalizeState(loaded);
    this.known.set(normalized, JSON.stringify(normalized));
    const inHand = this.cache.get(key);
    const liveState = inHand && !this.isNotLoaded(inHand) ? inHand : normalized;
    this.cache.set(key, liveState);
    return this.setCurrent(key, liveState);
  }

  /** A list drawn while its day loads makes that day empty in hand: saved as it is, it would erase the stored one. */
  private isNotLoaded(day: DayState): boolean {
    return !this.known.has(day) && JSON.stringify(day) === JSON.stringify(this.createEmptyState());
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
  ): Promise<DayState> {
    const generation = this.cacheGeneration;
    // Day states are persisted in one file per month, so different dates in
    // the same month must share a queue as well.
    const monthKey = dateKey.slice(0, 7);
    return await this.enqueueMonthOperation(
      monthKey,
      () => this.performSnapshotMutation(dateKey, generation, mutator),
    );
  }

  private async performSnapshotMutation(
    dateKey: string,
    generation: number,
    mutator: (state: DayState) => DayState | void,
  ): Promise<DayState> {
    const date = this.options.parseDateString(dateKey);
    let persisted: DayState;
    if (typeof this.options.dayStateService.updateDay === 'function') {
      persisted = await this.options.dayStateService.updateDay(date, mutator);
    } else {
      const loaded = await this.options.dayStateService.loadDay(date);
      const working = this.cloneState(this.normalizeState(loaded));
      persisted = this.normalizeState(mutator(working) ?? working);
      await this.options.dayStateService.saveDay(date, persisted);
    }

    const liveState = this.cache.get(dateKey);
    const pendingSnapshot = this.pendingWriteSnapshots.get(dateKey);
    if (pendingSnapshot) {
      const pendingResult = mutator(pendingSnapshot);
      if (pendingResult && pendingResult !== pendingSnapshot) {
        this.pendingWriteSnapshots.set(dateKey, pendingResult);
      }
    }
    if (liveState) {
      const result = mutator(liveState);
      if (result && result !== liveState) {
        this.cache.set(dateKey, result);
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
    const emptyState = this.createEmptyState();
    this.cache.set(key, emptyState);
    return this.setCurrent(key, emptyState);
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

  async persist(dateKey?: string): Promise<void> {
    const key = dateKey ?? this.options.getCurrentDateString();
    const requestedState = this.cache.get(key);
    if (!requestedState) return;

    // When barrier is active, defer the write
    if (this.barrierDepth > 0) {
      const monthKey = key.substring(0, 7); // "2026-02-19" → "2026-02"
      this.pendingWriteMonthKeys.add(monthKey);
      this.pendingWriteDateKeys.add(key);
      this.pendingWriteSnapshots.set(key, this.cloneState(requestedState));
      return;
    }

    const monthKey = key.substring(0, 7);
    await this.enqueueMonthOperation(monthKey, async () => {
      const state = this.cache.get(key) ?? requestedState;
      const saved = JSON.stringify(this.normalizeState(state));
      // A day changed before it was ever loaded holds only that change.
      if ((this.behind.has(state) || !this.known.has(state)) && this.options.dayStateService.mergeAndSaveMonth) {
        await this.options.dayStateService.mergeAndSaveMonth(monthKey, new Map([[key, this.cloneState(state)]]));
        this.behind.delete(state);
        this.known.set(state, saved);
        await this.syncCacheFromService([key], true);
        this.clearPendingForDateKey(key);
        return;
      }
      await this.options.dayStateService.saveDay(
        this.options.parseDateString(key),
        state,
      );
      this.known.set(state, saved);
      this.clearPendingForDateKey(key);
    });
  }

  async renameTaskPath(oldPath: string, newPath: string): Promise<void> {
    const normalizedOld = typeof oldPath === 'string' ? oldPath.trim() : '';
    const normalizedNew = typeof newPath === 'string' ? newPath.trim() : '';
    if (!normalizedOld || !normalizedNew || normalizedOld === normalizedNew) {
      return;
    }

    for (const [key, state] of this.cache.entries()) {
      if (!state) continue;
      const known = this.known.get(state);
      if (known !== undefined) {
        const renamed = JSON.parse(known) as DayState;
        renamePathsInDayState(renamed, normalizedOld, normalizedNew);
        this.known.set(state, JSON.stringify(renamed));
      }
      if (renamePathsInDayState(state, normalizedOld, normalizedNew)) {
        this.cache.set(key, state);
      }
    }

    if (this.currentState) {
      renamePathsInDayState(this.currentState, normalizedOld, normalizedNew);
    }
    this.pendingWriteSnapshots.forEach((state) => renamePathsInDayState(state, normalizedOld, normalizedNew));

    await this.options.dayStateService.renameTaskPath(normalizedOld, normalizedNew);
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
   * replaces a stored day with an empty one.
   */
  async addCommentTo(dateKey: string, input: { text: string; instanceId?: string; at?: number }): Promise<DayComment | null> {
    await this.ensure(dateKey);
    return this.addComment(input, dateKey);
  }

  /** Adds a comment; returns it, or null when the text is blank. */
  addComment(input: { text: string; instanceId?: string; at?: number }, dateKey?: string): DayComment | null {
    const text = input.text.trim();
    if (!text) return null;
    const now = Date.now();
    const comment: DayComment = { id: generateCommentId(), at: input.at ?? now, text, updatedAt: now };
    if (input.instanceId) comment.instanceId = input.instanceId;
    const state = this.getStateFor(dateKey);
    state.comments = [...(state.comments ?? []), comment];
    this.persistAsync(dateKey);
    return comment;
  }

  /** Rewrites a comment's text. Blank text deletes it (and returns the deleted comment). */
  updateComment(id: string, text: string, dateKey?: string): DayComment | null {
    const trimmed = text.trim();
    if (!trimmed) return this.deleteComment(id, dateKey);
    return this.changeComment(id, dateKey, (comment, now) =>
      comment.deletedAt !== undefined || comment.text === trimmed ? null : { ...comment, text: trimmed, updatedAt: now },
    );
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
    const state = this.getStateFor(dateKey);
    const comments = state.comments ?? [];
    const index = comments.findIndex((comment) => comment.id === id);
    if (index < 0) return null;
    // Keep updatedAt moving forward even if this device's clock is behind the last write.
    const now = Math.max(Date.now(), comments[index].updatedAt + 1);
    const next = change(comments[index], now);
    if (!next) return null;
    state.comments = comments.map((comment, i) => (i === index ? next : comment));
    this.persistAsync(dateKey);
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
    const state = this.cache.get(key);
    if (state) {
      return state;
    }
    const emptyState = this.createEmptyState();
    this.cache.set(key, emptyState);
    if (!dateKey) {
      this.setCurrent(key, emptyState);
    }
    return emptyState;
  }

  private setCurrent(key: string, state: DayState): DayState {
    this.currentKey = key;
    this.currentState = state;
    return state;
  }

  private persistAsync(dateKey?: string): void {
    void this.persist(dateKey).catch((error: unknown) => {
      // The persistence layer has already reported the skipped write.
      if (!(error instanceof DayStateUnreadableError)) throw error;
    });
  }

  private clearPendingForDateKey(dateKey: string): void {
    this.pendingWriteDateKeys.delete(dateKey);
    this.pendingWriteSnapshots.delete(dateKey);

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
    return normalized;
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

  private cloneState(state: DayState): DayState {
    return JSON.parse(JSON.stringify(state)) as DayState;
  }

  cachedDaysOf(monthKey: string): string[] {
    return [...this.cache.keys()].filter((dateKey) => dateKey.startsWith(monthKey));
  }

  /**
   * Takes what the month now holds for the days in hand, once this view's own saves of it are done.
   * Days of a month that was unreadable were made from nothing: they go at once, before anything is added to them.
   */
  async refreshMonth(monthKey: string, wasUnreadable: boolean): Promise<void> {
    const dateKeys = this.cachedDaysOf(monthKey);
    if (wasUnreadable) dateKeys.forEach((dateKey) => this.clear(dateKey));
    else await this.enqueueMonthOperation(monthKey, () => this.syncCacheFromService(dateKeys, true));
  }

  /**
   * Loads days again, keeping each one until its replacement is there.
   * With `keepChanged`, a day holding a change not saved yet (the slot of a routine row waits
   * for the next save) is saved together with the file instead of being replaced.
   */
  async syncCacheFromService(dateKeys: string[], keepChanged = false): Promise<void> {
    for (const dateKey of dateKeys) {
      try {
        const loaded = await this.options.dayStateService.loadDay(
          this.options.parseDateString(dateKey),
        );
        const syncedState = this.cloneState(this.normalizeState(loaded));
        const text = JSON.stringify(syncedState);
        const day = this.cache.get(dateKey);
        if (keepChanged && day) {
          if (JSON.stringify(this.normalizeState(day)) !== this.known.get(day)) {
            this.behind.add(day);
            void this.persist(dateKey).catch((error) => console.warn('[DayStateManager] Failed to save a kept day', error));
            continue;
          }
          if (text === this.known.get(day)) continue;
        }
        this.known.set(syncedState, text);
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

      await this.enqueueMonthOperation(monthKey, async () => {
        const localDayStates = new Map<string, DayState>();
        for (const dateKey of monthDateKeys) {
          const state = this.pendingWriteSnapshots.get(dateKey) ?? this.cache.get(dateKey);
          if (state) {
            // Not a copy: a rename during the write reaches the states held here.
            localDayStates.set(dateKey, state);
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
              succeededDateKeys.add(dateKey);
            }
          } catch (error) {
            console.warn('[DayStateStoreService] mergeAndSaveMonth failed, falling back to saveDay:', error);
            // Fallback: write each day individually
            for (const [dk, st] of localDayStates) {
              try {
                const inHand = this.cache.get(dk);
                // Never loaded: saved on its own it would erase the stored day.
                if (inHand && !this.known.has(inHand)) await svc.mergeAndSaveMonth(monthKey, new Map([[dk, st]]));
                else await this.options.dayStateService.saveDay(this.options.parseDateString(dk), st);
                succeededDateKeys.add(dk);
              } catch (e) {
                failedDateKeys.add(dk);
                // The user was told this change was not saved, so it must not land with a later one.
                if (e instanceof DayStateUnreadableError) this.clearPendingForDateKey(dk);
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
      }
    }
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
