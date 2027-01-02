import { TFile, type WorkspaceLeaf } from 'obsidian';
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { createPluginStub as createVault, seedDeltaFile, seedVaultFile } from './logTestUtils'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService';
import { LogReconciler } from '@/features/log/services/LogReconciler';
import { AmbiguousFolderError } from '@/services/folderNames';
import { DEVICE_ID_STORAGE_KEY } from '@/services/DeviceIdentityService';
import type { TaskInstance, TaskChutePluginLike } from '@/types';

type StoredLogFile = {
  taskExecutions: Record<string, unknown[]>;
  dailySummary: Record<string, Record<string, number>>;
  [key: string]: unknown;
};

function createTFile(path: string) {
  const file = new TFile();
  file.path = path;
  file.basename = path.split('/').pop() ?? path;
  Object.setPrototypeOf(file, TFile.prototype);
  return file;
}

function createPluginStub(options: { disableGetFiles?: boolean } = {}) {
  const store = new Map<string, StoredLogFile>();
  const deltaStore = new Map<string, string>();

  const pathManager = {
    getTaskFolderPath: () => 'TASKS',
    getProjectFolderPath: () => 'PROJECTS',
    getLogDataPath: () => 'LOGS',
    getReviewDataPath: () => 'REVIEWS',
    ensureFolderExists: jest.fn().mockResolvedValue(undefined),
    getLogYearPath: (year: string | number) => `LOGS/${year}`,
    ensureYearFolder: jest
      .fn()
      .mockImplementation(async (year: string | number) => `LOGS/${year}`),
    validatePath: () => ({ valid: true }),
  };

  const adapter = {
    append: jest.fn(async (path: string, data: string) => {
      const prev = deltaStore.get(path) ?? '';
      deltaStore.set(path, prev + data);
    }),
    read: jest.fn(async (path: string) => deltaStore.get(path) ?? ''),
    write: jest.fn(async (path: string, data: string) => {
      deltaStore.set(path, data);
    }),
    exists: jest.fn(async (path: string) => deltaStore.has(path)),
    list: jest.fn(async (path: string) => {
      const normalized = path.replace(/\/+$/, '');
      const folders = new Set<string>();
      const files: string[] = [];
      for (const key of deltaStore.keys()) {
        if (!key.startsWith(`${normalized}/`)) {
          continue;
        }
        const remainder = key.slice(normalized.length + 1);
        if (!remainder) {
          continue;
        }
        const [first, ...rest] = remainder.split('/');
        if (rest.length === 0) {
          files.push(key);
        } else {
          folders.add(`${normalized}/${first}`);
        }
      }
      return { files, folders: Array.from(folders) };
    }),
  };

  const vault = {
    getAbstractFileByPath: jest.fn((path: string) => {
      if (!options.disableGetFiles && path === 'LOGS') {
        return {
          path: 'LOGS',
          children: Array.from(store.keys()).map((candidate) => createTFile(candidate)),
        };
      }
      if (store.has(path)) {
        return createTFile(path);
      }
      return null;
    }),
    read: jest.fn(async (file: TFile) => {
      const entry = store.get(file.path);
      return entry ? JSON.stringify(entry) : '';
    }),
    create: jest.fn(async (path: string, content: string) => {
      const parsed = JSON.parse(content) as StoredLogFile;
      store.set(path, parsed);
      return createTFile(path);
    }),
    modify: jest.fn(async (file: TFile, content: string) => {
      const parsed = JSON.parse(content) as StoredLogFile;
      store.set(file.path, parsed);
    }),
    adapter,
  };
  const vaultWithGetFiles = vault as typeof vault & {
    getFiles?: jest.Mock<TFile[], []>;
  };
  if (!options.disableGetFiles) {
    vaultWithGetFiles.getFiles = jest.fn(() =>
      Array.from(store.keys()).map((path) => createTFile(path)),
    );
  }

  const plugin: TaskChutePluginLike = {
    app: { vault } as unknown as TaskChutePluginLike['app'],
    settings: {
      taskFolderPath: '',
      projectFolderPath: '',
      logDataPath: 'LOGS',
      reviewDataPath: '',
      useOrderBasedSort: true,
      slotKeys: {},
    },
    saveSettings: jest.fn().mockResolvedValue(undefined),
    pathManager,
    routineAliasService: {
      loadAliases: jest.fn().mockResolvedValue({}),
    },
    dayStateService: {
      loadDay: jest.fn(),
      saveDay: jest.fn(),
      mergeDayState: jest.fn(),
      clearCache: jest.fn(),
      getDateFromKey: jest.fn((key: string) => new Date(key)),
      renameTaskPath: jest.fn(),
    },
    manifest: { id: 'taskchute-plus' } as TaskChutePluginLike['manifest'],
  };

  return { plugin, store, pathManager, vault: vaultWithGetFiles, deltaStore, adapter };
}

