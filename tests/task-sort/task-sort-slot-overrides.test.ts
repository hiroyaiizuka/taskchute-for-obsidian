import { TFolder } from 'obsidian';
import { PathService } from '@/services/PathService';
import TaskMutationService, { TaskMutationHost } from '@/features/core/services/TaskMutationService';
import type { DayState, TaskData, TaskInstance, DeletedInstance } from '@/types';
import type DayStateStoreService from '@/services/DayStateStoreService';
import { createRoutineLoadContext } from '../utils/taskViewTestUtils';
import { SectionConfigService } from '@/services/SectionConfigService';
import { DayStatePersistenceService } from '@/services/DayStatePersistenceService';
import { Obsidian, Vault } from '@tests/features/ai-task/renamedNoteHarness';
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness';

function createDayState(partial?: Partial<DayState>): DayState {
  return {
    hiddenRoutines: [],
    deletedInstances: [],
    duplicatedInstances: [],
    slotOverrides: {},
    orders: {},
    ...partial,
  };
}

interface PluginStub {
  settings: { slotKeys: Record<string, string> };
  saveSettings: jest.Mock<Promise<void>, []>;
}

function createMutationHost(dayState: DayState, pluginOverrides: Partial<PluginStub> = {}) {
  const plugin: PluginStub = {
    settings: pluginOverrides.settings ?? { slotKeys: {} },
    saveSettings: pluginOverrides.saveSettings ?? jest.fn().mockResolvedValue(undefined),
  }

  const dayStateManager = {
    getDeleted: jest.fn(() => dayState.deletedInstances),
    setDeleted: jest.fn((entries: DeletedInstance[]) => {
      dayState.deletedInstances = entries
    }),
  } as unknown as DayStateStoreService

  const sectionConfig = new SectionConfigService()

  const host: TaskMutationHost = {
    tv: (_key: string, fallback: string) => fallback,
    app: {
      vault: {
        getAbstractFileByPath: jest.fn(),
        read: jest.fn(async () => '{}'),
        modify: jest.fn(async () => {}),
        create: jest.fn(async () => {}),
      },
      fileManager: {
        trashFile: jest.fn(async () => {}),
      },
    } as unknown as TaskMutationHost['app'],
    plugin: plugin as unknown as TaskMutationHost['plugin'],
    taskInstances: [] as TaskInstance[],
    tasks: [] as TaskData[],
    renderTaskList: jest.fn(),
    generateInstanceId: () => 'generated-id',
    getInstanceDisplayTitle: () => 'Task',
    ensureDayStateForCurrentDate: jest.fn(async () => {}),
    getCurrentDayState: () => dayState,
    persistDayState: jest.fn(async () => {}),
    getCurrentDateString: () => '2025-10-09',
    calculateSimpleOrder: () => 0,
    normalizeState: () => 'idle',
    saveTaskOrders: jest.fn(async () => {}),
    sortTaskInstancesByTimeOrder: jest.fn(),
    getOrderKey: () => null,
    dayStateManager,
    getSectionConfig: () => sectionConfig,
  }

  return { host, plugin }
}

