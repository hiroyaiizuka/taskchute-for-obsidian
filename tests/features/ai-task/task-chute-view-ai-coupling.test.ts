/**
 * Play/stop coupling between the human task timer and AI runs:
 *   - a successful human start of an ai_task instance also fires the AI run
 *   - a refused/failed human start (TaskExecutionService returns false and
 *     leaves the instance idle — e.g. the future-date guard) fires nothing
 *   - an already-active AI run is skipped silently (no duplicate, no Notice)
 *   - AI start failures notify but never block or roll back the human start
 *   - a human stop kills the active AI run for that task path; a no-op stop
 *     (instance not running, service returns false) leaves the AI run alone
 *   - reset-to-idle and deletion of a RUNNING instance also stop the AI run
 * The 🤖 row button keeps its "run AI only" semantics (not covered here).
 *
 * The execution stubs mirror the real TaskExecutionService contract: it never
 * rejects; it reports refusal/failure by returning false and leaving
 * inst.state untouched, and success by mutating inst.state and returning true.
 */
import { Notice, TFile, WorkspaceLeaf } from 'obsidian'
import {
  TaskChuteView,
  type AmbientAiTaskStartedRun,
} from '@/features/core/views/TaskChuteView'
import {
  AiRunAlreadyActiveError,
  type AiTaskManager,
  type AiTaskStartReservation,
  type PreparedAiRun,
} from '@/features/ai-task/services/AiTaskManager'
import { AiBinaryNotFoundError } from '@/features/ai-task/services/BinaryLocator'
import { AiTaskAmbientScheduler } from '@/features/ai-task/services/AiTaskAmbientScheduler'
import { AiTaskAmbientScheduleStateStore } from '@/features/ai-task/services/AiTaskAmbientScheduleStateStore'
import {
  forgetRetainedAiTaskManager,
  retainAiTaskManager,
} from '@/features/ai-task/services/AiTaskRuntimeLease'
import { AiRequestHandler } from '@/features/ai-task/uri/AiRequestHandler'
import { isOwnedByTaskNote } from '@/features/ai-task/services/taskRunOwner'
import { TaskExecutionService } from '@/features/core/services/TaskExecutionService'
import TaskChutePlusPlugin from '@/main'
import type { AiRunRecord } from '@/features/ai-task/types'
import type { TaskChutePluginLike, TaskInstance } from '@/types'
import { Device, TASK_ID, taskFile, type Window } from './aiRunTurnsHarness'

const TASK_PATH = 'TASKS/ai-task.md'

interface ManagerStub {
  startRun: jest.Mock<Promise<AiRunRecord>, [TFile]>
  stopRun: jest.Mock
  followUp: jest.Mock
  getRuns: jest.Mock
  getRun: jest.Mock
  getActiveRunForTask: jest.Mock
  hasTaskRunLifecycle: jest.Mock<
    boolean,
    [string, { instanceId?: string; timerStartedAt?: number }?]
  >
  claimOrphanedTaskStateReconciliation: jest.Mock<
    boolean,
    [string, { instanceId?: string; timerStartedAt?: number }?]
  >
  releaseOrphanedTaskStateReconciliation: jest.Mock<void, [string, string?]>
  claimInterruptedTaskStateReconciliation: jest.Mock<boolean, [string]>
  completeInterruptedTaskStateReconciliation: jest.Mock<void, [string]>
  retryInterruptedTaskStateReconciliation: jest.Mock<void, [string]>
  coordinateInterruptedTaskStateReconciliation: jest.Mock<
    Promise<boolean>,
    [
      string,
      { instanceId?: string; timerStartedAt?: number },
      () => Promise<void>,
    ]
  >
  coordinateOrphanedTaskStateReconciliation: jest.Mock<
    Promise<boolean>,
    [
      string,
      { instanceId?: string; timerStartedAt?: number } | undefined,
      () => Promise<void>,
    ]
  >
  requestStopForTask: jest.Mock<boolean, Parameters<AiTaskManager['requestStopForTask']>>
  onChange: jest.Mock<() => void, [(record: AiRunRecord) => void]>
  invalidateBinaryCache: jest.Mock
  dispose: jest.Mock
  prepareRun?: jest.Mock<Promise<PreparedAiRun>, [TFile, { mode?: string }?]>
  reserveTaskStart?: jest.Mock<AiTaskStartReservation, [string, string?]>
  releaseTaskStartReservation?: jest.Mock<void, [AiTaskStartReservation]>
  startPreparedRun?: jest.Mock<
    Promise<AiRunRecord>,
    [PreparedAiRun, unknown?, AiTaskStartReservation?]
  >
}

function makePreparedRun(path = TASK_PATH): PreparedAiRun {
  return {
    taskPath: path,
    taskId: 'tc-task-1',
    taskName: path.split('/').pop()?.replace(/\.md$/u, '') ?? 'ai-task',
    host: 'claude',
    mode: 'headless',
    prompt: 'prepared',
    cwd: '/vault',
    cwdIsVault: true,
    extraArgs: [],
    binaryPath: '/bin/claude',
    recipeSnapshot: null,
  }
}

function createManagerStub(): ManagerStub {
  const stub: ManagerStub = {
    startRun: jest.fn(),
    stopRun: jest.fn(),
    followUp: jest.fn(),
    getRuns: jest.fn(() => []),
    getRun: jest.fn(() => undefined),
    getActiveRunForTask: jest.fn(() => undefined),
    hasTaskRunLifecycle: jest.fn().mockReturnValue(false),
    claimOrphanedTaskStateReconciliation: jest.fn().mockReturnValue(true),
    releaseOrphanedTaskStateReconciliation: jest.fn(),
    claimInterruptedTaskStateReconciliation: jest.fn().mockReturnValue(false),
    completeInterruptedTaskStateReconciliation: jest.fn(),
    retryInterruptedTaskStateReconciliation: jest.fn(),
    coordinateInterruptedTaskStateReconciliation: jest.fn(),
    coordinateOrphanedTaskStateReconciliation: jest.fn(),
    requestStopForTask: jest.fn().mockReturnValue(false),
    onChange: jest.fn().mockImplementation(() => jest.fn()),
    invalidateBinaryCache: jest.fn(),
    dispose: jest.fn(),
  }
  // Real-contract mirror: stop the task's active run when one is registered.
  // (Queueing the stop during a pending start is AiTaskManager behavior,
  // covered by its own unit tests.)
  stub.requestStopForTask.mockImplementation((taskPath, options) => {
    const active = stub.getActiveRunForTask(taskPath) as AiRunRecord | undefined
    if (active && options?.belongsToOtherRow?.(active)) return false
    if (active) stub.stopRun(active.id)
    return active !== undefined
  })
  stub.claimOrphanedTaskStateReconciliation.mockImplementation(
    (taskPath, owner) => !stub.hasTaskRunLifecycle(taskPath, owner),
  )
  stub.coordinateInterruptedTaskStateReconciliation.mockImplementation(
    async (runId, _generation, repair) => {
      if (!stub.claimInterruptedTaskStateReconciliation(runId)) return false
      try {
        await repair()
        stub.completeInterruptedTaskStateReconciliation(runId)
        return true
      } catch (error) {
        stub.retryInterruptedTaskStateReconciliation(runId)
        throw error
      }
    },
  )
  stub.coordinateOrphanedTaskStateReconciliation.mockImplementation(
    async (taskPath, owner, repair) => {
      if (!stub.claimOrphanedTaskStateReconciliation(taskPath, owner)) return false
      try {
        await repair()
        return true
      } finally {
        stub.releaseOrphanedTaskStateReconciliation(taskPath, owner?.instanceId)
      }
    },
  )
  return stub
}

function createPluginStub(): TaskChutePluginLike {
  return {
    app: {
      vault: {
        getAbstractFileByPath: jest.fn(() => null),
        getMarkdownFiles: jest.fn(() => []),
        getFiles: jest.fn(() => []),
        read: jest.fn(async () => ''),
        modify: jest.fn(),
        create: jest.fn(),
        on: jest.fn(() => ({ detach: jest.fn() })),
        adapter: {
          stat: jest.fn(async () => ({ ctime: Date.now(), mtime: Date.now() })),
          exists: jest.fn(async () => false),
          read: jest.fn(async () => '{}'),
          write: jest.fn(),
          mkdir: jest.fn(),
        },
      },
      metadataCache: {
        getFileCache: jest.fn(() => null),
      },
      workspace: {
        openLinkText: jest.fn(),
      },
      setting: {
        open: jest.fn(),
        openTabById: jest.fn(),
      },
      commands: {
        commands: {},
        executeCommandById: jest.fn(),
      },
    },
    settings: {
      slotKeys: {},
      useOrderBasedSort: true,
      taskFolderPath: 'TASKS',
      projectFolderPath: 'PROJECTS',
      logDataPath: 'LOGS',
      reviewDataPath: 'REVIEWS',
      aiRobotButtonEnabled: false,
      aiTaskEnabled: true,
    },
    saveSettings: jest.fn(),
    pathManager: {
      getTaskFolderPath: () => 'TASKS',
      getProjectFolderPath: () => 'PROJECTS',
      getLogDataPath: () => 'LOGS',
      getReviewDataPath: () => 'REVIEWS',
      ensureFolderExists: jest.fn(),
      getLogYearPath: (year: string | number) => `${year}`,
      ensureYearFolder: jest.fn(async (year: string | number) => `${year}`),
      validatePath: () => ({ valid: true }),
    },
    dayStateService: {
      loadDay: jest.fn(async () => ({
        hiddenRoutines: [],
        deletedInstances: [],
        duplicatedInstances: [],
        slotOverrides: {},
        orders: {},
      })),
      saveDay: jest.fn(async () => undefined),
      consumeLocalStateWrite: jest.fn(() => false),
    },
    routineAliasService: {
      getRouteNameFromAlias: jest.fn((name: string) => name),
      loadAliases: jest.fn().mockResolvedValue({}),
    },
    manifest: {
      id: 'taskchute-plus',
    },
    _notify: jest.fn(),
  } as unknown as TaskChutePluginLike
}

interface ExecutionStub {
  startInstance: jest.Mock<Promise<boolean>, [TaskInstance]>
  stopInstance: jest.Mock<Promise<boolean>, [TaskInstance, Date?]>
}

interface MutationStub {
  deleteTask: jest.Mock<Promise<boolean>, [TaskInstance]>
  deleteInstance: jest.Mock<Promise<boolean>, [TaskInstance]>
  rollbackDuplicateInstance: jest.Mock<Promise<void>, [TaskInstance]>
  duplicateInstance: jest.Mock<
    Promise<TaskInstance | void>,
    [TaskInstance, { returnInstance?: boolean; slotKey?: string }?]
  >
}

function createView(plugin: TaskChutePluginLike): {
  view: TaskChuteView
  execution: ExecutionStub
  mutation: MutationStub
} {
  const leaf = {
    containerEl: document.createElement('div'),
  } as unknown as WorkspaceLeaf
  const view = new TaskChuteView(leaf, plugin)
  view.containerEl = document.createElement('div')
  view.renderTaskList = jest.fn()
  // Real-contract stubs: success mutates inst.state and resolves true;
  // refusal/failure resolves false without touching the state. Never rejects.
  const execution: ExecutionStub = {
    startInstance: jest.fn(async (inst: TaskInstance) => {
      inst.state = 'running'
      return true
    }),
    stopInstance: jest.fn(async (inst: TaskInstance) => {
      if (inst.state !== 'running') return false
      inst.state = 'done'
      return true
    }),
  }
  ;(view as unknown as { taskExecutionService: ExecutionStub }).taskExecutionService =
    execution
  const mutation: MutationStub = {
    deleteTask: jest.fn().mockResolvedValue(true),
    deleteInstance: jest.fn().mockResolvedValue(true),
    rollbackDuplicateInstance: jest.fn().mockResolvedValue(undefined),
    duplicateInstance: jest.fn().mockResolvedValue(undefined),
  }
  ;(view as unknown as { taskMutationService: MutationStub }).taskMutationService =
    mutation
  return { view, execution, mutation }
}

/**
 * Stub the view internals that TaskTimeController.resetTaskToIdle reaches
 * through its host closures, so the real controller can run in isolation.
 */
function stubResetInternals(view: TaskChuteView): void {
  const internals = view as unknown as Record<string, unknown>
  internals.saveRunningTasksState = jest.fn(async () => undefined)
  internals.removeTaskLogForInstanceOnCurrentDate = jest.fn(async () => undefined)
  internals.getInstanceDisplayTitle = jest.fn(() => 'ai-task')
}

function makeTaskFile(path = TASK_PATH, basename = 'ai-task'): TFile {
  const file = new TFile()
  file.path = path
  file.basename = basename
  file.extension = 'md'
  return file
}

function makeInstance(
  frontmatter: Record<string, unknown> = { ai_task: true },
  file: TFile | null = makeTaskFile(),
): TaskInstance {
  return {
    task: {
      file,
      frontmatter,
      path: file?.path ?? TASK_PATH,
      name: 'ai-task',
    },
    instanceId: 'inst-1',
    state: 'idle',
    slotKey: 'none',
  }
}

function makeHumanInstance(title: string, instanceId = 'human-1'): TaskInstance {
  const file = makeTaskFile(`TASKS/${title}.md`, title)
  return {
    task: {
      file,
      frontmatter: {},
      path: file.path,
      name: title,
      displayTitle: title,
    },
    instanceId,
    state: 'idle',
    slotKey: 'none',
  }
}

function makeLinkedAiInstance(
  taskTitle: string,
  matchType: 'exact' | 'contains' = 'exact',
): TaskInstance {
  const inst = makeInstance(
    {
      ai_task: true,
      isRoutine: true,
      routine_enabled: true,
      obsidian_sync: { enabled: true, taskTitle, matchType },
    },
    makeTaskFile('TASKS/linked-ai.md', 'linked-ai'),
  )
  inst.instanceId = 'linked-ai-1'
  inst.task.isRoutine = true
  inst.task.displayTitle = 'Linked AI'
  return inst
}

function makeRecord(overrides: Partial<AiRunRecord> = {}): AiRunRecord {
  return {
    id: 'ai-run-1',
    taskPath: TASK_PATH,
    taskName: 'ai-task',
    host: 'claude',
    mode: 'headless',
    status: 'running',
    startedAt: Date.now(),
    events: [],
    ...overrides,
  }
}

/** A manager kept across a plugin reload throws the error class of the bundle it came from. */
async function refusalOfTheCopyLoadedBefore(): Promise<Error> {
  let refusal = new Error()
  await jest.isolateModulesAsync(async () => {
    const before = await import('@/features/ai-task/services/AiTaskManager')
    refusal = new before.AiRunAlreadyActiveError(TASK_PATH, true)
  })
  expect(refusal.constructor).not.toBe(AiRunAlreadyActiveError)
  return refusal
}

