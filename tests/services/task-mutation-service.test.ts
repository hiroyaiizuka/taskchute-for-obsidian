import { Notice, TFile } from 'obsidian'
import TaskMutationService, { TaskMutationHost } from '@/features/core/services/TaskMutationService'
import { TaskInstance, TaskData, HiddenRoutine, DeletedInstance } from '@/types'
import type DayStateStoreService from '@/services/DayStateStoreService'
import { SectionConfigService } from '@/services/SectionConfigService'

jest.mock('obsidian', () => {
  const actual = jest.requireActual('obsidian')
  return {
    ...actual,
    Notice: jest.fn(),
  }
})

const NoticeMock = Notice as unknown as jest.Mock

function createTask(path: string, overrides: Partial<TaskData> = {}): TaskData {
  return {
    path,
    name: path.split('/').pop() ?? 'Task',
    isRoutine: false,
    taskId: overrides.taskId ?? `tc-task-${path.replace(/[^a-z0-9]/gi, '-')}`,
    ...overrides,
  } as TaskData
}

function createMockTFile(path: string): TFile {
  const file = new TFile()
  const proto = (TFile as unknown as { prototype?: unknown }).prototype ?? {}
  if (Object.getPrototypeOf(file) !== proto) {
    Object.setPrototypeOf(file, proto)
  }
  if (typeof (file as { constructor?: unknown }).constructor !== 'function') {
    (file as { constructor?: unknown }).constructor = TFile
  }
  file.path = path
  file.basename = path.split('/').pop() ?? 'task'
  file.extension = 'md'
  return file
}

type HostStub = TaskMutationHost & {
  taskInstances: TaskInstance[]
  tasks: TaskData[]
  dayState: {
    hiddenRoutines: HiddenRoutine[]
    deletedInstances: DeletedInstance[]
    duplicatedInstances: Array<{
      instanceId?: string
      path?: string
      originalPath?: string
      slotKey?: string
      originalSlotKey?: string
      createdMillis?: number
      scheduledTime?: string | null
      reminderTime?: string | null
      timestamp?: number
      originalTaskId?: string
    }>
    slotOverrides: Record<string, string>
    slotOverridesMeta?: Record<string, { slotKey: string; updatedAt: number }>
    orders: Record<string, number>
  }
  logSnapshot: { taskExecutions: Record<string, unknown[]>; dailySummary: Record<string, Record<string, unknown>> }
  removeRunningTaskRecord?: jest.Mock
  removeTaskLogForInstanceOnDate?: jest.Mock
}

function createHost(overrides: Partial<HostStub> = {}): HostStub {
  const taskInstances: TaskInstance[] = overrides.taskInstances ?? []
  const tasks: TaskData[] = overrides.tasks ?? []
  const dayState = overrides.dayState ?? {
    hiddenRoutines: [],
    deletedInstances: [],
    duplicatedInstances: [],
    slotOverrides: {},
    orders: {},
  }
  const logSnapshot = overrides.logSnapshot ?? {
    taskExecutions: {},
    dailySummary: {},
  }
  const sectionConfig = new SectionConfigService()
  const host: HostStub = {
    tv: (_key: string, fallback: string) => fallback,
    app: {
      vault: {
        getAbstractFileByPath: jest.fn((path: string) => tasks.find(task => task.path === path)?.file),
        read: jest.fn(async (file: TFile) => {
          const task = tasks.find(candidate => candidate.file === file)
          return task ? `---\ntaskId: ${task.taskId}\n---\n` : JSON.stringify(logSnapshot)
        }),
        modify: jest.fn(async (_file, data: string) => {
          Object.assign(logSnapshot, JSON.parse(data))
        }),
        create: jest.fn(),
      },
      fileManager: {
        trashFile: jest.fn(async () => {}),
      },
    } as unknown as TaskMutationHost['app'],
    plugin: {
      settings: { slotKeys: {} },
      saveSettings: jest.fn(async () => {}),
      pathManager: {
        getLogDataPath: () => 'LOGS',
        ensureFolderExists: jest.fn(async () => {}),
      },
    },
    taskInstances,
    tasks,
    renderTaskList: jest.fn(),
    generateInstanceId: (_task: TaskData, date: string) => `${date}-${Math.random().toString(36).slice(2, 9)}`,
    getInstanceDisplayTitle: (inst: TaskInstance) => inst.task.name ?? 'Task',
    ensureDayStateForCurrentDate: jest.fn(async () => {}),
    getCurrentDayState: () => dayState,
    persistDayState: jest.fn(async () => {}),
    getCurrentDateString: () => '2025-10-09',
    calculateSimpleOrder: (index: number) => index * 100,
    normalizeState: (state) => {
      if (state === 'done') return 'done'
      if (state === 'running' || state === 'paused') return 'running'
      return 'idle'
    },
    saveTaskOrders: jest.fn(async () => {}),
    sortTaskInstancesByTimeOrder: jest.fn(() => {}),
    getOrderKey: (inst: TaskInstance) => `${inst.task.path}::${inst.slotKey ?? 'none'}`,
    dayStateManager: {
      getDeleted: jest.fn(() => dayState.deletedInstances),
      setDeleted: jest.fn((entries: DeletedInstance[]) => {
        dayState.deletedInstances = entries
      }),
    } as unknown as DayStateStoreService,
    removeRunningTaskRecord: overrides.removeRunningTaskRecord ?? jest.fn(async () => {}),
    removeTaskLogForInstanceOnDate: overrides.removeTaskLogForInstanceOnDate ?? jest.fn(async () => {}),
    getSectionConfig: () => sectionConfig,
    dayState,
    logSnapshot,
    ...overrides,
  }
  return host
}

