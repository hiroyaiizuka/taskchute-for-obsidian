import { TFile, TFolder } from 'obsidian';
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService';
import type { ExecutionLogDeltaRecord } from '@/features/log/services/ExecutionLogDeltaWriter';
import { LOG_INBOX_FOLDER } from '@/features/log/constants';
import { DEVICE_ID_STORAGE_KEY } from '@/services/DeviceIdentityService';
import type { TaskInstance, TaskChutePluginLike } from '@/types';
import type { TaskLogEntry, TaskLogSnapshot } from '@/types/ExecutionLog';

function createTFile(path: string): TFile {
  const file = new TFile();
  file.path = path;
  const filename = path.split('/').pop() ?? path;
  const parts = filename.split('.');
  const extension = parts.length > 1 ? (parts.pop() ?? '') : '';
  file.extension = extension;
  file.basename = extension ? filename.slice(0, -(extension.length + 1)) : filename;
  Object.setPrototypeOf(file, TFile.prototype);
  return file;
}

function createTFolder(path: string): TFolder {
  const folder = new TFolder();
  folder.path = path;
  folder.name = path.split('/').pop() ?? path;
  folder.children = [];
  Object.setPrototypeOf(folder, TFolder.prototype);
  return folder;
}

function primeDeviceId(id: string | null): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  if (id === null) {
    window.localStorage.removeItem(DEVICE_ID_STORAGE_KEY);
  } else {
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, id);
  }
}

function createHarness() {
  const store = new Map<string, string>();
  const deltaStore = new Map<string, string>();
  const recordStore = new Map<string, string>();
  const abstractStore = new Map<string, TFolder | TFile>();

  const ensureFolder = (folderPath: string): TFolder => {
    const existing = abstractStore.get(folderPath);
    if (existing instanceof TFolder) {
      return existing;
    }
    const segments = folderPath.split('/').filter(Boolean);
    let currentPath = '';
    let parent: TFolder | null = null;
    for (const seg of segments) {
      currentPath = currentPath ? `${currentPath}/${seg}` : seg;
      let folder = abstractStore.get(currentPath);
      if (!(folder instanceof TFolder)) {
        folder = createTFolder(currentPath);
        abstractStore.set(currentPath, folder);
        if (parent) {
          parent.children.push(folder);
          (folder as TFolder & { parent?: TFolder }).parent = parent;
        }
      }
      parent = folder;
    }
    return parent!;
  };

  const ensureVaultFile = (filePath: string): TFile => {
    const existing = abstractStore.get(filePath);
    if (existing instanceof TFile) {
      return existing;
    }
    const parts = filePath.split('/');
    parts.pop();
    const parent = parts.length > 0 ? ensureFolder(parts.join('/')) : null;
    const file = createTFile(filePath);
    abstractStore.set(filePath, file);
    if (parent) {
      parent.children.push(file);
      (file as TFile & { parent?: TFolder }).parent = parent;
    }
    return file;
  };

  ensureFolder(`LOGS/${LOG_INBOX_FOLDER}`);

  const adapter = {
    exists: jest.fn(async (path: string) => deltaStore.has(path) || recordStore.has(path)),
    read: jest.fn(async (path: string) => {
      if (recordStore.has(path)) return recordStore.get(path) ?? '';
      return deltaStore.get(path) ?? '';
    }),
    write: jest.fn(async (path: string, data: string) => {
      if (path.startsWith('LOGS/records/')) {
        recordStore.set(path, data);
        return;
      }
      deltaStore.set(path, data);
    }),
    append: jest.fn(async (path: string, data: string) => {
      const prev = deltaStore.get(path) ?? '';
      deltaStore.set(path, prev + data);
    }),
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
    adapter,
    getAbstractFileByPath: jest.fn((path: string) => abstractStore.get(path) ?? null),
    read: jest.fn(async (file: TFile) => store.get(file.path) ?? ''),
    modify: jest.fn(async (file: TFile, content: string) => {
      store.set(file.path, content);
    }),
    create: jest.fn(async (path: string, content: string) => {
      const file = ensureVaultFile(path);
      store.set(path, content);
      return file;
    }),
    getFiles: jest.fn(() =>
      Array.from(store.keys()).map((path) => ensureVaultFile(path)),
    ),
  };

  const pathManager = {
    getTaskFolderPath: () => 'TASKS',
    getProjectFolderPath: () => 'PROJECTS',
    getLogDataPath: () => 'LOGS',
    getLogRecordsPath: () => 'LOGS/records',
    getReviewDataPath: () => 'REVIEWS',
    ensureFolderExists: jest.fn(async (folderPath: string) => {
      ensureFolder(folderPath);
    }),
    getLogYearPath: (year: string | number) => `LOGS/${year}`,
    ensureYearFolder: jest.fn(async (year: string | number) => `LOGS/${year}`),
    validatePath: () => ({ valid: true }),
  };

  const plugin: TaskChutePluginLike = {
    app: { vault } as unknown as TaskChutePluginLike['app'],
    pathManager,
    settings: {
      taskFolderPath: 'TASKS',
      projectFolderPath: 'PROJECTS',
      logDataPath: 'LOGS',
      reviewDataPath: 'REVIEWS',
      useOrderBasedSort: true,
      slotKeys: {},
    },
    saveSettings: jest.fn().mockResolvedValue(undefined),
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

  const readSnapshot = (monthKey: string): TaskLogSnapshot | null => {
    const raw = store.get(`LOGS/${monthKey}-tasks.json`);
    return raw ? (JSON.parse(raw) as TaskLogSnapshot) : null;
  };

  const seedSnapshot = (monthKey: string, snapshot: unknown): void => {
    const path = `LOGS/${monthKey}-tasks.json`;
    ensureVaultFile(path);
    store.set(path, JSON.stringify(snapshot));
  };

  const seedDelta = (
    deviceId: string,
    monthKey: string,
    records: ExecutionLogDeltaRecord[],
    options?: { archived?: boolean },
  ): string => {
    const suffix = options?.archived ? '.archived.jsonl' : '.jsonl';
    const path = `LOGS/${LOG_INBOX_FOLDER}/${deviceId}/${monthKey}${suffix}`;
    deltaStore.set(
      path,
      records.length > 0 ? `${records.map((r) => JSON.stringify(r)).join('\n')}\n` : '',
    );
    return path;
  };

  const readDelta = (deviceId: string, monthKey: string): ExecutionLogDeltaRecord[] => {
    const raw = deltaStore.get(`LOGS/${LOG_INBOX_FOLDER}/${deviceId}/${monthKey}.jsonl`);
    if (!raw) return [];
    return raw
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as ExecutionLogDeltaRecord);
  };

  return {
    plugin,
    store,
    deltaStore,
    recordStore,
    readSnapshot,
    seedSnapshot,
    seedDelta,
    readDelta,
  };
}