function flushPromises(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function noticeMessages(): string[] {
  return (Notice as unknown as jest.Mock).mock.calls.map((call) => String(call[0]))
}

function setUp(): {
  manager: ManagerStub
  view: TaskChuteView
  execution: ExecutionStub
  mutation: MutationStub
} {
  const plugin = createPluginStub()
  const manager = createManagerStub()
  ;(plugin as { aiTaskManager?: unknown }).aiTaskManager = manager
  const { view, execution, mutation } = createView(plugin)
  return { manager, view, execution, mutation }
}

beforeEach(() => {
  ;(Notice as unknown as jest.Mock).mockClear()
})

describe('TaskChuteView play button coupling', () => {
  test('recipe preflight failure leaves the task idle and never starts its timer', async () => {
    const { manager, view, execution } = setUp()
    manager.prepareRun = jest.fn().mockRejectedValueOnce(
      new Error('Recipe could not be loaded'),
    )
    manager.startPreparedRun = jest.fn()
    const inst = makeInstance({
      ai_task: true,
      recipe: '[[TaskChute/Recipes/Missing]]',
    })

    await view.startInstance(inst)

    expect(manager.prepareRun).toHaveBeenCalledTimes(1)
    expect(execution.startInstance).not.toHaveBeenCalled()
    expect(manager.startPreparedRun).not.toHaveBeenCalled()
    expect(inst.state).toBe('idle')
  })

  test('a failed dispatch cannot reset a timer claimed by a concurrent stop', async () => {
    const { view } = setUp()
    const inst = makeInstance()
    inst.state = 'running'
    inst.startTime = new Date(1000)
    view.removeRunningTaskRecord = jest.fn(async () => {
      inst.state = 'done'
      inst.stopTime = new Date(2000)
      return 0
    })
    await view['rollbackAiTimerStart'](inst, { state: 'idle', currentInstance: null })
    expect(inst).toMatchObject({ state: 'done', startTime: new Date(1000), stopTime: new Date(2000) })
  })

  test('prepared dispatch failure rolls the already-started timer back to idle', async () => {
    const { manager, view, execution } = setUp()
    manager.prepareRun = jest.fn().mockResolvedValueOnce(makePreparedRun())
    manager.startPreparedRun = jest.fn().mockRejectedValueOnce(
      new Error('spawn failed'),
    )
    ;(
      view as unknown as {
        removeRunningTaskRecord: jest.Mock
        saveRunningTasksState: jest.Mock
      }
    ).removeRunningTaskRecord = jest.fn(async () => undefined)
    ;(
      view as unknown as { saveRunningTasksState: jest.Mock }
    ).saveRunningTasksState = jest.fn(async () => undefined)
    const inst = makeInstance({
      ai_task: true,
      recipe: '[[TaskChute/Recipes/Publish]]',
    })

    await view.startInstance(inst)

    expect(execution.startInstance).toHaveBeenCalledWith(inst)
    expect(manager.startPreparedRun).toHaveBeenCalledTimes(1)
    expect(inst.state).toBe('idle')
    expect(
      (view as unknown as { removeRunningTaskRecord: jest.Mock })
        .removeRunningTaskRecord,
    ).toHaveBeenCalledWith(expect.objectContaining({ taskPath: TASK_PATH }))
  })

  test('past-date reload keeps the rematerialized timer owned until prepared dispatch', async () => {
    const { manager, view, execution } = setUp()
    const original = makeInstance()
    original.instanceId = 'cross-day-instance'
    view.taskInstances = [original]
    const reservation: AiTaskStartReservation = {
      taskPath: TASK_PATH,
      reservationId: Symbol('cross-day'),
    }
    let reserved = false
    manager.prepareRun = jest.fn().mockResolvedValueOnce(makePreparedRun())
    manager.reserveTaskStart = jest.fn().mockImplementation(() => {
      reserved = true
      return reservation
    })
    manager.releaseTaskStartReservation = jest.fn((token) => {
      if (token === reservation) reserved = false
    })
    manager.hasTaskRunLifecycle.mockImplementation(
      (taskPath) => taskPath === TASK_PATH && reserved,
    )
    manager.startPreparedRun = jest.fn(async (_prepared, options, token) => {
      expect(token).toBe(reservation)
      reserved = false
      const instanceId = (
        options as { instanceId?: string } | undefined
      )?.instanceId
      return makeRecord({ instanceId })
    })
    const runningDelete = jest
      .spyOn(view.runningTasksService, 'deleteByInstanceOrPathStrict')
      .mockResolvedValue(0)
    let rematerialized!: TaskInstance
    execution.startInstance.mockImplementationOnce(async (inst) => {
      inst.state = 'running'
      inst.startTime = new Date('2026-07-18T09:03:04+09:00')
      rematerialized = {
        ...inst,
        task: { ...inst.task },
        state: 'running',
      }
      view.taskInstances = [rematerialized]
      await (
        view as unknown as {
          reconcileInterruptedAiRunTasks(): Promise<void>
        }
      ).reconcileInterruptedAiRunTasks()
      return true
    })

    await view.startInstance(original)

    expect(manager.reserveTaskStart).toHaveBeenCalledWith(TASK_PATH, 'tc-task-1', expect.any(String))
    expect(manager.claimOrphanedTaskStateReconciliation).toHaveBeenCalled()
    expect(runningDelete).not.toHaveBeenCalled()
    expect(rematerialized.state).toBe('running')
    expect(rematerialized.instanceId).toBe('cross-day-instance')
    expect(manager.startPreparedRun).toHaveBeenCalledWith(
      expect.objectContaining({ taskPath: TASK_PATH }),
      expect.objectContaining({ instanceId: 'cross-day-instance' }),
      reservation,
    )
    expect(manager.releaseTaskStartReservation).toHaveBeenCalledWith(
      reservation,
    )
  })

  test('past-date dispatch failure rolls back the rematerialized current row', async () => {
    const { manager, view, execution } = setUp()
    const original = makeInstance()
    original.instanceId = 'cross-day-failure'
    view.taskInstances = [original]
    const reservation: AiTaskStartReservation = {
      taskPath: TASK_PATH,
      reservationId: Symbol('cross-day-failure'),
    }
    manager.prepareRun = jest.fn().mockResolvedValueOnce(makePreparedRun())
    manager.reserveTaskStart = jest.fn().mockReturnValue(reservation)
    manager.releaseTaskStartReservation = jest.fn()
    manager.startPreparedRun = jest.fn().mockRejectedValueOnce(
      new Error('spawn failed after reload'),
    )
    const removeRunningTaskRecord = jest.fn(async () => undefined)
    ;(
      view as unknown as {
        removeRunningTaskRecord: typeof removeRunningTaskRecord
      }
    ).removeRunningTaskRecord = removeRunningTaskRecord
    ;(
      view as unknown as { saveRunningTasksState: jest.Mock }
    ).saveRunningTasksState = jest.fn(async () => undefined)
    let rematerialized!: TaskInstance
    execution.startInstance.mockImplementationOnce(async (inst) => {
      inst.state = 'running'
      inst.startTime = new Date('2026-07-18T09:03:04+09:00')
      rematerialized = {
        ...inst,
        task: { ...inst.task },
        state: 'running',
      }
      view.taskInstances = [rematerialized]
      view.currentInstance = rematerialized
      return true
    })

    await view.startInstance(original)

    expect(rematerialized.state).toBe('idle')
    expect(view.currentInstance).toBeNull()
    expect(removeRunningTaskRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        instanceId: 'cross-day-failure',
        taskPath: TASK_PATH,
      }),
    )
  })

  test('a stop on the rematerialized row cancels the reserved start before dispatch', async () => {
    const { manager, view, execution } = setUp()
    const original = makeInstance()
    original.instanceId = 'cross-day-stop'
    view.taskInstances = [original]
    const reservation: AiTaskStartReservation = {
      taskPath: TASK_PATH,
      reservationId: Symbol('cross-day-stop'),
    }
    manager.prepareRun = jest.fn().mockResolvedValueOnce(makePreparedRun())
    manager.reserveTaskStart = jest.fn().mockReturnValue(reservation)
    manager.releaseTaskStartReservation = jest.fn()
    manager.startPreparedRun = jest.fn()
    let rematerialized!: TaskInstance
    execution.startInstance.mockImplementationOnce(async (inst) => {
      inst.state = 'running'
      inst.startTime = new Date('2026-07-18T09:03:04+09:00')
      rematerialized = {
        ...inst,
        task: { ...inst.task },
        state: 'running',
      }
      view.taskInstances = [rematerialized]
      await view.stopInstance(rematerialized)
      return true
    })

    await view.startInstance(original)

    expect(rematerialized.state).toBe('done')
    expect(manager.startPreparedRun).not.toHaveBeenCalled()
    expect(manager.releaseTaskStartReservation).toHaveBeenCalledWith(
      reservation,
    )
  })

  test('stops the old run and rolls the timer back when the manager changes after manual dispatch', async () => {
    const { manager, view } = setUp()
    const plugin = (view as unknown as { plugin: TaskChutePluginLike }).plugin
    manager.prepareRun = jest.fn().mockResolvedValueOnce(makePreparedRun())
    manager.startPreparedRun = jest.fn().mockImplementationOnce(async () => {
      plugin.aiTaskManager = createManagerStub() as unknown as typeof plugin.aiTaskManager
      return makeRecord()
    })
    ;(
      view as unknown as {
        removeRunningTaskRecord: jest.Mock
        saveRunningTasksState: jest.Mock
      }
    ).removeRunningTaskRecord = jest.fn(async () => undefined)
    ;(
      view as unknown as { saveRunningTasksState: jest.Mock }
    ).saveRunningTasksState = jest.fn(async () => undefined)
    const inst = makeInstance()

    await view.startInstance(inst)

    expect(manager.startPreparedRun).toHaveBeenCalledTimes(1)
    expect(manager.requestStopForTask).toHaveBeenCalledWith(TASK_PATH)
    expect(inst.state).toBe('idle')
  })

  test('a stop during preflight invalidates the pending start before its timer begins', async () => {
    const { manager, view, execution } = setUp()
    let resolvePreflight!: (prepared: PreparedAiRun) => void
    manager.prepareRun = jest.fn().mockImplementation(() => new Promise((resolve) => {
      resolvePreflight = resolve
    }))
    manager.startPreparedRun = jest.fn()
    const inst = makeInstance()

    const startPromise = view.startInstance(inst)
    await flushPromises()
    await view.stopInstance(inst)
    resolvePreflight(makePreparedRun())
    await startPromise

    expect(execution.startInstance).not.toHaveBeenCalled()
    expect(manager.startPreparedRun).not.toHaveBeenCalled()
    expect(inst.state).toBe('idle')
  })

  describe('a reload while the AI is being prepared', () => {
    type Entry = 'on play' | 'at its time' | 'by its linked task'

    function setUpReload(entry: Entry, reload: (view: TaskChuteView, row: TaskInstance) => void) {
      const { manager, view, execution } = setUp()
      const old = entry === 'by its linked task'
        ? makeLinkedAiInstance('CEO review')
        : makeInstance({ ai_task: true, isRoutine: true, routine_type: 'daily', routine_enabled: true, scheduled_time: '08:00' })
      const source = makeHumanInstance('CEO review')
      const others = entry === 'by its linked task' ? [source] : []
      const row: TaskInstance = { ...old, task: { ...old.task } }
      view.taskInstances = [...others, old]
      view.currentDate = new Date(2026, 6, 15)
      view.reloadTasksAndRestore = jest.fn(async () => undefined)
      view.removeRunningTaskRecord = jest.fn(async () => 1)
      manager.prepareRun = jest.fn().mockImplementation(async () => {
        view.taskInstances = [...others, row]
        reload(view, row)
        return makePreparedRun(old.task.path)
      })
      manager.startPreparedRun = jest.fn().mockResolvedValue(makeRecord({ taskPath: old.task.path }))
      execution.startInstance.mockImplementation(async (inst) => {
        inst.state = 'running'
        inst.startTime = new Date(2026, 6, 15, 8)
        return true
      })
      const start = async () => {
        if (entry === 'at its time') await view.runDueAmbientAiTasks([old.task.path], new Date(2026, 6, 15, 8))
        else await view.startInstance(entry === 'on play' ? old : source)
        await flushPromises()
      }
      return { manager, execution, old, row, start }
    }

    const entries: Entry[] = ['on play', 'at its time', 'by its linked task']

    test.each(entries)('the AI starts for the new row (%s)', async (entry) => {
      const { manager, execution, old, row, start } = setUpReload(entry, () => undefined)

      await start()

      expect(manager.startPreparedRun).toHaveBeenCalledTimes(1)
      expect(execution.startInstance).toHaveBeenCalledWith(row)
      expect([old.state, row.state]).toEqual(['idle', 'running'])
    })

    test.each(entries)('a task running by then is not started again (%s)', async (entry) => {
      const { manager, execution, old, row, start } = setUpReload(entry, (_, reloaded) => {
        reloaded.state = 'running'
      })

      await start()

      expect(manager.startPreparedRun).not.toHaveBeenCalled()
      expect(execution.startInstance.mock.calls.flat()).not.toContain(old)
      expect(execution.startInstance.mock.calls.flat()).not.toContain(row)
    })

    test.each(entries)('the start waits for a reload still under way (%s)', async (entry) => {
      const { manager, row, start } = setUpReload(entry, (view) => {
        const rows = view.taskInstances
        view.taskInstances = []
        jest.spyOn(view.taskReloadCoordinator, 'settled').mockImplementation(async () => {
          view.taskInstances = rows
        })
      })

      await start()

      expect(manager.startPreparedRun).toHaveBeenCalledTimes(1)
      expect(row.state).toBe('running')
    })
  })

  test('a failed dispatch cannot claim a row reused for a later timer', async () => {
    const { manager, view, execution } = setUp()
    const inst = makeInstance()
    execution.startInstance.mockImplementationOnce(async row => {
      row.state = 'running'
      row.startTime = new Date(1000)
      return true
    })
    manager.prepareRun = jest.fn().mockResolvedValueOnce(makePreparedRun())
    manager.startPreparedRun = jest.fn().mockImplementationOnce(async () => {
      inst.startTime = new Date(2000)
      throw new Error('previous run failed')
    })
    view.removeRunningTaskRecord = jest.fn(async () => 1)
    await view.startInstance(inst)
    expect(view.removeRunningTaskRecord).not.toHaveBeenCalled()
    expect(inst).toMatchObject({ state: 'running', startTime: new Date(2000) })
  })

  test.each([
    ['edited', false, []],
    ['stopped and started again', true, ['ai-run-1']],
    ['shown for another day', false, ['ai-run-1']],
  ] as const)('a row reloaded during dispatch, then %s', async (change, stopQueued, stopped) => {
    const { manager, view, execution } = setUp()
    const inst: TaskInstance = { ...makeInstance(), date: '2026-07-15' }
    view.taskInstances = [inst]
    execution.startInstance.mockImplementationOnce(async row => {
      row.state = 'running'
      row.startTime = new Date(2000)
      return true
    })
    const current: TaskInstance = {
      ...inst,
      state: 'running',
      startTime: new Date(change === 'shown for another day' ? 2000 : 1000),
      date: change === 'shown for another day' ? '2026-07-14' : inst.date,
    }
    manager.prepareRun = jest.fn().mockResolvedValueOnce(makePreparedRun())
    manager.startPreparedRun = jest.fn().mockImplementationOnce(async () => {
      view.taskInstances = [current]
      const run = makeRecord({ status: stopQueued ? 'stopping' : 'running' })
      manager.getActiveRunForTask.mockReturnValue(run)
      return run
    })
    view.removeRunningTaskRecord = jest.fn(async () => 0)

    const started = await view['startInstanceCore'](inst)

    expect(manager.stopRun.mock.calls.flat()).toEqual(stopped)
    expect(started).toBe(change === 'edited' ? current : null)
    expect(current.state).toBe('running')
  })

  test('a stop that wins the prepared-dispatch edge stops the late run and keeps the task done', async () => {
    const { manager, view } = setUp()
    let resolveDispatch!: (record: AiRunRecord) => void
    manager.prepareRun = jest.fn().mockResolvedValueOnce(makePreparedRun())
    manager.startPreparedRun = jest.fn().mockImplementation(() => new Promise((resolve) => {
      resolveDispatch = resolve
    }))
    const inst = makeInstance()

    const startPromise = view.startInstance(inst)
    await flushPromises()
    expect(inst.state).toBe('running')
    await view.stopInstance(inst)
    resolveDispatch(makeRecord())
    await startPromise

    expect(manager.requestStopForTask).toHaveBeenCalledWith(TASK_PATH)
    expect(inst.state).toBe('done')
  })

  test('a human start of an ai_task instance also fires the AI run', async () => {
    const { manager, view, execution } = setUp()
    manager.startRun.mockResolvedValueOnce(makeRecord())
    const inst = makeInstance()

    await view.startInstance(inst)
    await flushPromises()

    expect(execution.startInstance).toHaveBeenCalledWith(inst)
    expect(manager.startRun).toHaveBeenCalledTimes(1)
    expect(manager.startRun.mock.calls[0][0].path).toBe(TASK_PATH)
    expect(noticeMessages()).toEqual([])
  })

  test('skips silently when an AI run is already active for the task', async () => {
    const { manager, view, execution } = setUp()
    manager.getActiveRunForTask.mockReturnValue(makeRecord())

    await view.startInstance(makeInstance())
    await flushPromises()

    expect(execution.startInstance).toHaveBeenCalledTimes(1)
    expect(manager.startRun).not.toHaveBeenCalled()
    expect(noticeMessages()).toEqual([])
  })

  test('swallows an already-active race from startRun without a Notice', async () => {
    const { manager, view } = setUp()
    manager.startRun.mockRejectedValueOnce(new AiRunAlreadyActiveError(TASK_PATH))

    await view.startInstance(makeInstance())
    await flushPromises()

    expect(manager.startRun).toHaveBeenCalledTimes(1)
    expect(noticeMessages()).toEqual([])
  })

  test('tells the user when another note with the same taskId holds the AI', async () => {
    const { manager, view } = setUp()
    manager.startRun.mockRejectedValueOnce(new AiRunAlreadyActiveError(TASK_PATH, true))

    await view.startInstance(makeInstance())
    await flushPromises()

    expect(manager.startRun).toHaveBeenCalledTimes(1)
    expect(noticeMessages()).toHaveLength(1)
  })

  test('an AI start failure notifies but does not block the human start', async () => {
    const { manager, view, execution } = setUp()
    manager.startRun.mockRejectedValueOnce(new AiBinaryNotFoundError('claude'))

    await expect(view.startInstance(makeInstance())).resolves.toBeUndefined()
    await flushPromises()

    expect(execution.startInstance).toHaveBeenCalledTimes(1)
    const messages = noticeMessages()
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('was not found')
  })

  test('does not fire an AI run for tasks without ai_task config', async () => {
    const { manager, view, execution } = setUp()

    await view.startInstance(makeInstance({}))
    await flushPromises()

    expect(execution.startInstance).toHaveBeenCalledTimes(1)
    expect(manager.startRun).not.toHaveBeenCalled()
  })

  test('does nothing extra when the AI task feature is disabled', async () => {
    const plugin = createPluginStub()
    const { view, execution } = createView(plugin)

    await expect(view.startInstance(makeInstance())).resolves.toBeUndefined()
    await flushPromises()

    expect(execution.startInstance).toHaveBeenCalledTimes(1)
    expect(noticeMessages()).toEqual([])
  })

  test('does not fire the AI run when the human start is refused (future-date guard)', async () => {
    const { manager, view, execution } = setUp()
    // Real contract: the service notices, returns false, and leaves the
    // instance idle. It never rejects.
    execution.startInstance.mockImplementationOnce(async () => false)
    const inst = makeInstance()

    await expect(view.startInstance(inst)).resolves.toBeUndefined()
    await flushPromises()

    expect(inst.state).toBe('idle')
    expect(manager.startRun).not.toHaveBeenCalled()
  })
})