function primeDeviceId(id: string | null): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  if (id === null) {
    window.localStorage.removeItem(DEVICE_ID_STORAGE_KEY)
  } else {
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, id)
  }
}

beforeEach(() => {
  primeDeviceId(null)
})

function createInstance(overrides: Partial<TaskInstance> = {}): TaskInstance {
  const start = overrides.startTime ?? new Date('2025-09-24T08:00:00');
  const stop = overrides.stopTime ?? new Date('2025-09-24T09:00:00');

  return {
    task: {
      title: 'Sample Task',
      name: 'Sample Task',
      path: 'Tasks/sample.md',
      isRoutine: false,
      taskId: 'tc-task-sample',
    },
    instanceId: 'inst-1',
    state: 'done',
    slotKey: '8:00-12:00',
    startTime: start,
    stopTime: stop,
    ...overrides,
  } as TaskInstance;
}

test('defers reconciliation until a log folder is chosen and then scans only that folder', async () => {
  const { plugin, adapter } = createPluginStub()
  let chosen: string | null = null
  plugin.pathManager.peekGroupFolderPath = kind => kind === 'log' ? chosen : 'TASKS'
  plugin.pathManager.getLogDataPath = () => {
    if (!chosen) throw new AmbiguousFolderError('log', ['Log', 'Logs'])
    return chosen
  }
  const reconcile = jest.spyOn(LogReconciler.prototype, 'reconcilePendingDeltas')
  const warn = jest.spyOn(console, 'warn')
  try {
    const service = new ExecutionLogService(plugin)
    await service.ensureReconciled()
    expect(reconcile).not.toHaveBeenCalled()
    expect(adapter.list).not.toHaveBeenCalled()

    chosen = 'Log'
    await service.ensureReconciled()
    expect(reconcile).toHaveBeenCalledTimes(1)
    expect(adapter.list).toHaveBeenCalledWith('Log/inbox')
    expect(adapter.list.mock.calls.every(([path]) => path.startsWith('Log/'))).toBe(true)
    expect(warn).not.toHaveBeenCalled()
  } finally {
    warn.mockRestore()
    reconcile.mockRestore()
  }
})