describe('TaskMutationService', () => {
  beforeEach(() => {
    NoticeMock.mockClear()
  })

  test('duplicateInstance adds duplicated metadata and renders', async () => {
    const task = createTask('TASKS/base.md')
    const instance: TaskInstance = {
      task,
      instanceId: 'instance-1',
      state: 'idle',
      slotKey: '8:00-12:00',
    }
    const host = createHost({ taskInstances: [instance], tasks: [task] })
    const service = new TaskMutationService(host)

    const result = (await service.duplicateInstance(instance, { returnInstance: true })) as TaskInstance

    expect(result).toBeDefined()
    expect(result.createdMillis).toEqual(expect.any(Number))
    expect(result.isDuplicate).toBe(true)
    expect(host.taskInstances).toHaveLength(2)
    expect(host.renderTaskList).toHaveBeenCalled()
    const record = host.dayState.duplicatedInstances.find((dup) => dup.instanceId === result.instanceId)
    expect(record).toBeDefined()
    expect(record?.createdMillis).toBe(result.createdMillis)
  })

  test('duplicateInstance can silently materialize an event-triggered instance', async () => {
    const task = createTask('TASKS/linked-ai.md', { isRoutine: true })
    const candidate: TaskInstance = {
      task,
      instanceId: 'candidate-only',
      state: 'idle',
      slotKey: 'none',
    }
    const host = createHost()
    const service = new TaskMutationService(host)

    const result = await service.duplicateInstance(candidate, {
      returnInstance: true,
      suppressNotice: true,
    })

    expect(result).toBeDefined()
    expect(host.taskInstances).toHaveLength(1)
    expect(NoticeMock).not.toHaveBeenCalled()
  })

  test('duplicateInstance rolls back a silent materialization when day-state persistence fails', async () => {
    const task = createTask('TASKS/linked-ai.md', { isRoutine: true })
    const candidate: TaskInstance = {
      task,
      instanceId: 'candidate-only',
      state: 'idle',
      slotKey: 'none',
    }
    const host = createHost()
    const persistError = new Error('persist failed')
    host.persistDayState = jest.fn(async () => Promise.reject(persistError))
    const service = new TaskMutationService(host)

    const result = await service.duplicateInstance(candidate, {
      returnInstance: true,
      suppressNotice: true,
    })

    expect(result).toBeUndefined()
    expect(host.taskInstances).toEqual([])
    expect(host.tasks).toEqual([])
    expect(host.dayState.duplicatedInstances).toEqual([])
    expect(host.removeRunningTaskRecord).toHaveBeenCalledWith(
      expect.objectContaining({ taskPath: task.path }),
    )
    expect(host.renderTaskList).toHaveBeenCalled()
  })

  test('rollbackDuplicateInstance removes a ghost from instances, tasks, orders, and persisted metadata', async () => {
    const task = createTask('TASKS/linked-ai.md', { isRoutine: true })
    const duplicate: TaskInstance = {
      task,
      instanceId: 'linked-ai-duplicate',
      state: 'idle',
      slotKey: 'none',
      isDuplicate: true,
    }
    const host = createHost({ taskInstances: [duplicate], tasks: [task] })
    host.dayState.duplicatedInstances.push({
      instanceId: duplicate.instanceId,
      originalPath: task.path,
      slotKey: duplicate.slotKey,
    })
    host.dayState.orders[`${duplicate.instanceId}::none`] = 100
    const service = new TaskMutationService(host)

    await service.rollbackDuplicateInstance(duplicate)

    expect(host.taskInstances).toEqual([])
    expect(host.tasks).toEqual([])
    expect(host.dayState.duplicatedInstances).toEqual([])
    expect(host.dayState.orders).toEqual({})
    expect(host.persistDayState).toHaveBeenCalledWith('2025-10-09')
    expect(host.renderTaskList).toHaveBeenCalled()
  })

  test('duplicateInstance allows overriding slot key', async () => {
    const task = createTask('TASKS/base.md')
    const instance: TaskInstance = {
      task,
      instanceId: 'instance-1',
      state: 'idle',
      slotKey: '8:00-12:00',
    }
    const host = createHost({ taskInstances: [instance], tasks: [task] })
    const service = new TaskMutationService(host)

    const result = (await service.duplicateInstance(instance, {
      returnInstance: true,
      slotKey: 'none',
    })) as TaskInstance

    expect(result.slotKey).toBe('none')
    expect(result.originalSlotKey).toBe('8:00-12:00')
    const record = host.dayState.duplicatedInstances.find((dup) => dup.instanceId === result.instanceId)
    expect(record?.slotKey).toBe('none')
    expect(record?.originalSlotKey).toBe('8:00-12:00')
  })

  test('duplicateInstance applies schedule overrides to cloned instance metadata', async () => {
    const task = createTask('TASKS/base.md', {
      scheduledTime: '17:30',
      reminder_time: '17:25',
      frontmatter: {
        scheduled_time: '17:30',
        reminder_time: '17:25',
      },
    })
    const instance: TaskInstance = {
      task,
      instanceId: 'instance-1',
      state: 'idle',
      slotKey: '16:00-0:00',
    }
    const host = createHost({ taskInstances: [instance], tasks: [task] })
    const service = new TaskMutationService(host)

    const result = (await service.duplicateInstance(instance, {
      returnInstance: true,
      scheduledTime: '09:00',
      reminderTime: '08:55',
    })) as TaskInstance

    expect(result.task).not.toBe(task)
    expect(result.task.scheduledTime).toBe('09:00')
    expect(result.task.reminder_time).toBe('08:55')
    expect(result.task.frontmatter).toMatchObject({
      scheduled_time: '09:00',
      reminder_time: '08:55',
    })
    expect(result.slotKey).toBe('8:00-12:00')
    expect(task.scheduledTime).toBe('17:30')
    const record = host.dayState.duplicatedInstances.find((dup) => dup.instanceId === result.instanceId)
    expect(record).toMatchObject({
      originalPath: 'TASKS/base.md',
      slotKey: '8:00-12:00',
      scheduledTime: '09:00',
      reminderTime: '08:55',
    })
  })

  test('duplicateInstance persists source duplicate schedule overrides when duplicated again', async () => {
    const baseTask = createTask('TASKS/base.md', {
      scheduledTime: '17:30',
      reminder_time: '17:25',
      frontmatter: {
        scheduled_time: '17:30',
        reminder_time: '17:25',
      },
    })
    const duplicateTask: TaskData = {
      ...baseTask,
      scheduledTime: '09:00',
      frontmatter: {
        ...baseTask.frontmatter,
        scheduled_time: '09:00',
      },
    }
    delete duplicateTask.reminder_time
    delete duplicateTask.frontmatter.reminder_time
    const sourceDuplicate: TaskInstance = {
      task: duplicateTask,
      instanceId: 'dup-source',
      state: 'idle',
      slotKey: '8:00-12:00',
      originalSlotKey: '16:00-0:00',
      isDuplicate: true,
      createdMillis: 1000,
    }
    const host = createHost({ taskInstances: [sourceDuplicate], tasks: [baseTask] })
    host.dayState.duplicatedInstances.push({
      instanceId: 'dup-source',
      originalPath: baseTask.path,
      slotKey: '8:00-12:00',
      originalSlotKey: '16:00-0:00',
      createdMillis: 1000,
      scheduledTime: '09:00',
      reminderTime: null,
    })
    const service = new TaskMutationService(host)

    const result = (await service.duplicateInstance(sourceDuplicate, {
      returnInstance: true,
    })) as TaskInstance

    const newRecord = host.dayState.duplicatedInstances.find(
      (dup) => dup.instanceId === result.instanceId,
    )
    expect(newRecord).toMatchObject({
      originalPath: 'TASKS/base.md',
      slotKey: '8:00-12:00',
      originalSlotKey: '8:00-12:00',
      scheduledTime: '09:00',
      reminderTime: null,
    })
  })

  test('duplicateInstance preserves manually moved duplicate slot when inheriting schedule override', async () => {
    const baseTask = createTask('TASKS/base.md', {
      scheduledTime: '17:30',
      reminder_time: '17:25',
      frontmatter: {
        scheduled_time: '17:30',
        reminder_time: '17:25',
      },
    })
    const duplicateTask = {
      ...baseTask,
      scheduledTime: '09:00',
      reminder_time: '08:55',
      frontmatter: {
        ...baseTask.frontmatter,
        scheduled_time: '09:00',
        reminder_time: '08:55',
      },
    }
    const sourceDuplicate: TaskInstance = {
      task: duplicateTask,
      instanceId: 'dup-source-manual-slot',
      state: 'idle',
      slotKey: '12:00-16:00',
      originalSlotKey: '8:00-12:00',
      isDuplicate: true,
      createdMillis: 1000,
    }
    const host = createHost({ taskInstances: [sourceDuplicate], tasks: [baseTask] })
    host.dayState.duplicatedInstances.push({
      instanceId: 'dup-source-manual-slot',
      originalPath: baseTask.path,
      slotKey: '12:00-16:00',
      originalSlotKey: '8:00-12:00',
      createdMillis: 1000,
      scheduledTime: '09:00',
      reminderTime: '08:55',
    })
    const service = new TaskMutationService(host)

    const result = (await service.duplicateInstance(sourceDuplicate, {
      returnInstance: true,
    })) as TaskInstance

    const newRecord = host.dayState.duplicatedInstances.find(
      (dup) => dup.instanceId === result.instanceId,
    )
    expect(result.slotKey).toBe('12:00-16:00')
    expect(newRecord).toMatchObject({
      originalPath: 'TASKS/base.md',
      slotKey: '12:00-16:00',
      originalSlotKey: '12:00-16:00',
      scheduledTime: '09:00',
      reminderTime: '08:55',
    })
  })

  test('duplicateInstance falls back to saved duplicate slot when current instance slot is missing', async () => {
    const baseTask = createTask('TASKS/base.md', {
      scheduledTime: '17:30',
      frontmatter: {
        scheduled_time: '17:30',
      },
    })
    const duplicateTask: TaskData = {
      ...baseTask,
      scheduledTime: '09:00',
      frontmatter: {
        ...baseTask.frontmatter,
        scheduled_time: '09:00',
      },
    }
    const sourceDuplicate: TaskInstance = {
      task: duplicateTask,
      instanceId: 'dup-source-saved-slot',
      state: 'idle',
      isDuplicate: true,
      createdMillis: 1000,
    } as TaskInstance
    const host = createHost({ taskInstances: [sourceDuplicate], tasks: [baseTask] })
    host.dayState.duplicatedInstances.push({
      instanceId: 'dup-source-saved-slot',
      originalPath: baseTask.path,
      slotKey: '12:00-16:00',
      originalSlotKey: '8:00-12:00',
      createdMillis: 1000,
      scheduledTime: '09:00',
    })
    const service = new TaskMutationService(host)

    const result = (await service.duplicateInstance(sourceDuplicate, {
      returnInstance: true,
    })) as TaskInstance

    const newRecord = host.dayState.duplicatedInstances.find(
      (dup) => dup.instanceId === result.instanceId,
    )
    expect(result.slotKey).toBe('12:00-16:00')
    expect(newRecord).toMatchObject({
      slotKey: '12:00-16:00',
      originalSlotKey: '12:00-16:00',
      scheduledTime: '09:00',
    })
  })

  test('deleteInstance on duplicate does not mark base task permanent', async () => {
    const task = createTask('TASKS/base.md')
    const base: TaskInstance = {
      task,
      instanceId: 'base-1',
      state: 'idle',
      slotKey: 'none',
    }
    const duplicate: TaskInstance = {
      task,
      instanceId: 'dup-1',
      state: 'idle',
      slotKey: 'none',
    }

    const host = createHost({ taskInstances: [base, duplicate], tasks: [task] })
    host.dayState.duplicatedInstances.push({
      instanceId: 'dup-1',
      originalPath: task.path,
      slotKey: 'none',
    })
    const service = new TaskMutationService(host)

    await service.deleteInstance(duplicate)

    const deletedEntries = host.dayState.deletedInstances
    expect(deletedEntries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ instanceId: 'dup-1', deletionType: 'temporary' }),
      ]),
    )
    expect(
      deletedEntries.find(
        (entry) => entry.deletionType === 'permanent' && entry.path === task.path,
      ),
    ).toBeUndefined()
  })

  test('deleteInstance stores taskId on permanent deletions', async () => {
    const task = createTask('TASKS/sample.md', { taskId: 'tc-task-xyz' })
    const instance: TaskInstance = {
      task,
      instanceId: 'inst-1',
      state: 'idle',
      slotKey: 'none',
    }

    const host = createHost({ taskInstances: [instance], tasks: [task] })
    const service = new TaskMutationService(host)

    await service.deleteInstance(instance)

    expect(host.dayState.deletedInstances).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'TASKS/sample.md',
          deletionType: 'permanent',
          taskId: 'tc-task-xyz',
        }),
      ]),
    )
  })

  test('a stale delete leaves both the changed timer and its row accessible', async () => {
    const inst: TaskInstance = {
      task: createTask('A.md', { isRoutine: true }), instanceId: 'A', state: 'running',
      startTime: new Date(1000), slotKey: 'none',
    }
    const host = createHost({ taskInstances: [inst], removeRunningTaskRecord: jest.fn(async () => 0) })
    expect(await new TaskMutationService(host).deleteTask(inst)).toBe(false)
    expect(host.taskInstances).toEqual([inst])
    expect(host.dayState.deletedInstances).toEqual([])
    expect(host.dayState.hiddenRoutines).toEqual([])
  })

  test('deleteInstance removes running-task record', async () => {
    const task = createTask('TASKS/running.md', { taskId: 'tc-task-run' })
    const instance: TaskInstance = {
      task,
      instanceId: 'inst-run',
      startTime: new Date(2025, 9, 9, 9),
      state: 'running',
      slotKey: 'none',
    }

    const removeRunningTaskRecord = jest.fn(async () => {})
    const host = createHost({
      taskInstances: [instance],
      tasks: [task],
      removeRunningTaskRecord,
    })
    const service = new TaskMutationService(host)

    await service.deleteInstance(instance)

    expect(removeRunningTaskRecord).toHaveBeenCalledWith(expect.objectContaining({
      instanceId: 'inst-run',
      stoppedTimer: { date: '2025-10-09', startMs: instance.startTime?.getTime() },
    }))
  })

  test('deleting duplicated non-routine instance does not trash original file', async () => {
    const taskFile = createMockTFile('TASKS/base.md')
    const task = createTask('TASKS/base.md', { file: taskFile })
    const duplicate: TaskInstance = {
      task,
      instanceId: 'dup-1',
      state: 'idle',
      slotKey: 'none',
    }

    const host = createHost({ taskInstances: [duplicate], tasks: [task] })
    host.dayState.duplicatedInstances.push({
      instanceId: 'dup-1',
      originalPath: task.path,
      slotKey: 'none',
    })
    const service = new TaskMutationService(host)

    await service.deleteTask(duplicate)

    expect(host.app.fileManager.trashFile).not.toHaveBeenCalled()
    expect(host.dayState.duplicatedInstances).toHaveLength(0)
  })

  test('deleteInstance marks permanent when duplicate metadata missing', async () => {
    const task = createTask('TASKS/base.md')
    const base: TaskInstance = {
      task,
      instanceId: 'base-1',
      state: 'idle',
      slotKey: 'none',
    }
    const duplicate: TaskInstance = {
      task,
      instanceId: 'dup-1',
      state: 'idle',
      slotKey: 'none',
    }

    const host = createHost({ taskInstances: [base, duplicate], tasks: [task] })
    // Intentionally do NOT push to duplicatedInstances to simulate missing metadata
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const service = new TaskMutationService(host)

    await service.deleteInstance(duplicate)

    const deletedEntries = host.dayState.deletedInstances
    expect(deletedEntries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          instanceId: 'dup-1',
          deletionType: 'temporary',
        }),
      ]),
    )
    expect(
      deletedEntries.find(
        (entry) => entry.deletionType === 'permanent' && entry.path === task.path,
      ),
    ).toBeUndefined()
    expect(warnSpy).toHaveBeenCalledWith(
      '[TaskMutationService] deleteInstance fallback duplicate metadata missing',
      expect.objectContaining({ path: task.path, instanceId: 'dup-1' }),
    )
    warnSpy.mockRestore()
  })

  test('deleteInstance on the original row keeps the record of its copy', async () => {
    const task = createTask('TASKS/base.md')
    const base: TaskInstance = {
      task,
      instanceId: 'base-1',
      state: 'idle',
      slotKey: 'none',
    }
    const duplicate: TaskInstance = {
      task,
      instanceId: 'dup-1',
      state: 'idle',
      slotKey: 'none',
    }

    const host = createHost({ taskInstances: [base, duplicate], tasks: [task] })
    host.dayState.duplicatedInstances.push({
      instanceId: 'dup-1',
      originalPath: task.path,
      slotKey: 'none',
      timestamp: Date.now() - 1000,
    })
    const service = new TaskMutationService(host)

    await service.deleteInstance(base)

    expect(host.dayState.duplicatedInstances.map((entry) => entry.instanceId)).toEqual(['dup-1'])
    expect(host.dayState.deletedInstances).toEqual([
      expect.objectContaining({ instanceId: 'base-1', deletionType: 'temporary' }),
    ])
  })

  test('deleteInstance keeps sibling duplicate metadata for the same original path', async () => {
    const task = createTask('TASKS/repeated-ai.md')
    const first: TaskInstance = {
      task,
      instanceId: 'dup-first',
      state: 'idle',
      slotKey: 'none',
    }
    const second: TaskInstance = {
      task,
      instanceId: 'dup-second',
      state: 'idle',
      slotKey: 'none',
    }
    const host = createHost({ taskInstances: [first, second], tasks: [task] })
    host.dayState.duplicatedInstances.push(
      {
        instanceId: first.instanceId,
        originalPath: task.path,
        slotKey: 'none',
      },
      {
        instanceId: second.instanceId,
        originalPath: task.path,
        slotKey: 'none',
      },
    )
    const service = new TaskMutationService(host)

    await service.deleteInstance(first)

    expect(host.dayState.duplicatedInstances).toEqual([
      expect.objectContaining({ instanceId: second.instanceId }),
    ])
  })

  test('duplicateInstance surfaces failure notice when ensureDayState throws', async () => {
    const task = createTask('TASKS/dup-failure.md')
    const instance: TaskInstance = {
      task,
      instanceId: 'instance-failure',
      state: 'idle',
      slotKey: '8:00-12:00',
    }
    const host = createHost({ taskInstances: [instance], tasks: [task] })
    host.ensureDayStateForCurrentDate = jest.fn(async () => {
      throw new Error('ensure failed')
    })
    const service = new TaskMutationService(host)

    const result = await service.duplicateInstance(instance)

    expect(result).toBeUndefined()
    expect(host.taskInstances).toHaveLength(1)
    expect(NoticeMock).toHaveBeenCalledWith(host.tv('notices.taskDuplicateFailed', 'Failed to duplicate task'))
  })

  test('deleteTask removes non-routine instance and records permanent deletion', async () => {
    const task = createTask('TASKS/sample.md')
    const file = createMockTFile('TASKS/sample.md')
    task.file = file
    const instance: TaskInstance = {
      task,
      instanceId: 'instance-del',
      state: 'idle',
      slotKey: 'none',
    }
    const host = createHost({ taskInstances: [instance], tasks: [task] })
    host.app.fileManager.trashFile = jest.fn(async () => {})
    const service = new TaskMutationService(host)

    await service.deleteTask(instance)

    expect(host.taskInstances).toHaveLength(0)
    expect(host.app.fileManager.trashFile).toHaveBeenCalled()
    expect(host.dayState.deletedInstances.some((entry) => entry.deletionType === 'permanent')).toBe(true)
  })

  test('persistSlotAssignment stores overrides in day state for routine and non-routine', () => {
    const routineTask = createTask('TASKS/routine.md', {
      isRoutine: true,
      scheduledTime: '08:00',
      taskId: 'tc-task-routine',
    })
    const routineInstance: TaskInstance = {
      task: routineTask,
      instanceId: 'routine-1',
      slotKey: '12:00-16:00',
      state: 'idle',
    }
    const nonRoutineTask = createTask('TASKS/non.md', { taskId: 'tc-task-non' })
    const nonRoutineInstance: TaskInstance = {
      task: nonRoutineTask,
      instanceId: 'non-1',
      slotKey: '16:00-0:00',
      state: 'idle',
    }
    const host = createHost()
    const service = new TaskMutationService(host)

    service.persistSlotAssignment(routineInstance)
    service.persistSlotAssignment(nonRoutineInstance)

    expect(host.dayState.slotOverrides[routineTask.taskId!]).toBe('12:00-16:00')
    expect(host.dayState.slotOverrides[nonRoutineTask.taskId!]).toBe('16:00-0:00')
    expect(host.dayState.slotOverridesMeta?.[nonRoutineTask.taskId!]?.slotKey).toBe('16:00-0:00')
    expect(host.plugin.settings.slotKeys?.[nonRoutineTask.taskId!]).toBeUndefined()
    expect(host.plugin.saveSettings).not.toHaveBeenCalled()
    expect(host.persistDayState).toHaveBeenCalledTimes(2)
    expect(host.persistDayState).toHaveBeenCalledWith('2025-10-09')
  })

  test('moveInstanceToSlot updates slot, order, and persists metadata', async () => {
    const task = createTask('TASKS/move.md')
    const peer: TaskInstance = {
      task,
      instanceId: 'peer',
      state: 'idle',
      slotKey: '12:00-16:00',
      order: 100,
    }
    const target: TaskInstance = {
      task,
      instanceId: 'move-1',
      state: 'idle',
      slotKey: 'none',
    }
    const host = createHost({ taskInstances: [peer, target] })
    const service = new TaskMutationService(host)

    await service.moveInstanceToSlot(target, '12:00-16:00', 0)

    expect(target.slotKey).toBe('12:00-16:00')
    expect(target.order).toBe(0)
    expect(host.saveTaskOrders).toHaveBeenCalled()
    expect(host.sortTaskInstancesByTimeOrder).toHaveBeenCalled()
    expect(host.renderTaskList).toHaveBeenCalled()
  })

  test('syncDuplicateSlotWithScheduledTime moves duplicate from none to scheduled slot', async () => {
    const task = createTask('TASKS/dup-sync.md', { taskId: 'tc-task-dup-sync', isRoutine: false })
    const inst: TaskInstance = {
      task,
      instanceId: 'dup-sync-1',
      state: 'idle',
      slotKey: 'none',
    }
    const host = createHost({ taskInstances: [inst], tasks: [task] })
    host.dayState.duplicatedInstances.push({
      instanceId: 'dup-sync-1',
      originalPath: task.path,
      slotKey: 'none',
      originalTaskId: task.taskId,
    })
    const service = new TaskMutationService(host)
    const moveSpy = jest.spyOn(service, 'moveInstanceToSlot').mockResolvedValue(undefined)

    await service.syncDuplicateSlotWithScheduledTime(inst, {
      nextScheduledTime: '09:00',
    })

    expect(moveSpy).toHaveBeenCalledWith(inst, '8:00-12:00')
    moveSpy.mockRestore()
  })

  test('syncDuplicateSlotWithScheduledTime keeps manual slot override for duplicate', async () => {
    const task = createTask('TASKS/dup-manual.md', { taskId: 'tc-task-dup-manual', isRoutine: false })
    const inst: TaskInstance = {
      task,
      instanceId: 'dup-manual-1',
      state: 'idle',
      slotKey: '16:00-0:00',
    }
    const host = createHost({ taskInstances: [inst], tasks: [task] })
    host.dayState.duplicatedInstances.push({
      instanceId: 'dup-manual-1',
      originalPath: task.path,
      slotKey: '16:00-0:00',
      originalTaskId: task.taskId,
    })
    const service = new TaskMutationService(host)
    const moveSpy = jest.spyOn(service, 'moveInstanceToSlot').mockResolvedValue(undefined)

    await service.syncDuplicateSlotWithScheduledTime(inst, {
      previousScheduledTime: '09:00',
      nextScheduledTime: '10:00',
    })

    expect(moveSpy).not.toHaveBeenCalled()
    moveSpy.mockRestore()
  })

  test.each([true, false])('moving a running timer persists its slot or restores the old order (write succeeds %s)', async succeeds => {
    const inst: TaskInstance = {
      task: createTask('TASKS/running.md'), instanceId: 'running', state: 'running',
      startTime: new Date(2025, 9, 9, 9), slotKey: '8:00-12:00', order: 200,
    }
    const updateTimer = jest.fn(async () => {
      if (!succeeds) throw new Error('timer write failed')
    })
    const slots: string[] = []
    const host = createHost({
      taskInstances: [inst], runningTasksService: { updateTimer },
      saveTaskOrders: async () => { slots.push(inst.slotKey) },
    })
    await new TaskMutationService(host).moveInstanceToSlot(inst, '12:00-16:00')
    expect(updateTimer).toHaveBeenCalledWith(inst, '2025-10-09', { slotKey: '12:00-16:00' })
    expect(slots).toEqual(succeeds ? ['12:00-16:00'] : ['12:00-16:00', '8:00-12:00'])
    expect(inst.slotKey).toBe(slots[slots.length - 1])
    expect(NoticeMock).toHaveBeenCalledTimes(succeeds ? 0 : 1)
  })

  test('moveInstanceToSlot handles failure and restores previous slot', async () => {
    const task = createTask('TASKS/error-move.md')
    const inst: TaskInstance = {
      task,
      instanceId: 'moving-1',
      state: 'idle',
      slotKey: '8:00-12:00',
      order: 200,
    }
    const host = createHost({ taskInstances: [inst] })
    host.saveTaskOrders = jest.fn().mockRejectedValueOnce(new Error('persist failed'))
    const service = new TaskMutationService(host)

    await service.moveInstanceToSlot(inst, '12:00-16:00', 0)

    expect(inst.slotKey).toBe('8:00-12:00')
    expect(inst.order).toBe(200)
    expect(host.sortTaskInstancesByTimeOrder).not.toHaveBeenCalled()
    expect(host.renderTaskList).not.toHaveBeenCalled()
    expect(NoticeMock).toHaveBeenCalledWith('Failed to move task')
  })

  test('deleteTaskLogsByInstanceId removes matching entries and writes snapshot', async () => {
    const host = createHost()
    const service = new TaskMutationService(host)

    const removed = await service.deleteTaskLogsByInstanceId('TASKS/sample.md', 'TASKS/sample.md_2025-10-09_123')

    expect(removed).toBe(1)
    expect(host.removeTaskLogForInstanceOnDate).toHaveBeenCalledWith(
      'TASKS/sample.md_2025-10-09_123',
      '2025-10-09',
      undefined,
      'TASKS/sample.md',
    )
  })

  test('deleteTaskLogsByInstanceId returns zero when removal hook is missing', async () => {
    const host = createHost({ removeTaskLogForInstanceOnDate: undefined })
    const service = new TaskMutationService(host)

    const removed = await service.deleteTaskLogsByInstanceId('TASKS/sample.md', 'unknown')

    expect(removed).toBe(0)
    expect(host.removeTaskLogForInstanceOnDate).toBeUndefined()
  })

  test('deleteTask hides routine instance and records hidden entry', async () => {
    const routineTask = createTask('TASKS/routine.md', { isRoutine: true })
    const instance: TaskInstance = {
      task: routineTask,
      instanceId: 'routine-1',
      state: 'idle',
      slotKey: '8:00-12:00',
    }
    const host = createHost({ taskInstances: [instance], tasks: [routineTask] })
    const service = new TaskMutationService(host)

    await service.deleteTask(instance)

    expect(host.dayState.hiddenRoutines).toEqual([
      expect.objectContaining({ path: 'TASKS/routine.md', instanceId: null }),
    ])
    expect(host.persistDayState).toHaveBeenCalled()
    expect(host.taskInstances).toHaveLength(0)
  })

  test('deleteTask restores routine visibility when the initial hidden-state persist fails', async () => {
    const routineTask = createTask('TASKS/routine-persist-failure.md', {
      isRoutine: true,
    })
    const instance: TaskInstance = {
      task: routineTask,
      instanceId: 'routine-persist-failure-1',
      state: 'running',
      slotKey: 'none',
    }
    const host = createHost({ taskInstances: [instance], tasks: [routineTask] })
    host.persistDayState = jest
      .fn()
      .mockRejectedValueOnce(new Error('persist failed'))
      .mockResolvedValue(undefined)
    const service = new TaskMutationService(host)

    const deleted = await service.deleteTask(instance)

    expect(deleted).toBe(false)
    expect(host.dayState.hiddenRoutines).toEqual([])
    expect(host.taskInstances).toContain(instance)
  })

  test('handleTaskFileDeletion fallback adds notice when trashFile fails', async () => {
    const file = createMockTFile('TASKS/error.md')
    const task = createTask('TASKS/error.md', { file })
    const instance: TaskInstance = {
      task,
      instanceId: 'error-1',
      state: 'idle',
      slotKey: 'none',
    }
    const host = createHost({ taskInstances: [instance], tasks: [task] })
    host.app.fileManager.trashFile = jest.fn(async () => {
      throw new Error('trash failed')
    })
    const service = new TaskMutationService(host)

    await service.deleteTask(instance)

    expect(host.taskInstances).toHaveLength(0)
    expect(host.tasks).toHaveLength(0)
    expect(NoticeMock).toHaveBeenCalledWith(
      host.tv('notices.taskRemovedFromToday', 'Removed task from the list.'),
    )
  })

  test('deleteTask surfaces notice when deletion flow throws', async () => {
    const task = createTask('TASKS/failure.md')
    const file = createMockTFile('TASKS/failure.md')
    task.file = file
    const instance: TaskInstance = {
      task,
      instanceId: 'fail-1',
      state: 'idle',
      slotKey: 'none',
    }
    const host = createHost({ taskInstances: [instance], tasks: [task] })
    host.ensureDayStateForCurrentDate = jest.fn(async () => {
      throw new Error('load failure')
    })
    const service = new TaskMutationService(host)

    const deleted = await service.deleteTask(instance)

    expect(deleted).toBe(false)
    expect(host.taskInstances).toContain(instance)
    expect(NoticeMock).toHaveBeenCalledWith(host.tv('notices.taskDeleteFailed', 'Failed to delete task'))
  })

  test('deleteInstance restores the running source when deletion persistence fails', async () => {
    const task = createTask('TASKS/persist-failure.md')
    const instance: TaskInstance = {
      task,
      instanceId: 'persist-failure-1',
      state: 'running',
      slotKey: 'none',
    }
    const host = createHost({ taskInstances: [instance], tasks: [task] })
    const originalDeleted = [...host.dayStateManager.getDeleted('2026-07-13')]
    host.persistDayState = jest.fn(async () => {
      throw new Error('persist failed')
    })
    const service = new TaskMutationService(host)

    const deleted = await service.deleteInstance(instance)

    expect(deleted).toBe(false)
    expect(host.taskInstances).toContain(instance)
    expect(instance.state).toBe('running')
    expect(host.dayStateManager.getDeleted('2026-07-13')).toEqual(
      originalDeleted,
    )
  })

  test('rollbackDuplicateInstance cleans the materialization day after the view date changes', async () => {
    const task = createTask('TASKS/non-due-linked-ai.md', { isRoutine: true })
    const candidate: TaskInstance = {
      task,
      instanceId: 'candidate-original',
      state: 'idle',
      slotKey: 'none',
    }
    const host = createHost()
    let currentDate = '2025-10-09'
    const originalDayState = host.dayState
    const otherDayState = {
      hiddenRoutines: [],
      deletedInstances: [],
      duplicatedInstances: [
        { instanceId: 'other-day', originalPath: 'TASKS/other.md' },
      ],
      slotOverrides: {},
      orders: {},
    }
    host.getCurrentDateString = () => currentDate
    host.getCurrentDayState = () =>
      currentDate === '2025-10-09' ? originalDayState : otherDayState
    const service = new TaskMutationService(host)

    const duplicate = (await service.duplicateInstance(candidate, {
      returnInstance: true,
      suppressNotice: true,
    })) as TaskInstance
    expect(originalDayState.duplicatedInstances).toHaveLength(1)

    currentDate = '2025-10-10'
    await service.rollbackDuplicateInstance(duplicate)

    expect(originalDayState.duplicatedInstances).toEqual([])
    expect(otherDayState.duplicatedInstances).toEqual([
      expect.objectContaining({ instanceId: 'other-day' }),
    ])
    expect(host.persistDayState).toHaveBeenLastCalledWith('2025-10-09')
  })

  test('rollbackDuplicateInstance cleans the live reloaded day-state object instead of a stale captured object', async () => {
    const task = createTask('TASKS/reloaded-linked-ai.md', { isRoutine: true })
    const candidate: TaskInstance = {
      task,
      instanceId: 'candidate-reload',
      state: 'idle',
      slotKey: 'none',
    }
    const host = createHost()
    const service = new TaskMutationService(host)

    const duplicate = (await service.duplicateInstance(candidate, {
      returnInstance: true,
      suppressNotice: true,
    })) as TaskInstance
    const reloadedDayState = {
      ...host.dayState,
      duplicatedInstances: host.dayState.duplicatedInstances.map((entry) => ({
        ...entry,
      })),
      orders: { ...(host.dayState.orders ?? {}) },
    }
    const mutateSnapshot = jest.fn(async (
      _key: string,
      mutator: (state: typeof reloadedDayState) => void,
    ) => {
      mutator(reloadedDayState)
      return reloadedDayState
    })
    ;(
      host.dayStateManager as unknown as {
        mutateSnapshot: typeof mutateSnapshot
      }
    ).mutateSnapshot = mutateSnapshot
    ;(host.persistDayState as jest.Mock).mockClear()

    await service.rollbackDuplicateInstance(duplicate)

    expect(reloadedDayState.duplicatedInstances).toEqual([])
    expect(mutateSnapshot).toHaveBeenCalledWith('2025-10-09', expect.any(Function))
    expect(host.persistDayState).not.toHaveBeenCalled()
  })

  test('rollbackDuplicateInstance removes a duplicate rematerialized while running-state cleanup is pending', async () => {
    const task = createTask('TASKS/reloaded-during-cleanup.md', { isRoutine: true })
    const candidate: TaskInstance = {
      task,
      instanceId: 'candidate-cleanup-reload',
      state: 'idle',
      slotKey: 'none',
    }
    let releaseCleanup!: () => void
    const cleanupGate = new Promise<void>((resolve) => {
      releaseCleanup = resolve
    })
    const host = createHost({
      removeRunningTaskRecord: jest.fn(async () => await cleanupGate),
    })
    const service = new TaskMutationService(host)
    const duplicate = (await service.duplicateInstance(candidate, {
      returnInstance: true,
      suppressNotice: true,
    })) as TaskInstance
    const mutateSnapshot = jest.fn(async (
      _key: string,
      mutator: (state: typeof host.dayState) => void,
    ) => {
      mutator(host.dayState)
      return host.dayState
    })
    ;(
      host.dayStateManager as unknown as {
        mutateSnapshot: typeof mutateSnapshot
      }
    ).mutateSnapshot = mutateSnapshot

    const rollback = service.rollbackDuplicateInstance(duplicate)
    await Promise.resolve()
    await Promise.resolve()
    host.tasks.push(task)
    host.taskInstances.push({
      ...duplicate,
      task,
    })
    releaseCleanup()
    await rollback

    expect(host.taskInstances).not.toEqual([
      expect.objectContaining({ instanceId: duplicate.instanceId }),
    ])
    expect(host.taskInstances.some(
      (item) => item.instanceId === duplicate.instanceId,
    )).toBe(false)
    expect(host.tasks.some((item) => item.path === task.path)).toBe(false)
    expect(host.dayState.duplicatedInstances).toEqual([])
  })

  test('rollbackDuplicateInstance loads an uncached materialization day without changing the shared store current date', async () => {
    const task = createTask('TASKS/uncached-linked-ai.md', { isRoutine: true })
    const candidate: TaskInstance = {
      task,
      instanceId: 'candidate-uncached',
      state: 'idle',
      slotKey: 'none',
    }
    const host = createHost()
    let currentDate = '2025-10-09'
    const originalDayState = host.dayState
    const nextDayState = {
      hiddenRoutines: [],
      deletedInstances: [],
      duplicatedInstances: [],
      slotOverrides: {},
      orders: {},
    }
    host.getCurrentDateString = () => currentDate
    host.getCurrentDayState = () =>
      currentDate === '2025-10-09' ? originalDayState : nextDayState
    const service = new TaskMutationService(host)
    const duplicate = (await service.duplicateInstance(candidate, {
      returnInstance: true,
      suppressNotice: true,
    })) as TaskInstance

    currentDate = '2025-10-10'
    const mutateSnapshot = jest.fn(async (
      key: string,
      mutator: (state: typeof originalDayState) => void,
    ) => {
      if (key === '2025-10-09') {
        // Simulate another navigation while loading the materialization day;
        // the date-scoped atomic API must not need to restore a captured date.
        currentDate = '2025-10-11'
      }
      mutator(originalDayState)
      return originalDayState
    })
    ;(
      host.dayStateManager as unknown as {
        mutateSnapshot: typeof mutateSnapshot
      }
    ).mutateSnapshot = mutateSnapshot

    await service.rollbackDuplicateInstance(duplicate)

    expect(mutateSnapshot).toHaveBeenCalledWith('2025-10-09', expect.any(Function))
    expect(currentDate).toBe('2025-10-11')
    expect(originalDayState.duplicatedInstances).toEqual([])
  })
})