describe('TaskChuteView Obsidian-linked AI routine coupling', () => {
  test('linked recipe preflight failure never starts or owns the target', async () => {
    const { manager, view, execution, mutation } = setUp()
    manager.prepareRun = jest.fn().mockRejectedValueOnce(
      new Error('Recipe markers are corrupt'),
    )
    manager.startPreparedRun = jest.fn()
    const source = makeHumanInstance('CEO review')
    const target = makeLinkedAiInstance('CEO review')
    target.task.frontmatter.recipe = '[[TaskChute/Recipes/Corrupt]]'
    view.taskInstances = [source, target]

    await view.startInstance(source)

    expect(source.state).toBe('running')
    expect(target.state).toBe('idle')
    expect(execution.startInstance).toHaveBeenCalledTimes(1)
    expect(execution.startInstance).toHaveBeenCalledWith(source)
    expect(mutation.duplicateInstance).not.toHaveBeenCalled()
    expect(manager.startPreparedRun).not.toHaveBeenCalled()
  })

  test('does not change the linked target when the AI manager is unavailable', async () => {
    const plugin = createPluginStub()
    const { view, execution, mutation } = createView(plugin)
    const source = makeHumanInstance('CEO review')
    const target = makeLinkedAiInstance('CEO review')
    view.taskInstances = [source, target]

    await view.startInstance(source)
    await flushPromises()

    expect(execution.startInstance).toHaveBeenCalledTimes(1)
    expect(execution.startInstance).toHaveBeenCalledWith(source)
    expect(source.state).toBe('running')
    expect(target.state).toBe('idle')
    expect(mutation.duplicateInstance).not.toHaveBeenCalled()
  })

  test('starting a matching human task starts the first linked AI routine and its run', async () => {
    const { manager, view, execution } = setUp()
    manager.startRun.mockResolvedValueOnce(
      makeRecord({ taskPath: 'TASKS/linked-ai.md', instanceId: 'linked-ai-1' }),
    )
    const source = makeHumanInstance('CEO review')
    const target = makeLinkedAiInstance('CEO review')
    view.taskInstances = [source, target]

    await view.startInstance(source)
    await flushPromises()

    expect(execution.startInstance.mock.calls.map(([inst]) => inst)).toEqual([
      source,
      target,
    ])
    expect(source.state).toBe('running')
    expect(target.state).toBe('running')
    expect(manager.startRun).toHaveBeenCalledTimes(1)
    expect(manager.startRun.mock.calls[0][0].path).toBe('TASKS/linked-ai.md')
  })

  test('reserves a linked past-date start across reload and owns the rematerialized row', async () => {
    const { manager, view, execution } = setUp()
    const source = makeHumanInstance(
      'CEO review',
      'linked-cross-day-source',
    )
    const target = makeLinkedAiInstance('CEO review')
    target.instanceId = 'linked-cross-day-target'
    view.taskInstances = [source, target]
    const reservation: AiTaskStartReservation = {
      taskPath: target.task.path,
      reservationId: Symbol('linked-cross-day'),
    }
    let reserved = false
    manager.prepareRun = jest.fn().mockResolvedValueOnce(
      makePreparedRun(target.task.path),
    )
    manager.reserveTaskStart = jest.fn().mockImplementation(() => {
      reserved = true
      return reservation
    })
    manager.releaseTaskStartReservation = jest.fn((token) => {
      if (token === reservation) reserved = false
    })
    manager.hasTaskRunLifecycle.mockImplementation(
      (taskPath) => taskPath === target.task.path && reserved,
    )
    manager.startPreparedRun = jest.fn(async (_prepared, options, token) => {
      expect(token).toBe(reservation)
      reserved = false
      return makeRecord({
        taskPath: target.task.path,
        instanceId: (
          options as { instanceId?: string } | undefined
        )?.instanceId,
      })
    })
    const runningDelete = jest
      .spyOn(view.runningTasksService, 'deleteByInstanceOrPathStrict')
      .mockResolvedValue(0)
    let rematerialized!: TaskInstance
    execution.startInstance.mockImplementation(async (inst) => {
      inst.state = 'running'
      if (inst === target) {
        inst.startTime = new Date('2026-07-18T09:03:04+09:00')
        rematerialized = {
          ...inst,
          task: { ...inst.task },
          state: 'running',
        }
        view.taskInstances = [source, rematerialized]
        await (
          view as unknown as {
            reconcileInterruptedAiRunTasks(): Promise<void>
          }
        ).reconcileInterruptedAiRunTasks()
      }
      return true
    })

    await view.startInstance(source)

    expect(manager.reserveTaskStart).toHaveBeenCalledWith(target.task.path, 'tc-task-1', undefined)
    expect(manager.claimOrphanedTaskStateReconciliation).toHaveBeenCalled()
    expect(runningDelete).not.toHaveBeenCalled()
    expect(rematerialized.state).toBe('running')
    expect(manager.startPreparedRun).toHaveBeenCalledWith(
      expect.objectContaining({ taskPath: target.task.path }),
      expect.objectContaining({ instanceId: 'linked-cross-day-target' }),
      reservation,
    )
    expect(manager.releaseTaskStartReservation).toHaveBeenCalledWith(
      reservation,
    )
  })

  test('rolls back the rematerialized linked row when prepared dispatch fails', async () => {
    const { manager, view, execution } = setUp()
    const source = makeHumanInstance(
      'CEO review',
      'linked-cross-day-failure-source',
    )
    const target = makeLinkedAiInstance('CEO review')
    target.instanceId = 'linked-cross-day-failure-target'
    view.taskInstances = [source, target]
    const reservation: AiTaskStartReservation = {
      taskPath: target.task.path,
      reservationId: Symbol('linked-cross-day-failure'),
    }
    manager.prepareRun = jest.fn().mockResolvedValueOnce(
      makePreparedRun(target.task.path),
    )
    manager.reserveTaskStart = jest.fn().mockReturnValue(reservation)
    manager.releaseTaskStartReservation = jest.fn()
    manager.startPreparedRun = jest.fn().mockRejectedValueOnce(
      new Error('linked spawn failed after reload'),
    )
    const removeRunningTaskRecord = jest.fn(async () => undefined)
    ;(
      view as unknown as {
        removeRunningTaskRecord: typeof removeRunningTaskRecord
      }
    ).removeRunningTaskRecord = removeRunningTaskRecord
    ;(
      view as unknown as { saveRunningTasksState: jest.Mock }
    ).saveRunningTasksState = jest.fn(async () => undefined)
    let rematerialized!: TaskInstance
    execution.startInstance.mockImplementation(async (inst) => {
      inst.state = 'running'
      if (inst === target) {
        inst.startTime = new Date('2026-07-18T09:03:04+09:00')
        rematerialized = {
          ...inst,
          task: { ...inst.task },
          state: 'running',
        }
        view.taskInstances = [source, rematerialized]
        view.currentInstance = rematerialized
      }
      return true
    })

    await view.startInstance(source)

    expect(rematerialized.state).toBe('idle')
    expect(view.currentInstance).toBeNull()
    expect(removeRunningTaskRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        instanceId: 'linked-cross-day-failure-target',
        taskPath: target.task.path,
      }),
    )
    expect(manager.releaseTaskStartReservation).toHaveBeenCalledWith(
      reservation,
    )
  })

  test('a stop on a rematerialized linked row cancels dispatch and releases its reservation', async () => {
    const { manager, view, execution } = setUp()
    const source = makeHumanInstance(
      'CEO review',
      'linked-cross-day-stop-source',
    )
    const target = makeLinkedAiInstance('CEO review')
    target.instanceId = 'linked-cross-day-stop-target'
    view.taskInstances = [source, target]
    const reservation: AiTaskStartReservation = {
      taskPath: target.task.path,
      reservationId: Symbol('linked-cross-day-stop'),
    }
    manager.prepareRun = jest.fn().mockResolvedValueOnce(
      makePreparedRun(target.task.path),
    )
    manager.reserveTaskStart = jest.fn().mockReturnValue(reservation)
    manager.releaseTaskStartReservation = jest.fn()
    manager.startPreparedRun = jest.fn()
    let rematerialized!: TaskInstance
    execution.startInstance.mockImplementation(async (inst) => {
      inst.state = 'running'
      if (inst === target) {
        inst.startTime = new Date('2026-07-18T09:03:04+09:00')
        rematerialized = {
          ...inst,
          task: { ...inst.task },
          state: 'running',
        }
        view.taskInstances = [source, rematerialized]
        await view.stopInstance(rematerialized)
      }
      return true
    })

    await view.startInstance(source)

    expect(rematerialized.state).toBe('done')
    expect(manager.startPreparedRun).not.toHaveBeenCalled()
    expect(manager.releaseTaskStartReservation).toHaveBeenCalledWith(
      reservation,
    )
  })

  test('duplicates a completed linked target and owns the new running instance', async () => {
    const { manager, view, execution, mutation } = setUp()
    manager.startRun.mockResolvedValueOnce(
      makeRecord({ taskPath: 'TASKS/linked-ai.md', instanceId: 'linked-ai-2' }),
    )
    const source = makeHumanInstance('CEO review')
    const completed = makeLinkedAiInstance('CEO review')
    completed.state = 'done'
    const duplicate = {
      ...completed,
      instanceId: 'linked-ai-2',
      state: 'idle',
      isDuplicate: true,
    } as TaskInstance
    mutation.duplicateInstance.mockImplementationOnce(async () => {
      view.taskInstances.push(duplicate)
      return duplicate
    })
    view.taskInstances = [source, completed]

    await view.startInstance(source)
    await flushPromises()

    expect(mutation.duplicateInstance).toHaveBeenCalledWith(
      completed,
      expect.objectContaining({ returnInstance: true }),
    )
    expect(execution.startInstance.mock.calls.map(([inst]) => inst)).toEqual([
      source,
      duplicate,
    ])
    expect(completed.state).toBe('done')
    expect(duplicate.state).toBe('running')

    manager.getActiveRunForTask.mockReturnValue(
      makeRecord({ id: 'linked-run', taskPath: 'TASKS/linked-ai.md' }),
    )
    await view.stopInstance(source)

    expect(execution.stopInstance).toHaveBeenCalledWith(duplicate, undefined)
    expect(execution.stopInstance).not.toHaveBeenCalledWith(completed, undefined)
  })

  test('materializes a non-due linked candidate without exposing the template instance', async () => {
    const { manager, view, execution, mutation } = setUp()
    manager.startRun.mockResolvedValueOnce(
      makeRecord({ taskPath: 'TASKS/linked-ai.md', instanceId: 'linked-ai-2' }),
    )
    const source = makeHumanInstance('CEO review')
    const candidate = makeLinkedAiInstance('CEO review')
    const duplicate = {
      ...candidate,
      instanceId: 'linked-ai-2',
      state: 'idle',
      isDuplicate: true,
    } as TaskInstance
    mutation.duplicateInstance.mockImplementationOnce(async () => {
      view.taskInstances.push(duplicate)
      return duplicate
    })
    view.taskInstances = [source]
    view.linkedAiTaskCandidates = [candidate]

    await view.startInstance(source)
    await flushPromises()

    expect(mutation.duplicateInstance).toHaveBeenCalledWith(
      candidate,
      expect.objectContaining({
        returnInstance: true,
        suppressNotice: true,
      }),
    )
    expect(execution.startInstance.mock.calls.map(([inst]) => inst)).toEqual([
      source,
      duplicate,
    ])
    expect(candidate.state).toBe('idle')
    expect(view.taskInstances).toEqual([source, duplicate])
  })

  test('rolls back a materialized non-due candidate when its timer start fails', async () => {
    const { manager, view, execution, mutation } = setUp()
    const source = makeHumanInstance('CEO review')
    const candidate = makeLinkedAiInstance('CEO review')
    const duplicate = {
      ...candidate,
      instanceId: 'linked-ai-failed-start',
      state: 'idle',
      isDuplicate: true,
    } as TaskInstance
    mutation.duplicateInstance.mockImplementationOnce(async () => {
      view.taskInstances.push(duplicate)
      view.tasks.push(duplicate.task)
      return duplicate
    })
    mutation.rollbackDuplicateInstance.mockImplementationOnce(async (inst) => {
      view.taskInstances = view.taskInstances.filter((item) => item !== inst)
      view.tasks = view.tasks.filter((task) => task !== inst.task)
    })
    execution.startInstance
      .mockImplementationOnce(async (inst) => {
        inst.state = 'running'
        return true
      })
      .mockImplementationOnce(async () => false)
    view.taskInstances = [source]
    view.linkedAiTaskCandidates = [candidate]

    await view.startInstance(source)
    await flushPromises()

    expect(mutation.rollbackDuplicateInstance).toHaveBeenCalledWith(duplicate)
    expect(view.taskInstances).toEqual([source])
    expect(view.tasks).toEqual([])
    expect(candidate.state).toBe('idle')
    expect(manager.startRun).not.toHaveBeenCalled()
  })

  test('rolls back the linked timer when the AI manager is disabled during dispatch', async () => {
    const { manager, view, execution } = setUp()
    const plugin = (
      view as unknown as { plugin: TaskChutePluginLike }
    ).plugin
    const source = makeHumanInstance('CEO review')
    const target = makeLinkedAiInstance('CEO review')
    view.taskInstances = [source, target]
    ;(
      view as unknown as {
        removeRunningTaskRecord: () => Promise<void>
        saveRunningTasksState: () => Promise<void>
      }
    ).removeRunningTaskRecord = jest.fn(async () => undefined)
    ;(
      view as unknown as {
        saveRunningTasksState: () => Promise<void>
      }
    ).saveRunningTasksState = jest.fn(async () => undefined)
    execution.startInstance.mockImplementation(async (inst) => {
      inst.state = 'running'
      if (inst === target) {
        plugin.aiTaskManager = undefined
      }
      return true
    })

    await view.startInstance(source)
    await flushPromises()

    expect(target.state).toBe('idle')
    expect(manager.startRun).not.toHaveBeenCalled()
  })

  test('stops the old linked run and rolls back when the manager changes after dispatch', async () => {
    const { manager, view, mutation } = setUp()
    const plugin = (view as unknown as { plugin: TaskChutePluginLike }).plugin
    const source = makeHumanInstance('CEO review')
    const target = makeLinkedAiInstance('CEO review')
    target.state = 'done'
    const duplicate = {
      ...target,
      instanceId: 'linked-ai-replaced-manager',
      state: 'idle',
      isDuplicate: true,
    } as TaskInstance
    mutation.duplicateInstance.mockImplementationOnce(async () => {
      view.taskInstances.push(duplicate)
      return duplicate
    })
    view.taskInstances = [source, target]
    manager.prepareRun = jest.fn().mockResolvedValueOnce(
      makePreparedRun('TASKS/linked-ai.md'),
    )
    manager.startPreparedRun = jest.fn().mockImplementationOnce(async () => {
      plugin.aiTaskManager = createManagerStub() as unknown as typeof plugin.aiTaskManager
      return makeRecord({ taskPath: 'TASKS/linked-ai.md' })
    })
    ;(
      view as unknown as {
        removeRunningTaskRecord: jest.Mock
        saveRunningTasksState: jest.Mock
      }
    ).removeRunningTaskRecord = jest.fn(async () => undefined)
    ;(
      view as unknown as { saveRunningTasksState: jest.Mock }
    ).saveRunningTasksState = jest.fn(async () => undefined)

    await view.startInstance(source)

    expect(manager.startPreparedRun).toHaveBeenCalledTimes(1)
    expect(manager.requestStopForTask).toHaveBeenCalledWith('TASKS/linked-ai.md')
    expect(mutation.rollbackDuplicateInstance).toHaveBeenCalledWith(duplicate)
    expect(duplicate.state).toBe('idle')
    expect(target.state).toBe('done')
  })

  test.each(['idle', 'running'] as const)('a failed linked dispatch rolls back the reloaded row, not one still in use (%s)', async state => {
    const { manager, view, execution, mutation } = setUp()
    const source = makeHumanInstance('CEO review')
    const target = makeLinkedAiInstance('CEO review')
    target.state = 'done'
    const duplicate: TaskInstance = { ...target, instanceId: 'linked-ai-reloaded', state: 'idle', isDuplicate: true }
    const reloaded: TaskInstance = { ...duplicate, state: 'running' }
    mutation.duplicateInstance.mockImplementationOnce(async () => {
      view.taskInstances.push(duplicate)
      return duplicate
    })
    view.taskInstances = [source, target]
    execution.startInstance.mockImplementation(async inst => {
      inst.state = 'running'
      if (inst === duplicate) view.taskInstances = [source, target, reloaded]
      return true
    })
    manager.prepareRun = jest.fn().mockResolvedValueOnce(makePreparedRun('TASKS/linked-ai.md'))
    manager.startPreparedRun = jest.fn().mockRejectedValueOnce(new Error('dispatch failed'))
    view.removeRunningTaskRecord = jest.fn(async () => state === 'idle' ? 1 : 0)

    await view.startInstance(source)

    expect(reloaded.state).toBe(state)
    expect(mutation.rollbackDuplicateInstance.mock.calls).toEqual(state === 'idle' ? [[reloaded]] : [])
  })

  test('stopping the source task stops the AI instance and its terminal run', async () => {
    const { manager, view, execution } = setUp()
    manager.startRun.mockResolvedValueOnce(
      makeRecord({ taskPath: 'TASKS/linked-ai.md', instanceId: 'linked-ai-1' }),
    )
    const source = makeHumanInstance('Daily CEO review')
    const target = makeLinkedAiInstance('CEO review', 'contains')
    view.taskInstances = [source, target]

    await view.startInstance(source)
    await flushPromises()
    manager.getActiveRunForTask.mockReturnValue(
      makeRecord({ id: 'linked-run', taskPath: 'TASKS/linked-ai.md' }),
    )

    await view.stopInstance(source)

    expect(execution.stopInstance).toHaveBeenCalledWith(source, undefined)
    expect(execution.stopInstance).toHaveBeenCalledWith(target, undefined)
    expect(target.state).toBe('done')
    expect(manager.requestStopForTask).toHaveBeenCalledWith('TASKS/linked-ai.md', expect.objectContaining({ evenIfRenamed: true }))
    expect(manager.stopRun).toHaveBeenCalledWith('linked-run')
  })

  test('does not recursively launch a linked routine when an AI task starts', async () => {
    const { manager, view, execution } = setUp()
    manager.startRun.mockResolvedValue(makeRecord())
    const source = makeLinkedAiInstance('CEO review')
    const otherTarget = makeLinkedAiInstance('Linked AI')
    otherTarget.instanceId = 'linked-ai-2'
    otherTarget.task.path = 'TASKS/linked-ai-2.md'
    view.taskInstances = [source, otherTarget]

    await view.startInstance(source)
    await flushPromises()

    expect(execution.startInstance).toHaveBeenCalledTimes(1)
    expect(otherTarget.state).toBe('idle')
  })
})