describe('ExecutionLogService.saveTaskLog', () => {
  afterEach(() => { jest.useRealTimers() })

  test('records the project on stop even without a comment', async () => {
    primeDeviceId('device-alpha')
    const { plugin, deltaStore, vault } = createPluginStub()
    const service = new ExecutionLogService(plugin)
    const inst = createInstance()
    const file = createTFile(inst.task.path)
    const project = Object.assign(createTFile('Projects/Atlas.md'), { basename: 'Atlas', extension: 'md' })
    plugin.pathManager.getProjectFolderPath = () => 'Projects'
    vault.getAbstractFileByPath.mockImplementation((path) =>
      path === 'Projects' ? { path, children: [project] } : path === file.path ? file : null)
    vault.read.mockResolvedValue('---\ntaskId: tc-task-sample\nproject: "[[Atlas]]"\n---\n')
    Object.assign(plugin.app, { metadataCache: { getFirstLinkpathDest: () => project } })
    inst.task.file = file
    inst.task.projectTitle = 'Old'
    inst.task.projectPath = 'Projects/Old.md'
    await service.saveTaskLog(inst, 3600)
    const raw = deltaStore.get('LOGS/inbox/device-alpha/2025-09.jsonl')!
    expect(JSON.parse(raw).payload).toMatchObject({ project: '[[Atlas]]', project_path: 'Projects/Atlas.md' })
  })

  test('keeps the estimate a run was finished with when its times are edited later', async () => {
    primeDeviceId('device-alpha')
    const { plugin, deltaStore } = createPluginStub()
    const service = new ExecutionLogService(plugin)
    const inst = createInstance()
    inst.task.frontmatter = { estimatedMinutes: 30 }
    await service.saveTaskLog(inst, 3600)
    inst.task.frontmatter = { estimatedMinutes: 90 }
    await service.saveTaskLog(inst, 1800, { preserveProject: true })
    const estimates = deltaStore.get('LOGS/inbox/device-alpha/2025-09.jsonl')!.trim().split('\n')
      .map((line) => (JSON.parse(line) as { payload: { estimatedMinutes?: number } }).payload.estimatedMinutes)
    expect(estimates).toEqual([30, 30])
  })

  test('reopening on a different board day and unlinking clears the original project on the start date', async () => {
    // Each user action gets a distinct timestamp for the reconciler's ordering.
    jest.useFakeTimers().setSystemTime(new Date(2025, 8, 25, 0, 30))
    primeDeviceId('device-alpha')
    const { plugin, store, abstractStore, deltaStore } = createVault()
    const inst = createInstance({ date: '2025-09-25', startTime: new Date(2025, 8, 24, 23, 30), stopTime: new Date(2025, 8, 25, 0, 30) })
    const note = '---\ntaskId: tc-task-sample\ntags: [task]\n'
    seedVaultFile(store, abstractStore, inst.task.path, note + 'project_path: Projects/Atlas.md\n---\n')
    seedVaultFile(store, abstractStore, 'Projects/Atlas.md', '# Atlas')
    seedDeltaFile(abstractStore, deltaStore, 'device-alpha', '2025-09', [])
    inst.task.file = abstractStore.get(inst.task.path) as TFile
    Object.assign(plugin.app, { fileManager: {
      processFrontMatter: async (file: TFile, edit: (fm: Record<string, unknown>) => void) => {
        const fm = { taskId: inst.task.taskId, project_path: 'Projects/Atlas.md' }
        edit(fm)
        if (!fm.project_path) store.set(file.path, note + '---\n')
      },
    } })
    const view = new TaskChuteView({ containerEl: document.createElement('div') } as unknown as WorkspaceLeaf, plugin)
    view.currentDate = new Date(2025, 8, 25)
    view.taskInstances = [inst]
    view.saveRunningTasksState = jest.fn()
    view.renderTaskList = jest.fn()
    view.persistSlotAssignment = jest.fn()
    view.startGlobalTimer = jest.fn()
    view.restartTimerService = jest.fn()
    const service = view.executionLogService
    const readSnapshot = () => JSON.parse(store.get('LOGS/2025-09-tasks.json')!).taskExecutions['2025-09-24']
    await service.ensureReconciled()
    await service.saveTaskLog(inst, 3600)
    await service.ensureReconciled()
    expect(readSnapshot()[0]).toMatchObject({ project_path: 'Projects/Atlas.md', project: '[[Atlas]]' })
    jest.setSystemTime(new Date(2025, 8, 25, 0, 35))
    await view.taskTimeController['transitionToRunningWithStart'](inst, '23:30')
    await service.ensureReconciled()
    await view.projectController.setProjectForTask(inst.task, '')
    expect(inst.task.projectPath).toBeUndefined()
    expect(store.get(inst.task.path)).toBe(note + '---\n')
    jest.setSystemTime(new Date(2025, 8, 25, 0, 45))
    await view.taskTimeController['updateInstanceTimes'](inst, '23:30', '00:45')
    await service.ensureReconciled()
    const deltas = deltaStore.get('LOGS/inbox/device-alpha/2025-09.jsonl')!.trim().split('\n').map(line => JSON.parse(line))
    const [saved] = readSnapshot()
    expect([saved.project ?? null, saved.project_path ?? null]).toEqual([null, null])
    expect(saved.stopTime).toBe('00:45:00')
    expect(deltas.map(d => [d.op, d.dateKey])).toEqual([
      ['upsert', '2025-09-24'], ['delete', '2025-09-24'], ['upsert', '2025-09-24'],
    ])
  })

  test.each(['taskId: other\n', '', 'taskId: tc-task-sample\n'])('a stop only records the project of a verified task (%#)', async (id) => {
    primeDeviceId('device-alpha')
    const { plugin, abstractStore, store, deltaStore } = createVault()
    const inst = createInstance()
    seedVaultFile(store, abstractStore, inst.task.path, `---\n${id}project_path: Projects/Atlas.md\n---\n`)
    seedVaultFile(store, abstractStore, 'Projects/Atlas.md', '# Atlas')
    const service = new ExecutionLogService(plugin)
    await service.saveTaskLog(inst, 3600)
    const { payload } = JSON.parse(deltaStore.get('LOGS/inbox/device-alpha/2025-09.jsonl')!)
    expect(payload.taskId).toBe(inst.task.taskId)
    if (id.includes('tc-task-sample')) {
      expect(payload).toMatchObject({ project: '[[Atlas]]', project_path: 'Projects/Atlas.md' })
    } else {
      expect(payload).not.toHaveProperty('project')
      expect(payload).not.toHaveProperty('project_path')
    }
  })

  test.each(['unreadable', 'replacement', 'unlink'] as const)('only a verified unlink clears the saved project (%s)', async (scenario) => {
    jest.useFakeTimers().setSystemTime(new Date(2025, 8, 24, 9))
    primeDeviceId('device-alpha')
    const { plugin, abstractStore, store, deltaStore } = createVault()
    const inst = createInstance()
    const note = '---\ntaskId: tc-task-sample\ntags: [task]\n'
    seedVaultFile(store, abstractStore, inst.task.path, note + 'project_path: Projects/Atlas.md\n---\n')
    seedVaultFile(store, abstractStore, 'Projects/Atlas.md', '# Atlas')
    seedDeltaFile(abstractStore, deltaStore, 'device-alpha', '2025-09', [])
    const view = new TaskChuteView({ containerEl: document.createElement('div') } as unknown as WorkspaceLeaf, plugin)
    const service = view.executionLogService
    await service.ensureReconciled()
    await service.saveTaskLog(inst, 3600)
    await service.ensureReconciled()
    if (scenario === 'unreadable') {
      jest.spyOn(plugin.app.vault, 'read').mockImplementation(async file => {
        if (file.path === inst.task.path) throw new Error('unavailable')
        return store.get(file.path) ?? ''
      })
    } else {
      store.set(inst.task.path, scenario === 'unlink' ? note + '---\n' : '---\ntaskId: replacement\n---\n')
    }
    jest.setSystemTime(new Date(2025, 8, 24, 9, 5))
    await view.taskCompletionController['saveTaskComment'](inst, { comment: 'Private', energy: 3, focus: 4 })
    await service.ensureReconciled()
    const [entry] = JSON.parse(store.get('LOGS/2025-09-tasks.json')!).taskExecutions['2025-09-24']
    expect(entry).toMatchObject({ taskId: inst.task.taskId, executionComment: 'Private' })
    expect([entry.project, entry.project_path]).toEqual(scenario === 'unlink' ? [null, null] : ['[[Atlas]]', 'Projects/Atlas.md'])
    expect(store.get('Projects/Atlas.md')).toBe('# Atlas')
  })

  test('a time-only correction does not relabel a past execution', async () => {
    primeDeviceId('device-alpha')
    const { plugin, deltaStore } = createPluginStub()
    const service = new ExecutionLogService(plugin)
    const inst = createInstance()
    inst.task.projectTitle = 'Current'
    inst.task.projectPath = 'Projects/Current.md'
    await service.saveTaskLog(inst, 3600, { preserveProject: true })
    const record = JSON.parse(deltaStore.get('LOGS/inbox/device-alpha/2025-09.jsonl')!)
    expect(record.payload).not.toHaveProperty('project')
    expect(record.payload).not.toHaveProperty('project_path')
  })

  test('writes delta without modifying snapshot directly', async () => {
    primeDeviceId('device-alpha');
    const { plugin, store, deltaStore, vault } = createPluginStub();
    const service = new ExecutionLogService(plugin);

    const inst = createInstance({ instanceId: 'inst-1' });
    await service.saveTaskLog(inst, 3600);

    expect(store.size).toBe(0);
    expect(vault.modify).not.toHaveBeenCalled();
    expect(vault.create).not.toHaveBeenCalled();

    const deltaPath = 'LOGS/inbox/device-alpha/2025-09.jsonl';
    const raw = deltaStore.get(deltaPath);
    expect(raw).toBeDefined();
    const record = JSON.parse(raw!.trim().split('\n').pop()!);
    expect(record.op).toBe('upsert');
    expect(record.payload).toEqual(
      expect.objectContaining({ instanceId: 'inst-1', taskId: 'tc-task-sample' }),
    );
  });

  test('writes delta record with device id metadata', async () => {
    primeDeviceId('device-alpha')
    const { plugin, deltaStore } = createPluginStub();
    const service = new ExecutionLogService(plugin);

    const inst = createInstance({
      instanceId: 'inst-delta',
      startTime: new Date('2025-10-01T06:00:00Z'),
      stopTime: new Date('2025-10-01T06:30:00Z'),
    });

    await service.saveTaskLog(inst, 1800);

    const deltaPath = 'LOGS/inbox/device-alpha/2025-10.jsonl';
    const raw = deltaStore.get(deltaPath);
    expect(raw).toBeDefined();
    const [line] = raw!.trim().split('\n');
    const record = JSON.parse(line);
    expect(record).toEqual(
      expect.objectContaining({
        deviceId: 'device-alpha',
        monthKey: '2025-10',
        dateKey: '2025-10-01',
        op: 'upsert',
      }),
    );
    expect(record.payload).toEqual(
      expect.objectContaining({ instanceId: 'inst-delta', taskId: 'tc-task-sample' }),
    );
  });

  test('appendCommentDelta writes executionComment into delta inbox', async () => {
    primeDeviceId('device-alpha');
    const { plugin, deltaStore } = createPluginStub();
    const service = new ExecutionLogService(plugin);

    await service.appendCommentDelta('2025-12-11', {
      instanceId: 'inst-comment',
      taskId: 'tc-task-comment',
      taskPath: 'TASKS/sample.md',
      taskTitle: 'Sample Task',
      executionComment: '集中できた',
      focusLevel: 4,
      energyLevel: 3,
      startTime: '08:00',
      stopTime: '09:00',
      durationSec: 3600,
    });

    const deltaPath = 'LOGS/inbox/device-alpha/2025-12.jsonl';
    const raw = deltaStore.get(deltaPath);
    expect(raw).toBeDefined();
    const record = JSON.parse(raw!.trim().split('\n').pop()!);
    expect(record.dateKey).toBe('2025-12-11');
    expect(record.payload).toEqual(
      expect.objectContaining({
        instanceId: 'inst-comment',
        executionComment: '集中できた',
        focusLevel: 4,
        energyLevel: 3,
      }),
    );
  });
});