describe('Task sort slot overrides', () => {
  describe('persistSlotAssignment', () => {
    test('stores routine slot overrides in day state only', () => {
      const dayState = createDayState();
      const inst: TaskInstance = {
        task: {
          path: 'Tasks/routine.md',
          isRoutine: true,
          scheduledTime: '08:00',
          taskId: 'tc-task-routine',
        } as TaskData,
        slotKey: '16:00-0:00',
        instanceId: 'routine-1',
        state: 'idle',
      };
      const { host, plugin } = createMutationHost(dayState);
      const service = new TaskMutationService(host);

      service.persistSlotAssignment(inst);

      expect(dayState.slotOverrides[inst.task.taskId!]).toBe('16:00-0:00');
      expect(plugin.settings.slotKeys).toEqual({});
      expect(plugin.saveSettings).not.toHaveBeenCalled();
    });

    test('updates slotOverridesMeta when routine override changes', () => {
      const dayState = createDayState();
      const now = 1730000000000;
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now);

      const inst: TaskInstance = {
        task: {
          path: 'Tasks/routine.md',
          isRoutine: true,
          scheduledTime: '08:00',
          taskId: 'tc-task-routine',
        } as TaskData,
        slotKey: '12:00-16:00',
        instanceId: 'routine-1',
        state: 'idle',
      };
      const { host } = createMutationHost(dayState);
      const service = new TaskMutationService(host);

      service.persistSlotAssignment(inst);

      expect(dayState.slotOverridesMeta?.[inst.task.taskId!]).toEqual({
        slotKey: '12:00-16:00',
        updatedAt: now,
      });

      nowSpy.mockRestore();
    });

    test('removes routine override when slot matches scheduled default', () => {
      const dayState = createDayState({
        slotOverrides: { 'Tasks/routine.md': '16:00-0:00' },
      });
      const now = 1730000001000;
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now);
      const inst: TaskInstance = {
        task: {
          path: 'Tasks/routine.md',
          isRoutine: true,
          scheduledTime: '08:00',
          taskId: 'tc-task-routine',
        } as TaskData,
        slotKey: '8:00-12:00',
        instanceId: 'routine-1',
        state: 'idle',
      };
      const { host } = createMutationHost(dayState);
      const service = new TaskMutationService(host);

      service.persistSlotAssignment(inst);

      expect(dayState.slotOverrides[inst.task.taskId!]).toBeUndefined();
      expect(dayState.slotOverridesMeta?.[inst.task.taskId!]).toEqual({
        slotKey: '8:00-12:00',
        updatedAt: now,
      });
      nowSpy.mockRestore();
    });

    test('stores non-routine overrides in day state with metadata', () => {
      const dayState = createDayState();
      const pluginOverrides = { settings: { slotKeys: {} as Record<string, string> } };
      const now = 1730000002000;
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now);

      const inst: TaskInstance = {
        task: {
          path: 'Tasks/one-off.md',
          isRoutine: false,
          taskId: 'tc-task-one-off',
        } as TaskData,
        slotKey: '12:00-16:00',
        instanceId: 'non-routine-1',
        state: 'idle',
      };
      const { host, plugin } = createMutationHost(dayState, pluginOverrides);
      const service = new TaskMutationService(host);

      service.persistSlotAssignment(inst);

      expect(dayState.slotOverrides[inst.task.taskId!]).toBe('12:00-16:00');
      expect(dayState.slotOverridesMeta?.[inst.task.taskId!]).toEqual({
        slotKey: '12:00-16:00',
        updatedAt: now,
      });
      expect(plugin.settings.slotKeys[inst.task.taskId!]).toBeUndefined();
      expect(plugin.saveSettings).not.toHaveBeenCalled();
      expect(host.persistDayState).toHaveBeenCalledWith('2025-10-09');
      nowSpy.mockRestore();
    });
  });

  describe('loadTasksRefactored integration', () => {
    test('respects per-day overrides when generating routine instances', async () => {
      const { context, routinePath, load } = createRoutineLoadContext({ slotOverride: '16:00-0:00' });

      await load();

      expect(context.taskInstances).toHaveLength(1);
      expect(context.taskInstances[0].slotKey).toBe('16:00-0:00');
      expect(context.tasks[0].path).toBe(routinePath);
    });

    test('falls back to scheduled time when override is absent', async () => {
      const { context, load } = createRoutineLoadContext();

      await load();

      expect(context.taskInstances).toHaveLength(1);
      expect(context.taskInstances[0].slotKey).toBe('8:00-12:00');
    });
  });
});