describe('TaskChuteView stop button coupling', () => {
  function makeRunningInstance(): TaskInstance {
    const inst = makeInstance()
    inst.state = 'running'
    return inst
  }

  test('a human stop kills the active AI run for the task path', async () => {
    const { manager, view, execution } = setUp()
    manager.getActiveRunForTask.mockReturnValue(makeRecord({ id: 'ai-run-42' }))
    const inst = makeRunningInstance()

    await view.stopInstance(inst)

    expect(execution.stopInstance).toHaveBeenCalledWith(inst, undefined)
    expect(manager.getActiveRunForTask).toHaveBeenCalledWith(TASK_PATH)
    expect(manager.stopRun).toHaveBeenCalledWith('ai-run-42')
  })

  test('a stop leaves a run that replaced its own during the timer write', async () => {
    const { manager, view, execution } = setUp()
    const inst = makeRunningInstance()
    manager.getActiveRunForTask.mockReturnValue(makeRecord())
    execution.stopInstance.mockImplementationOnce(async () => {
      manager.getActiveRunForTask.mockReturnValue(makeRecord({ id: 'replacement' }))
      inst.state = 'done'
      return true
    })
    await view.stopInstance(inst)
    expect(manager.requestStopForTask).not.toHaveBeenCalled()
    expect(manager.stopRun).not.toHaveBeenCalled()
  })

  test.each(['stop', 'reset', 'delete'])('a run registered during the timer write of a %s also stops', async action => {
    const { manager, view, execution, mutation } = setUp()
    stubResetInternals(view)
    const inst = makeRunningInstance()
    const register = async () => {
      manager.getActiveRunForTask.mockReturnValue(makeRecord({ id: 'late' }))
      inst.state = 'done'
      return true
    }
    execution.stopInstance.mockImplementationOnce(register)
    mutation.deleteInstance.mockImplementationOnce(register)
    view.saveRunningTasksState = async () => { await register() }
    if (action === 'stop') await view.stopInstance(inst)
    if (action === 'reset') await view['resetTaskToIdle'](inst)
    if (action === 'delete') await view['deleteInstance'](inst)
    expect(manager.stopRun.mock.calls).toEqual([['late']])
  })

  test('a human stop without an active AI run leaves the manager alone', async () => {
    const { manager, view } = setUp()

    await view.stopInstance(makeRunningInstance())

    expect(manager.stopRun).not.toHaveBeenCalled()
  })

  test('a human stop works when the feature is disabled', async () => {
    const plugin = createPluginStub()
    const { view, execution } = createView(plugin)

    await expect(view.stopInstance(makeRunningInstance())).resolves.toBeUndefined()
    expect(execution.stopInstance).toHaveBeenCalledTimes(1)
  })

  describe('a refused stop', () => {
    const start = new Date(2026, 11, 22, 9, 0)
    const later = new Date(2026, 11, 22, 9, 30)

    function setUpRefusedStop(savedStart: Date | 'none' | 'unreadable') {
      const { view, execution } = setUp()
      const inst = { ...makeRunningInstance(), startTime: start }
      view.taskInstances = [inst]
      execution.stopInstance.mockResolvedValue(false)
      const records = savedStart instanceof Date
        ? [{ date: view.getCurrentDateString(), taskTitle: 'ai-task', taskPath: TASK_PATH,
          startTime: savedStart.toISOString(), instanceId: inst.instanceId }]
        : []
      const { runningTasksService } = view
      jest.spyOn(runningTasksService, 'findByInstanceOrPathStrict').mockImplementation(async () => {
        if (savedStart === 'unreadable') throw new Error('unreadable')
        return records[0]
      })
      const load = jest.spyOn(runningTasksService, 'loadForDate').mockResolvedValue(records)
      const reload = jest.spyOn(view, 'reloadTasksAndRestore').mockResolvedValue()
      return { view, inst, load, reload }
    }

    test.each([
      ['another view stopped the timer', 'none', 1],
      ['another view started it again', later, 1],
      ['the timer is still saved', start, 0],
      ['the timer file cannot be read', 'unreadable', 0],
    ] as const)('when %s', async (_, savedStart, reloads) => {
      const { view, inst, reload } = setUpRefusedStop(savedStart)
      await view.stopInstance(inst)
      expect(reload).toHaveBeenCalledTimes(reloads)
    })

    test('does not reload for a second click while the first stop is finishing', async () => {
      const { view, inst, load, reload } = setUpRefusedStop('none')
      load.mockImplementation(async () => {
        inst.state = 'done'
        return []
      })
      await view.stopInstance(inst)
      expect(reload).not.toHaveBeenCalled()
    })

    test('does not reload for a timer that is not on this screen', async () => {
      const { view, inst, reload } = setUpRefusedStop('none')
      view.taskInstances = []
      await view.stopInstance(inst)
      expect(reload).not.toHaveBeenCalled()
    })
  })

  test('a no-op human stop (instance not running) leaves the AI run alone', async () => {
    const { manager, view, execution } = setUp()
    manager.getActiveRunForTask.mockReturnValue(makeRecord())
    // Real contract: stopping a non-running instance is a no-op that
    // resolves false. It never rejects.
    const inst = makeInstance()

    await expect(view.stopInstance(inst)).resolves.toBeUndefined()

    expect(execution.stopInstance).toHaveBeenCalledTimes(1)
    expect(inst.state).toBe('idle')
    expect(manager.stopRun).not.toHaveBeenCalled()
  })
})

describe('AI run tab close coupling back to TaskChute', () => {
  const requestTaskStop = (view: TaskChuteView, record: AiRunRecord): void => {
    ;(view as unknown as {
      handleAiRunStopAndClose(record: AiRunRecord): void
    }).handleAiRunStopAndClose(record)
  }

  test('stops the originating running instance by instanceId', async () => {
    const { view, execution } = setUp()
    const origin = makeInstance()
    origin.instanceId = 'origin-instance'
    origin.state = 'running'
    const sibling = makeInstance()
    sibling.instanceId = 'sibling-instance'
    sibling.state = 'running'
    view.taskInstances = [sibling, origin]

    requestTaskStop(
      view,
      makeRecord({ instanceId: 'origin-instance', taskPath: TASK_PATH }),
    )
    await flushPromises()

    expect(execution.stopInstance).toHaveBeenCalledWith(origin, undefined)
    expect(origin.state).toBe('done')
    expect(sibling.state).toBe('running')
  })

  test('falls back to the running task path when instanceId is stale', async () => {
    const { view, execution } = setUp()
    const inst = makeInstance()
    inst.instanceId = 'current-instance'
    inst.state = 'running'
    view.taskInstances = [inst]

    requestTaskStop(
      view,
      makeRecord({ instanceId: 'stale-instance', taskPath: TASK_PATH }),
    )
    await flushPromises()

    expect(execution.stopInstance).toHaveBeenCalledWith(inst, undefined)
  })

  test('completes a previous-day timer from its persisted record when today is displayed', async () => {
    const { view, execution } = setUp()
    view.currentDate = new Date(2026, 6, 19)
    view.taskInstances = [makeHumanInstance('Today task')]
    const persistedStartedAt = '2026-07-18T09:14:28.784Z'
    const lookup = jest
      .spyOn(view.runningTasksService, 'findByInstanceOrPathStrict')
      .mockResolvedValue({
        date: '2026-07-18',
        taskTitle: 'AI memory update',
        taskPath: TASK_PATH,
        taskId: 'tc-ai-memory',
        instanceId: 'previous-day-instance',
        startTime: persistedStartedAt,
        slotKey: '18:00-0:00',
        isRoutine: true,
      })

    requestTaskStop(
      view,
      makeRecord({
        instanceId: 'previous-day-instance',
        taskPath: TASK_PATH,
        startedAt: new Date(persistedStartedAt).getTime(),
      }),
    )
    await flushPromises()

    expect(lookup).toHaveBeenCalledWith({
      instanceId: 'previous-day-instance',
      taskPath: TASK_PATH,
    })
    expect(execution.stopInstance).toHaveBeenCalledWith(
      expect.objectContaining({
        instanceId: 'previous-day-instance',
        state: 'done',
        startTime: new Date(persistedStartedAt),
        task: expect.objectContaining({
          path: TASK_PATH,
          taskId: 'tc-ai-memory',
          name: 'AI memory update',
        }),
      }),
      undefined,
    )
  })

  test.each(['request', 'tab'])('stopping a previous-day AI routine leaves today’s matching task running (%s)', async (via) => {
    const plugin = createPluginStub()
    const { view, execution } = createView(plugin)
    view.app = plugin.app
    view.currentDate = new Date(2026, 6, 19)
    const human = makeHumanInstance('Draft')
    human.state = 'running'
    view.taskInstances = [human]
    const record = {
      date: '2026-07-18', taskTitle: 'Previous routine', taskPath: TASK_PATH, isRoutine: true,
      instanceId: 'previous', startTime: '2026-07-18T09:14:28.784Z',
    }
    const project = makeTaskFile('PROJECTS/Atlas.md', 'Atlas')
    const file = makeTaskFile()
    jest.spyOn(plugin.app.vault, 'getAbstractFileByPath').mockImplementation(path =>
      path === TASK_PATH ? file : path === project.path ? project : null)
    jest.spyOn(plugin.app.vault, 'read').mockResolvedValue([
      '---', 'ai_task: true', 'isRoutine: true', 'project_path: PROJECTS/Atlas.md',
      'obsidian_sync: { enabled: true, taskTitle: Draft, matchType: exact }', '---', '',
    ].join('\n'))
    if (via === 'request') {
      jest.spyOn(view.runningTasksService, 'loadAll').mockResolvedValue([record])
      await view.stopTaskTimersForRequest(TASK_PATH)
    } else {
      jest.spyOn(view.runningTasksService, 'findByInstanceOrPathStrict').mockResolvedValue(record)
      await view['stopTaskForAiRunClose'](makeRecord({ instanceId: record.instanceId, taskPath: TASK_PATH }))
    }
    expect(human.state).toBe('running')
    expect(execution.stopInstance).toHaveBeenCalledTimes(1)
    const stopped = execution.stopInstance.mock.calls[0][0]
    expect(stopped.task).toMatchObject({ name: record.taskTitle, projectPath: project.path })
    expect(stopped.task.frontmatter).not.toHaveProperty('obsidian_sync')
  })

  test('does not stop an idle or unrelated task', async () => {
    const { view, execution } = setUp()
    const idle = makeInstance()
    idle.state = 'idle'
    view.taskInstances = [idle]

    requestTaskStop(view, makeRecord({ instanceId: idle.instanceId }))
    await flushPromises()

    expect(execution.stopInstance).not.toHaveBeenCalled()
  })
})

describe('interrupted AI run timer reconciliation', () => {
  const reconcile = async (view: TaskChuteView): Promise<void> => {
    await (view as unknown as {
      reconcileInterruptedAiRunTasks(): Promise<void>
    }).reconcileInterruptedAiRunTasks()
  }

  const stubInterruptedCleanup = (view: TaskChuteView) => {
    const runningTasksDelete = jest
      .spyOn(view.runningTasksService, 'deleteByInstanceOrPathStrict')
      .mockImplementation(async (_options, beforeDelete) => {
        await beforeDelete?.()
        return 1
      })
    const removeTaskLogForInstanceOnDate = jest
      .spyOn(view, 'removeTaskLogForInstanceOnDate')
      .mockResolvedValue(undefined)
    return {
      runningTasksDelete,
      removeTaskLogForInstanceOnDate,
    }
  }

  test('silently resets a restored timer to idle and only then completes the marker', async () => {
    const { manager, view, execution } = setUp()
    const cleanup = stubInterruptedCleanup(view)
    const record = makeRecord({ status: 'interrupted' })
    const inst = makeInstance()
    inst.state = 'running'
    inst.startTime = new Date('2026-07-17T08:00:00')
    inst.stopTime = new Date('2026-07-17T09:00:00')
    view.taskInstances = [inst]
    view.currentInstance = inst
    manager.getRuns.mockReturnValue([record])
    manager.claimInterruptedTaskStateReconciliation.mockReturnValue(true)

    const reconciliation = reconcile(view)
    expect(manager.completeInterruptedTaskStateReconciliation).not.toHaveBeenCalled()
    await reconciliation

    expect(execution.stopInstance).not.toHaveBeenCalled()
    expect(inst.state).toBe('idle')
    expect(inst.startTime).toBeUndefined()
    expect(inst.stopTime).toBeUndefined()
    expect(view.currentInstance).toBeNull()
    expect(cleanup.runningTasksDelete).toHaveBeenCalledWith(
      { taskPath: record.taskPath },
      expect.any(Function),
    )
    expect(cleanup.removeTaskLogForInstanceOnDate).toHaveBeenCalledWith(
      inst.instanceId,
      '2026-07-17',
      inst.task.taskId,
      inst.task.path,
    )
    expect(manager.completeInterruptedTaskStateReconciliation).toHaveBeenCalledWith(
      record.id,
    )
    expect(manager.retryInterruptedTaskStateReconciliation).not.toHaveBeenCalled()
  })

  test('re-arms the durable marker when stopping the restored timer fails', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const { manager, view } = setUp()
    const cleanup = stubInterruptedCleanup(view)
    const record = makeRecord({ status: 'interrupted' })
    const inst = makeInstance()
    inst.state = 'running'
    const startedAt = new Date('2026-07-17T08:00:00')
    inst.startTime = startedAt
    view.taskInstances = [inst]
    view.currentInstance = inst
    manager.getRuns.mockReturnValue([record])
    manager.claimInterruptedTaskStateReconciliation.mockReturnValue(true)
    manager.hasTaskRunLifecycle.mockReturnValue(true)
    cleanup.runningTasksDelete.mockRejectedValueOnce(
      new Error('state write failed'),
    )

    await reconcile(view)

    expect(manager.completeInterruptedTaskStateReconciliation).not.toHaveBeenCalled()
    expect(manager.retryInterruptedTaskStateReconciliation).toHaveBeenCalledWith(
      record.id,
    )
    expect(inst.state).toBe('running')
    expect(inst.startTime).toBe(startedAt)
    expect(view.currentInstance).toBe(inst)
    expect(consoleError).toHaveBeenCalled()
    consoleError.mockRestore()
  })

  test('keeps the marker when this leaf cannot see a running timer', async () => {
    const { manager, view, execution } = setUp()
    const record = makeRecord({ status: 'interrupted' })
    view.taskInstances = [makeInstance()]
    manager.getRuns.mockReturnValue([record])
    manager.claimInterruptedTaskStateReconciliation.mockReturnValue(true)

    await reconcile(view)

    expect(execution.stopInstance).not.toHaveBeenCalled()
    expect(
      manager.coordinateInterruptedTaskStateReconciliation,
    ).not.toHaveBeenCalled()
    expect(manager.completeInterruptedTaskStateReconciliation).not.toHaveBeenCalled()
  })

  test('resets an orphaned AI timer when the workspace snapshot is missing', async () => {
    const { manager, view, execution } = setUp()
    const cleanup = stubInterruptedCleanup(view)
    const inst = makeInstance()
    inst.state = 'running'
    inst.startTime = new Date('2026-07-17T08:00:00')
    view.taskInstances = [inst]
    view.currentInstance = inst
    manager.getRuns.mockReturnValue([])
    manager.hasTaskRunLifecycle.mockReturnValue(false)

    await reconcile(view)

    expect(execution.stopInstance).not.toHaveBeenCalled()
    expect(inst.state).toBe('idle')
    expect(inst.startTime).toBeUndefined()
    expect(view.currentInstance).toBeNull()
    expect(cleanup.runningTasksDelete).toHaveBeenCalledTimes(1)
  })

  test('preserves a completion log when another view already removed the running record', async () => {
    const { manager, view } = setUp()
    const cleanup = stubInterruptedCleanup(view)
    cleanup.runningTasksDelete.mockReset().mockResolvedValue(0)
    const inst = makeInstance()
    inst.state = 'running'
    inst.startTime = new Date('2026-07-18T09:14:28.784Z')
    view.taskInstances = [inst]
    view.currentInstance = inst
    manager.getRuns.mockReturnValue([])
    manager.hasTaskRunLifecycle.mockReturnValue(false)

    await reconcile(view)

    expect(inst.state).toBe('idle')
    expect(inst.startTime).toBeUndefined()
    expect(view.currentInstance).toBeNull()
    expect(cleanup.runningTasksDelete).toHaveBeenCalledWith(
      { instanceId: inst.instanceId, taskPath: inst.task.path, legacyPathFallback: true },
      expect.any(Function),
    )
    expect(cleanup.removeTaskLogForInstanceOnDate).not.toHaveBeenCalled()
  })

  test('keeps running AI and human timers that are not orphaned AI runs', async () => {
    const { manager, view } = setUp()
    const cleanup = stubInterruptedCleanup(view)
    const pendingAi = makeInstance()
    pendingAi.state = 'running'
    const human = makeHumanInstance('Human')
    human.state = 'running'
    view.taskInstances = [pendingAi, human]
    manager.getRuns.mockReturnValue([])
    manager.hasTaskRunLifecycle.mockImplementation(
      (taskPath: string) => taskPath === pendingAi.task.path,
    )

    await reconcile(view)

    expect(pendingAi.state).toBe('running')
    expect(human.state).toBe('running')
    expect(cleanup.runningTasksDelete).not.toHaveBeenCalled()
  })

  test('resets every running duplicate owned by one interrupted AI run', async () => {
    const { manager, view } = setUp()
    const cleanup = stubInterruptedCleanup(view)
    const record = makeRecord({ status: 'interrupted' })
    const first = makeInstance()
    first.state = 'running'
    first.startTime = new Date('2026-07-17T08:00:00')
    const second = makeInstance()
    second.instanceId = 'inst-duplicate'
    second.state = 'running'
    second.startTime = new Date('2026-07-17T08:01:00')
    view.taskInstances = [first, second]
    manager.getRuns.mockReturnValue([record])
    manager.claimInterruptedTaskStateReconciliation.mockReturnValue(true)

    await reconcile(view)

    expect(first.state).toBe('idle')
    expect(second.state).toBe('idle')
    expect(cleanup.removeTaskLogForInstanceOnDate).toHaveBeenCalledTimes(2)
    expect(cleanup.runningTasksDelete).toHaveBeenCalledTimes(1)
    expect(cleanup.runningTasksDelete).toHaveBeenCalledWith(
      { taskPath: record.taskPath },
      expect.any(Function),
    )
  })

  test('all mounted views await one interrupted repair and idle their own instances', async () => {
    const plugin = createPluginStub()
    const manager = createManagerStub()
    ;(plugin as { aiTaskManager?: unknown }).aiTaskManager = manager
    const firstView = createView(plugin).view
    const secondView = createView(plugin).view
    const firstCleanup = stubInterruptedCleanup(firstView)
    const secondCleanup = stubInterruptedCleanup(secondView)
    const record = makeRecord({ status: 'interrupted' })
    const firstInstance = makeInstance()
    const secondInstance = makeInstance()
    firstInstance.state = 'running'
    secondInstance.state = 'running'
    firstInstance.startTime = new Date('2026-07-16T23:58:00')
    secondInstance.startTime = new Date('2026-07-16T23:58:00')
    firstView.taskInstances = [firstInstance]
    secondView.taskInstances = [secondInstance]
    manager.getRuns.mockReturnValue([record])

    let finishDelete: (count: number) => void = () => undefined
    firstCleanup.runningTasksDelete.mockImplementationOnce(
      async (_options, beforeDelete) => {
        await beforeDelete?.()
        return await new Promise<number>((resolve) => {
          finishDelete = resolve
        })
      },
    )
    let sharedRepair: Promise<boolean> | undefined
    manager.coordinateInterruptedTaskStateReconciliation.mockImplementation(
      (_runId, _generation, repair) => {
        if (sharedRepair) return sharedRepair
        sharedRepair = repair().then(() => true)
        return sharedRepair
      },
    )

    const firstReconciliation = reconcile(firstView)
    await flushPromises()
    const secondReconciliation = reconcile(secondView)
    await flushPromises()

    expect(firstInstance.state).toBe('idle')
    expect(secondInstance.state).toBe('running')
    expect(firstCleanup.runningTasksDelete).toHaveBeenCalledTimes(1)
    expect(secondCleanup.runningTasksDelete).not.toHaveBeenCalled()
    expect(firstCleanup.removeTaskLogForInstanceOnDate).toHaveBeenCalledWith(
      firstInstance.instanceId,
      '2026-07-16',
      firstInstance.task.taskId,
      firstInstance.task.path,
    )

    finishDelete(1)
    await Promise.all([firstReconciliation, secondReconciliation])

    expect(firstInstance.state).toBe('idle')
    expect(secondInstance.state).toBe('idle')
    expect(firstCleanup.runningTasksDelete).toHaveBeenCalledTimes(1)
    expect(secondCleanup.runningTasksDelete).not.toHaveBeenCalled()
  })

  test('a settled interrupted repair never idles a newer timer of the same task', async () => {
    const { manager, view } = setUp()
    const cleanup = stubInterruptedCleanup(view)
    const interruptedAt = new Date('2026-07-17T09:00:00').getTime()
    const record = makeRecord({
      status: 'interrupted',
      endedAt: interruptedAt,
      instanceId: 'inst-1',
    })
    const instance = makeInstance()
    instance.state = 'running'
    instance.startTime = new Date('2026-07-17T08:00:00')
    view.taskInstances = [instance]
    manager.getRuns.mockReturnValue([record])
    manager.claimInterruptedTaskStateReconciliation.mockReturnValue(true)

    await reconcile(view)
    expect(instance.state).toBe('idle')
    expect(cleanup.runningTasksDelete).toHaveBeenCalledTimes(1)

    manager.coordinateInterruptedTaskStateReconciliation.mockClear()
    manager.hasTaskRunLifecycle.mockReturnValue(true)
    instance.state = 'running'
    instance.startTime = new Date(interruptedAt + 1_000)

    await reconcile(view)

    expect(instance.state).toBe('running')
    expect(
      manager.coordinateInterruptedTaskStateReconciliation,
    ).not.toHaveBeenCalled()
    expect(cleanup.runningTasksDelete).toHaveBeenCalledTimes(1)
  })

  test('all mounted views await one orphan repair and idle their own instances', async () => {
    const plugin = createPluginStub()
    const manager = createManagerStub()
    ;(plugin as { aiTaskManager?: unknown }).aiTaskManager = manager
    const firstView = createView(plugin).view
    const secondView = createView(plugin).view
    const firstCleanup = stubInterruptedCleanup(firstView)
    const secondCleanup = stubInterruptedCleanup(secondView)
    const firstInstance = makeInstance()
    const secondInstance = makeInstance()
    firstInstance.state = 'running'
    secondInstance.state = 'running'
    firstInstance.startTime = new Date('2026-07-17T08:00:00')
    secondInstance.startTime = new Date('2026-07-17T08:00:00')
    firstView.taskInstances = [firstInstance]
    secondView.taskInstances = [secondInstance]
    manager.getRuns.mockReturnValue([])
    manager.hasTaskRunLifecycle.mockReturnValue(false)

    let finishDelete: (count: number) => void = () => undefined
    firstCleanup.runningTasksDelete.mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          finishDelete = resolve
        }),
    )
    let sharedRepair: Promise<boolean> | undefined
    manager.coordinateOrphanedTaskStateReconciliation.mockImplementation(
      (_taskPath, _owner, repair) => {
        if (sharedRepair) return sharedRepair
        sharedRepair = repair().then(() => true)
        return sharedRepair
      },
    )

    const firstReconciliation = reconcile(firstView)
    await flushPromises()
    const secondReconciliation = reconcile(secondView)
    await flushPromises()

    expect(firstInstance.state).toBe('idle')
    expect(secondInstance.state).toBe('running')
    expect(firstCleanup.runningTasksDelete).toHaveBeenCalledTimes(1)
    expect(secondCleanup.runningTasksDelete).not.toHaveBeenCalled()

    finishDelete(1)
    await Promise.all([firstReconciliation, secondReconciliation])

    expect(firstInstance.state).toBe('idle')
    expect(secondInstance.state).toBe('idle')
    expect(firstCleanup.runningTasksDelete).toHaveBeenCalledTimes(1)
    expect(secondCleanup.runningTasksDelete).not.toHaveBeenCalled()
  })

  test('runs reconciliation only after reload restored task instances', async () => {
    const { view } = setUp()
    const order: string[] = []
    let finishReconciliation: () => void = () => undefined
    ;(
      view as unknown as {
        taskReloadCoordinator: {
          reloadTasksAndRestore(): Promise<void>
        }
        reconcileInterruptedAiRunTasks(): Promise<void>
      }
    ).taskReloadCoordinator = {
      reloadTasksAndRestore: jest.fn(async () => {
        order.push('reload')
      }),
    }
    ;(
      view as unknown as { reconcileInterruptedAiRunTasks(): Promise<void> }
    ).reconcileInterruptedAiRunTasks = jest.fn(() => {
      order.push('reconcile')
      return new Promise<void>((resolve) => {
        finishReconciliation = resolve
      })
    })

    let settled = false
    const reload = view
      .reloadTasksAndRestore({ runBoundaryCheck: true })
      .then(() => {
        settled = true
      })
    await flushPromises()

    expect(order).toEqual(['reload', 'reconcile'])
    expect(settled).toBe(false)
    finishReconciliation()
    await reload
    expect(settled).toBe(true)
  })
})