describe('ExecutionLogService.removeTaskLogForInstanceOnDate', () => {
  test('emits delete delta and requests reconciliation without mutating snapshot directly', async () => {
    primeDeviceId('device-alpha');
    const { plugin, store, deltaStore } = createPluginStub();
    const logPath = 'LOGS/2025-09-tasks.json';
    store.set(logPath, {
      taskExecutions: {
        '2025-09-24': [
          { instanceId: 'inst-keep', taskId: 'tc-task-keep', durationSec: 600, stopTime: '09:10' },
          { instanceId: 'inst-drop', taskId: 'tc-task-drop', durationSec: 900, stopTime: '09:30' },
        ],
      },
      dailySummary: {
        '2025-09-24': {
          totalMinutes: 25,
          totalTasks: 2,
          completedTasks: 2,
          procrastinatedTasks: 0,
          completionRate: 1,
        },
      },
    });

    const service = new ExecutionLogService(plugin);
    const enqueueSpy = jest.spyOn(service as unknown as { enqueueReconcile(): void }, 'enqueueReconcile');
    enqueueSpy.mockClear();

    const snapshotBefore = JSON.parse(JSON.stringify(store.get(logPath)));

    await service.removeTaskLogForInstanceOnDate('inst-drop', '2025-09-24', 'tc-task-drop', 'TASKS/drop.md');

    expect(store.get(logPath)).toEqual(snapshotBefore);

    const deltaPath = 'LOGS/inbox/device-alpha/2025-09.jsonl';
    const raw = deltaStore.get(deltaPath);
    expect(raw).toBeDefined();
    const record = JSON.parse(raw!.trim().split('\n').pop()!);
    expect(record.op).toBe('delete');
    expect(record.payload).toEqual(
      expect.objectContaining({ instanceId: 'inst-drop', taskId: 'tc-task-drop', taskPath: 'TASKS/drop.md' }),
    );
    expect(enqueueSpy).toHaveBeenCalled();
  });
});