function makeInstance(params: {
  instanceId: string;
  taskId: string;
  name: string;
  path: string;
  start: Date;
  stop: Date;
}): TaskInstance {
  return {
    task: {
      title: params.name,
      name: params.name,
      path: params.path,
      isRoutine: false,
      taskId: params.taskId,
    },
    instanceId: params.instanceId,
    state: 'done',
    slotKey: '8:00-12:00',
    startTime: params.start,
    stopTime: params.stop,
  } as TaskInstance;
}

describe('ExecutionLogService.renameTaskPath (LEV-585)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    primeDeviceId('device-alpha');
  });

  afterEach(() => {
    jest.useRealTimers();
    primeDeviceId(null);
  });

  test.each([
    { label: 'different days, reconciled', sameDay: false, reconcileBetween: true },
    { label: 'same day, reconciled', sameDay: true, reconcileBetween: true },
    { label: 'different days, unreconciled consecutive renames', sameDay: false, reconcileBetween: false },
    { label: 'same day, unreconciled consecutive renames', sameDay: true, reconcileBetween: false },
  ])(
    'reusing an old note name and renaming does not rewrite the earlier task ($label)',
    async ({ sameDay, reconcileBetween }) => {
      const { plugin, readSnapshot } = createHarness();
      const service = new ExecutionLogService(plugin);
      await service.ensureReconciled();
      if (!reconcileBetween) {
        jest
          .spyOn(service as unknown as { enqueueReconcile(): void }, 'enqueueReconcile')
          .mockImplementation(() => {});
      }

      const day1 = '2025-10-01';
      const day2 = sameDay ? '2025-10-01' : '2025-10-02';

      // Task 1: Report -> complete -> rename to Renamed
      jest.setSystemTime(new Date(2025, 9, 1, 9, 0, 0));
      const inst1 = makeInstance({
        instanceId: 'inst-1',
        taskId: 'tc-task-1',
        name: 'Report',
        path: 'TASKS/Report.md',
        start: new Date(2025, 9, 1, 8, 0, 0),
        stop: new Date(2025, 9, 1, 9, 0, 0),
      });
      await service.saveTaskLog(inst1, 3600);
      if (reconcileBetween) await service.ensureReconciled();

      jest.setSystemTime(new Date(2025, 9, 1, 9, 5, 0));
      await service.renameTaskPath('TASKS/Report.md', 'TASKS/Renamed.md');
      if (reconcileBetween) await service.ensureReconciled();

      // Task 2: brand-new Report -> complete -> rename to Done
      const day2Date = sameDay ? 1 : 2;
      jest.setSystemTime(new Date(2025, 9, day2Date, 11, 0, 0));
      const inst2 = makeInstance({
        instanceId: 'inst-2',
        taskId: 'tc-task-2',
        name: 'Report',
        path: 'TASKS/Report.md',
        start: new Date(2025, 9, day2Date, 10, 0, 0),
        stop: new Date(2025, 9, day2Date, 11, 0, 0),
      });
      await service.saveTaskLog(inst2, 3600);
      if (reconcileBetween) await service.ensureReconciled();

      jest.setSystemTime(new Date(2025, 9, day2Date, 11, 5, 0));
      await service.renameTaskPath('TASKS/Report.md', 'TASKS/Done.md');

      if (!reconcileBetween) {
        jest.restoreAllMocks();
      }
      await service.ensureReconciled();

      const snapshot = readSnapshot('2025-10');
      expect(snapshot).not.toBeNull();
      const day1Entries = snapshot!.taskExecutions[day1] ?? [];
      const day2Entries = snapshot!.taskExecutions[day2] ?? [];
      const entry1 = day1Entries.find((e) => e.instanceId === 'inst-1');
      const entry2 = day2Entries.find((e) => e.instanceId === 'inst-2');

      expect(entry1).toBeDefined();
      expect(entry1!.taskPath).toBe('TASKS/Renamed.md');
      expect(entry2).toBeDefined();
      expect(entry2!.taskPath).toBe('TASKS/Done.md');
    },
  );

  test('preserves comments, focus, and energy on an earlier renamed task when the old name is reused', async () => {
    const { plugin, readSnapshot, readDelta } = createHarness();
    const service = new ExecutionLogService(plugin);

    jest.setSystemTime(new Date(2025, 9, 1, 9, 0, 0));
    const inst1 = makeInstance({
      instanceId: 'inst-1',
      taskId: 'tc-task-1',
      name: 'Report',
      path: 'TASKS/Report.md',
      start: new Date(2025, 9, 1, 8, 0, 0),
      stop: new Date(2025, 9, 1, 9, 0, 0),
    });
    await service.saveTaskLog(inst1, 3600);
    await service.ensureReconciled();

    jest.setSystemTime(new Date(2025, 9, 1, 9, 5, 0));
    await service.appendCommentDelta('2025-10-01', {
      instanceId: 'inst-1',
      taskId: 'tc-task-1',
      taskTitle: 'Report',
      taskPath: 'TASKS/Report.md',
      executionComment: 'Finished Q3 draft cleanly',
      focusLevel: 5,
      energyLevel: 4,
    });
    await service.ensureReconciled();

    jest.setSystemTime(new Date(2025, 9, 1, 9, 10, 0));
    await service.renameTaskPath('TASKS/Report.md', 'TASKS/Renamed.md');
    await service.ensureReconciled();

    // Verify rename delta stripped stale metadata from payload
    const deltasAfterFirstRename = readDelta('device-alpha', '2025-10');
    const firstRenameDelta = deltasAfterFirstRename[deltasAfterFirstRename.length - 1];
    const firstRenamePayload = firstRenameDelta.payload as TaskLogEntry;
    expect(firstRenamePayload.entryId).toBeUndefined();
    expect(firstRenamePayload.deviceId).toBeUndefined();
    expect(firstRenamePayload.recordedAt).toBeUndefined();
    expect(firstRenamePayload).toMatchObject({
      instanceId: 'inst-1',
      taskPath: 'TASKS/Renamed.md',
      executionComment: 'Finished Q3 draft cleanly',
      focusLevel: 5,
      energyLevel: 4,
    });

    // Second task reuses TASKS/Report.md and renames to TASKS/Done.md
    jest.setSystemTime(new Date(2025, 9, 2, 11, 0, 0));
    const inst2 = makeInstance({
      instanceId: 'inst-2',
      taskId: 'tc-task-2',
      name: 'Report',
      path: 'TASKS/Report.md',
      start: new Date(2025, 9, 2, 10, 0, 0),
      stop: new Date(2025, 9, 2, 11, 0, 0),
    });
    await service.saveTaskLog(inst2, 3600);
    await service.ensureReconciled();

    jest.setSystemTime(new Date(2025, 9, 2, 11, 5, 0));
    await service.renameTaskPath('TASKS/Report.md', 'TASKS/Done.md');
    await service.ensureReconciled();

    const snapshot = readSnapshot('2025-10')!;
    const entry1 = snapshot.taskExecutions['2025-10-01'].find((e) => e.instanceId === 'inst-1')!;
    const entry2 = snapshot.taskExecutions['2025-10-02'].find((e) => e.instanceId === 'inst-2')!;

    expect(entry1).toMatchObject({
      taskPath: 'TASKS/Renamed.md',
      executionComment: 'Finished Q3 draft cleanly',
      focusLevel: 5,
      energyLevel: 4,
    });
    expect(entry2.taskPath).toBe('TASKS/Done.md');
  });

  test.each([
    { label: 'after reconcile', reconcileBeforeRename: true },
    { label: 'before reconcile (pending delete delta)', reconcileBeforeRename: false },
  ])(
    'renaming after reverting a task to idle does not resurrect deleted execution log ($label)',
    async ({ reconcileBeforeRename }) => {
      const { plugin, readSnapshot, readDelta } = createHarness();
      const service = new ExecutionLogService(plugin);

      jest.setSystemTime(new Date(2025, 9, 3, 9, 0, 0));
      const inst = makeInstance({
        instanceId: 'inst-reverted',
        taskId: 'tc-task-reverted',
        name: 'Draft',
        path: 'TASKS/Draft.md',
        start: new Date(2025, 9, 3, 8, 0, 0),
        stop: new Date(2025, 9, 3, 9, 0, 0),
      });
      await service.saveTaskLog(inst, 3600);
      await service.ensureReconciled();

      if (!reconcileBeforeRename) {
        jest
          .spyOn(service as unknown as { enqueueReconcile(): void }, 'enqueueReconcile')
          .mockImplementation(() => {});
      }

      jest.setSystemTime(new Date(2025, 9, 3, 9, 5, 0));
      await service.removeTaskLogForInstanceOnDate(
        'inst-reverted',
        '2025-10-03',
        'tc-task-reverted',
        'TASKS/Draft.md',
      );
      if (reconcileBeforeRename) {
        await service.ensureReconciled();
      }

      const deltaCountBeforeRename = readDelta('device-alpha', '2025-10').length;

      jest.setSystemTime(new Date(2025, 9, 3, 9, 10, 0));
      await service.renameTaskPath('TASKS/Draft.md', 'TASKS/Final.md');

      expect(readDelta('device-alpha', '2025-10')).toHaveLength(deltaCountBeforeRename);

      if (!reconcileBeforeRename) {
        jest.restoreAllMocks();
      }
      await service.ensureReconciled();

      const snapshot = readSnapshot('2025-10')!;
      expect(snapshot.taskExecutions['2025-10-03'] ?? []).toHaveLength(0);
    },
  );

  test('renaming after delete with no snapshot yet does not resurrect deleted entry', async () => {
    const { plugin, readSnapshot, readDelta } = createHarness();
    const service = new ExecutionLogService(plugin);
    await service.ensureReconciled();
    jest
      .spyOn(service as unknown as { enqueueReconcile(): void }, 'enqueueReconcile')
      .mockImplementation(() => {});

    jest.setSystemTime(new Date(2025, 9, 4, 9, 0, 0));
    const inst = makeInstance({
      instanceId: 'inst-nosnap',
      taskId: 'tc-task-nosnap',
      name: 'Temp',
      path: 'TASKS/Temp.md',
      start: new Date(2025, 9, 4, 8, 0, 0),
      stop: new Date(2025, 9, 4, 9, 0, 0),
    });
    await service.saveTaskLog(inst, 3600);

    jest.setSystemTime(new Date(2025, 9, 4, 9, 5, 0));
    await service.removeTaskLogForInstanceOnDate('inst-nosnap', '2025-10-04', 'tc-task-nosnap', 'TASKS/Temp.md');

    const countBefore = readDelta('device-alpha', '2025-10').length;
    jest.setSystemTime(new Date(2025, 9, 4, 9, 10, 0));
    await service.renameTaskPath('TASKS/Temp.md', 'TASKS/TempRenamed.md');

    expect(readDelta('device-alpha', '2025-10')).toHaveLength(countBefore);

    jest.restoreAllMocks();
    await service.ensureReconciled();
    const snapshot = readSnapshot('2025-10')!;
    expect(snapshot.taskExecutions['2025-10-04'] ?? []).toHaveLength(0);
  });

  test('renames unprocessed pending deltas both when snapshot is missing and after snapshot creation', async () => {
    const { plugin, readSnapshot, seedSnapshot, seedDelta } = createHarness();
    const service = new ExecutionLogService(plugin);
    await service.ensureReconciled();
    jest
      .spyOn(service as unknown as { enqueueReconcile(): void }, 'enqueueReconcile')
      .mockImplementation(() => {});

    // Month 1 (2025-11): snapshot missing, only pending delta exists
    seedDelta('device-alpha', '2025-11', [
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-alpha:1',
        deviceId: 'device-alpha',
        monthKey: '2025-11',
        dateKey: '2025-11-05',
        recordedAt: '2025-11-05T09:00:00.000Z',
        payload: {
          instanceId: 'inst-pending-nosnap',
          taskId: 'tc-1',
          taskTitle: 'Note',
          taskPath: 'TASKS/Note.md',
          startTime: '08:00:00',
          stopTime: '09:00:00',
          durationSec: 3600,
        },
      },
    ]);

    // Month 2 (2025-12): snapshot already exists with processedCursor = 1, plus 1 unprocessed delta at index 1
    seedSnapshot('2025-12', {
      taskExecutions: {
        '2025-12-01': [
          {
            instanceId: 'inst-already',
            taskId: 'tc-0',
            taskTitle: 'Other',
            taskPath: 'TASKS/Other.md',
            startTime: '07:00:00',
            stopTime: '08:00:00',
            durationSec: 3600,
            entryId: 'device-alpha:10',
            deviceId: 'device-alpha',
            recordedAt: '2025-12-01T08:00:00.000Z',
          },
        ],
      },
      dailySummary: {},
      meta: {
        revision: 1,
        processedCursor: { 'device-alpha': 1 },
        cursorSnapshotRevision: { 'device-alpha': 1 },
      },
    });
    seedDelta('device-alpha', '2025-12', [
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-alpha:10',
        deviceId: 'device-alpha',
        monthKey: '2025-12',
        dateKey: '2025-12-01',
        recordedAt: '2025-12-01T08:00:00.000Z',
        payload: {
          instanceId: 'inst-already',
          taskId: 'tc-0',
          taskTitle: 'Other',
          taskPath: 'TASKS/Other.md',
          startTime: '07:00:00',
          stopTime: '08:00:00',
          durationSec: 3600,
        },
      },
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-alpha:11',
        deviceId: 'device-alpha',
        monthKey: '2025-12',
        dateKey: '2025-12-02',
        recordedAt: '2025-12-02T09:00:00.000Z',
        payload: {
          instanceId: 'inst-pending-withsnap',
          taskId: 'tc-2',
          taskTitle: 'Note',
          taskPath: 'TASKS/Note.md',
          startTime: '08:00:00',
          stopTime: '09:00:00',
          durationSec: 3600,
        },
      },
    ]);

    jest.setSystemTime(new Date('2025-12-02T10:00:00.000Z'));
    await service.renameTaskPath('TASKS/Note.md', 'TASKS/NoteNew.md');

    jest.restoreAllMocks();
    await service.ensureReconciled();

    const snapNov = readSnapshot('2025-11')!;
    expect(snapNov.taskExecutions['2025-11-05']).toHaveLength(1);
    expect(snapNov.taskExecutions['2025-11-05'][0].taskPath).toBe('TASKS/NoteNew.md');

    const snapDec = readSnapshot('2025-12')!;
    expect(snapDec.taskExecutions['2025-12-01'][0].taskPath).toBe('TASKS/Other.md');
    expect(snapDec.taskExecutions['2025-12-02']).toHaveLength(1);
    expect(snapDec.taskExecutions['2025-12-02'][0].taskPath).toBe('TASKS/NoteNew.md');
  });

  test('handles synced deltas from another device (unprocessed exec, comment, delete, and older timestamp) without loss or duplication', async () => {
    const { plugin, readSnapshot, seedSnapshot, seedDelta } = createHarness();
    const service = new ExecutionLogService(plugin);
    await service.ensureReconciled();
    jest
      .spyOn(service as unknown as { enqueueReconcile(): void }, 'enqueueReconcile')
      .mockImplementation(() => {});

    // Snapshot reconciled for device-alpha up to cursor 4:
    // - inst-commented: currently TASKS/Report.md (will receive a newer comment from device-beta)
    // - inst-remote-deleted: currently TASKS/Report.md (will receive a newer delete from device-beta)
    // - inst-already-renamed: already TASKS/OldRenamed.md at T=10:00 (device-beta has older T=09:00 upsert with Report.md)
    // - inst-alpha-deleted: deleted by device-alpha at T=10:00 (device-beta has older T=09:00 upsert with Report.md)
    seedSnapshot('2025-10', {
      taskExecutions: {
        '2025-10-10': [
          {
            instanceId: 'inst-commented',
            taskId: 'tc-c',
            taskTitle: 'Report',
            taskPath: 'TASKS/Report.md',
            startTime: '08:00:00',
            stopTime: '09:00:00',
            durationSec: 3600,
            entryId: 'device-alpha:1',
            deviceId: 'device-alpha',
            recordedAt: '2025-10-10T09:00:00.000Z',
          },
          {
            instanceId: 'inst-remote-deleted',
            taskId: 'tc-d',
            taskTitle: 'Report',
            taskPath: 'TASKS/Report.md',
            startTime: '09:00:00',
            stopTime: '09:30:00',
            durationSec: 1800,
            entryId: 'device-alpha:2',
            deviceId: 'device-alpha',
            recordedAt: '2025-10-10T09:30:00.000Z',
          },
          {
            instanceId: 'inst-already-renamed',
            taskId: 'tc-r',
            taskTitle: 'Report',
            taskPath: 'TASKS/OldRenamed.md',
            startTime: '07:00:00',
            stopTime: '08:00:00',
            durationSec: 3600,
            entryId: 'device-alpha:3',
            deviceId: 'device-alpha',
            recordedAt: '2025-10-10T10:00:00.000Z',
          },
        ],
      },
      dailySummary: {},
      meta: {
        revision: 2,
        processedCursor: { 'device-alpha': 4 },
        cursorSnapshotRevision: { 'device-alpha': 2 },
      },
    });

    seedDelta('device-alpha', '2025-10', [
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-alpha:1',
        deviceId: 'device-alpha',
        monthKey: '2025-10',
        dateKey: '2025-10-10',
        recordedAt: '2025-10-10T09:00:00.000Z',
        payload: {
          instanceId: 'inst-commented',
          taskId: 'tc-c',
          taskTitle: 'Report',
          taskPath: 'TASKS/Report.md',
          startTime: '08:00:00',
          stopTime: '09:00:00',
          durationSec: 3600,
        },
      },
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-alpha:2',
        deviceId: 'device-alpha',
        monthKey: '2025-10',
        dateKey: '2025-10-10',
        recordedAt: '2025-10-10T09:30:00.000Z',
        payload: {
          instanceId: 'inst-remote-deleted',
          taskId: 'tc-d',
          taskTitle: 'Report',
          taskPath: 'TASKS/Report.md',
          startTime: '09:00:00',
          stopTime: '09:30:00',
          durationSec: 1800,
        },
      },
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-alpha:3',
        deviceId: 'device-alpha',
        monthKey: '2025-10',
        dateKey: '2025-10-10',
        recordedAt: '2025-10-10T10:00:00.000Z',
        payload: {
          instanceId: 'inst-already-renamed',
          taskId: 'tc-r',
          taskTitle: 'Report',
          taskPath: 'TASKS/OldRenamed.md',
          startTime: '07:00:00',
          stopTime: '08:00:00',
          durationSec: 3600,
        },
      },
      {
        schemaVersion: 1,
        op: 'delete',
        entryId: 'device-alpha:4',
        deviceId: 'device-alpha',
        monthKey: '2025-10',
        dateKey: '2025-10-10',
        recordedAt: '2025-10-10T10:00:00.000Z',
        payload: {
          instanceId: 'inst-alpha-deleted',
          taskId: 'tc-x',
          taskPath: 'TASKS/Report.md',
        },
      },
    ]);

    // Synced unprocessed delta file from device-beta
    seedDelta('device-beta', '2025-10', [
      // 1) Unprocessed new execution from device-beta
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-beta:1',
        deviceId: 'device-beta',
        monthKey: '2025-10',
        dateKey: '2025-10-10',
        recordedAt: '2025-10-10T10:15:00.000Z',
        payload: {
          instanceId: 'inst-remote-new',
          taskId: 'tc-rn',
          taskTitle: 'Report',
          taskPath: 'TASKS/Report.md',
          startTime: '10:00:00',
          stopTime: '10:15:00',
          durationSec: 900,
        },
      },
      // 2) Newer comment delta for inst-commented
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-beta:2',
        deviceId: 'device-beta',
        monthKey: '2025-10',
        dateKey: '2025-10-10',
        recordedAt: '2025-10-10T10:20:00.000Z',
        payload: {
          instanceId: 'inst-commented',
          executionComment: 'Synced mobile comment',
          focusLevel: 4,
        },
      },
      // 3) Newer delete delta for inst-remote-deleted
      {
        schemaVersion: 1,
        op: 'delete',
        entryId: 'device-beta:3',
        deviceId: 'device-beta',
        monthKey: '2025-10',
        dateKey: '2025-10-10',
        recordedAt: '2025-10-10T10:25:00.000Z',
        payload: {
          instanceId: 'inst-remote-deleted',
        },
      },
      // 4) Stale older upsert for inst-already-renamed (T=09:00 < T=10:00)
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-beta:4',
        deviceId: 'device-beta',
        monthKey: '2025-10',
        dateKey: '2025-10-10',
        recordedAt: '2025-10-10T09:00:00.000Z',
        payload: {
          instanceId: 'inst-already-renamed',
          taskId: 'tc-r',
          taskTitle: 'Report',
          taskPath: 'TASKS/Report.md',
        },
      },
      // 5) Stale older upsert for inst-alpha-deleted (T=09:00 < delete at T=10:00)
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-beta:5',
        deviceId: 'device-beta',
        monthKey: '2025-10',
        dateKey: '2025-10-10',
        recordedAt: '2025-10-10T09:00:00.000Z',
        payload: {
          instanceId: 'inst-alpha-deleted',
          taskId: 'tc-x',
          taskTitle: 'Report',
          taskPath: 'TASKS/Report.md',
          startTime: '08:30:00',
          stopTime: '09:00:00',
          durationSec: 1800,
        },
      },
    ]);

    jest.setSystemTime(new Date('2025-10-10T11:00:00.000Z'));
    await service.renameTaskPath('TASKS/Report.md', 'TASKS/Done.md');

    jest.restoreAllMocks();
    await service.ensureReconciled();

    const entries = readSnapshot('2025-10')!.taskExecutions['2025-10-10'] ?? [];
    expect(entries).toHaveLength(3);

    const byId = new Map(entries.map((e) => [e.instanceId, e]));
    expect(byId.get('inst-commented')).toMatchObject({
      taskPath: 'TASKS/Done.md',
      executionComment: 'Synced mobile comment',
      focusLevel: 4,
    });
    expect(byId.get('inst-remote-new')).toMatchObject({
      taskPath: 'TASKS/Done.md',
      durationSec: 900,
    });
    expect(byId.get('inst-already-renamed')).toMatchObject({
      taskPath: 'TASKS/OldRenamed.md',
    });
    expect(byId.has('inst-remote-deleted')).toBe(false);
    expect(byId.has('inst-alpha-deleted')).toBe(false);
  });

  test('rename delta uses fresh recordedAt so an older remote comment does not revert the rename', async () => {
    const { plugin, readSnapshot, seedDelta } = createHarness();
    const service = new ExecutionLogService(plugin);

    // Complete task at 09:00 on device-alpha and reconcile
    jest.setSystemTime(new Date('2025-10-15T09:00:00.000Z'));
    const inst = makeInstance({
      instanceId: 'inst-meta',
      taskId: 'tc-meta',
      name: 'Spec',
      path: 'TASKS/Spec.md',
      start: new Date(2025, 9, 15, 8, 0, 0),
      stop: new Date(2025, 9, 15, 9, 0, 0),
    });
    await service.saveTaskLog(inst, 3600);
    await service.ensureReconciled();

    // Rename at 10:00 on device-alpha and reconcile
    jest.setSystemTime(new Date('2025-10-15T10:00:00.000Z'));
    await service.renameTaskPath('TASKS/Spec.md', 'TASKS/SpecV2.md');
    await service.ensureReconciled();

    // Verify snapshot received fresh recordedAt (10:00), not stale 09:00
    const afterRename = readSnapshot('2025-10')!.taskExecutions['2025-10-15'][0];
    expect(afterRename.taskPath).toBe('TASKS/SpecV2.md');
    expect(afterRename.recordedAt).toBe('2025-10-15T10:00:00.000Z');

    // Now an older comment delta from device-beta at 09:30 arrives with old taskPath
    seedDelta('device-beta', '2025-10', [
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-beta:1',
        deviceId: 'device-beta',
        monthKey: '2025-10',
        dateKey: '2025-10-15',
        recordedAt: '2025-10-15T09:30:00.000Z',
        payload: {
          instanceId: 'inst-meta',
          taskId: 'tc-meta',
          taskTitle: 'Spec',
          taskPath: 'TASKS/Spec.md',
          executionComment: 'Stale comment before rename',
        },
      },
    ]);

    await service.ensureReconciled();

    const finalEntry = readSnapshot('2025-10')!.taskExecutions['2025-10-15'][0];
    expect(finalEntry.taskPath).toBe('TASKS/SpecV2.md');
  });

  test('a copy of the month file in a subfolder does not stand in for the real one', async () => {
    const { plugin, seedSnapshot, readDelta } = createHarness();
    seedSnapshot('2025-10', {
      taskExecutions: {
        '2025-10-20': [
          {
            instanceId: 'inst-sub',
            taskId: 'tc-sub',
            taskTitle: 'Memo',
            taskPath: 'TASKS/Memo.md',
            recordedAt: '2025-10-20T09:00:00.000Z',
          },
        ],
      },
      dailySummary: {},
    });
    // A stale manual copy, listed after the real file.
    await plugin.app.vault.create(
      'LOGS/old/2025-10-tasks.json',
      JSON.stringify({ taskExecutions: {}, dailySummary: {} }),
    );
    const service = new ExecutionLogService(plugin);
    jest
      .spyOn(service as unknown as { enqueueReconcile(): void }, 'enqueueReconcile')
      .mockImplementation(() => {});

    jest.setSystemTime(new Date('2025-10-21T09:00:00.000Z'));
    await service.renameTaskPath('TASKS/Memo.md', 'TASKS/MemoV2.md');

    const renames = readDelta('device-alpha', '2025-10').filter(
      (record) => (record.payload as { instanceId?: string }).instanceId === 'inst-sub',
    );
    expect(renames).toHaveLength(1);
    expect((renames[0].payload as { taskPath?: string }).taskPath).toBe('TASKS/MemoV2.md');
  });

  test('delete beats upsert on exact order tie, while newer upsert after delete is renamed', async () => {
    const { plugin, readSnapshot, seedDelta } = createHarness();
    const service = new ExecutionLogService(plugin);
    await service.ensureReconciled();
    jest
      .spyOn(service as unknown as { enqueueReconcile(): void }, 'enqueueReconcile')
      .mockImplementation(() => {});

    seedDelta('device-alpha', '2025-10', [
      // Exact tie: upsert and delete with identical (recordedAt, deviceId, entryId) -> delete wins
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'tie:1',
        deviceId: 'device-alpha',
        monthKey: '2025-10',
        dateKey: '2025-10-20',
        recordedAt: '2025-10-20T09:00:00.000Z',
        payload: {
          instanceId: 'inst-tie',
          taskId: 'tc-tie',
          taskTitle: 'Tie',
          taskPath: 'TASKS/Target.md',
          startTime: '08:00:00',
          stopTime: '09:00:00',
          durationSec: 3600,
        },
      },
      {
        schemaVersion: 1,
        op: 'delete',
        entryId: 'tie:1',
        deviceId: 'device-alpha',
        monthKey: '2025-10',
        dateKey: '2025-10-20',
        recordedAt: '2025-10-20T09:00:00.000Z',
        payload: {
          instanceId: 'inst-tie',
        },
      },
      // Re-executed after delete -> alive -> should be renamed
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'rerun:1',
        deviceId: 'device-alpha',
        monthKey: '2025-10',
        dateKey: '2025-10-20',
        recordedAt: '2025-10-20T08:00:00.000Z',
        payload: {
          instanceId: 'inst-rerun',
          taskId: 'tc-rerun',
          taskTitle: 'Rerun',
          taskPath: 'TASKS/Target.md',
          startTime: '07:00:00',
          stopTime: '08:00:00',
          durationSec: 3600,
        },
      },
      {
        schemaVersion: 1,
        op: 'delete',
        entryId: 'rerun:2',
        deviceId: 'device-alpha',
        monthKey: '2025-10',
        dateKey: '2025-10-20',
        recordedAt: '2025-10-20T08:30:00.000Z',
        payload: {
          instanceId: 'inst-rerun',
        },
      },
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'rerun:3',
        deviceId: 'device-alpha',
        monthKey: '2025-10',
        dateKey: '2025-10-20',
        recordedAt: '2025-10-20T09:30:00.000Z',
        payload: {
          instanceId: 'inst-rerun',
          taskId: 'tc-rerun',
          taskTitle: 'Rerun',
          taskPath: 'TASKS/Target.md',
          startTime: '08:45:00',
          stopTime: '09:30:00',
          durationSec: 2700,
        },
      },
    ]);

    jest.setSystemTime(new Date('2025-10-20T10:00:00.000Z'));
    await service.renameTaskPath('TASKS/Target.md', 'TASKS/TargetRenamed.md');

    jest.restoreAllMocks();
    await service.ensureReconciled();

    const entries = readSnapshot('2025-10')!.taskExecutions['2025-10-20'] ?? [];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      instanceId: 'inst-rerun',
      taskPath: 'TASKS/TargetRenamed.md',
      durationSec: 2700,
    });
  });

  test('ignores superseded .archived.jsonl when snapshot and normal delta exist, and handles archived-only devices', async () => {
    const { plugin, readSnapshot, seedSnapshot, seedDelta } = createHarness();
    const service = new ExecutionLogService(plugin);
    await service.ensureReconciled();
    jest
      .spyOn(service as unknown as { enqueueReconcile(): void }, 'enqueueReconcile')
      .mockImplementation(() => {});

    seedSnapshot('2025-10', {
      taskExecutions: {
        '2025-10-22': [
          {
            instanceId: 'inst-archived-superseded',
            taskId: 'tc-1',
            taskTitle: 'Old',
            taskPath: 'TASKS/AlreadyRenamed.md',
            startTime: '08:00:00',
            stopTime: '09:00:00',
            durationSec: 3600,
            entryId: 'device-alpha:2',
            deviceId: 'device-alpha',
            recordedAt: '2025-10-22T09:30:00.000Z',
          },
        ],
      },
      dailySummary: {},
      meta: {
        revision: 1,
        processedCursor: { 'device-alpha': 1 },
        cursorSnapshotRevision: { 'device-alpha': 1 },
      },
    });

    // Superseded archive on device-alpha (has normal delta too) containing old path
    seedDelta(
      'device-alpha',
      '2025-10',
      [
        {
          schemaVersion: 1,
          op: 'upsert',
          entryId: 'device-alpha:1',
          deviceId: 'device-alpha',
          monthKey: '2025-10',
          dateKey: '2025-10-22',
          recordedAt: '2025-10-22T09:00:00.000Z',
          payload: {
            instanceId: 'inst-archived-superseded',
            taskId: 'tc-1',
            taskTitle: 'Old',
            taskPath: 'TASKS/Old.md',
            startTime: '08:00:00',
            stopTime: '09:00:00',
            durationSec: 3600,
          },
        },
      ],
      { archived: true },
    );
    seedDelta('device-alpha', '2025-10', [
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-alpha:2',
        deviceId: 'device-alpha',
        monthKey: '2025-10',
        dateKey: '2025-10-22',
        recordedAt: '2025-10-22T09:30:00.000Z',
        payload: {
          instanceId: 'inst-archived-superseded',
          taskId: 'tc-1',
          taskTitle: 'Old',
          taskPath: 'TASKS/AlreadyRenamed.md',
          startTime: '08:00:00',
          stopTime: '09:00:00',
          durationSec: 3600,
        },
      },
    ]);

    // Archived-only device (no normal delta) with an unreconciled entry at TASKS/Old.md
    seedDelta(
      'device-archived-only',
      '2025-10',
      [
        {
          schemaVersion: 1,
          op: 'upsert',
          entryId: 'device-archived-only:1',
          deviceId: 'device-archived-only',
          monthKey: '2025-10',
          dateKey: '2025-10-22',
          recordedAt: '2025-10-22T09:15:00.000Z',
          payload: {
            instanceId: 'inst-archived-only',
            taskId: 'tc-2',
            taskTitle: 'Old',
            taskPath: 'TASKS/Old.md',
            startTime: '08:15:00',
            stopTime: '09:15:00',
            durationSec: 3600,
          },
        },
      ],
      { archived: true },
    );

    jest.setSystemTime(new Date('2025-10-22T10:00:00.000Z'));
    await service.renameTaskPath('TASKS/Old.md', 'TASKS/New.md');

    jest.restoreAllMocks();
    await service.ensureReconciled();

    const entries = readSnapshot('2025-10')!.taskExecutions['2025-10-22'] ?? [];
    const byId = new Map(entries.map((e) => [e.instanceId, e]));
    expect(byId.get('inst-archived-superseded')?.taskPath).toBe('TASKS/AlreadyRenamed.md');
    expect(byId.get('inst-archived-only')?.taskPath).toBe('TASKS/New.md');
  });

  test('handles cursor reset and legacy snapshot without meta safely', async () => {
    const { plugin, readSnapshot, seedSnapshot, seedDelta } = createHarness();
    const service = new ExecutionLogService(plugin);
    await service.ensureReconciled();
    jest
      .spyOn(service as unknown as { enqueueReconcile(): void }, 'enqueueReconcile')
      .mockImplementation(() => {});

    // Legacy snapshot (no meta) with an already-renamed entry at T=10:00 and a deleted entry absent
    seedSnapshot('2025-10', {
      taskExecutions: {
        '2025-10-25': [
          {
            instanceId: 'inst-renamed',
            taskId: 'tc-r',
            taskTitle: 'Report',
            taskPath: 'TASKS/Renamed.md',
            startTime: '08:00:00',
            stopTime: '09:00:00',
            durationSec: 3600,
            entryId: 'device-alpha:2',
            deviceId: 'device-alpha',
            recordedAt: '2025-10-25T10:00:00.000Z',
          },
        ],
      },
      dailySummary: {},
    });
    seedDelta('device-alpha', '2025-10', [
      // Older record for inst-renamed (T=09:00 < T=10:00)
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-alpha:1',
        deviceId: 'device-alpha',
        monthKey: '2025-10',
        dateKey: '2025-10-25',
        recordedAt: '2025-10-25T09:00:00.000Z',
        payload: {
          instanceId: 'inst-renamed',
          taskId: 'tc-r',
          taskTitle: 'Report',
          taskPath: 'TASKS/Report.md',
          startTime: '08:00:00',
          stopTime: '09:00:00',
          durationSec: 3600,
        },
      },
      // Active record for inst-new
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-alpha:3',
        deviceId: 'device-alpha',
        monthKey: '2025-10',
        dateKey: '2025-10-25',
        recordedAt: '2025-10-25T10:30:00.000Z',
        payload: {
          instanceId: 'inst-new',
          taskId: 'tc-n',
          taskTitle: 'Report',
          taskPath: 'TASKS/Report.md',
          startTime: '10:00:00',
          stopTime: '10:30:00',
          durationSec: 1800,
        },
      },
    ]);

    // Month with cursor reset (processedCursor > records.length)
    seedSnapshot('2025-11', {
      taskExecutions: {},
      dailySummary: {},
      meta: {
        revision: 3,
        processedCursor: { 'device-alpha': 10 },
        cursorSnapshotRevision: { 'device-alpha': 3 },
      },
    });
    seedDelta('device-alpha', '2025-11', [
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-alpha:1',
        deviceId: 'device-alpha',
        monthKey: '2025-11',
        dateKey: '2025-11-01',
        recordedAt: '2025-11-01T09:00:00.000Z',
        payload: {
          instanceId: 'inst-reset',
          taskId: 'tc-reset',
          taskTitle: 'Report',
          taskPath: 'TASKS/Report.md',
          startTime: '08:00:00',
          stopTime: '09:00:00',
          durationSec: 3600,
        },
      },
    ]);

    jest.setSystemTime(new Date('2025-11-01T11:00:00.000Z'));
    await service.renameTaskPath('TASKS/Report.md', 'TASKS/Done.md');

    jest.restoreAllMocks();
    await service.ensureReconciled();

    const octEntries = readSnapshot('2025-10')!.taskExecutions['2025-10-25'] ?? [];
    const octById = new Map(octEntries.map((e) => [e.instanceId, e]));
    expect(octById.get('inst-renamed')?.taskPath).toBe('TASKS/Renamed.md');
    expect(octById.get('inst-new')?.taskPath).toBe('TASKS/Done.md');

    const novEntries = readSnapshot('2025-11')!.taskExecutions['2025-11-01'] ?? [];
    expect(novEntries).toHaveLength(1);
    expect(novEntries[0].taskPath).toBe('TASKS/Done.md');
  });

  test('protects a pre-fix snapshot entry whose payload retained stale recordedAt against older synced delta', async () => {
    const { plugin, readSnapshot, seedSnapshot, seedDelta } = createHarness();
    const service = new ExecutionLogService(plugin);
    await service.ensureReconciled();
    jest
      .spyOn(service as unknown as { enqueueReconcile(): void }, 'enqueueReconcile')
      .mockImplementation(() => {});

    // Snapshot entry written by v3.1.8: taskPath is already Renamed.md,
    // but recordedAt stayed at T=08:00 because v3.1.8 copied recordedAt into payload.
    seedSnapshot('2025-10', {
      taskExecutions: {
        '2025-10-28': [
          {
            instanceId: 'inst-legacy-rename',
            taskId: 'tc-lr',
            taskTitle: 'Report',
            taskPath: 'TASKS/Renamed.md',
            startTime: '07:00:00',
            stopTime: '08:00:00',
            durationSec: 3600,
            entryId: 'device-alpha:1',
            deviceId: 'device-alpha',
            recordedAt: '2025-10-28T08:00:00.000Z',
          },
        ],
      },
      dailySummary: {},
      meta: {
        revision: 2,
        processedCursor: { 'device-alpha': 2 },
        cursorSnapshotRevision: { 'device-alpha': 2 },
      },
    });
    seedDelta('device-alpha', '2025-10', [
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-alpha:1',
        deviceId: 'device-alpha',
        monthKey: '2025-10',
        dateKey: '2025-10-28',
        recordedAt: '2025-10-28T08:00:00.000Z',
        payload: {
          instanceId: 'inst-legacy-rename',
          taskId: 'tc-lr',
          taskTitle: 'Report',
          taskPath: 'TASKS/Report.md',
        },
      },
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-alpha:2',
        deviceId: 'device-alpha',
        monthKey: '2025-10',
        dateKey: '2025-10-28',
        recordedAt: '2025-10-28T10:00:00.000Z',
        payload: {
          instanceId: 'inst-legacy-rename',
          taskId: 'tc-lr',
          taskTitle: 'Report',
          taskPath: 'TASKS/Renamed.md',
          entryId: 'device-alpha:1',
          deviceId: 'device-alpha',
          recordedAt: '2025-10-28T08:00:00.000Z',
        },
      },
    ]);

    // Synced older delta from device-beta at T=09:00 (< T=10:00) with old Report.md
    seedDelta('device-beta', '2025-10', [
      {
        schemaVersion: 1,
        op: 'upsert',
        entryId: 'device-beta:1',
        deviceId: 'device-beta',
        monthKey: '2025-10',
        dateKey: '2025-10-28',
        recordedAt: '2025-10-28T09:00:00.000Z',
        payload: {
          instanceId: 'inst-legacy-rename',
          taskId: 'tc-lr',
          taskTitle: 'Report',
          taskPath: 'TASKS/Report.md',
        },
      },
    ]);

    jest.setSystemTime(new Date('2025-10-28T11:00:00.000Z'));
    await service.renameTaskPath('TASKS/Report.md', 'TASKS/Done.md');

    // renameTaskPath must NOT have emitted a rename to Done.md for inst-legacy-rename
    const alphaDeltaRaw = plugin.app.vault.adapter.read
      ? await plugin.app.vault.adapter.read('LOGS/inbox/device-alpha/2025-10.jsonl')
      : '';
    const alphaRecords = alphaDeltaRaw
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as ExecutionLogDeltaRecord);
    expect(alphaRecords).toHaveLength(2);
    expect(readSnapshot('2025-10')!.taskExecutions['2025-10-28'][0].taskPath).toBe('TASKS/Renamed.md');
  });

  test('reusing same-day deterministic base and giveFreeIds base2 ids keeps both renamed paths distinct', async () => {
    const { plugin, readSnapshot } = createHarness();
    const service = new ExecutionLogService(plugin);
    await service.ensureReconciled();

    jest.setSystemTime(new Date(2025, 9, 1, 9, 0, 0));
    const inst1 = makeInstance({
      instanceId: 'TASKS/Report.md_2025-10-01_base',
      taskId: 'tc-report-1',
      name: 'Report',
      path: 'TASKS/Report.md',
      start: new Date(2025, 9, 1, 8, 0, 0),
      stop: new Date(2025, 9, 1, 9, 0, 0),
    });
    await service.saveTaskLog(inst1, 3600);
    await service.ensureReconciled();

    jest.setSystemTime(new Date(2025, 9, 1, 9, 5, 0));
    await service.renameTaskPath('TASKS/Report.md', 'TASKS/Renamed.md');
    await service.ensureReconciled();

    jest.setSystemTime(new Date(2025, 9, 1, 11, 0, 0));
    const inst2 = makeInstance({
      instanceId: 'TASKS/Report.md_2025-10-01_base2',
      taskId: 'tc-report-2',
      name: 'Report',
      path: 'TASKS/Report.md',
      start: new Date(2025, 9, 1, 10, 0, 0),
      stop: new Date(2025, 9, 1, 11, 0, 0),
    });
    await service.saveTaskLog(inst2, 3600);
    await service.ensureReconciled();

    jest.setSystemTime(new Date(2025, 9, 1, 11, 5, 0));
    await service.renameTaskPath('TASKS/Report.md', 'TASKS/Done.md');
    await service.ensureReconciled();

    const dayEntries = readSnapshot('2025-10')!.taskExecutions['2025-10-01'] ?? [];
    expect(dayEntries).toHaveLength(2);
    expect(dayEntries.find((e) => e.instanceId === 'TASKS/Report.md_2025-10-01_base')?.taskPath).toBe(
      'TASKS/Renamed.md',
    );
    expect(dayEntries.find((e) => e.instanceId === 'TASKS/Report.md_2025-10-01_base2')?.taskPath).toBe(
      'TASKS/Done.md',
    );
  });

  test('renaming a routine task across multiple months updates surviving records and does not resurrect deleted days', async () => {
    const { plugin, readSnapshot } = createHarness();
    const service = new ExecutionLogService(plugin);
    await service.ensureReconciled();

    const routineTaskId = 'tc-routine-daily';

    // 2025-10: two days executed and reconciled into snapshot, then one day deleted
    jest.setSystemTime(new Date(2025, 9, 29, 9, 0, 0));
    await service.saveTaskLog(
      makeInstance({
        instanceId: 'inst-routine-1029',
        taskId: routineTaskId,
        name: 'DailyReview',
        path: 'TASKS/DailyReview.md',
        start: new Date(2025, 9, 29, 8, 0, 0),
        stop: new Date(2025, 9, 29, 9, 0, 0),
      }),
      3600,
    );
    await service.ensureReconciled();

    jest.setSystemTime(new Date(2025, 9, 31, 9, 0, 0));
    await service.saveTaskLog(
      makeInstance({
        instanceId: 'inst-routine-1031',
        taskId: routineTaskId,
        name: 'DailyReview',
        path: 'TASKS/DailyReview.md',
        start: new Date(2025, 9, 31, 8, 0, 0),
        stop: new Date(2025, 9, 31, 9, 0, 0),
      }),
      3600,
    );
    await service.ensureReconciled();

    jest.setSystemTime(new Date(2025, 9, 31, 9, 5, 0));
    await service.removeTaskLogForInstanceOnDate(
      'inst-routine-1031',
      '2025-10-31',
      routineTaskId,
      'TASKS/DailyReview.md',
    );
    await service.ensureReconciled();

    // Pause reconcile so 2025-11 records stay as unprocessed deltas during rename
    jest
      .spyOn(service as unknown as { enqueueReconcile(): void }, 'enqueueReconcile')
      .mockImplementation(() => {});

    jest.setSystemTime(new Date(2025, 10, 1, 9, 0, 0));
    await service.saveTaskLog(
      makeInstance({
        instanceId: 'inst-routine-1101',
        taskId: routineTaskId,
        name: 'DailyReview',
        path: 'TASKS/DailyReview.md',
        start: new Date(2025, 10, 1, 8, 0, 0),
        stop: new Date(2025, 10, 1, 9, 0, 0),
      }),
      3600,
    );

    jest.setSystemTime(new Date(2025, 10, 2, 9, 0, 0));
    await service.saveTaskLog(
      makeInstance({
        instanceId: 'inst-routine-1102',
        taskId: routineTaskId,
        name: 'DailyReview',
        path: 'TASKS/DailyReview.md',
        start: new Date(2025, 10, 2, 8, 0, 0),
        stop: new Date(2025, 10, 2, 9, 0, 0),
      }),
      3600,
    );
    jest.setSystemTime(new Date(2025, 10, 2, 9, 5, 0));
    await service.removeTaskLogForInstanceOnDate(
      'inst-routine-1102',
      '2025-11-02',
      routineTaskId,
      'TASKS/DailyReview.md',
    );

    jest.setSystemTime(new Date(2025, 10, 2, 10, 0, 0));
    await service.renameTaskPath('TASKS/DailyReview.md', 'TASKS/DailyRetro.md');

    jest.restoreAllMocks();
    await service.ensureReconciled();

    const octSnap = readSnapshot('2025-10')!;
    expect(octSnap.taskExecutions['2025-10-29']).toHaveLength(1);
    expect(octSnap.taskExecutions['2025-10-29'][0].taskPath).toBe('TASKS/DailyRetro.md');
    expect(octSnap.taskExecutions['2025-10-31'] ?? []).toHaveLength(0);

    const novSnap = readSnapshot('2025-11')!;
    expect(novSnap.taskExecutions['2025-11-01']).toHaveLength(1);
    expect(novSnap.taskExecutions['2025-11-01'][0].taskPath).toBe('TASKS/DailyRetro.md');
    expect(novSnap.taskExecutions['2025-11-02'] ?? []).toHaveLength(0);
  });
});