describe('TaskChuteView reset-to-idle coupling', () => {
  const asResetCapable = (view: TaskChuteView) =>
    view as unknown as { resetTaskToIdle(inst: TaskInstance): Promise<void> }

  test('resetting a running ai_task instance to idle stops the active AI run', async () => {
    const { manager, view } = setUp()
    stubResetInternals(view)
    manager.getActiveRunForTask.mockReturnValue(makeRecord({ id: 'ai-run-7' }))
    const inst = makeInstance()
    inst.state = 'running'

    await asResetCapable(view).resetTaskToIdle(inst)

    expect(inst.state).toBe('idle')
    expect(manager.stopRun).toHaveBeenCalledWith('ai-run-7')
  })

  test('resetting a done instance leaves the AI run alone', async () => {
    const { manager, view } = setUp()
    stubResetInternals(view)
    manager.getActiveRunForTask.mockReturnValue(makeRecord())
    const inst = makeInstance()
    inst.state = 'done'

    await asResetCapable(view).resetTaskToIdle(inst)

    expect(manager.stopRun).not.toHaveBeenCalled()
  })

  test('resetting a running human source resets its linked AI too and allows a later retrigger', async () => {
    const { manager, view, execution } = setUp()
    stubResetInternals(view)
    manager.startRun.mockResolvedValue(makeRecord({ taskPath: 'TASKS/linked-ai.md' }))
    const source = makeHumanInstance('CEO review')
    const target = makeLinkedAiInstance('CEO review')
    view.taskInstances = [source, target]

    await view.startInstance(source)
    await asResetCapable(view).resetTaskToIdle(source)

    // The linked pair moves together (#183): the AI run is stopped and its
    // timer goes back to idle with the human task.
    expect(execution.stopInstance).toHaveBeenCalledWith(target, undefined)
    expect(target.state).toBe('idle')
    expect(source.state).toBe('idle')

    // Resetting clears coordinator ownership, so the same source can trigger
    // the link again.
    await view.startInstance(source)
    expect(execution.startInstance.mock.calls.filter(([inst]) => inst === target)).toHaveLength(2)
  })
})

describe('TaskChuteView delete coupling', () => {
  const asDeleteCapable = (view: TaskChuteView) =>
    view as unknown as {
      deleteTask(inst: TaskInstance): Promise<void>
      deleteInstance(inst: TaskInstance): Promise<void>
    }

  test('deleting a running ai_task instance stops the active AI run', async () => {
    const { manager, view, mutation } = setUp()
    manager.getActiveRunForTask.mockReturnValue(makeRecord({ id: 'ai-run-9' }))
    const inst = makeInstance()
    inst.state = 'running'

    await asDeleteCapable(view).deleteTask(inst)

    expect(mutation.deleteTask).toHaveBeenCalledWith(inst)
    expect(manager.stopRun).toHaveBeenCalledWith('ai-run-9')
  })

  test('deleting a running instance (single occurrence) stops the active AI run', async () => {
    const { manager, view, mutation } = setUp()
    manager.getActiveRunForTask.mockReturnValue(makeRecord({ id: 'ai-run-10' }))
    const inst = makeInstance()
    inst.state = 'running'

    await asDeleteCapable(view).deleteInstance(inst)

    expect(mutation.deleteInstance).toHaveBeenCalledWith(inst)
    expect(manager.stopRun).toHaveBeenCalledWith('ai-run-10')
  })

  test('deleting an idle instance leaves the AI run alone', async () => {
    const { manager, view } = setUp()
    manager.getActiveRunForTask.mockReturnValue(makeRecord())

    await asDeleteCapable(view).deleteTask(makeInstance())

    expect(manager.stopRun).not.toHaveBeenCalled()
  })

  test('a failed running-source deletion leaves its linked AI run alone', async () => {
    const { manager, view, mutation, execution } = setUp()
    const source = makeHumanInstance('CEO review')
    source.state = 'running'
    const target = makeLinkedAiInstance('CEO review')
    target.state = 'running'
    view.taskInstances = [source, target]
    mutation.deleteTask.mockResolvedValueOnce(false)

    await asDeleteCapable(view).deleteTask(source)

    expect(execution.stopInstance).not.toHaveBeenCalled()
    expect(manager.stopRun).not.toHaveBeenCalled()
  })

  test('deleting a running human source stops its owned linked AI instance', async () => {
    const { manager, view, execution, mutation } = setUp()
    manager.startRun.mockResolvedValue(makeRecord({ taskPath: 'TASKS/linked-ai.md' }))
    const source = makeHumanInstance('CEO review')
    const target = makeLinkedAiInstance('CEO review')
    view.taskInstances = [source, target]

    await view.startInstance(source)
    await asDeleteCapable(view).deleteTask(source)

    expect(execution.stopInstance).toHaveBeenCalledWith(target, undefined)
    expect(target.state).toBe('done')
    // The pair is deleted together (#183).
    expect(mutation.deleteTask).toHaveBeenCalledWith(target)
  })
})

describe('TaskChuteView two-way link sync (#183)', () => {
  const asCapable = (view: TaskChuteView) =>
    view as unknown as {
      resetTaskToIdle(inst: TaskInstance): Promise<void>
      deleteTask(inst: TaskInstance): Promise<void>
      handleAiRunStopAndClose(record: AiRunRecord): void
      reconcileInterruptedAiRunTasks(): Promise<void>
      watchLinkedAiRunExits(): void
    }

  const linkedPair = (state: TaskInstance['state']) => {
    const source = makeHumanInstance('CEO review')
    const target = makeLinkedAiInstance('CEO review')
    source.state = state
    target.state = state
    return { source, target }
  }

  test('starting the AI task starts its human task too', async () => {
    const { manager, view, execution } = setUp()
    manager.startRun.mockResolvedValue(
      makeRecord({ taskPath: 'TASKS/linked-ai.md', instanceId: 'linked-ai-1' }),
    )
    const { source, target } = linkedPair('idle')
    view.taskInstances = [source, target]

    await view.startInstance(target)

    expect(execution.startInstance).toHaveBeenCalledWith(source)
    expect(source.state).toBe('running')
    expect(target.state).toBe('running')
  })

  test('stopping the AI task finishes its human task', async () => {
    const { view } = setUp()
    const { source, target } = linkedPair('running')
    view.taskInstances = [source, target]

    await view.stopInstance(target)

    expect(target.state).toBe('done')
    expect(source.state).toBe('done')
  })

  test('closing the AI run with × finishes the human task too', async () => {
    const { view } = setUp()
    const { source, target } = linkedPair('running')
    view.taskInstances = [source, target]

    asCapable(view).handleAiRunStopAndClose(
      makeRecord({ instanceId: 'linked-ai-1', taskPath: 'TASKS/linked-ai.md' }),
    )
    await flushPromises()

    expect(target.state).toBe('done')
    expect(source.state).toBe('done')
  })

  test.each([
    ['the AI task', 'target'],
    ['the human task', 'source'],
  ] as const)('resetting %s from done resets the other as well', async (_label, side) => {
    const { view } = setUp()
    stubResetInternals(view)
    const pair = linkedPair('done')
    view.taskInstances = [pair.source, pair.target]

    await asCapable(view).resetTaskToIdle(pair[side])

    expect(pair.source.state).toBe('idle')
    expect(pair.target.state).toBe('idle')
  })

  test.each([
    ['the AI task', 'target', 'source'],
    ['the human task', 'source', 'target'],
  ] as const)('of two routines, deleting %s deletes the other as well', async (_label, side, other) => {
    const { view, mutation } = setUp()
    const pair = linkedPair('done')
    pair.source.task.isRoutine = true
    view.taskInstances = [pair.source, pair.target]

    await asCapable(view).deleteTask(pair[side])

    expect(mutation.deleteTask).toHaveBeenCalledWith(pair[side])
    expect(mutation.deleteTask).toHaveBeenCalledWith(pair[other])
  })

  test.each([
    ['the AI task leaves the human task', 'target', ['target']],
    ['the human task deletes the AI task as well', 'source', ['source', 'target']],
  ] as const)('of a human task that is not a routine and its AI, deleting %s', async (_label, side, deleted) => {
    const { view, mutation } = setUp()
    const pair = linkedPair('done')
    view.taskInstances = [pair.source, pair.target]

    await asCapable(view).deleteTask(pair[side])

    expect(mutation.deleteTask.mock.calls).toEqual(deleted.map((name) => [pair[name]]))
  })

  test('an interrupted linked run finishes both tasks instead of resetting them', async () => {
    const { manager, view, execution } = setUp()
    const { source, target } = linkedPair('running')
    view.taskInstances = [source, target]
    manager.getRuns.mockReturnValue([
      makeRecord({
        status: 'interrupted',
        instanceId: 'linked-ai-1',
        taskPath: 'TASKS/linked-ai.md',
      }),
    ])
    manager.claimInterruptedTaskStateReconciliation.mockReturnValue(true)

    await asCapable(view).reconcileInterruptedAiRunTasks()

    expect(execution.stopInstance).toHaveBeenCalledWith(target, undefined)
    expect(target.state).toBe('done')
    expect(source.state).toBe('done')
  })

  describe('the timer of a linked run that ended', () => {
    const RUN = { id: 'settled-run', instanceId: 'linked-ai-1', taskPath: 'TASKS/linked-ai.md' }
    const date = '2026-07-15'
    const startTime = new Date(2026, 6, 15, 9)

    const board = (caller: string) => {
      const { manager, view } = setUp()
      const saved: { disk: string; failing?: 'read' | 'write' } = { disk: '' }
      Object.assign(view.app.vault.adapter, {
        exists: async () => true,
        read: async () => {
          if (saved.failing === 'read') throw new Error('locked')
          return saved.disk
        },
        write: async (_path: string, data: string) => {
          if (saved.failing === 'write') throw new Error('locked')
          saved.disk = data
        },
      })
      Object.assign(view.app.vault, {
        getAbstractFileByPath: (path: string) => makeTaskFile(path),
        read: async () => saved.disk,
      })
      Object.assign(view, { taskExecutionService: new TaskExecutionService(view) })
      const logged = jest.spyOn(view.executionLogService, 'saveTaskLog').mockResolvedValue(undefined)
      view.getCurrentDateString = () => date
      const { source, target } = linkedPair('running')
      const record = (inst: TaskInstance) => ({
        date, instanceId: inst.instanceId, taskPath: inst.task.path, taskTitle: inst.task.name, startTime: startTime.toISOString(),
      })
      saved.disk = JSON.stringify([record(source), record(target)])
      const load = () => {
        view.taskInstances = [source, target].map(inst => ({ ...inst, date, startTime }))
      }
      load()
      const run = makeRecord({ ...RUN, id: `settled-${caller}-${Math.random()}` })
      let pending = caller === 'interrupted'
      manager.claimInterruptedTaskStateReconciliation.mockImplementation(() => pending)
      manager.completeInterruptedTaskStateReconciliation.mockImplementation(() => { pending = false })
      manager.hasTaskRunLifecycle.mockImplementation(() => caller !== 'orphaned')
      if (caller === 'interrupted') manager.getRuns.mockReturnValue([{ ...run, status: 'interrupted' }])
      const settle = async () => {
        if (caller !== 'exited') return asCapable(view).reconcileInterruptedAiRunTasks()
        asCapable(view).watchLinkedAiRunExits()
        const listener = manager.onChange.mock.calls[0][0]
        listener(run)
        listener({ ...run, status: 'succeeded', endedAt: Date.now() })
        for (let i = 0; i < 5; i++) await flushPromises()
      }
      return {
        view, saved, load, settle,
        states: () => view.taskInstances.map(inst => inst.state),
        timers: () => (JSON.parse(saved.disk) as unknown[]).length,
        logs: () => logged.mock.calls.map(([inst]) => inst.instanceId),
        isPending: () => pending,
      }
    }

    let consoleError: jest.SpyInstance
    beforeEach(() => { consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined) })
    afterEach(() => consoleError.mockRestore())

    test.each(['interrupted', 'orphaned', 'exited'])('is finished once (%s)', async caller => {
      const on = board(caller)
      await on.settle()
      expect([on.states(), on.timers(), on.logs()]).toEqual([['done', 'done'], 0, ['linked-ai-1', 'human-1']])
    })

    test.each([
      ['interrupted', 'write'],
      ['interrupted', 'read'],
      ['orphaned', 'write'],
      ['exited', 'write'],
    ] as const)('stays running while its file fails (%s, %s)', async (caller, failing) => {
      const on = board(caller)
      on.saved.failing = failing
      await on.settle()
      expect([on.states(), on.timers(), on.logs()]).toEqual([['running', 'running'], 2, []])
      expect(on.isPending()).toBe(caller === 'interrupted')
    })

    test.each(['interrupted', 'orphaned'])('is finished by a reload once its file works again (%s)', async caller => {
      const on = board(caller)
      on.saved.failing = 'write'
      await on.settle()
      on.saved.failing = undefined
      on.load()
      await on.settle()
      await on.settle()
      expect([on.states(), on.timers(), on.logs()]).toEqual([['done', 'done'], 0, ['linked-ai-1', 'human-1']])
      expect(on.isPending()).toBe(false)
    })

    test.each(['interrupted', 'orphaned'])('is not settled again after another view removed it (%s)', async caller => {
      const on = board(caller)
      const [, ai] = JSON.parse(on.saved.disk) as Array<{ instanceId: string }>
      on.saved.disk = JSON.stringify([{ ...ai, date: '2026-07-14' }, { ...ai, instanceId: 'linked-ai-2' }])
      const stop = jest.spyOn(on.view['taskExecutionService'], 'stopInstance')
      await on.settle()
      await on.settle()
      expect(stop).toHaveBeenCalledTimes(1)
      expect([on.view.taskInstances[1].state, on.logs(), on.isPending()]).toEqual(['done', [], false])
    })
  })

  test('a linked run whose process ends on its own finishes both tasks', async () => {
    const { manager, view } = setUp()
    const { source, target } = linkedPair('running')
    view.taskInstances = [source, target]
    asCapable(view).watchLinkedAiRunExits()
    const listener = manager.onChange.mock.calls[0]?.[0]
    if (!listener) throw new Error('watchLinkedAiRunExits did not subscribe')
    const record = makeRecord({
      id: 'exit-run',
      instanceId: 'linked-ai-1',
      taskPath: 'TASKS/linked-ai.md',
    })

    listener(record)
    listener({ ...record, status: 'succeeded', endedAt: Date.now() })
    await flushPromises()

    expect(target.state).toBe('done')
    expect(source.state).toBe('done')
  })

  test('an unlinked run ending on its own leaves its timer running', async () => {
    const { manager, view, execution } = setUp()
    const inst = makeInstance()
    inst.state = 'running'
    view.taskInstances = [inst]
    asCapable(view).watchLinkedAiRunExits()
    const listener = manager.onChange.mock.calls[0]?.[0]
    if (!listener) throw new Error('watchLinkedAiRunExits did not subscribe')
    const record = makeRecord({ id: 'lonely-run', instanceId: 'inst-1' })

    listener(record)
    listener({ ...record, status: 'succeeded', endedAt: Date.now() })
    await flushPromises()

    expect(execution.stopInstance).not.toHaveBeenCalled()
    expect(inst.state).toBe('running')
  })
})