describe('ExecutionLogService.hasExecutionHistory', () => {
  // collectLogFiles() probes the 12 months preceding the current date, so the
  // fallback assertions below only hold with the clock pinned.
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2025-10-09T00:00:00Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('returns true when any log entry matches path using log folder listing', async () => {
    const { plugin, store, vault } = createPluginStub();
    store.set('LOGS/2025-10-tasks.json', {
      taskExecutions: {
        '2025-10-09': [
          { taskPath: 'Tasks/sample.md' },
          { taskPath: 'Tasks/other.md' },
        ],
      },
      dailySummary: {},
    });
    const service = new ExecutionLogService(plugin);

    const result = await service.hasExecutionHistory('Tasks/sample.md');

    expect(result).toBe(true);
    expect(vault.getAbstractFileByPath).toHaveBeenCalledWith('LOGS');
    expect(vault.read).toHaveBeenCalled();
  });

  test('falls back to month probing when log folder is unavailable', async () => {
    const { plugin, store, vault } = createPluginStub({ disableGetFiles: true });
    store.set('LOGS/2025-08-tasks.json', {
      taskExecutions: {
        '2025-08-12': [{ taskPath: 'Tasks/history.md' }],
      },
      dailySummary: {},
    });
    const service = new ExecutionLogService(plugin);

    const result = await service.hasExecutionHistory('Tasks/history.md');

    expect(result).toBe(true);
    expect(vault.getAbstractFileByPath).toHaveBeenCalledWith('LOGS/2025-08-tasks.json');
  });

  test('returns false when no log entries exist for path', async () => {
    const { plugin, store } = createPluginStub();
    store.set('LOGS/2025-10-tasks.json', {
      taskExecutions: {
        '2025-10-09': [{ taskPath: 'Tasks/another.md' }],
      },
      dailySummary: {},
    });
    const service = new ExecutionLogService(plugin);

    const result = await service.hasExecutionHistory('Tasks/missing.md');

    expect(result).toBe(false);
  });
});