describe.each(['task', 'routine'] as const)('a duplicated %s', (kind) => {
  const NIGHT = '0:00-8:00';
  const MORNING = '8:00-12:00';
  const NOON = '12:00-16:00';
  const EVENING = '16:00-0:00';

  interface Internals {
    taskMutationService: TaskMutationService;
    taskReloadCoordinator: { checkBoundaryTasks(): Promise<void> };
    taskTimeController: {
      completeWithTimes(inst: TaskInstance, start: string, stop: string): Promise<void>;
      restoreTimer(inst: TaskInstance, start: Date): Promise<void>;
      updateRunningInstanceStartTime(inst: TaskInstance, start: string): Promise<void>;
    };
  }

  let app: Obsidian;
  let original: string;
  let copy: string;

  beforeEach(async () => {
    app = new Obsidian();
    const note = kind === 'routine' ? app.humanRoutine('Work', 'tc-work') : app.humanTask('Work', 'tc-work');
    app.vault.note(note, { ...app.vault.frontmatter(note), scheduled_time: '09:00' });
    await app.openView();
    original = app.row(note).instanceId;
    copy = (await app.duplicate(note)).instanceId;
  });

  afterEach(() => {
    app.closeViews();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const view = () => app.views[0];
  const internals = () => view() as unknown as Internals;
  const row = (id: string): TaskInstance => view().taskInstances.find((inst) => inst.instanceId === id)!;
  const slots = () => ({ original: row(original).slotKey, copy: row(copy).slotKey });
  const STATE = 'TaskChute/Log/2026-12-state.json';
  const savedDay = () =>
    (JSON.parse(app.vault.files.get(STATE)!.text) as { days: Record<string, DayState> }).days[app.today];

  async function move(id: string, slot: string): Promise<void> {
    await internals().taskMutationService.moveInstanceToSlot(row(id), slot);
    await flush();
  }

  /** The slots after the list reloads, after TaskChute opens again, and after Obsidian restarts. */
  async function slotsLater() {
    await view().reloadTasksAndRestore({ runBoundaryCheck: false, clearDayStateCache: 'all' });
    const reloaded = slots();
    app.closeViews();
    await app.openView();
    const reopened = slots();
    await app.reload();
    return { reloaded, reopened, restarted: slots() };
  }

  const always = (expected: ReturnType<typeof slots>) =>
    ({ reloaded: expected, reopened: expected, restarted: expected });

  test('moved to other slots leaves the original where it was', async () => {
    await move(copy, EVENING);
    await move(copy, NOON);

    expect(await slotsLater()).toEqual(always({ original: MORNING, copy: NOON }));
  });

  test('stays where it is when the original moves', async () => {
    await move(original, NOON);

    expect(await slotsLater()).toEqual(always({ original: NOON, copy: MORNING }));
  });

  test.each([NOON, MORNING])('moved to %s keeps the slot the original was given before', async (slot) => {
    await move(original, EVENING);
    await move(copy, NOON);
    await move(copy, slot);

    expect(await slotsLater()).toEqual(always({ original: EVENING, copy: slot }));
  });

  test('carried over to the current slot leaves the original in its later one', async () => {
    await move(original, EVENING);
    app.wait(4 * 60);

    await internals().taskReloadCoordinator.checkBoundaryTasks();
    await flush();

    expect(await slotsLater()).toEqual(always({ original: EVENING, copy: NOON }));
  });

  const at = (hour: number) => new Date(2026, 11, 16, hour);
  test.each<[string, () => Promise<void>]>([
    ['finished with times of its own', () => internals().taskTimeController.completeWithTimes(row(copy), '06:00', '07:00')],
    ['put back to running', () => internals().taskTimeController.restoreTimer(row(copy), at(7))],
    ['given an earlier start while running', async () => {
      await view().startInstance(row(copy));
      await internals().taskTimeController.updateRunningInstanceStartTime(row(copy), '07:00');
    }],
  ])('%s leaves the original where it was, and its own slot is saved', async (_what, act) => {
    await act();
    await flush();

    expect(savedDay().duplicatedInstances).toEqual([expect.objectContaining({ instanceId: copy, slotKey: NIGHT })]);
    expect(savedDay().slotOverrides).toEqual({});
    expect(await slotsLater()).toEqual(always({ original: MORNING, copy: NIGHT }));
  });

  test('moved while the day is being read again leaves the original where it was', async () => {
    const moved = row(copy);
    const reload = view().reloadTasksAndRestore({ clearDayStateCache: 'all' });
    for (let i = 0; view().isDuplicateInstance(moved); i++) {
      if (i > 1000) throw new Error('The day was not read again');
      await Promise.resolve();
    }

    moved.slotKey = EVENING;
    view().persistSlotAssignment(moved);
    await reload;
    await flush();

    expect((await slotsLater()).restarted.original).toBe(MORNING);
  });

  test.each(['here', 'on another device'])('moved last %s has that slot on both devices once they have met', async (where) => {
    await move(copy, EVENING);
    const farVault = new Vault();
    farVault.put(STATE, app.vault.files.get(STATE)!.text);
    const far = new DayStatePersistenceService({ ...app.plugin, app: farVault.app });
    const farDay = new Date(2026, 11, 16);
    const farCopy = async () => (await far.loadDay(farDay)).duplicatedInstances.find((entry) => entry.instanceId === copy)!;
    const moveThere = () => far.updateDay(farDay, (day) => {
      Object.assign(day.duplicatedInstances.find((entry) => entry.instanceId === copy)!, {
        slotKey: NIGHT, changedAt: { slotKey: Date.now() },
      });
    });
    expect((await farCopy()).slotKey).toBe(EVENING);

    if (where === 'here') await moveThere();
    app.wait(1);
    await move(copy, NOON);
    app.wait(1);
    if (where !== 'here') await moveThere();
    const here = app.vault.files.get(STATE)!.text;
    app.vault.files.get(STATE)!.text = farVault.files.get(STATE)!.text;
    farVault.files.get(STATE)!.text = here;
    await far.mergeExternalChange('2026-12');
    await (app.plugin.dayStateService as DayStatePersistenceService).mergeExternalChange('2026-12');

    const last = where === 'here' ? NOON : NIGHT;
    expect((await farCopy()).slotKey).toBe(last);
    expect(savedDay().duplicatedInstances).toEqual([expect.objectContaining({ instanceId: copy, slotKey: last })]);
    expect(await slotsLater()).toEqual(always({ original: MORNING, copy: last }));
  });

  test('that took the original along in an older version lets it be moved back', async () => {
    const state = JSON.parse(app.vault.files.get(STATE)!.text) as { days: Record<string, DayState> };
    Object.assign(state.days[app.today], {
      slotOverrides: { 'tc-work': NOON },
      slotOverridesMeta: { 'tc-work': { slotKey: NOON, updatedAt: Date.now() } },
    });
    app.vault.put(STATE, JSON.stringify(state));
    await app.reload();
    expect(slots()).toEqual({ original: NOON, copy: MORNING });

    await move(original, MORNING);

    expect(await slotsLater()).toEqual(always({ original: MORNING, copy: MORNING }));
  });

  if (kind === 'task') {
    test('given another start time leaves the original where it was', async () => {
      await internals().taskMutationService.syncDuplicateSlotWithScheduledTime(row(copy), {
        previousScheduledTime: '09:00', nextScheduledTime: '17:00',
      });
      await flush();

      expect(await slotsLater()).toEqual(always({ original: MORNING, copy: EVENING }));
    });
  }
});

describe.each([['with a task ID', 'tc-work'], ['without a task ID', undefined]])('a routine %s', (_kind, taskId) => {
  const MORNING = '8:00-12:00';
  const NOON = '12:00-16:00';
  const EVENING = '16:00-0:00';
  const STATE = 'TaskChute/Log/2026-12-state.json';

  interface Internals {
    taskMutationService: TaskMutationService;
    taskReloadCoordinator: { checkBoundaryTasks(): Promise<void> };
    runningTasksService: { updateTimer(): Promise<void> };
    taskTimeController: {
      completeWithTimes(inst: TaskInstance, start: string, stop: string): Promise<void>;
      restoreTimer(inst: TaskInstance, start: Date): Promise<void>;
      updateRunningInstanceStartTime(inst: TaskInstance, start: string): Promise<void>;
    };
  }
  type Month = { days: Record<string, DayState> };

  let app: Obsidian;
  let note: string;
  let key: string;

  function addRoutine(name: string, id: string | undefined): string {
    const path = app.humanRoutine(name, id ?? '');
    const frontmatter = app.vault.frontmatter(path);
    if (!id) delete frontmatter.taskId;
    app.vault.note(path, { ...frontmatter, scheduled_time: '09:00' });
    return path;
  }

  beforeEach(async () => {
    app = new Obsidian();
    note = addRoutine('Work', taskId);
    key = taskId ?? note;
    await app.openView();
    expect(app.row(note).task.taskId).toBe(taskId);
  });

  afterEach(() => {
    app.closeViews();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const view = () => app.views[0];
  const internals = () => view() as unknown as Internals;
  const slot = () => app.row(note).slotKey;
  const stateText = () => app.vault.files.get(STATE)?.text;
  const savedSlots = () => (JSON.parse(stateText()!) as Month).days[app.today].slotOverrides;

  async function move(to: string): Promise<void> {
    await internals().taskMutationService.moveInstanceToSlot(app.row(note), to);
    await flush();
  }

  /** Runs `write` in place of each write of the day state; it is told which one it is. */
  function onStateWrite(write: (count: number, save: () => void) => void): void {
    const put = app.vault.put.bind(app.vault);
    let count = 0;
    app.vault.put = (path, text) => {
      if (path !== STATE) return put(path, text);
      write(++count, () => void put(path, text));
      return app.vault.files.get(path)!.file;
    };
  }

  async function slotsLater() {
    app.closeViews();
    await app.openView();
    const reopened = slot();
    await app.reload();
    return { reopened, restarted: slot() };
  }

  if (!taskId) describe('with two log folders', () => {
    const renamed = 'TaskChute/Task/Renamed.md';

    function folders(chosen: boolean) {
      app.vault.put('TaskChute/Logs/seed.json', '{}');
      app.vault.put('TaskChute/Log/seed.json', '{}');
      const vault = app.plugin.app.vault;
      const lookup = vault.getAbstractFileByPath;
      vault.getAbstractFileByPath = path => {
        const entry = lookup(path);
        if (entry && (path === 'TaskChute/Log' || path === 'TaskChute/Logs')) Object.setPrototypeOf(entry, TFolder.prototype);
        return entry;
      };
      app.plugin.settings.folderNames = chosen ? { task: 'Task', log: 'Log' } : { task: 'Task' };
      const paths = new PathService(app.plugin as unknown as ConstructorParameters<typeof PathService>[0]);
      app.plugin.pathManager = paths;
      expect(paths.hasConflictingFolders('log')).toBe(true);
      expect(paths.peekGroupFolderPath('log')).toBe(chosen ? 'TaskChute/Log' : null);
      return paths;
    }

    test('moving the new task to tomorrow transfers only its own slot', async () => {
      folders(true);
      app.closeViews();
      await app.vault.rename(note, renamed);
      app.humanTask('Work', 'tc-B');
      app.vault.put(STATE, JSON.stringify({ days: { [app.today]: { slotOverrides: { [note]: NOON, 'tc-B': EVENING } } } }));
      await app.openView();
      const tomorrow = '2026-12-17';
      await app.moveToDate(note, tomorrow);
      expect(savedSlots()).toEqual({ [note]: NOON });
      expect((JSON.parse(stateText()!) as Month).days[tomorrow].slotOverrides).toEqual({ 'tc-B': EVENING });
    });

    test('after a cold choice, assigning the new task by ID leaves the path-only slot intact', async () => {
      const paths = folders(false);
      app.vault.put(STATE, JSON.stringify({ days: { [app.today]: { slotOverrides: { [note]: NOON } } } }));
      app.closeViews();
      await app.vault.rename(note, renamed);
      addRoutine('Work', 'tc-B');
      await paths.chooseFolderName('log', 'Log');
      const reopen = async () => { app.closeViews(); await app.openView() };
      await reopen();
      await move(EVENING);
      await reopen();
      expect(slot()).toBe(EVENING);
      expect(savedSlots()).toEqual({ [note]: NOON, 'tc-B': EVENING });
      await move(MORNING);
      await reopen();
      expect(slot()).toBe(MORNING);
      expect(savedSlots()[note]).toBe(NOON);
      await app.vault.rename(note, 'TaskChute/Task/NewB.md');
      expect(savedSlots()[note]).toBe(NOON);
    });

    test('a manual slot survives reopening without a rename', async () => {
      folders(true);
      await move(NOON);
      await app.reload({ view: false });
      folders(true);
      await app.openView();
      expect(slot()).toBe(NOON);
    });

    test('a renamed routine keeps its slot when a new occupant moves', async () => {
      folders(true);
      await move(NOON);
      await app.vault.rename(note, renamed);
      addRoutine('Work', 'tc-B');
      app.closeViews();
      await app.openView();
      expect(app.row(renamed).slotKey).toBe(NOON);
      expect(slot()).toBe(MORNING);
      await move(EVENING);
      expect(savedSlots()).toEqual({ [renamed]: NOON, 'tc-B': EVENING });
    });

    test('a path left pending stays intact when the new occupant moves and renames', async () => {
      const paths = folders(false);
      const initial = JSON.stringify({ days: { [app.today]: { slotOverrides: { [note]: NOON } } } });
      app.vault.put(STATE, initial);
      const writes = jest.spyOn(app.vault, 'put');
      await app.vault.rename(note, renamed);
      addRoutine('Work', 'tc-B');
      expect(writes.mock.calls.filter(([path]) => path.startsWith('TaskChute/Log'))).toEqual([]);
      await paths.chooseFolderName('log', 'Log');
      app.closeViews();
      await app.openView();
      expect(slot()).toBe(MORNING);
      await move(EVENING);
      await app.vault.rename(note, 'TaskChute/Task/NewB.md');
      expect(savedSlots()).toEqual({ [note]: NOON, 'tc-B': EVENING });
    });
  });

  test('moved to another slot stays there with nothing else saved', async () => {
    await move(NOON);

    expect(savedSlots()).toEqual({ [key]: NOON });
    expect(await slotsLater()).toEqual({ reopened: NOON, restarted: NOON });
  });

  test('moved back to its own time of day leaves no earlier slot behind', async () => {
    await move(EVENING);
    expect(savedSlots()).toEqual({ [key]: EVENING });
    await move(MORNING);

    expect(savedSlots()).toEqual({});
    expect(await slotsLater()).toEqual({ reopened: MORNING, restarted: MORNING });
  });

  test('moved while running stays there', async () => {
    await app.play(note);
    await move(NOON);

    expect(savedSlots()).toEqual({ [key]: NOON });
    expect(await slotsLater()).toEqual({ reopened: NOON, restarted: NOON });
  });

  test.each(['idle', 'running'])('stays where it was when its move cannot be saved while %s', async (state) => {
    if (state === 'running') await app.play(note);
    await move(EVENING);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    onStateWrite((count, save) => {
      if (count === 1) throw new Error('disk full');
      save();
    });

    await move(NOON);

    expect(slot()).toBe(EVENING);
    expect(view().getCurrentDayState().slotOverrides).toEqual({ [key]: EVENING });
    expect(savedSlots()).toEqual({ [key]: EVENING });
    expect(await slotsLater()).toEqual({ reopened: EVENING, restarted: EVENING });
  });

  test('stays where it was when its timer cannot be updated', async () => {
    await app.play(note);
    await move(EVENING);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(internals().runningTasksService, 'updateTimer').mockRejectedValueOnce(new Error('timer'));

    await move(NOON);

    expect(slot()).toBe(EVENING);
    expect(view().getCurrentDayState().slotOverrides).toEqual({ [key]: EVENING });
    expect(savedSlots()).toEqual({ [key]: EVENING });
    expect(await slotsLater()).toEqual({ reopened: EVENING, restarted: EVENING });
  });

  test.each<[string, () => Promise<void>]>([
    ['finished with times of its own', () => internals().taskTimeController.completeWithTimes(app.row(note), '13:00', '13:30')],
    ['put back to running', () => internals().taskTimeController.restoreTimer(app.row(note), new Date(2026, 11, 16, 13))],
    ['given another start while running', async () => {
      await app.play(note);
      app.wait(5 * 60);
      await internals().taskTimeController.updateRunningInstanceStartTime(app.row(note), '13:00');
    }],
  ])('%s has its new slot saved', async (_what, act) => {
    await act();
    await flush();

    expect(savedSlots()).toEqual({ [key]: NOON });
  });

  test('carried over with others is saved in one write', async () => {
    const others = ['A', 'B'].map((name) => addRoutine(name, taskId && `tc-${name}`));
    await view().reloadTasksAndRestore({ runBoundaryCheck: false });
    app.wait(4 * 60);
    let writes = 0;
    onStateWrite((count, save) => {
      writes = count;
      save();
    });

    await internals().taskReloadCoordinator.checkBoundaryTasks();
    await flush();

    expect(writes).toBe(1);
    const keys = [key, ...others.map((path) => app.row(path).task.taskId ?? path)];
    expect(savedSlots()).toEqual(Object.fromEntries(keys.map((name) => [name, NOON])));
  });

  test('moved as a change of another device arrives between its two saves keeps both once the devices have met', async () => {
    await move(EVENING);
    const farVault = new Vault();
    farVault.put(STATE, stateText()!);
    const far = new DayStatePersistenceService({ ...app.plugin, app: farVault.app });
    await far.updateDay(new Date(2026, 11, 16), (day) => {
      day.slotOverrides['tc-other'] = EVENING;
      day.slotOverridesMeta = { ...day.slotOverridesMeta, 'tc-other': { slotKey: EVENING, updatedAt: Date.now() } };
    });
    onStateWrite((count, save) => {
      save();
      if (count === 1) app.vault.files.get(STATE)!.text = farVault.files.get(STATE)!.text;
    });

    await move(NOON);
    farVault.put(STATE, stateText()!);
    await far.mergeExternalChange('2026-12');
    app.vault.files.get(STATE)!.text = farVault.files.get(STATE)!.text;
    await (app.plugin.dayStateService as DayStatePersistenceService).mergeExternalChange('2026-12');

    expect(savedSlots()).toEqual({ [key]: NOON, 'tc-other': EVENING });
  });
});