describe('Restart AI terminals stops the AI tasks first (LEV-405)', () => {
  const stopForRestart = (view: TaskChuteView): Promise<void> =>
    (view as unknown as { stopAiTaskTimersForTerminalRestart(): Promise<void> }).stopAiTaskTimersForTerminalRestart()

  test('stops the timer of every AI task running in a terminal, as its stop button would', async () => {
    const { manager, view, execution } = setUp()
    const inst = makeInstance()
    inst.instanceId = 'inst-1'
    inst.state = 'running'
    view.taskInstances = [inst]
    manager.getRuns.mockReturnValue([
      makeRecord({ id: 'task-run', mode: 'terminal', instanceId: 'inst-1' }),
      makeRecord({ id: 'shell-run', mode: 'terminal', host: 'shell', taskPath: '' }),
      makeRecord({ id: 'headless-run', mode: 'headless', taskPath: 'TASKS/other.md' }),
      makeRecord({ id: 'ended-run', mode: 'terminal', status: 'stopped', taskPath: 'TASKS/ended.md' }),
    ])

    await stopForRestart(view)

    expect(execution.stopInstance).toHaveBeenCalledTimes(1)
    expect(execution.stopInstance).toHaveBeenCalledWith(inst, undefined)
    expect(inst.state).toBe('done')
  })

  test('stops every duplicate row that shares the terminal', async () => {
    const { manager, view, execution } = setUp()
    const origin = makeInstance()
    origin.instanceId = 'origin'
    origin.state = 'running'
    const duplicate = makeInstance()
    duplicate.instanceId = 'duplicate'
    duplicate.state = 'running'
    view.taskInstances = [origin, duplicate]
    manager.getRuns.mockReturnValue([makeRecord({ mode: 'terminal', instanceId: 'origin' })])

    await stopForRestart(view)

    expect(execution.stopInstance).toHaveBeenCalledTimes(2)
    expect(origin.state).toBe('done')
    expect(duplicate.state).toBe('done')
  })

  test('also stops a timer on a date the view is not showing', async () => {
    const { manager, view, execution } = setUp()
    view.currentDate = new Date(2026, 6, 19)
    view.taskInstances = [makeHumanInstance('Today task')]
    const startedAt = '2026-07-18T09:14:28.784Z'
    jest.spyOn(view.runningTasksService, 'findByInstanceOrPathStrict').mockResolvedValue({
      date: '2026-07-18',
      taskTitle: 'AI memory update',
      taskPath: TASK_PATH,
      taskId: 'tc-ai-memory',
      instanceId: 'previous-day-instance',
      startTime: startedAt,
      slotKey: '18:00-0:00',
      isRoutine: true,
    })
    manager.getRuns.mockReturnValue([
      makeRecord({ mode: 'terminal', instanceId: 'previous-day-instance', startedAt: new Date(startedAt).getTime() }),
    ])

    await stopForRestart(view)

    expect(execution.stopInstance).toHaveBeenCalledWith(
      expect.objectContaining({ instanceId: 'previous-day-instance', state: 'done' }),
      undefined,
    )
  })

  test('one failure does not keep the other tasks from stopping', async () => {
    const { manager, view, execution } = setUp()
    const first = makeInstance(undefined, makeTaskFile('TASKS/first.md', 'first'))
    first.instanceId = 'first'
    first.state = 'running'
    const second = makeInstance(undefined, makeTaskFile('TASKS/second.md', 'second'))
    second.instanceId = 'second'
    second.state = 'running'
    view.taskInstances = [first, second]
    manager.getRuns.mockReturnValue([
      makeRecord({ id: 'a', mode: 'terminal', instanceId: 'first', taskPath: 'TASKS/first.md' }),
      makeRecord({ id: 'b', mode: 'terminal', instanceId: 'second', taskPath: 'TASKS/second.md' }),
    ])
    execution.stopInstance.mockRejectedValueOnce(new Error('disk full'))
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)

    await stopForRestart(view)

    expect(execution.stopInstance).toHaveBeenCalledTimes(2)
    expect(second.state).toBe('done')
    error.mockRestore()
  })
})

describe('TaskChuteView stop coupling during the AI start window', () => {
  test('a human stop routes through requestStopForTask even before the run registers', async () => {
    const { manager, view } = setUp()
    // Simulate the async AI-start window: startRun is still in flight, so no
    // active run is registered yet. The stop must reach the manager anyway
    // (it queues the stop for the moment the dispatch lands).
    manager.getActiveRunForTask.mockReturnValue(undefined)
    const inst = makeInstance()
    inst.state = 'running'

    await view.stopInstance(inst)

    expect(manager.requestStopForTask).toHaveBeenCalledWith(TASK_PATH, expect.objectContaining({ evenIfRenamed: true }))
  })

  test('resetting a running instance also routes through requestStopForTask', async () => {
    const { manager, view } = setUp()
    stubResetInternals(view)
    manager.getActiveRunForTask.mockReturnValue(undefined)
    const inst = makeInstance()
    inst.state = 'running'

    await (
      view as unknown as { resetTaskToIdle(inst: TaskInstance): Promise<void> }
    ).resetTaskToIdle(inst)

    expect(manager.requestStopForTask).toHaveBeenCalledWith(TASK_PATH, expect.objectContaining({ evenIfRenamed: true }))
  })
})

describe('TaskChuteView duplicated-instance stop coupling', () => {
  function makeRunningDuplicate(instanceId: string): TaskInstance {
    const inst = makeInstance()
    inst.instanceId = instanceId
    inst.state = 'running'
    return inst
  }

  test('stopping one of two running duplicates keeps the shared AI run alive', async () => {
    const { manager, view } = setUp()
    manager.getActiveRunForTask.mockReturnValue(makeRecord({ id: 'ai-run-dup' }))
    const instA = makeRunningDuplicate('inst-a')
    const instB = makeRunningDuplicate('inst-b')
    view.taskInstances = [instA, instB]

    await view.stopInstance(instB)

    expect(manager.requestStopForTask).not.toHaveBeenCalled()
    expect(manager.stopRun).not.toHaveBeenCalled()
  })

  test.each(['same rows', 'start edited and board reloaded', 'plugin reloaded'])('the last sharing row stops the AI run (%s)', async scenario => {
    const { manager, view } = setUp()
    const owner = makeRunningDuplicate('owner')
    let other = makeRunningDuplicate('other')
    const run = makeRecord({ id: 'shared', instanceId: owner.instanceId })
    manager.getActiveRunForTask.mockReturnValue(run)
    view.taskInstances = [owner, other]
    await view.stopInstance(owner)
    expect(manager.stopRun).not.toHaveBeenCalled()
    if (scenario !== 'same rows') {
      other = { ...other, startTime: new Date(2000) }
      view.taskInstances = [{ ...owner, state: 'idle' }, other]
    }
    if (scenario === 'plugin reloaded') manager.getActiveRunForTask.mockReturnValue({ ...run })
    await view.stopInstance(other)
    expect(manager.stopRun.mock.calls).toEqual([['shared']])
  })

  test('stopping the last running duplicate stops the AI run', async () => {
    const { manager, view } = setUp()
    manager.getActiveRunForTask.mockReturnValue(makeRecord({ id: 'ai-run-dup' }))
    const instA = makeRunningDuplicate('inst-a')
    const instB = makeRunningDuplicate('inst-b')
    view.taskInstances = [instA, instB]

    await view.stopInstance(instB)
    expect(manager.stopRun).not.toHaveBeenCalled()

    await view.stopInstance(instA)

    expect(manager.stopRun).toHaveBeenCalledWith('ai-run-dup')
  })

  test('deleting a running duplicate while its sibling still runs keeps the AI run alive', async () => {
    const { manager, view } = setUp()
    manager.getActiveRunForTask.mockReturnValue(makeRecord({ id: 'ai-run-dup' }))
    const instA = makeRunningDuplicate('inst-a')
    const instB = makeRunningDuplicate('inst-b')
    view.taskInstances = [instA, instB]

    await (
      view as unknown as { deleteInstance(inst: TaskInstance): Promise<void> }
    ).deleteInstance(instB)

    expect(manager.requestStopForTask).not.toHaveBeenCalled()
    expect(manager.stopRun).not.toHaveBeenCalled()
  })
})

describe('TaskChuteView stop of a row whose note has an AI on another day or view', () => {
  const YESTERDAY = '2026-12-15'
  const TODAY = '2026-12-16'
  const at = (date: string, hour: number) => new Date(`${date}T0${hour}:00:00`)
  const saved = (instanceId: string, date: string, hour = 9) => ({
    date, instanceId, taskPath: TASK_PATH, taskTitle: 'ai-task', startTime: at(date, hour).toISOString(),
  })

  /** Shows one running row; the timers of the others are only in running-task.json. */
  function show(row: { id: string; date: string }, run: Partial<AiRunRecord>, others: ReturnType<typeof saved>[]) {
    const context = setUp()
    const { manager, view } = context
    stubResetInternals(view)
    const inst = makeInstance()
    Object.assign(inst, { instanceId: row.id, date: row.date, state: 'running', startTime: at(row.date, 9) })
    view.taskInstances = [inst]
    manager.getActiveRunForTask.mockReturnValue(makeRecord({ id: 'run', ...run }))
    jest.spyOn(view.runningTasksService, 'loadAll').mockResolvedValue(others)
    return { ...context, inst }
  }

  const act = async (view: TaskChuteView, inst: TaskInstance, action: string) => {
    if (action === 'stop') await view.stopInstance(inst)
    if (action === 'reset') await view['resetTaskToIdle'](inst)
    if (action === 'delete') await view['deleteInstance'](inst)
  }

  test.each(['stop', 'reset', 'delete'])('a %s leaves the AI another row started', async (action) => {
    const { manager, view, inst } = show(
      { id: 'yesterday', date: YESTERDAY },
      { instanceId: 'today', startedAt: at(TODAY, 9).getTime() },
      [saved('today', TODAY)],
    )
    await act(view, inst, action)
    expect(manager.stopRun).not.toHaveBeenCalled()
  })

  test.each(['stop', 'reset', 'delete'])('a %s ends its own AI while another row is timed', async (action) => {
    const { manager, view, inst } = show(
      { id: 'today', date: TODAY },
      { instanceId: 'today', startedAt: at(TODAY, 9).getTime() },
      [saved('yesterday', YESTERDAY)],
    )
    await act(view, inst, action)
    expect(manager.stopRun.mock.calls).toEqual([['run']])
  })

  test.each([undefined, 'gone'])('a stop ends an AI whose own row (%s) is no longer timed', async (instanceId) => {
    const { manager, view, inst } = show({ id: 'today', date: TODAY }, { instanceId }, [saved('yesterday', YESTERDAY)])
    await view.stopInstance(inst)
    expect(manager.stopRun.mock.calls).toEqual([['run']])
  })

  test.each([
    [YESTERDAY, TODAY, TODAY, []],
    [TODAY, YESTERDAY, TODAY, [['run']]],
    [TODAY, YESTERDAY, YESTERDAY, []],
    [YESTERDAY, TODAY, YESTERDAY, [['run']]],
  ])('two days with one row id: stopping %s while %s is timed, with the AI of %s', async (date, other, owner, stopped) => {
    const { manager, view, inst } = show(
      { id: 'same', date },
      { instanceId: 'same', startedAt: at(owner, 9).getTime() + 1000 },
      [saved('same', other)],
    )
    await view.stopInstance(inst)
    expect(manager.stopRun.mock.calls).toEqual(stopped)
  })
})