describe('ExecutionLogService.renameTaskPath', () => {
  test('emits delta updates without modifying snapshot directly', async () => {
    primeDeviceId('device-alpha');
    const { plugin, store, deltaStore, vault } = createPluginStub();
    const service = new ExecutionLogService(plugin);

    const logPath = 'LOGS/2025-09-tasks.json';
    store.set(logPath, {
      taskExecutions: {
        '2025-09-14': [
          { taskPath: 'TASKS/old.md', taskTitle: 'Old Routine', instanceId: 'old-1' },
          { taskPath: 'TASKS/other.md', taskTitle: 'Other Task', instanceId: 'other-1' },
        ],
      },
      dailySummary: {},
    });

    await service.renameTaskPath('TASKS/old.md', 'TASKS/new.md');

    expect(vault.modify).not.toHaveBeenCalled();
    const snapshot = store.get(logPath)!;
    const entries = snapshot.taskExecutions['2025-09-14'] as Array<Record<string, unknown>>;
    expect(entries[0]).toEqual(
      expect.objectContaining({ taskPath: 'TASKS/old.md', taskTitle: 'Old Routine' }),
    );
    expect(entries[1]).toEqual(
      expect.objectContaining({ taskPath: 'TASKS/other.md', taskTitle: 'Other Task' }),
    );

    const deltaPath = 'LOGS/inbox/device-alpha/2025-09.jsonl';
    const raw = deltaStore.get(deltaPath);
    expect(raw).toBeDefined();
    const records = raw!.trim().split('\n').map((line) => JSON.parse(line));
    expect(records).toHaveLength(1);
    expect(records[0]).toEqual(
      expect.objectContaining({
        op: 'upsert',
        dateKey: '2025-09-14',
        payload: expect.objectContaining({
          instanceId: 'old-1',
          taskPath: 'TASKS/new.md',
          taskTitle: 'Old Routine',
        }),
      }),
    );
  });

  test('emits rename delta based on pending inbox deltas when snapshot missing', async () => {
    primeDeviceId('device-alpha');
    const { plugin, deltaStore } = createPluginStub();
    const service = new ExecutionLogService(plugin);

    const pendingRecord = {
      schemaVersion: 1,
      op: 'upsert',
      entryId: 'device-beta:1',
      deviceId: 'device-beta',
      monthKey: '2025-11',
      dateKey: '2025-11-03',
      recordedAt: '2025-11-03T08:00:00.000Z',
      payload: {
        instanceId: 'inst-rename',
        taskId: 'tc-task-rename',
        taskTitle: 'Rename Me',
        taskPath: 'TASKS/old.md',
        startTime: '08:00',
        stopTime: '09:00',
      },
    };
    deltaStore.set('LOGS/inbox/device-beta/2025-11.jsonl', `${JSON.stringify(pendingRecord)}\n`);

    await service.renameTaskPath('TASKS/old.md', 'TASKS/new.md');

    const deltaPath = 'LOGS/inbox/device-alpha/2025-11.jsonl';
    const raw = deltaStore.get(deltaPath);
    expect(raw).toBeDefined();
    const record = JSON.parse(raw!.trim().split('\n').pop()!);
    expect(record.op).toBe('upsert');
    expect(record.dateKey).toBe('2025-11-03');
    expect(record.payload).toEqual(
      expect.objectContaining({
        instanceId: 'inst-rename',
        taskId: 'tc-task-rename',
        taskPath: 'TASKS/new.md',
      }),
    );
  });

  test('performs no writes when old path does not exist', async () => {
    const { plugin, store, vault } = createPluginStub();
    const service = new ExecutionLogService(plugin);

    const logPath = 'LOGS/2025-10-tasks.json';
    store.set(logPath, {
      taskExecutions: {
        '2025-10-01': [{ taskPath: 'TASKS/a.md', taskTitle: 'Task A' }],
      },
      dailySummary: {},
    });

    await service.renameTaskPath('TASKS/missing.md', 'TASKS/new.md');

    expect(vault.modify).not.toHaveBeenCalled();
    const snapshot = store.get(logPath)!;
    expect(snapshot.taskExecutions['2025-10-01'][0]).toEqual({
      taskPath: 'TASKS/a.md',
      taskTitle: 'Task A',
    });
  });
});

