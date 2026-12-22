import DayStateStoreService from '@/services/DayStateStoreService';
import { DayState } from '@/types';

describe('DayStateStoreService', () => {
  function createState(overrides: Partial<DayState> = {}): DayState {
    return {
      hiddenRoutines: [],
      deletedInstances: [],
      duplicatedInstances: [],
      slotOverrides: {},
      orders: {},
      ...overrides,
    };
  }

  function createDeps(initialStates: Record<string, DayState> = {}) {
    const cache = new Map<string, DayState>();
    const loadDay = jest.fn(async (date: Date) => {
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      return initialStates[key] ? createState(initialStates[key]) : createState();
    });
    const saveDay = jest.fn<Promise<void>, [Date, DayState]>(async () => undefined);
    const updateDay = jest.fn(async (
      date: Date,
      mutator: (state: DayState) => DayState | void,
    ) => {
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      const working = createState(initialStates[key]);
      const result = mutator(working) ?? working;
      initialStates[key] = createState(result);
      return createState(result);
    });
    const deps = {
      dayStateService: {
        loadDay,
        saveDay,
        updateDay,
        mergeDayState: jest.fn(),
        clearCache: jest.fn(),
        clearCacheForDate: jest.fn(),
        getDateFromKey: jest.fn(),
        renameTaskPath: jest.fn().mockResolvedValue(undefined),
      },
      getCurrentDateString: () => '2025-10-09',
      parseDateString: (key: string) => {
        const [y, m, d] = key.split('-').map((v) => parseInt(v, 10));
        return new Date(y, (m || 1) - 1, d || 1);
      },
      cache,
    };

    return { deps, loadDay, saveDay, updateDay, cache };
  }

  test('ensure loads missing day state and caches result', async () => {
    const preset = createState({ hiddenRoutines: [{ path: 'TASKS/foo.md', instanceId: null }] });
    const { deps, loadDay } = createDeps({ '2025-10-09': preset });
    const manager = new DayStateStoreService(deps);

    const state = await manager.ensure();

    expect(loadDay).toHaveBeenCalledTimes(1);
    expect(state.hiddenRoutines).toHaveLength(1);
    expect(manager.snapshot('2025-10-09')).toEqual(state);
  });

  test('mutateSnapshot updates another day without changing the shared current date', async () => {
    const other = createState({
      hiddenRoutines: [{ path: 'TASKS/other.md', instanceId: null }],
    });
    const { deps } = createDeps({ '2025-10-10': other });
    const manager = new DayStateStoreService(deps);
    await manager.ensure('2025-10-09');

    const snapshot = await manager.mutateSnapshot('2025-10-10', (state) => {
      state.duplicatedInstances.push({
        instanceId: 'dup-1',
        originalPath: 'TASKS/ai.md',
      });
    });

    expect(snapshot.hiddenRoutines).toHaveLength(1);
    expect(snapshot.duplicatedInstances).toHaveLength(1);
    expect(manager.snapshot('2025-10-10')).toBe(snapshot);
    expect(manager.getCurrentKey()).toBe('2025-10-09');
    expect(manager.getCurrent()).toBe(manager.snapshot('2025-10-09'));
  });

  test('mutateSnapshot serializes concurrent updates for different dates in the same month', async () => {
    const { deps } = createDeps({
      '2025-10-10': createState(),
      '2025-10-11': createState(),
    });
    const baseUpdateDay = deps.dayStateService.updateDay;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let callCount = 0;
    const updateDay = jest.fn(async (
      date: Date,
      mutator: (state: DayState) => DayState | void,
    ) => {
      callCount += 1;
      if (callCount === 1) await firstGate;
      return await baseUpdateDay(date, mutator);
    });
    deps.dayStateService.updateDay = updateDay;
    const manager = new DayStateStoreService(deps);

    const first = manager.mutateSnapshot('2025-10-10', (state) => {
      state.duplicatedInstances.push({
        instanceId: 'dup-1',
        originalPath: 'TASKS/first.md',
      });
    });
    const second = manager.mutateSnapshot('2025-10-11', (state) => {
      state.duplicatedInstances.push({
        instanceId: 'dup-2',
        originalPath: 'TASKS/second.md',
      });
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(updateDay).toHaveBeenCalledTimes(1);
    releaseFirst();
    await Promise.all([first, second]);

    expect(updateDay).toHaveBeenCalledTimes(2);
    expect(manager.snapshot('2025-10-10')?.duplicatedInstances).toEqual([
      expect.objectContaining({ instanceId: 'dup-1' }),
    ]);
    expect(manager.snapshot('2025-10-11')?.duplicatedInstances).toEqual([
      expect.objectContaining({ instanceId: 'dup-2' }),
    ]);
  });

  test('persist waits for an in-flight monthly mutation and saves the cleaned cache', async () => {
    const ghost = {
      instanceId: 'dup-persist-race',
      originalPath: 'TASKS/ghost.md',
    };
    const { deps, saveDay } = createDeps({
      '2025-10-10': createState({ duplicatedInstances: [ghost] }),
    });
    const baseUpdateDay = deps.dayStateService.updateDay;
    let releaseMutation!: () => void;
    const mutationGate = new Promise<void>((resolve) => {
      releaseMutation = resolve;
    });
    deps.dayStateService.updateDay = jest.fn(async (
      date: Date,
      mutator: (state: DayState) => DayState | void,
    ) => {
      await mutationGate;
      return await baseUpdateDay(date, mutator);
    });
    const manager = new DayStateStoreService(deps);
    await manager.ensure('2025-10-10');

    const mutation = manager.mutateSnapshot('2025-10-10', (state) => {
      state.duplicatedInstances = state.duplicatedInstances.filter(
        (entry) => entry.instanceId !== ghost.instanceId,
      );
    });
    const persistence = manager.persist('2025-10-10');
    await Promise.resolve();
    await Promise.resolve();

    expect(saveDay).not.toHaveBeenCalled();
    releaseMutation();
    await Promise.all([mutation, persistence]);

    expect(saveDay).toHaveBeenCalledTimes(1);
    const saved = saveDay.mock.calls[0]?.[1];
    expect(saved.duplicatedInstances).toEqual([]);
  });

  test('mutateSnapshot does not resurrect a cache cleared while persistence is pending', async () => {
    let resolveUpdate!: (state: DayState) => void;
    const updateResult = new Promise<DayState>((resolve) => {
      resolveUpdate = resolve;
    });
    const { deps } = createDeps();
    deps.dayStateService.updateDay = jest.fn(async (
      _date: Date,
      mutator: (state: DayState) => DayState | void,
    ) => {
      const state = createState();
      mutator(state);
      return await updateResult;
    });
    const manager = new DayStateStoreService(deps);

    const pending = manager.mutateSnapshot('2025-10-10', (state) => {
      state.duplicatedInstances.push({
        instanceId: 'dup-clear',
        originalPath: 'TASKS/clear.md',
      });
    });
    await Promise.resolve();
    manager.clear('2025-10-10');
    resolveUpdate(createState({
      duplicatedInstances: [{
        instanceId: 'dup-clear',
        originalPath: 'TASKS/clear.md',
      }],
    }));
    await pending;

    expect(manager.snapshot('2025-10-10')).toBeNull();
  });

  test('ensure retries instead of caching a load invalidated by clear', async () => {
    let resolveFirstLoad: ((state: DayState) => void) | undefined;
    const firstState = createState({
      hiddenRoutines: [{ path: 'TASKS/stale.md', instanceId: null }],
    });
    const freshState = createState({
      hiddenRoutines: [{ path: 'TASKS/fresh.md', instanceId: null }],
    });
    const { deps, loadDay } = createDeps();
    loadDay
      .mockImplementationOnce(async () => await new Promise<DayState>((resolve) => {
        resolveFirstLoad = resolve;
      }))
      .mockResolvedValueOnce(freshState);
    const manager = new DayStateStoreService(deps);

    const pending = manager.ensure('2025-10-10');
    await Promise.resolve();
    manager.clear('2025-10-10');
    resolveFirstLoad?.(firstState);
    const loaded = await pending;

    expect(loadDay).toHaveBeenCalledTimes(2);
    expect(loaded.hiddenRoutines).toEqual([
      expect.objectContaining({ path: 'TASKS/fresh.md' }),
    ]);
    expect(manager.snapshot('2025-10-10')).toBe(loaded);
  });

  test('setHidden replaces entries and persists', async () => {
    const { deps, saveDay } = createDeps();
    const manager = new DayStateStoreService(deps);

    manager.setHidden([
      { path: 'TASKS/hidden.md', instanceId: null },
    ]);

    await manager.persist();

    const hidden = manager.getHidden();
    expect(hidden).toHaveLength(1);
    expect(hidden[0]?.path).toBe('TASKS/hidden.md');
    expect(saveDay).toHaveBeenCalled();
  });

  test('isDeleted respects permanent path deletions', async () => {
    const state = createState({
      deletedInstances: [
        {
          path: 'TASKS/remove.md',
          deletionType: 'permanent',
          timestamp: 1,
        },
      ],
    });
    const { deps } = createDeps({ '2025-10-09': state });
    const manager = new DayStateStoreService(deps);
    await manager.ensure();

    expect(manager.isDeleted({ path: 'TASKS/remove.md' })).toBe(true);
    expect(manager.isDeleted({ instanceId: 'missing', path: 'TASKS/other.md' })).toBe(false);
  });

  test('isDeleted treats legacy deletion without timestamp as deleted', async () => {
    const state = createState({
      deletedInstances: [
        {
          path: 'TASKS/legacy.md',
          deletionType: 'permanent',
        },
      ],
    });
    const { deps } = createDeps({ '2025-10-09': state });
    const manager = new DayStateStoreService(deps);
    await manager.ensure();

    expect(manager.isDeleted({ path: 'TASKS/legacy.md' })).toBe(true);
  });

  test('setDeleted keeps newest permanent deletion for same taskId', async () => {
    const { deps } = createDeps();
    const manager = new DayStateStoreService(deps);
    const dateKey = '2025-10-09';

    manager.setDeleted(
      [
        {
          taskId: 'task-1',
          path: 'TASKS/old.md',
          deletionType: 'permanent',
          deletedAt: 1000,
          restoredAt: 2000,
        },
        {
          taskId: 'task-1',
          path: 'TASKS/new.md',
          deletionType: 'permanent',
          deletedAt: 3000,
        },
      ],
      dateKey,
    );

    const entries = manager.getDeleted(dateKey);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.deletedAt).toBe(3000);
    expect(entries[0]?.restoredAt).toBeUndefined();
    expect(entries[0]?.path).toBe('TASKS/new.md');
  });

  test('renameTaskPath updates cache and delegates to persistence layer', async () => {
    const preset = createState({
      hiddenRoutines: [{ path: 'TASKS/old.md', instanceId: null }],
      deletedInstances: [
        {
          path: 'TASKS/old.md',
          deletionType: 'temporary',
          timestamp: Date.now(),
        },
      ],
      duplicatedInstances: [
        {
          instanceId: 'dup-1',
          originalPath: 'TASKS/old.md',
        },
      ],
      slotOverrides: {
        'TASKS/old.md': '8:00-12:00',
      },
      slotOverridesMeta: {
        'TASKS/old.md': { slotKey: '8:00-12:00', updatedAt: 123 },
      },
      orders: {
        'TASKS/old.md::none': 120,
      },
      ordersMeta: {
        'TASKS/old.md::none': { order: 120, updatedAt: 456 },
      },
      recipeProgress: {
        'task:TASKS/old.md::RECIPES/a.md': {
          recipePath: 'RECIPES/a.md',
          checkedStepIds: ['step-a'],
          updatedAt: 789,
        },
      },
    })

    const { deps } = createDeps({ '2025-10-09': preset })
    const manager = new DayStateStoreService(deps)

    await manager.ensure()
    await manager.renameTaskPath('TASKS/old.md', 'TASKS/new.md')

    expect(deps.dayStateService.renameTaskPath).toHaveBeenCalledWith('TASKS/old.md', 'TASKS/new.md')

    const state = manager.getStateFor('2025-10-09')
    expect(state.slotOverrides['TASKS/new.md']).toBe('8:00-12:00')
    expect(state.slotOverrides['TASKS/old.md']).toBeUndefined()
    expect(state.slotOverridesMeta?.['TASKS/new.md']?.updatedAt).toBe(123)
    expect(state.slotOverridesMeta?.['TASKS/old.md']).toBeUndefined()
    expect(state.orders['TASKS/new.md::none']).toBe(120)
    expect(state.ordersMeta?.['TASKS/new.md::none']?.updatedAt).toBe(456)
    expect(state.ordersMeta?.['TASKS/old.md::none']).toBeUndefined()
    expect(state.recipeProgress?.['task:TASKS/new.md::RECIPES/a.md']?.checkedStepIds).toEqual(['step-a'])
    expect(state.recipeProgress?.['task:TASKS/old.md::RECIPES/a.md']).toBeUndefined()
    expect(state.hiddenRoutines[0]?.path).toBe('TASKS/new.md')
    expect(state.deletedInstances[0]?.path).toBe('TASKS/new.md')
    expect(state.duplicatedInstances[0]?.originalPath).toBe('TASKS/new.md')
  })

  test('renameTaskPath migrates recipe progress when a recipe note path changes', async () => {
    const preset = createState({
      recipeProgress: {
        'task:task-1::RECIPES/old.md': {
          recipePath: 'RECIPES/old.md',
          checkedStepIds: ['step-a'],
          stepOrder: ['step-a', 'step-b'],
          completedAtByStepId: { 'step-a': '2025-10-09T10:00:00.000Z' },
          updatedAt: 789,
        },
        'TASKS/task.md_2025-10-09_123_dup::RECIPES/old.md': {
          recipePath: 'RECIPES/old.md',
          checkedStepIds: ['step-b'],
          updatedAt: 790,
        },
      },
    })

    const { deps } = createDeps({ '2025-10-09': preset })
    const manager = new DayStateStoreService(deps)

    await manager.ensure()
    await manager.renameTaskPath('RECIPES/old.md', 'RECIPES/new.md')

    expect(deps.dayStateService.renameTaskPath).toHaveBeenCalledWith('RECIPES/old.md', 'RECIPES/new.md')

    const state = manager.getStateFor('2025-10-09')
    expect(state.recipeProgress?.['task:task-1::RECIPES/new.md']).toEqual({
      recipePath: 'RECIPES/new.md',
      checkedStepIds: ['step-a'],
      stepOrder: ['step-a', 'step-b'],
      completedAtByStepId: { 'step-a': '2025-10-09T10:00:00.000Z' },
      updatedAt: 789,
    })
    expect(state.recipeProgress?.['TASKS/task.md_2025-10-09_123_dup::RECIPES/new.md']?.recipePath)
      .toBe('RECIPES/new.md')
    expect(state.recipeProgress?.['task:task-1::RECIPES/old.md']).toBeUndefined()
    expect(state.recipeProgress?.['TASKS/task.md_2025-10-09_123_dup::RECIPES/old.md']).toBeUndefined()
  })

  describe('clear', () => {
    test('clear without dateKey clears all cache and calls persistence clearCache', async () => {
      const preset = createState({ hiddenRoutines: [{ path: 'TASKS/foo.md', instanceId: null }] });
      const { deps } = createDeps({ '2025-10-09': preset });
      const manager = new DayStateStoreService(deps);

      // Load state into cache
      await manager.ensure();
      expect(manager.snapshot('2025-10-09')).not.toBeNull();

      // Clear all caches
      manager.clear();

      // Local cache should be cleared
      expect(manager.snapshot('2025-10-09')).toBeNull();
      expect(manager.getCurrentKey()).toBeNull();

      // Persistence layer's cache should also be cleared
      expect(deps.dayStateService.clearCache).toHaveBeenCalled();
    });

    test('clear with specific dateKey only clears that date and clears month cache for that date', async () => {
      const preset1 = createState({ hiddenRoutines: [{ path: 'TASKS/foo.md', instanceId: null }] });
      const preset2 = createState({ hiddenRoutines: [{ path: 'TASKS/bar.md', instanceId: null }] });
      const { deps } = createDeps({ '2025-10-09': preset1, '2025-10-10': preset2 });
      const manager = new DayStateStoreService(deps);

      // Load states into cache
      await manager.ensure('2025-10-09');
      await manager.ensure('2025-10-10');

      // Clear only one date
      manager.clear('2025-10-10');

      // Only specified date should be cleared
      expect(manager.snapshot('2025-10-09')).not.toBeNull();
      expect(manager.snapshot('2025-10-10')).toBeNull();

      // Persistence layer's full cache should NOT be called for single-date clear
      expect(deps.dayStateService.clearCache).not.toHaveBeenCalled();
      expect(deps.dayStateService.clearCacheForDate).toHaveBeenCalledWith('2025-10-10');
    });

    test('clear enables fresh reload from file on next ensure', async () => {
      const preset = createState({ hiddenRoutines: [{ path: 'TASKS/foo.md', instanceId: null }] });
      const { deps, loadDay } = createDeps({ '2025-10-09': preset });
      const manager = new DayStateStoreService(deps);

      // First load
      await manager.ensure();
      expect(loadDay).toHaveBeenCalledTimes(1);

      // Second load should use cache, not call loadDay
      await manager.ensure();
      expect(loadDay).toHaveBeenCalledTimes(1);

      // Clear cache
      manager.clear();

      // Third load should call loadDay again since cache is cleared
      await manager.ensure();
      expect(loadDay).toHaveBeenCalledTimes(2);
    });
  });

  describe('a day asked for before it is loaded', () => {
    const KEY = '2025-10-09';
    const hidden = (path: string) => ({ path, instanceId: null });

    test.each(['before', 'while'])('gives way to the stored one when that is %s it loads', async (moment) => {
      const { deps, saveDay } = createDeps({ [KEY]: createState({ hiddenRoutines: [hidden('TASKS/stored.md')] }) });
      const manager = new DayStateStoreService(deps);

      if (moment === 'before') manager.getStateFor(KEY);
      const loading = manager.ensure(KEY);
      if (moment === 'while') manager.getStateFor(KEY);
      const day = await loading;
      day.hiddenRoutines.push(hidden('TASKS/mine.md'));
      await manager.persist(KEY);

      expect(manager.snapshot(KEY)).toBe(day);
      expect(saveDay.mock.calls.map(([, state]) => state.hiddenRoutines)).toEqual([[hidden('TASKS/stored.md'), hidden('TASKS/mine.md')]]);
    });

    test('is loaded once when nothing is stored for it', async () => {
      const { deps, loadDay } = createDeps();
      const manager = new DayStateStoreService(deps);

      expect(await manager.ensure(KEY)).toBe(await manager.ensure(KEY));

      expect(loadDay).toHaveBeenCalledTimes(1);
    });

    test.each(['before', 'while'])('is saved together with the stored one when it is changed %s it loads', async (moment) => {
      const { deps, saveDay } = createDeps({ [KEY]: createState({ hiddenRoutines: [hidden('TASKS/stored.md')] }) });
      const mergeAndSaveMonth = jest.fn<Promise<void>, [string, Map<string, DayState>]>(async () => undefined);
      const manager = new DayStateStoreService({ ...deps, dayStateService: { ...deps.dayStateService, mergeAndSaveMonth } });

      if (moment === 'before') manager.getStateFor(KEY).hiddenRoutines.push(hidden('TASKS/mine.md'));
      const loading = manager.ensure(KEY);
      if (moment === 'while') manager.getStateFor(KEY).hiddenRoutines.push(hidden('TASKS/mine.md'));
      await loading;
      await manager.persist(KEY);

      expect(saveDay).not.toHaveBeenCalled();
      expect(mergeAndSaveMonth.mock.calls.map(([month, days]) => [month, days.get(KEY)?.hiddenRoutines])).toEqual([['2025-10', [hidden('TASKS/mine.md')]]]);
    });

    test('is still saved together with the stored one when the first write after a reload fails', async () => {
      const { deps, saveDay } = createDeps({ [KEY]: createState({ hiddenRoutines: [hidden('TASKS/stored.md')] }) });
      const mergeAndSaveMonth = jest.fn<Promise<void>, [string, Map<string, DayState>]>(async () => undefined);
      mergeAndSaveMonth.mockRejectedValueOnce(new Error('EBUSY'));
      const manager = new DayStateStoreService({ ...deps, dayStateService: { ...deps.dayStateService, mergeAndSaveMonth } });

      manager.beginWriteBarrier();
      manager.getStateFor(KEY).hiddenRoutines.push(hidden('TASKS/mine.md'));
      await manager.persist(KEY);
      await manager.endWriteBarrier();

      expect(saveDay).not.toHaveBeenCalled();
      expect(mergeAndSaveMonth).toHaveBeenCalledTimes(2);
      expect(mergeAndSaveMonth.mock.calls[1][1].get(KEY)?.hiddenRoutines).toEqual([hidden('TASKS/mine.md')]);
    });
  });

  describe('refreshMonth', () => {
    const KEY = '2025-10-09';
    const MONTH = '2025-10';
    const copy = (instanceId: string) => ({ instanceId, originalPath: 'TASKS/ai.md' });
    const clone = (state: DayState) => JSON.parse(JSON.stringify(state)) as DayState;
    const idsOf = (state: DayState | null) => (state?.duplicatedInstances ?? []).map(({ instanceId }) => instanceId);
    const holdNext = <Args extends unknown[], T>(mock: jest.Mock<Promise<T>, Args>) => {
      const real = mock.getMockImplementation()!;
      let release = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      mock.mockImplementationOnce(async (...args) => {
        const result = await real(...args);
        await held;
        return result;
      });
      return release;
    };

    /** A view with the day in hand, over a file that others write too. */
    async function openDay() {
      const file: Record<string, DayState> = { [KEY]: createState({ duplicatedInstances: [copy('first')] }) };
      const { deps, loadDay, saveDay } = createDeps(file);
      loadDay.mockImplementation(async () => clone(file[KEY]));
      saveDay.mockImplementation(async (_date, state) => { file[KEY] = clone(state); });
      const mergeAndSaveMonth = jest.fn<Promise<void>, [string, Map<string, DayState>]>(async (_month, days) => {
        const mine = days.get(KEY)!;
        const theirs = file[KEY].duplicatedInstances.filter(({ instanceId }) => !idsOf(mine).includes(instanceId));
        file[KEY] = { ...clone(mine), duplicatedInstances: [...mine.duplicatedInstances, ...theirs] };
      });
      const manager = new DayStateStoreService({ ...deps, dayStateService: { ...deps.dayStateService, mergeAndSaveMonth } });
      const day = await manager.ensure(KEY);
      return { manager, day, file, loadDay, saveDay, mergeAndSaveMonth };
    }

    test('leaves a day without news in the hands of whoever holds it', async () => {
      const { manager, day, file } = await openDay();

      await manager.refreshMonth(MONTH, false);
      day.duplicatedInstances.push(copy('mine'));
      await manager.persist(KEY);

      expect(idsOf(file[KEY])).toEqual(['first', 'mine']);
    });

    test('takes what others removed, once its own change is saved, and saves nothing for it', async () => {
      const { manager, day, file, saveDay, mergeAndSaveMonth } = await openDay();
      day.duplicatedInstances.push(copy('mine'));
      await manager.persist(KEY);

      for (const ids of [['mine'], ['theirs'], []]) {
        file[KEY] = createState({ duplicatedInstances: ids.map(copy) });
        await manager.refreshMonth(MONTH, false);
        await manager.refreshMonth(MONTH, false);
        expect([idsOf(manager.snapshot(KEY)), idsOf(file[KEY])]).toEqual([ids, ids]);
      }
      expect([saveDay.mock.calls.length, mergeAndSaveMonth.mock.calls.length]).toEqual([1, 0]);
    });

    test('waits for its own save instead of saving the same change twice', async () => {
      const { manager, day, file, saveDay, mergeAndSaveMonth } = await openDay();
      const release = holdNext(saveDay);
      day.duplicatedInstances.push(copy('mine'));
      const save = manager.persist(KEY);

      const refresh = manager.refreshMonth(MONTH, false);
      release();
      await Promise.all([save, refresh]);
      await manager.persist(KEY);

      expect([saveDay.mock.calls.length, mergeAndSaveMonth.mock.calls.length]).toEqual([2, 0]);
      expect(idsOf(file[KEY])).toEqual(['first', 'mine']);
    });

    test('merges a kept day with the file once: what is removed after that stays removed', async () => {
      const { manager, day, file, mergeAndSaveMonth } = await openDay();
      day.duplicatedInstances.push(copy('mine'));
      await manager.refreshMonth(MONTH, false);
      await manager.persist(KEY);
      expect(idsOf(file[KEY])).toEqual(['first', 'mine']);

      manager.getStateFor(KEY).duplicatedInstances = [];
      await manager.persist(KEY);

      expect(idsOf(file[KEY])).toEqual([]);
      expect(mergeAndSaveMonth).toHaveBeenCalledTimes(1);
    });

    test('keeps what is added while a kept day is being merged', async () => {
      const { manager, day, file, mergeAndSaveMonth } = await openDay();
      const release = holdNext(mergeAndSaveMonth);
      day.duplicatedInstances.push(copy('mine'));
      file[KEY] = createState({ duplicatedInstances: [copy('first'), copy('theirs')] });
      await manager.refreshMonth(MONTH, false);

      day.duplicatedInstances.push(copy('mine too'));
      release();
      await manager.persist(KEY);
      await manager.persist(KEY);

      expect(idsOf(file[KEY]).sort()).toEqual(['first', 'mine', 'mine too', 'theirs']);
    });

    test('keeps a change to a day that was loaded anew while the news was read', async () => {
      const { manager, file, loadDay } = await openDay();
      file[KEY] = createState({ duplicatedInstances: [copy('first'), copy('theirs')] });
      const release = holdNext(loadDay);
      const refresh = manager.refreshMonth(MONTH, false);
      while (loadDay.mock.calls.length < 2) await Promise.resolve();

      manager.clear(KEY);
      (await manager.ensure(KEY)).duplicatedInstances.push(copy('mine'));
      release();
      await refresh;
      await manager.persist(KEY);

      expect(idsOf(file[KEY]).sort()).toEqual(['first', 'mine', 'theirs']);
    });

    test('drops a day made from nothing while the month was unreadable, with the change that was refused', async () => {
      const { manager, file, loadDay, saveDay, mergeAndSaveMonth } = await openDay();
      manager.clear(KEY);
      loadDay.mockResolvedValueOnce(createState());
      saveDay.mockRejectedValueOnce(new Error('unreadable'));
      (await manager.ensure(KEY)).duplicatedInstances.push(copy('refused'));
      await expect(manager.persist(KEY)).rejects.toThrow('unreadable');

      await manager.refreshMonth(MONTH, true);

      expect(manager.snapshot(KEY)).toBeNull();
      expect(mergeAndSaveMonth).not.toHaveBeenCalled();
      expect(idsOf(file[KEY])).toEqual(['first']);
    });
  });
});