describe('TaskChuteView Ambient AI routine bridge', () => {
  const dueAt = new Date(2026, 6, 15, 8, 0, 0, 0)

  function makeAmbientInstance(
    overrides: Record<string, unknown> = {},
  ): TaskInstance {
    const inst = makeInstance({
      ai_task: true,
      isRoutine: true,
      routine_type: 'daily',
      routine_enabled: true,
      scheduled_time: '08:00',
      ...overrides,
    })
    inst.task.isRoutine = true
    inst.task.scheduledTime =
      typeof overrides.scheduled_time === 'string'
        ? overrides.scheduled_time
        : '08:00'
    inst.date = '2026-07-15'
    return inst
  }

  function prepareAmbientView(view: TaskChuteView): void {
    view.currentDate = new Date(2026, 6, 15)
    view.reloadTasksAndRestore = jest.fn(async () => undefined)
    ;(
      view.taskHeaderController as unknown as {
        refreshDateLabel: jest.Mock
      }
    ).refreshDateLabel = jest.fn()
    ;(
      view as unknown as {
        removeRunningTaskRecord: jest.Mock
        saveRunningTasksState: jest.Mock
      }
    ).removeRunningTaskRecord = jest.fn(async () => undefined)
    ;(
      view as unknown as {
        saveRunningTasksState: jest.Mock
      }
    ).saveRunningTasksState = jest.fn(async () => undefined)
  }

  function makeAmbientStartedRun(
    overrides: Partial<AmbientAiTaskStartedRun> = {},
  ): AmbientAiTaskStartedRun {
    return {
      runId: 'ai-run-1',
      path: TASK_PATH,
      instanceId: 'inst-1',
      startTime: new Date(2026, 6, 15, 8, 0, 5, 123).getTime(),
      slotKey: '8:00-12:00',
      originalSlotKey: 'none',
      ...overrides,
    }
  }

  test('recipe preflight failure leaves an Ambient candidate idle and retryable', async () => {
    const { manager, view, execution } = setUp()
    prepareAmbientView(view)
    manager.prepareRun = jest.fn().mockRejectedValueOnce(
      new Error('Recipe could not be loaded'),
    )
    manager.startPreparedRun = jest.fn()
    const inst = makeAmbientInstance({
      recipe: '[[TaskChute/Recipes/Missing]]',
    })
    view.taskInstances = [inst]

    const result = await view.runDueAmbientAiTasks([TASK_PATH], dueAt)

    expect(result).toEqual({ satisfiedPaths: [], startedRuns: [] })
    expect(execution.startInstance).not.toHaveBeenCalled()
    expect(manager.startPreparedRun).not.toHaveBeenCalled()
    expect(inst.state).toBe('idle')
  })

  test('starts a due unlinked AI routine and reports it for once-per-day persistence', async () => {
    const { manager, view, execution } = setUp()
    prepareAmbientView(view)
    manager.startRun.mockResolvedValueOnce(makeRecord())
    const inst = makeAmbientInstance()
    const timerStartedAt = new Date(2026, 6, 15, 8, 0, 5, 123)
    execution.startInstance.mockImplementationOnce(async (target) => {
      target.state = 'running'
      target.startTime = timerStartedAt
      target.originalSlotKey = 'none'
      target.slotKey = '8:00-12:00'
      return true
    })
    view.taskInstances = [inst]

    const satisfied = await view.runDueAmbientAiTasks([TASK_PATH], dueAt)

    expect(satisfied).toEqual({
      satisfiedPaths: [TASK_PATH],
      startedRuns: [
        {
          runId: 'ai-run-1',
          path: TASK_PATH,
          instanceId: inst.instanceId,
          startTime: timerStartedAt.getTime(),
          slotKey: '8:00-12:00',
          originalSlotKey: 'none',
        },
      ],
    })
    expect(execution.startInstance).toHaveBeenCalledWith(inst)
    expect(manager.startRun).toHaveBeenCalledTimes(1)
    expect(inst.state).toBe('running')
  })

  test('starts an AI task that is not a routine once its start time has come (LEV-395)', async () => {
    const { manager, view, execution } = setUp()
    prepareAmbientView(view)
    manager.startRun.mockResolvedValueOnce(makeRecord())
    const inst = makeAmbientInstance({
      isRoutine: false,
      routine_type: undefined,
      routine_enabled: undefined,
      target_date: '2026-07-15',
    })
    inst.task.isRoutine = false
    execution.startInstance.mockImplementationOnce(async (target) => {
      target.state = 'running'
      target.startTime = new Date(2026, 6, 15, 8, 0, 5)
      target.originalSlotKey = 'none'
      target.slotKey = '8:00-12:00'
      return true
    })
    view.taskInstances = [inst]

    const early = await view.runDueAmbientAiTasks([TASK_PATH], new Date(2026, 6, 15, 7, 59, 59))
    expect(early).toEqual({ satisfiedPaths: [], startedRuns: [] })
    expect(execution.startInstance).not.toHaveBeenCalled()

    const due = await view.runDueAmbientAiTasks([TASK_PATH], dueAt)
    expect(due.satisfiedPaths).toEqual([TASK_PATH])
    expect(execution.startInstance).toHaveBeenCalledWith(inst)
    expect(manager.startRun).toHaveBeenCalledTimes(1)
  })

  test('does not start before the scheduled time', async () => {
    const { manager, view, execution } = setUp()
    prepareAmbientView(view)
    const inst = makeAmbientInstance()
    view.taskInstances = [inst]

    const satisfied = await view.runDueAmbientAiTasks(
      [TASK_PATH],
      new Date(2026, 6, 15, 7, 59, 59),
    )

    expect(satisfied).toEqual({ satisfiedPaths: [], startedRuns: [] })
    expect(execution.startInstance).not.toHaveBeenCalled()
    expect(manager.startRun).not.toHaveBeenCalled()
  })

  test('keeps an Obsidian-linked AI routine click-only even after its time', async () => {
    const { manager, view, execution } = setUp()
    prepareAmbientView(view)
    const inst = makeAmbientInstance({
      obsidian_sync: {
        enabled: true,
        taskTitle: 'CEO review',
        matchType: 'exact',
      },
    })
    view.taskInstances = [inst]

    const satisfied = await view.runDueAmbientAiTasks([TASK_PATH], dueAt)

    expect(satisfied).toEqual({ satisfiedPaths: [], startedRuns: [] })
    expect(execution.startInstance).not.toHaveBeenCalled()
    expect(manager.startRun).not.toHaveBeenCalled()
  })

  test.each(['running', 'done', 'paused'] as const)(
    'treats an already %s routine as satisfied without a duplicate run',
    async (state) => {
      const { manager, view, execution } = setUp()
      prepareAmbientView(view)
      const inst = makeAmbientInstance()
      inst.state = state
      view.taskInstances = [inst]

      const satisfied = await view.runDueAmbientAiTasks([TASK_PATH], dueAt)

      expect(satisfied).toEqual({
        satisfiedPaths: [TASK_PATH],
        startedRuns: [],
      })
      expect(execution.startInstance).not.toHaveBeenCalled()
      expect(manager.startRun).not.toHaveBeenCalled()
    },
  )

  test('rolls the timer back and leaves the date unmarked when AI dispatch fails', async () => {
    const { manager, view, execution } = setUp()
    prepareAmbientView(view)
    manager.startRun.mockRejectedValueOnce(new AiBinaryNotFoundError('claude'))
    const inst = makeAmbientInstance()
    view.taskInstances = [inst]

    const satisfied = await view.runDueAmbientAiTasks([TASK_PATH], dueAt)

    expect(satisfied).toEqual({ satisfiedPaths: [], startedRuns: [] })
    expect(execution.startInstance).toHaveBeenCalledWith(inst)
    expect(inst.state).toBe('idle')
    expect(
      (view as unknown as { removeRunningTaskRecord: jest.Mock })
        .removeRunningTaskRecord,
    ).toHaveBeenCalledWith(
      expect.objectContaining({ taskPath: TASK_PATH }),
    )
  })

  test('a start of the same note that got in first leaves the candidate retryable', async () => {
    const { manager, view } = setUp()
    prepareAmbientView(view)
    manager.prepareRun = jest.fn().mockRejectedValue(new AiRunAlreadyActiveError(TASK_PATH))
    view.taskInstances = [makeAmbientInstance()]

    const result = await view.runDueAmbientAiTasks([TASK_PATH], dueAt)

    expect(result).toEqual({ satisfiedPaths: [], startedRuns: [] })
  })

  test('rolls back an already-active pending-start race so a failed owner can be retried', async () => {
    const { manager, view } = setUp()
    prepareAmbientView(view)
    manager.startRun.mockRejectedValueOnce(
      new AiRunAlreadyActiveError(TASK_PATH),
    )
    const inst = makeAmbientInstance()
    view.taskInstances = [inst]

    const satisfied = await view.runDueAmbientAiTasks([TASK_PATH], dueAt)

    expect(satisfied).toEqual({ satisfiedPaths: [], startedRuns: [] })
    expect(manager.getActiveRunForTask).toHaveBeenCalledWith(TASK_PATH)
    expect(inst.state).toBe('idle')
  })

  test.each(['while it prepares', 'just before its timer'])(
    'the AI of another note with the same taskId, found %s: one notice, no timer, done for the day',
    async (when) => {
      const { manager, view, execution } = setUp()
      prepareAmbientView(view)
      const refusal = new AiRunAlreadyActiveError(TASK_PATH, true)
      manager.prepareRun =
        when === 'while it prepares'
          ? jest.fn().mockRejectedValue(refusal)
          : jest.fn().mockResolvedValue(makePreparedRun())
      manager.reserveTaskStart = jest.fn().mockImplementation(() => {
        throw refusal
      })
      manager.startPreparedRun = jest.fn()
      const inst = makeAmbientInstance()
      view.taskInstances = [inst]

      const result = await view.runDueAmbientAiTasks([TASK_PATH], dueAt)

      expect(result).toEqual({ satisfiedPaths: [TASK_PATH], startedRuns: [] })
      expect((Notice as unknown as jest.Mock).mock.calls).toEqual([
        ['An AI run is already in progress for this task.'],
      ])
      expect(execution.startInstance).not.toHaveBeenCalled()
      expect(manager.startPreparedRun).not.toHaveBeenCalled()
      expect(inst.state).toBe('idle')
    },
  )

  test.each([
    ['this copy of the plugin', async () => new AiRunAlreadyActiveError(TASK_PATH, true)],
    ['the copy loaded before', refusalOfTheCopyLoadedBefore],
  ])('the checks later that day neither repeat the notice nor start the task: refused by %s', async (_name, refusal) => {
    const { manager, view, execution } = setUp()
    prepareAmbientView(view)
    manager.prepareRun = jest
      .fn()
      .mockRejectedValueOnce(await refusal())
      .mockResolvedValue(makePreparedRun())
    view.taskInstances = [makeAmbientInstance()]
    const stored = new Map<string, unknown>()
    const scheduler = new AiTaskAmbientScheduler({
      findCandidates: () => [
        { identity: 'taskId:tc-task-1', path: TASK_PATH, dateKey: '2026-07-15', scheduledTime: '08:00' },
      ],
      executeCandidates: async (candidates, now) =>
        (await view.runDueAmbientAiTasks([TASK_PATH], now)).satisfiedPaths.length > 0
          ? candidates.map((candidate) => candidate.identity)
          : [],
      stateStore: new AiTaskAmbientScheduleStateStore({
        loadLocalStorage: (key) => stored.get(key),
        saveLocalStorage: (key, value) => stored.set(key, value),
      }),
    })

    for (const minutes of [0, 1, 6, 21, 81]) {
      await scheduler.checkNow(new Date(dueAt.getTime() + minutes * 60_000))
    }

    expect(noticeMessages()).toEqual(['An AI run is already in progress for this task.'])
    expect(manager.prepareRun).toHaveBeenCalledTimes(1)
    expect(execution.startInstance).not.toHaveBeenCalled()
  })

  test('the AI of the same note is done for the day without a notice', async () => {
    const { manager, view, execution } = setUp()
    prepareAmbientView(view)
    manager.getActiveRunForTask.mockReturnValue(makeRecord())
    view.taskInstances = [makeAmbientInstance()]

    const result = await view.runDueAmbientAiTasks([TASK_PATH], dueAt)

    expect(result).toEqual({ satisfiedPaths: [TASK_PATH], startedRuns: [] })
    expect(Notice).not.toHaveBeenCalled()
    expect(execution.startInstance).not.toHaveBeenCalled()
  })

  test.each([
    ['this copy of the plugin', async () => new AiRunAlreadyActiveError(TASK_PATH, true)],
    ['the copy loaded before', refusalOfTheCopyLoadedBefore],
  ])('▶ while the AI of another note with the same taskId runs: a notice, no timer: refused by %s', async (_name, refusal) => {
    const { manager, view, execution } = setUp()
    manager.prepareRun = jest.fn().mockRejectedValue(await refusal())
    const inst = makeInstance()

    await view.startInstance(inst)

    expect((Notice as unknown as jest.Mock).mock.calls).toEqual([
      ['An AI run is already in progress for this task.'],
    ])
    expect(execution.startInstance).not.toHaveBeenCalled()
    expect(inst.state).toBe('idle')
  })

  test('stops the old process and rolls back when the AI manager changes during dispatch', async () => {
    const { manager, view } = setUp()
    prepareAmbientView(view)
    const plugin = (view as unknown as { plugin: TaskChutePluginLike }).plugin
    manager.startRun.mockImplementationOnce(async () => {
      plugin.aiTaskManager = createManagerStub() as unknown as typeof plugin.aiTaskManager
      return makeRecord()
    })
    const inst = makeAmbientInstance()
    view.taskInstances = [inst]

    const satisfied = await view.runDueAmbientAiTasks([TASK_PATH], dueAt)

    expect(satisfied).toEqual({ satisfiedPaths: [], startedRuns: [] })
    expect(inst.state).toBe('idle')
    expect(manager.requestStopForTask).toHaveBeenCalledWith(TASK_PATH)
  })

  test('does not borrow or change a view that is showing another date', async () => {
    const { manager, view, execution } = setUp()
    prepareAmbientView(view)
    const inst = makeAmbientInstance()
    view.taskInstances = [inst]
    view.currentDate = new Date(2026, 6, 10)

    const satisfied = await view.runDueAmbientAiTasks([TASK_PATH], dueAt)

    expect(satisfied).toEqual({ satisfiedPaths: [], startedRuns: [] })
    expect(view.getCurrentDateString()).toBe('2026-07-10')
    expect(view.reloadTasksAndRestore).not.toHaveBeenCalled()
    expect(execution.startInstance).not.toHaveBeenCalled()
    expect(manager.startRun).not.toHaveBeenCalled()
  })

  test('retries when a transient load failure leaves the candidate path absent', async () => {
    const { view, execution } = setUp()
    prepareAmbientView(view)
    view.taskInstances = []

    const satisfied = await view.runDueAmbientAiTasks([TASK_PATH], dueAt)

    expect(satisfied).toEqual({ satisfiedPaths: [], startedRuns: [] })
    expect(execution.startInstance).not.toHaveBeenCalled()
  })

  test('marks an explicitly hidden candidate as satisfied without launching it', async () => {
    const { view, execution } = setUp()
    prepareAmbientView(view)
    view.taskInstances = []
    view.dayStateManager.isHidden = jest.fn(() => true)

    const satisfied = await view.runDueAmbientAiTasks([TASK_PATH], dueAt)

    expect(satisfied).toEqual({
      satisfiedPaths: [TASK_PATH],
      startedRuns: [],
    })
    expect(execution.startInstance).not.toHaveBeenCalled()
  })

  test('syncs the exact background instance and timer snapshot without rechecking the active run', () => {
    const { manager, view } = setUp()
    prepareAmbientView(view)
    const startedAt = new Date(2026, 6, 15, 9, 5, 0, 0).getTime()
    const fallback = makeAmbientInstance()
    fallback.instanceId = 'fallback-instance'
    const exact = makeAmbientInstance()
    exact.instanceId = 'background-instance'
    view.taskInstances = [fallback, exact]
    view.startGlobalTimer = jest.fn()
    view.restartTimerService = jest.fn()

    view.syncAmbientAiTaskRuns(
      [
        makeAmbientStartedRun({
          instanceId: exact.instanceId,
          startTime: startedAt,
          slotKey: '12:00-16:00',
          originalSlotKey: '8:00-12:00',
        }),
      ],
      '2026-07-15',
    )

    expect(manager.getActiveRunForTask).not.toHaveBeenCalled()
    expect(fallback.state).toBe('idle')
    expect(exact.state).toBe('running')
    expect(exact.startTime?.getTime()).toBe(startedAt)
    expect(exact.slotKey).toBe('12:00-16:00')
    expect(exact.originalSlotKey).toBe('8:00-12:00')
    expect(view.currentInstance).toBe(exact)
    expect(view.startGlobalTimer).toHaveBeenCalledTimes(1)
    expect(view.restartTimerService).toHaveBeenCalledTimes(1)
    expect(view.renderTaskList).toHaveBeenCalledTimes(1)
  })

  test('falls back to the task path when the background instance id is unavailable in the visible view', () => {
    const { manager, view } = setUp()
    prepareAmbientView(view)
    const inst = makeAmbientInstance()
    view.taskInstances = [inst]
    view.startGlobalTimer = jest.fn()
    view.restartTimerService = jest.fn()
    const startedRun = makeAmbientStartedRun({
      instanceId: 'background-only-instance',
    })

    view.syncAmbientAiTaskRuns([startedRun], '2026-07-15')

    expect(manager.getActiveRunForTask).not.toHaveBeenCalled()
    expect(inst.instanceId).toBe(startedRun.instanceId)
    expect(inst.date).toBe('2026-07-15')
    expect(inst.state).toBe('running')
    expect(inst.startTime?.getTime()).toBe(startedRun.startTime)
    expect(inst.slotKey).toBe(startedRun.slotKey)
    expect(inst.originalSlotKey).toBe(startedRun.originalSlotKey)
    expect(view.currentInstance).toBe(inst)
  })

  test('stopping a mirrored row that was stopped and resumed stops its new run', async () => {
    const { manager, view } = setUp()
    prepareAmbientView(view)
    const inst = makeAmbientInstance()
    view.taskInstances = [inst]
    view.startGlobalTimer = jest.fn()
    view.restartTimerService = jest.fn()
    view.syncAmbientAiTaskRuns([makeAmbientStartedRun({ instanceId: inst.instanceId, runId: 'first' })], '2026-07-15')
    manager.getActiveRunForTask.mockReturnValue(makeRecord({ id: 'first', instanceId: inst.instanceId }))
    await view.stopInstance(inst)
    inst.state = 'running'
    manager.getActiveRunForTask.mockReturnValue(makeRecord({ id: 'second', instanceId: inst.instanceId }))
    await view.stopInstance(inst)
    expect(manager.stopRun.mock.calls).toEqual([['first'], ['second']])
  })

  test('opens exact Ambient runs in start order even when their timers are already mirrored', () => {
    const { view } = setUp()
    prepareAmbientView(view)
    const inst = makeAmbientInstance()
    inst.state = 'running'
    view.taskInstances = [inst]
    const openStartedRun = jest.fn()
    ;(
      view as unknown as {
        aiRunPaneController: { openStartedRun: jest.Mock }
      }
    ).aiRunPaneController = { openStartedRun }

    view.syncAmbientAiTaskRuns(
      [
        makeAmbientStartedRun({ runId: 'ai-run-ambient-a' }),
        makeAmbientStartedRun({
          runId: 'ai-run-ambient-b',
          path: 'TASKS/other-ambient.md',
          instanceId: 'other-ambient-instance',
        }),
      ],
      '2026-07-15',
    )

    // AiRunPaneController.openStartedRun owns reveal + uncollapse + selection. The
    // final call therefore leaves the last run from this scheduler tick open.
    expect(openStartedRun.mock.calls.map(([runId]) => runId)).toEqual([
      'ai-run-ambient-a',
      'ai-run-ambient-b',
    ])
    expect(view.renderTaskList).not.toHaveBeenCalled()
  })

  test('mirrors the authoritative timer snapshot even when startRun exits immediately', async () => {
    const background = setUp()
    prepareAmbientView(background.view)
    const timerStartedAt = new Date(2026, 6, 15, 8, 0, 7, 456)
    const backgroundInstance = makeAmbientInstance()
    background.execution.startInstance.mockImplementationOnce(async (target) => {
      target.state = 'running'
      target.startTime = timerStartedAt
      target.originalSlotKey = 'none'
      target.slotKey = '8:00-12:00'
      return true
    })
    background.manager.startRun.mockResolvedValueOnce(
      makeRecord({
        status: 'succeeded',
        startedAt: timerStartedAt.getTime() - 5_000,
        endedAt: timerStartedAt.getTime() - 4_000,
      }),
    )
    background.view.taskInstances = [backgroundInstance]

    const result = await background.view.runDueAmbientAiTasks(
      [TASK_PATH],
      dueAt,
    )

    const visible = setUp()
    prepareAmbientView(visible.view)
    const visibleInstance = makeAmbientInstance()
    visible.view.taskInstances = [visibleInstance]
    visible.view.startGlobalTimer = jest.fn()
    visible.view.restartTimerService = jest.fn()

    visible.view.syncAmbientAiTaskRuns(result.startedRuns, '2026-07-15')

    expect(result.startedRuns).toEqual([
      {
        runId: 'ai-run-1',
        path: TASK_PATH,
        instanceId: backgroundInstance.instanceId,
        startTime: timerStartedAt.getTime(),
        slotKey: '8:00-12:00',
        originalSlotKey: 'none',
      },
    ])
    expect(visible.manager.getActiveRunForTask).not.toHaveBeenCalled()
    expect(visibleInstance.state).toBe('running')
    expect(visibleInstance.startTime?.getTime()).toBe(timerStartedAt.getTime())
    expect(visibleInstance.slotKey).toBe('8:00-12:00')
    expect(visibleInstance.originalSlotKey).toBe('none')
    expect(visible.view.currentInstance).toBe(visibleInstance)
  })

  test('does not sync a run whose path was not selected for mirroring', () => {
    const { manager, view } = setUp()
    prepareAmbientView(view)
    const inst = makeAmbientInstance()
    view.taskInstances = [inst]
    view.startGlobalTimer = jest.fn()
    view.restartTimerService = jest.fn()

    view.syncAmbientAiTaskRuns(
      [
        makeAmbientStartedRun({
          path: 'TASKS/other-ai-task.md',
          instanceId: 'other-instance',
        }),
      ],
      '2026-07-15',
    )

    expect(manager.getActiveRunForTask).not.toHaveBeenCalled()
    expect(inst.state).toBe('idle')
    expect(inst.startTime).toBeUndefined()
    expect(view.currentInstance).toBeNull()
    expect(view.startGlobalTimer).not.toHaveBeenCalled()
    expect(view.restartTimerService).not.toHaveBeenCalled()
    expect(view.renderTaskList).not.toHaveBeenCalled()
  })

  test('does not sync an ambient run into a view showing another date', () => {
    const { manager, view } = setUp()
    prepareAmbientView(view)
    const inst = makeAmbientInstance()
    view.taskInstances = [inst]
    view.startGlobalTimer = jest.fn()
    view.restartTimerService = jest.fn()

    view.syncAmbientAiTaskRuns(
      [makeAmbientStartedRun()],
      '2026-07-14',
    )

    expect(manager.getActiveRunForTask).not.toHaveBeenCalled()
    expect(inst.state).toBe('idle')
    expect(inst.startTime).toBeUndefined()
    expect(view.currentInstance).toBeNull()
    expect(view.startGlobalTimer).not.toHaveBeenCalled()
    expect(view.restartTimerService).not.toHaveBeenCalled()
    expect(view.renderTaskList).not.toHaveBeenCalled()
  })
})