describe('ExecutionLogService.updateDailySummaryTotals', () => {
  test('emits summary delta without mutating snapshot directly', async () => {
    primeDeviceId('device-alpha');
    const { plugin, store, deltaStore, vault } = createPluginStub();
    const service = new ExecutionLogService(plugin);

    await service.updateDailySummaryTotals('2025-10-09', 4);

    expect(store.size).toBe(0);
    expect(vault.modify).not.toHaveBeenCalled();
    expect(vault.create).not.toHaveBeenCalled();

    const deltaPath = 'LOGS/inbox/device-alpha/2025-10.jsonl';
    const raw = deltaStore.get(deltaPath);
    expect(raw).toBeDefined();
    const record = JSON.parse(raw!.trim().split('\n').pop()!);
    expect(record.op).toBe('summary');
    expect(record.payload).toEqual({ summary: { totalTasks: 4 } });
  });

  test('skips duplicate summary deltas in the same session', async () => {
    primeDeviceId('device-alpha');
    const { plugin, deltaStore } = createPluginStub();
    const service = new ExecutionLogService(plugin);

    await service.updateDailySummaryTotals('2025-10-09', 4);
    await service.updateDailySummaryTotals('2025-10-09', 4);

    const deltaPath = 'LOGS/inbox/device-alpha/2025-10.jsonl';
    const raw = deltaStore.get(deltaPath);
    const lines = raw?.trim().split('\n') ?? [];
    expect(lines).toHaveLength(1);
  });

  // LEV-408: each TaskChute view builds its own service, and a host that
  // rebuilds the view on every note change looped while each new one wrote.
  test('skips a total another service of the same plugin already wrote', async () => {
    primeDeviceId('device-alpha');
    const { plugin, deltaStore } = createPluginStub();

    await new ExecutionLogService(plugin).updateDailySummaryTotals('2025-10-09', 4);
    await new ExecutionLogService(plugin).updateDailySummaryTotals('2025-10-09', 4);

    const raw = deltaStore.get('LOGS/inbox/device-alpha/2025-10.jsonl');
    expect(raw?.trim().split('\n') ?? []).toHaveLength(1);
  });

  test('still writes a changed total from a new service', async () => {
    primeDeviceId('device-alpha');
    const { plugin, deltaStore } = createPluginStub();

    await new ExecutionLogService(plugin).updateDailySummaryTotals('2025-10-09', 4);
    await new ExecutionLogService(plugin).updateDailySummaryTotals('2025-10-09', 5);

    const raw = deltaStore.get('LOGS/inbox/device-alpha/2025-10.jsonl');
    expect(raw?.trim().split('\n') ?? []).toHaveLength(2);
  });
});
