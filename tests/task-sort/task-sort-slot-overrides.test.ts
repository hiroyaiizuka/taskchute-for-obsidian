import TaskMutationService, { TaskMutationHost } from '@/features/core/services/TaskMutationService';
import type { DayState, TaskData, TaskInstance, DeletedInstance } from '@/types';
import type DayStateStoreService from '@/services/DayStateStoreService';
import { createRoutineLoadContext } from '../utils/taskViewTestUtils';
import { SectionConfigService } from '@/services/SectionConfigService';
import { Obsidian } from '@tests/features/ai-task/renamedNoteHarness';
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
    // The slot of a routine reaches the file with the next save of the day.
    await view().saveTaskOrders();

    expect(await slotsLater()).toEqual(always({ original: NOON, copy: MORNING }));
  });

  test.each([NOON, MORNING])('moved to %s keeps the slot the original was given before', async (slot) => {
    await move(original, EVENING);
    await move(copy, NOON);
    await move(copy, slot);
    await view().saveTaskOrders();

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
    await view().saveTaskOrders();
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
    await view().saveTaskOrders();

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