describe('TaskChuteView with a real AI manager', () => {
  const ORIGINAL = 'TaskChute/Task/linked-ai.md'
  const RENAMED = 'TaskChute/Task/renamed-ai.md'
  const AI_NOTE = { ai_task: true, taskId: TASK_ID }
  let device: Device
  let window: Window
  let view: TaskChuteView

  beforeEach(() => {
    device = new Device()
    window = device.openWindow()
    const plugin = createPluginStub()
    ;(plugin as { aiTaskManager?: unknown }).aiTaskManager = window.manager
    view = createView(plugin).view
    view.reloadTasksAndRestore = jest.fn(async () => undefined)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  describe('the note of a linked AI routine is renamed while its AI runs', () => {
    let human: TaskInstance
    let ai: TaskInstance

    const settle = () =>
      (
        view as unknown as { reconcileInterruptedAiRunTasks(): Promise<void> }
      ).reconcileInterruptedAiRunTasks()

    const rename = () => {
      device.frontmatter.delete(ORIGINAL)
      device.frontmatter.set(RENAMED, AI_NOTE)
      for (const inst of view.taskInstances) {
        if (inst.task.path !== ORIGINAL) continue
        inst.task.file = taskFile(RENAMED)
        inst.task.path = RENAMED
      }
    }

    beforeEach(async () => {
      device.frontmatter.set(ORIGINAL, AI_NOTE)
      human = makeHumanInstance('CEO review')
      ai = makeLinkedAiInstance('CEO review')
      ai.task.file = taskFile(ORIGINAL)
      ai.task.path = ORIGINAL
      view.taskInstances = [human, ai]
      await view.startInstance(human)
      await flushPromises()
      expect([human.state, ai.state]).toEqual(['running', 'running'])
      expect(window.children).toHaveLength(1)
    })

    /** An AI at work keeps the timer it was started from (LEV-572): only another one is left to settle. */
    const timeItAnew = () => {
      ai.instanceId = 'linked-ai-2'
    }

    test('the timers go on with the AI', async () => {
      const stop = jest.spyOn(window.manager, 'requestStopForTask')
      rename()

      await settle()

      expect([human.state, ai.state]).toEqual(['running', 'running'])
      expect(stop).not.toHaveBeenCalled()
      expect(window.children[0].killed).toEqual([])
    })

    test('settling the timers it leaves behind does not stop the AI', async () => {
      timeItAnew()
      rename()

      await settle()

      expect([human.state, ai.state]).toEqual(['done', 'done'])
      expect(window.children[0].killed).toEqual([])
      expect(window.manager.getRuns()).toMatchObject([{ status: 'running' }])
    })

    test('nor does the human task, when it passes its stop on to a second row', async () => {
      const { instanceId } = ai
      ai.instanceId = 'linked-ai-2'
      const second = { ...ai, task: ai.task, instanceId }
      view.taskInstances = [human, ai, second]
      rename()

      await settle()

      expect([human.state, ai.state, second.state]).toEqual(['done', 'done', 'done'])
      expect(window.children[0].killed).toEqual([])
    })

    test.each(['the AI task', 'the human task'])('■ on %s stops the AI', async (row) => {
      rename()

      await view.stopInstance(row === 'the AI task' ? ai : human)

      expect([human.state, ai.state]).toEqual(['done', 'done'])
      expect(window.children[0].killed).toEqual(['SIGTERM'])
    })

    test('settling a timer still stops an AI of the note as it is named now', async () => {
      const stop = jest.spyOn(window.manager, 'requestStopForTask')
      timeItAnew()
      rename()

      await settle()

      expect(stop.mock.calls).toContainEqual([RENAMED, expect.objectContaining({ evenIfRenamed: false })])
    })
  })

  describe('the plugin is switched off', () => {
    const dueAt = new Date(2026, 11, 16, 9, 0)
    /** The timers in the file that every copy of the plugin reads. */
    let timers: string[]

    /** A copy of the plugin with the AI at work in this window, and the view it starts AI tasks in. */
    const load = () => {
      const plugin = createPluginStub()
      Object.assign(plugin, { aiTaskManager: window.manager, aiTaskLifecycleActive: true })
      Object.assign(plugin.app.workspace, { getLeavesOfType: () => [] })
      const { view, execution } = createView(plugin)
      view.currentDate = new Date(2026, 11, 16)
      view.reloadTasksAndRestore = jest.fn(async () => undefined)
      const inst = makeInstance({ ...AI_NOTE, isRoutine: true, scheduled_time: '09:00' })
      Object.assign(inst.task, { file: taskFile(ORIGINAL), path: ORIGINAL, isRoutine: true, scheduledTime: '09:00' })
      view.taskInstances = [inst]
      execution.startInstance.mockImplementation(async (row) => {
        Object.assign(row, { state: 'running', startTime: new Date(dueAt) })
        timers.push(row.instanceId)
        return true
      })
      Object.assign(view, {
        removeRunningTaskRecord: async () => {
          timers = []
          return 1
        },
      })
      return {
        view, inst, execution,
        off: () => TaskChutePlusPlugin.prototype.onunload.call(plugin as unknown as TaskChutePlusPlugin),
      }
    }

    beforeEach(() => {
      timers = []
      device.frontmatter.set(ORIGINAL, AI_NOTE)
      retainAiTaskManager(createPluginStub().app, window.manager)
    })

    afterEach(() => {
      forgetRetainedAiTaskManager(window.manager)
    })

    test.each([
      ['its view reads the day', (old: ReturnType<typeof load>) => {
        old.view.reloadTasksAndRestore = jest.fn(async () => old.off())
      }],
      ['the CLI is looked for', (old: ReturnType<typeof load>) => {
        const prepareRun = window.manager.prepareRun.bind(window.manager)
        jest.spyOn(window.manager, 'prepareRun').mockImplementationOnce(async (...args) => {
          const prepared = await prepareRun(...args)
          old.off()
          return prepared
        })
      }],
      ['the timer is saved', (old: ReturnType<typeof load>) => {
        const start = old.execution.startInstance.getMockImplementation()!
        old.execution.startInstance.mockImplementation(async (row) => {
          const started = await start(row)
          old.off()
          return started
        })
      }],
    ])('while %s for an AI due now: the next copy starts it, once', async (_when, switchOff) => {
      const old = load()
      switchOff(old)

      expect(await old.view.runDueAmbientAiTasks([ORIGINAL], dueAt)).toEqual({ satisfiedPaths: [], startedRuns: [] })
      expect([window.children.length, window.manager.getRuns().length, timers.length]).toEqual([0, 0, 0])

      const next = load()
      expect((await next.view.runDueAmbientAiTasks([ORIGINAL], dueAt)).satisfiedPaths).toEqual([ORIGINAL])
      expect(window.children).toHaveLength(1)
      expect(window.manager.getRuns().map(({ status }) => status)).toEqual(['running'])
      expect(timers).toHaveLength(1)
    })

    // The next copy would find a timer saved now, and take the task for started today.
    test.each([
      ['at its time', ({ view }: ReturnType<typeof load>) => view.runDueAmbientAiTasks([ORIGINAL], dueAt)],
      ['with ▶', ({ view, inst }: ReturnType<typeof load>) => view.startInstance(inst)],
    ])('while the CLI is looked for %s: no timer is saved and nothing is said', async (_how, start) => {
      const old = load()
      const prepareRun = window.manager.prepareRun.bind(window.manager)
      jest.spyOn(window.manager, 'prepareRun').mockImplementationOnce(async (...args) => {
        const prepared = await prepareRun(...args)
        old.off()
        return prepared
      })

      await start(old)

      expect(old.execution.startInstance).not.toHaveBeenCalled()
      expect(old.inst.state).toBe('idle')
      expect(Notice).not.toHaveBeenCalled()
      expect(window.children).toHaveLength(0)
    })

    test('while ■ saves the timer: the AI still stops', async () => {
      const { view, inst, execution, off } = load()
      await view.startInstance(inst)
      expect(window.children).toHaveLength(1)
      execution.stopInstance.mockImplementation(async (row) => {
        row.state = 'done'
        off()
        return true
      })

      await view.stopInstance(inst)

      expect(window.children[0].killed).toEqual(['SIGTERM'])
    })
  })

  describe('start-ai for a note while the AI of another one with its taskId', () => {
    const COPY = 'TaskChute/Task/copy.md'

    const startAi = (whileLoading: () => Promise<unknown> = async () => undefined) => {
      const note = (path: string) =>
        device.frontmatter.get(path) ? { taskId: TASK_ID, path, name: path, isAiTask: true } : null
      return new AiRequestHandler({
        unavailableReason: () => null,
        getManager: () => window.manager,
        findTask: () => note(COPY),
        taskAtPath: note,
        isRunOfTask: (run, path) => isOwnedByTaskNote(device.taskNotes(), 'TaskChute/Task', run, path),
        loadRunningTimers: async () => [],
        startAiTask: async (taskId) => {
          await whileLoading()
          return view.startAiTaskForRequest(taskId)
        },
        reconcileInterruptedRuns: async () => undefined,
        stopTaskTimers: async () => 'done',
        closeRunTabs: () => undefined,
      }).handle({ requestId: 'req-1', op: 'start-ai', taskId: TASK_ID })
    }
    const startOriginal = () => window.manager.startRun(taskFile(ORIGINAL), { mode: 'headless' })

    beforeEach(() => {
      device.frontmatter.set(COPY, AI_NOTE)
      device.frontmatter.set(ORIGINAL, AI_NOTE)
      view.taskInstances = [makeInstance({ ...AI_NOTE }, taskFile(COPY))]
    })

    test('is being prepared: already_running, with no run to name yet', async () => {
      let ready: () => void = () => undefined
      jest.spyOn(window.deps.binaryLocator, 'resolve').mockImplementationOnce(
        () => new Promise((resolve) => (ready = () => resolve('/bin/claude'))),
      )
      const starting = startOriginal()

      const answer = await startAi()

      expect(answer).toMatchObject({ ok: true, reason: 'already_running', task: { path: COPY }, runs: [] })
      ready()
      await starting
      expect(window.children).toHaveLength(1)
    })

    test('is reserved: already_running', async () => {
      const prepared = await window.manager.prepareRun(taskFile(ORIGINAL), { mode: 'headless' })
      window.manager.reserveTaskStart(prepared.taskPath, prepared.taskId)

      expect(await startAi()).toMatchObject({ ok: true, reason: 'already_running', runs: [] })
    })

    test('gets in while the view loads: already_running, naming its run', async () => {
      const answer = await startAi(startOriginal)

      expect(answer).toMatchObject({
        ok: true,
        reason: 'already_running',
        runs: [{ taskPath: ORIGINAL, status: 'running' }],
      })
      expect(window.children).toHaveLength(1)
    })

    test('gets in between the check and the reservation: already_running', async () => {
      const { manager } = window
      const prepareRun = manager.prepareRun.bind(manager)
      jest.spyOn(manager, 'prepareRun').mockImplementationOnce(async (file, options) => {
        const prepared = await prepareRun(file, options)
        await startOriginal()
        return prepared
      })

      expect(await startAi()).toMatchObject({ reason: 'already_running', runs: [{ taskPath: ORIGINAL }] })
    })

    test('is not at work, and the start fails for another reason: start_failed', async () => {
      jest.spyOn(window.manager, 'prepareRun').mockRejectedValueOnce(new Error('no prompt'))

      expect(await startAi()).toMatchObject({ ok: false, reason: 'start_failed', runs: [] })
    })
  })
})

describe('stopping a session task at its CLI end (LEV-607)', () => {
  test('stops the saved timer in a stale row without picking up a later start', async () => {
    const { view, execution } = setUp()
    const inst: TaskInstance = { ...makeInstance(), date: '2026-12-18', state: 'running', startTime: new Date(1000) }
    view.taskInstances = [inst]
    const saved = { taskTitle: 'ai-task', taskPath: TASK_PATH, instanceId: inst.instanceId, date: '2026-12-18' }
    const timers = [{ ...saved, startTime: new Date(2000).toISOString() }]
    jest.spyOn(view.runningTasksService, 'loadAll').mockImplementation(async () => [...timers])
    execution.stopInstance.mockImplementation(async row => {
      timers.push({ ...saved, date: '2026-12-19', startTime: new Date(3000).toISOString() })
      row.state = 'done'
      return true
    })
    await view.stopTaskTimersForRequest(TASK_PATH)
    expect(execution.stopInstance).toHaveBeenCalledTimes(1)
    expect(inst).toMatchObject({ state: 'done', startTime: new Date(2000) })
  })

  test.each(['request', 'cli'])('includes the same ID on another board (%s)', async mode => {
    const { view, execution } = setUp()
    const inst: TaskInstance = { ...makeInstance(), date: '2026-12-18', state: 'running', startTime: new Date(1000) }
    view.taskInstances = [inst]
    jest.spyOn(view.runningTasksService, 'loadAll').mockResolvedValue(['2026-12-17', '2026-12-18'].map(date => ({
      date, taskTitle: 'ai-task', taskPath: TASK_PATH, instanceId: inst.instanceId, startTime: new Date(1000).toISOString(),
    })))
    await view.stopTaskTimersForRequest(TASK_PATH, mode === 'cli' ? new Date(2000) : undefined)
    expect(execution.stopInstance.mock.calls.map(([row]) => row.date)).toEqual(['2026-12-18', '2026-12-17'])
  })

  test('stops, at that time, only the timers started by then, on screen or of another day', async () => {
    const plugin = createPluginStub()
    const { view, execution } = createView(plugin)
    view.app = plugin.app
    const before = makeInstance()
    before.state = 'running'
    before.startTime = new Date('2026-12-18T09:00:00.000Z')
    const after = { ...makeInstance(), instanceId: 'inst-2', state: 'running' as const, startTime: new Date('2026-12-18T09:30:00.000Z') }
    view.taskInstances = [before, after]
    const file = makeTaskFile()
    jest.spyOn(plugin.app.vault, 'getAbstractFileByPath').mockImplementation((path) => (path === TASK_PATH ? file : null))
    jest.spyOn(plugin.app.vault, 'read').mockResolvedValue('---\nai_task: true\n---\n')
    jest.spyOn(view.runningTasksService, 'loadAll').mockResolvedValue([
      { date: '2026-12-17', taskTitle: 'ai-task', taskPath: TASK_PATH, instanceId: 'yesterday', startTime: '2026-12-17T23:50:00.000Z' },
      { date: '2026-12-18', taskTitle: 'ai-task', taskPath: TASK_PATH, instanceId: 'later', startTime: '2026-12-18T09:40:00.000Z' },
    ])
    const cliEnded = new Date('2026-12-18T09:20:00.000Z')

    await view.stopTaskTimersForRequest(TASK_PATH, cliEnded)

    expect(execution.stopInstance.mock.calls.map(([inst, at]) => [inst.instanceId, at])).toEqual([
      ['inst-1', cliEnded],
      ['yesterday', cliEnded],
    ])
    expect(after.state).toBe('running')
  })
})
