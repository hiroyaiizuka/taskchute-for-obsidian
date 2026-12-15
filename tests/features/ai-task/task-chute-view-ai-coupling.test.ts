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
import TaskChutePlusPlugin from '@/main'
import * as bootstrap from '@/app/bootstrap'
import { createAiTaskManager } from '@/features/ai-task'
import {
  TaskChuteView,
  type AmbientAiTaskStartedRun,
} from '@/features/core/views/TaskChuteView'
import {
  AiRunAlreadyActiveError,
  type AiTaskStartReservation,
  type PreparedAiRun,
} from '@/features/ai-task/services/AiTaskManager'
import { AiBinaryNotFoundError } from '@/features/ai-task/services/BinaryLocator'
import {
  forgetRetainedAiTaskManager,
  pendingV2TimerHandoff,
  retireLegacyRetainedAiTaskManager,
} from '@/features/ai-task/services/AiTaskRuntimeLease'
import type { AiRunSessionStorageBridge } from '@/features/ai-task/services/AiRunSessionStateStore'
import type { AiRunCallbacks } from '@/features/ai-task/services/dispatchers/Dispatcher'
import type { AiRunRecord } from '@/features/ai-task/types'
import { AiRequestHandler } from '@/features/ai-task/uri/AiRequestHandler'
import type { TaskChutePluginLike, TaskInstance } from '@/types'
import { loadV2Bundle, makePersistentRuntime, makeRuntime, updatePlugin } from './managerHandoffHarness'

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
  requestStopForTask: jest.Mock<void, [string]>
  onChange: jest.Mock<() => void, [(record: AiRunRecord) => void]>
  invalidateBinaryCache: jest.Mock
  dispose: jest.Mock
  prepareRun?: jest.Mock<Promise<PreparedAiRun>, [TFile, { mode?: string }?]>
  reserveTaskStart?: jest.Mock<AiTaskStartReservation, [string]>
  releaseTaskStartReservation?: jest.Mock<void, [AiTaskStartReservation]>
  startPreparedRun?: jest.Mock<
    Promise<AiRunRecord>,
    [PreparedAiRun, unknown?, AiTaskStartReservation?]
  >
}

function makePreparedRun(path = TASK_PATH): PreparedAiRun {
  return {
    taskPath: path,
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
    requestStopForTask: jest.fn(),
    onChange: jest.fn().mockImplementation(() => jest.fn()),
    invalidateBinaryCache: jest.fn(),
    dispose: jest.fn(),
  }
  // Real-contract mirror: stop the task's active run when one is registered.
  // (Queueing the stop during a pending start is AiTaskManager behavior,
  // covered by its own unit tests.)
  stub.requestStopForTask.mockImplementation((taskPath: string) => {
    const active = stub.getActiveRunForTask(taskPath) as AiRunRecord | undefined
    if (active) stub.stopRun(active.id)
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

    expect(manager.reserveTaskStart).toHaveBeenCalledWith(TASK_PATH)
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

    expect(manager.reserveTaskStart).toHaveBeenCalledWith(target.task.path)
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
    expect(manager.requestStopForTask).toHaveBeenCalledWith(
      'TASKS/linked-ai.md',
    )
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
  describe.each(['3.0.9-beta.18', '3.1.3', '3.2.0-beta.8'] as const)('delayed v2 view from %s', (version) => {
    function setupViews(control: boolean, human = false, duplicate = false, group = '') {
      jest.useFakeTimers()
      jest.setSystemTime(new Date(2026, 6, 17, 10))
      const old = loadV2Bundle(version)
      const before = makeRuntime('codex')
      const after = makeRuntime('codex')
      const plugin = createPluginStub()
      const { app } = plugin
      const a = group ? before.note(`${group}/Task/Task`, 'codex') : before.file
      const logs = group ? `${group}/Log` : 'LOGS'
      plugin.pathManager.getLogDataPath = () => logs
      if (group) {
        Object.assign(before.deps.logWriter, { deps: { pathManager: { getAiLogsPath: () => group + '/AI/Logs' } } })
      }
      const b = before.note('Other', 'codex')
      const ordinary = makeTaskFile('TASKS/Ordinary.md', 'Ordinary')
      const timers = makeTaskFile(`${logs}/running-task.json`)
      const files = new Map<string, string>()
      const records = () => (JSON.parse(files.get(timers.path) ?? '[]') as {
        taskPath: string; date: string; instanceId: string
      }[])
      let pauseRead = false
      let waiting = false
      let resume!: () => void
      const paused = new Promise<void>((done) => { resume = done })
      Object.assign(app.vault.adapter, before.app.vault.adapter, {
        exists: async (path: string) => files.has(path),
        read: async (path: string) => files.get(path),
        write: async (path: string, raw: string) => { files.set(path, raw) },
        list: async (dir: string) => {
          const children = [...files.keys()].filter((path) => path.startsWith(dir + '/'))
          const names = children.map((path) => path.slice(dir.length + 1))
          return {
            files: children.filter((_, i) => !names[i].includes('/')),
            folders: [...new Set(names.filter((name) => name.includes('/')).map((name) => dir + '/' + name.split('/')[0]))],
          }
        },
      })
      Object.assign(app.vault, {
        cachedRead: before.app.vault.cachedRead,
        getAbstractFileByPath: (path: string) => files.has(path) ? (path === timers.path ? timers : makeTaskFile(path)) : null,
        create: async (path: string, raw: string) => {
          files.set(path, raw)
          return makeTaskFile(path)
        },
        modify: async (file: TFile, raw: string) => { files.set(file.path, raw) },
        read: async (file: TFile) => {
          const snapshot = files.get(file.path)
          if (pauseRead && file === timers && records().some((row) => row.instanceId === a.basename)) {
            pauseRead = false
            waiting = true
            await paused
          }
          return snapshot
        },
      })
      Object.assign(app.metadataCache, before.app.metadataCache)
      const previous = new old.AiTaskManager({ ...before.deps, app })
      old.lease.retainAiTaskManager(app, previous)
      function makeBoard(manager?: typeof previous) {
        const containerEl = document.createElement('div')
        const view = new TaskChuteView({ containerEl } as unknown as WorkspaceLeaf, { ...plugin, aiTaskManager: manager })
        view.containerEl = containerEl
        // The ItemView mock shadows this lifecycle method on the instance.
        view.onClose = TaskChuteView.prototype.onClose.bind(view)
        view.renderTaskList = jest.fn()
        view.startGlobalTimer = jest.fn()
        jest.spyOn(view, 'removeTaskLogForInstanceOnDate')
        const rows = (): TaskInstance[] => {
          const instances = [a, b].map((file) => ({
            ...makeInstance({ ai_task: true, ai_task_host: 'codex' }, file), instanceId: file.basename,
          }))
          if (human) instances.push({ ...makeInstance({}, ordinary), instanceId: 'human-1' })
          if (duplicate) instances.push({ ...instances[0], isDuplicate: true, instanceId: 'sibling-A' })
          return instances
        }
        view.taskInstances = rows()
        view.loadTasks = async () => {
          await view.ensureDayStateForCurrentDate()
          view.taskInstances = rows()
        }
        return view
      }
      const first = makeBoard(previous)
      let current: typeof previous | undefined
      let next: TaskChuteView | undefined
      async function handoff() {
        await jest.advanceTimersByTimeAsync(0)
        expect(waiting).toBe(true)
        await first.onClose()
        old.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
      }
      function acquire() {
        const deps = { ...after.deps, app }
        current = control
          ? old.lease.acquireRetainedAiTaskManager(app, deps)
          : updatePlugin(deps)
        if (control && !current && previous.isDisposed()) current = new old.AiTaskManager(deps)
        if (!current) throw new Error('Runtime missing')
        return current
      }
      function startLoading() {
        let ready!: () => void
        let fail!: (error: Error) => void
        const settings = new Promise<void>((resolve, reject) => { ready = resolve; fail = reject })
        Object.assign(app.workspace, { on: jest.fn(), onLayoutReady: jest.fn() })
        const host = Object.assign(Object.create(TaskChutePlusPlugin.prototype) as TaskChutePlusPlugin, {
          app, loadData: jest.fn(async () => { await settings; return plugin.settings }), registerEvent: jest.fn(),
        })
        // Run the real startup fence and settings await. Only initialize the
        // unlicensed manager factory once the configured paths are available.
        jest.spyOn(bootstrap, 'bootstrapPlugin').mockImplementationOnce(async () => {
          expect(createAiTaskManager(plugin)).toBeUndefined()
          return {} as Awaited<ReturnType<typeof bootstrap.bootstrapPlugin>>
        })
        const loading = host.onload()
        expect(host.loadData).toHaveBeenCalledTimes(1)
        return { loading, ready, fail }
      }
      function useOldQueue(...views: TaskChuteView[]) {
        jest.isolateModules(() => {
          const { RunningTasksService } = jest.requireActual<typeof import('@/features/core/services/RunningTasksService')>(
            '@/features/core/services/RunningTasksService',
          )
          for (const view of views) Object.assign(view, { runningTasksService: new RunningTasksService(view.plugin) })
        })
      }
      return {
        a, b, first, after, before, previous, resume, makeBoard, ordinary, records, handoff, startLoading, useOldQueue,
        // The v2 request is already suspended in restoreForDate. Its last
        // two writes use a different bundle's queue on the same adapter.
        interleaveWrites() {
          useOldQueue(first)
          let tail = Promise.resolve()
          const enqueue = <T>(path: string, work: () => Promise<T>): Promise<T> => {
            if (path !== timers.path) return work()
            const run = tail.then(async () => {
              await new Promise<void>((done) => setTimeout(done, 1))
              return work()
            })
            tail = run.then(() => undefined)
            return run
          }
          const adapter = app.vault.adapter
          const exists = adapter.exists.bind(adapter)
          const read = adapter.read.bind(adapter)
          const write = adapter.write.bind(adapter)
          Object.assign(adapter, {
            exists: (path: string) => enqueue(path, () => exists(path)),
            read: (path: string) => enqueue(path, () => read(path)),
            write: (path: string, raw: string) => enqueue(path, () => write(path, raw)),
          })
        },
        delayLoadDay() {
          const loadDay = plugin.dayStateService.loadDay
          jest.spyOn(plugin.dayStateService, 'loadDay').mockImplementationOnce(async (...args) => {
            waiting = true
            await paused
            return loadDay(...args)
          })
        },
        delayRead() { pauseRead = true },
        async beforeLicense() {
          await handoff()
          const startup = control ? old.lease.retireLegacyRetainedAiTaskManager : retireLegacyRetainedAiTaskManager
          expect(startup(app)).toBe(false)
          const board = makeBoard()
          next = board
          await board.reloadTasksAndRestore()
          return {
            board,
            async license() {
              board.plugin.aiTaskManager = acquire()
              await reconcile(board)
            },
          }
        },
        async upgrade(scenario = '', pending?: Promise<void>) {
          await handoff()
          if (scenario.startsWith('settings ')) {
            const boot = control ? undefined : startLoading()
            if (control) old.lease.retireLegacyRetainedAiTaskManager(app)
            resume()
            await jest.advanceTimersByTimeAsync(0)
            if (scenario.startsWith('settings timeout')) {
              await jest.advanceTimersByTimeAsync(10_000)
              expect(previous.isDisposed()).toBe(true)
            }
            if (boot && scenario.startsWith('settings failure')) {
              boot.fail(new Error('settings unavailable'))
              await expect(boot.loading).rejects.toThrow('settings unavailable')
            } else {
              boot?.ready()
              await boot?.loading
            }
            await pending
            await jest.advanceTimersByTimeAsync(0)
          }
          if (scenario === 'after late licensing') {
            next = makeBoard()
            await next.reloadTasksAndRestore()
          }
          const manager = acquire()
          if (next) {
            next.plugin.aiTaskManager = manager
            await reconcile(next)
          } else {
            next = makeBoard(manager)
            if (scenario === 'from yesterday') next.currentDate = new Date(2026, 6, 16)
            await next.reloadTasksAndRestore()
          }
          return { current: manager, next }
        },
        completions() {
          const month = JSON.parse(files.get(`${logs}/2026-07-tasks.json`) ?? '{}') as {
            taskExecutions?: Record<string, { taskPath: string }[]>
          }
          return (month.taskExecutions?.['2026-07-17'] ?? []).map((row) => row.taskPath)
        },
        async cleanup() {
          resume()
          if (next) await next.onClose()
          if (current) forgetRetainedAiTaskManager(current)
          old.lease.forgetRetainedAiTaskManager(previous)
          jest.restoreAllMocks()
          jest.useRealTimers()
        },
      }
    }

    test.each(['stop', 'restart', 'expiry', 'revocation'])('honors timer changes by another view during v2 handoff (%s)', async (change) => {
      const runtime = setupViews(false, true)
      const { first, previous, before, after, records } = runtime
      let other: TaskChuteView | undefined
      try {
        first.currentDate = new Date(2026, 6, 16)
        runtime.delayRead()
        const pending = first.startInstance(first.taskInstances[0])
        const { board, license } = await runtime.beforeLicense()
        const original = board.taskInstances[2]
        await board.startInstance(original)
        if (change === 'expiry') {
          await jest.advanceTimersByTimeAsync(10_001)
          expect(previous.isDisposed()).toBe(true)
        } else {
          await license()
          if (change === 'revocation') {
            forgetRetainedAiTaskManager(previous)
            previous.dispose()
            board.plugin.aiTaskManager = undefined
          }
        }
        other = runtime.makeBoard(board.plugin.aiTaskManager)
        await other.reloadTasksAndRestore()
        await jest.advanceTimersByTimeAsync(1_000)
        await other.stopInstance(other.taskInstances[2])
        expect(original.state).toBe('running')
        expect(records().some((row) => row.taskPath === original.task.path)).toBe(false)
        if (change === 'restart') {
          await other.reloadTasksAndRestore()
          await other.startInstance(other.taskInstances[2])
          expect(other.taskInstances[2].startTime).not.toEqual(original.startTime)
        }
        runtime.resume()
        await pending
        await jest.advanceTimersByTimeAsync(11_000)
        await board.reloadTasksAndRestore()
        const restarted = change === 'restart'
        expect(records().filter((row) => row.taskPath === original.task.path)).toHaveLength(restarted ? 1 : 0)
        expect(board.taskInstances[2].startTime).toEqual(restarted ? other.taskInstances[2].startTime : undefined)
        expect(before.start).not.toHaveBeenCalled()
        expect(after.start).not.toHaveBeenCalled()
      } finally {
        await other?.onClose()
        await runtime.cleanup()
      }
    })

    test('does not replay an unsuccessful save from a new view after rollback', async () => {
      const runtime = setupViews(false, true)
      const { first, records } = runtime
      try {
        first.currentDate = new Date(2026, 6, 16)
        runtime.delayRead()
        const pending = first.startInstance(first.taskInstances[0])
        const { next } = await runtime.upgrade()
        const human = next.taskInstances[2]
        const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)
        jest.spyOn(next.plugin.app.vault.adapter, 'write').mockRejectedValueOnce(new Error('Save failed'))
        await next.startInstance(human)
        expect(error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ message: 'Save failed' }))
        expect(records().some((row) => row.taskPath === human.task.path)).toBe(false)
        runtime.resume()
        await pending
        await jest.advanceTimersByTimeAsync(11_000)
        expect(records()).toEqual([])
      } finally {
        await runtime.cleanup()
      }
    })

    test('keeps a newer generation written between the old board save and reservation release', async () => {
      const runtime = setupViews(false, true)
      const { first, records } = runtime
      try {
        first.currentDate = new Date(2026, 6, 16)
        runtime.delayRead()
        const pending = first.startInstance(first.taskInstances[0])
        const { next } = await runtime.upgrade()
        await next.startInstance(next.taskInstances[2])
        const human = records().find((row) => row.taskPath === next.taskInstances[2].task.path)
        const latest = { ...human, startTime: new Date(2026, 6, 17, 10, 1).toISOString() }
        const save = first.runningTasksService.save.bind(first.runningTasksService)
        jest.spyOn(first.runningTasksService, 'save').mockImplementationOnce(async (...args) => {
          await save(...args)
          await first.plugin.app.vault.adapter.write('LOGS/running-task.json', JSON.stringify([latest]))
        })
        runtime.resume()
        await pending
        await jest.advanceTimersByTimeAsync(11_000)
        expect(records()).toEqual([latest])
      } finally {
        await runtime.cleanup()
      }
    })

    test('a live A with a late read stays attached and keeps its timer', async () => {
      const runtime = setupViews(false)
      const { first, a, previous, resume, records } = runtime
      try {
        await first.startInstance(first.taskInstances[0])
        const run = previous.getActiveRunForTask(a.path)
        expect(run?.status).toBe('running')
        runtime.delayRead()
        const loading = first.reloadTasksAndRestore()
        const { current, next } = await runtime.upgrade()
        resume()
        await loading
        await jest.advanceTimersByTimeAsync(11_000)
        expect(current.getActiveRunForTask(a.path)).toBe(run)
        expect(next.taskInstances[0].state).toBe('running')
        expect(records().map((row) => row.taskPath)).toEqual([a.path])
      } finally {
        await runtime.cleanup()
      }
    })

    test.each(['stop B', 'change day'])('after B starts, %s before the old A rolls back', async (scenario) => {
      const runtime = setupViews(false)
      const { first, b, resume, records } = runtime
      try {
        first.currentDate = new Date(2026, 6, 16)
        runtime.delayRead()
        const pending = first.startInstance(first.taskInstances[0])
        const { next } = await runtime.upgrade()
        await next.startInstance(next.taskInstances[1])
        if (scenario === 'stop B') {
          jest.spyOn(next.executionLogService, 'saveTaskLog').mockResolvedValue(undefined)
          await next.stopInstance(next.taskInstances[1])
          expect(next.taskInstances[1].state).toBe('done')
        } else {
          next.currentDate = new Date(2026, 6, 16)
          await next.reloadTasksAndRestore()
          const human = makeHumanInstance('Scheduled')
          human.state = 'running'
          human.startTime = new Date(2026, 6, 16, 11)
          next.taskInstances.push(human)
          await next.saveRunningTasksState()
        }
        resume()
        await pending
        await jest.advanceTimersByTimeAsync(11_000)
        expect(next.taskInstances[0].state).toBe('idle')
        expect(records().filter((row) => row.date === '2026-07-17').map((row) => row.taskPath))
          .toEqual(scenario === 'stop B' ? [] : [b.path])
        expect(records().filter((row) => row.date === '2026-07-16')).toHaveLength(scenario === 'stop B' ? 0 : 1)
      } finally {
        await runtime.cleanup()
      }
    })

    test.each(['settings failure', 'deadline', 'late startup'])('bounds a reserved v2 start waiting for storage (%s)', async (reason) => {
      const runtime = setupViews(false)
      const { first, previous, before, a } = runtime
      try {
        first.currentDate = new Date(2026, 6, 16)
        runtime.delayRead()
        const pending = first.startInstance(first.taskInstances[0])
        await runtime.handoff()
        const elapsed = reason === 'late startup' ? 9000 : 0
        await jest.advanceTimersByTimeAsync(elapsed)
        const boot = runtime.startLoading()
        runtime.resume()
        await jest.advanceTimersByTimeAsync(0)
        expect(previous.hasTaskRunLifecycle(a.path)).toBe(true)
        if (reason === 'settings failure') {
          boot.fail(new Error('settings unavailable'))
          await expect(boot.loading).rejects.toThrow('settings unavailable')
        } else {
          await jest.advanceTimersByTimeAsync(10_000 - elapsed)
          expect(previous.isDisposed()).toBe(true)
        }
        await jest.advanceTimersByTimeAsync(0)
        expect(pendingV2TimerHandoff(first.app)).toBeUndefined()
        await pending
        expect(previous.hasTaskRunLifecycle(a.path)).toBe(false)
        if (reason !== 'settings failure') {
          boot.ready()
          await boot.loading
        }
        expect(runtime.records()).toEqual([])
        expect(before.start).not.toHaveBeenCalled()
      } finally {
        await runtime.cleanup()
      }
    })

    describe.each(['v2 control', 'v3 upgrade'])('%s', (target) => {
      const control = target === 'v2 control'
      test.each(['start human', 'stop AI', 'stop AI after A stopped'])('keeps an old B save queued ahead of the A rollback (%s)', async (action) => {
        const runtime = setupViews(control, true)
        const { first, previous, before, after, records, completions } = runtime
        const side = runtime.makeBoard(previous)
        const stopping = action.startsWith('stop AI')
        const index = stopping ? 1 : 2
        const path = side.taskInstances[index].task.path
        const saved = () => records().filter((row) => row.taskPath === path).length
        const logs = () => action.endsWith('A stopped') ? completions().filter((task) => task === path) : completions()
        let finishWrite!: () => void
        const writing = new Promise<void>((done) => { finishWrite = done })
        try {
          if (stopping) {
            await side.startInstance(side.taskInstances[index])
            before.start.mock.calls[0][1].onExit({ status: 'succeeded', exitCode: 0, signal: null })
            await jest.advanceTimersByTimeAsync(1000)
          }
          const completed = previous.getRuns()[0]
          first.currentDate = new Date(2026, 6, 16)
          await first.reloadTasksAndRestore()
          runtime.delayRead()
          const pending = first.startInstance(first.taskInstances[0])
          await jest.advanceTimersByTimeAsync(0)
          if (action.endsWith('A stopped')) {
            await side.reloadTasksAndRestore()
            await side.stopInstance(side.taskInstances[0])
            await side.executionLogService.ensureReconciled()
            expect(records().map((row) => row.taskPath)).toEqual([path])
          }
          // Closing B's pane on yesterday's board removes B by instance ID.
          // Only A's stale view will subsequently replace today's board.
          if (stopping) side.currentDate = new Date(2026, 6, 16)
          await side.reloadTasksAndRestore()
          runtime.useOldQueue(first, side)
          const adapter = first.app.vault.adapter
          const write = adapter.write.bind(adapter)
          let blocked = false
          jest.spyOn(adapter, 'write').mockImplementation(async (...args) => {
            if (!blocked && args[0] === 'LOGS/running-task.json') {
              blocked = true
              await writing
            }
            return write(...args)
          })
          const saving = stopping
            ? (side as unknown as { stopTaskForAiRunClose(record: AiRunRecord): Promise<void> }).stopTaskForAiRunClose(completed)
            : side.startInstance(side.taskInstances[index])
          await jest.advanceTimersByTimeAsync(0)
          expect(blocked).toBe(true)
          await side.onClose()
          const { current, next } = await runtime.upgrade()
          runtime.resume()
          await jest.advanceTimersByTimeAsync(0)
          expect(saved()).toBe(Number(stopping))
          finishWrite()
          await Promise.all([saving, pending])
          await side.executionLogService.ensureReconciled()
          await jest.advanceTimersByTimeAsync(0)
          expect(logs()).toEqual(stopping ? [path] : [])
          if (completed) current.releaseRun(completed.id)
          const persisted = saved()
          await next.reloadTasksAndRestore()
          await next.executionLogService.ensureReconciled()
          expect({
            persisted, running: next.taskInstances[index].state === 'running',
            log: logs(), deletes: jest.mocked(next.removeTaskLogForInstanceOnDate).mock.calls.length,
          }).toEqual({ persisted: Number(!stopping), running: !stopping, log: stopping ? [path] : [], deletes: 0 })
          expect(after.start).toHaveBeenCalledTimes(Number(control))
        } finally {
          finishWrite()
          await side.onClose()
          await runtime.cleanup()
        }
      })

      const changes = ['start AI', 'stop AI', 'start human', 'stop human', 'restart human']
      test.each([
        ...['ready', 'settings pending'].flatMap((timing) => changes.map((action) => ({ action, timing }))),
        ...['settings failure', 'settings timeout', 'settings failure after stop A', 'settings timeout after stop A'].flatMap((timing) =>
          ['start human', 'stop human', 'stop AI'].map((action) => ({ action, timing }))),
        ...['move A', 'stop A'].flatMap((timing) => ['start human', 'stop AI'].map((action) => ({ action, timing }))),
      ])(
        'keeps B changes committed between the old A read and the update ($action, $timing)', async ({ action, timing }) => {
          const unavailable = timing.startsWith('settings failure') || timing.startsWith('settings timeout')
          const runtime = setupViews(control, true, false, unavailable ? 'Example/TaskChute' : '')
          const { first, previous, before, after, records, completions } = runtime
          const side = runtime.makeBoard(previous)
          const index = action.endsWith('AI') ? 1 : 2
          const path = side.taskInstances[index].task.path
          const saved = () => records().filter((row) => row.taskPath === path)
          try {
            const stopping = !action.startsWith('start')
            if (stopping) {
              await side.startInstance(side.taskInstances[index])
              await jest.advanceTimersByTimeAsync(1000)
            }
            const completed = previous.getActiveRunForTask(path)
            if (completed) {
              before.start.mock.calls[0][1].onExit({ status: 'succeeded', exitCode: 0, signal: null })
              await jest.advanceTimersByTimeAsync(1000)
              expect(completed.status).toBe('succeeded')
            }
            first.currentDate = new Date(2026, 6, 16)
            await first.reloadTasksAndRestore()
            runtime.delayRead()
            const pending = first.startInstance(first.taskInstances[0])
            await jest.advanceTimersByTimeAsync(0)
            await side.reloadTasksAndRestore()
            expect(side.taskInstances[0].state).toBe('running')
            if (stopping) {
              await side.stopInstance(side.taskInstances[index])
              await side.executionLogService.ensureReconciled()
            }
            const running = !action.startsWith('stop')
            if (running) {
              if (stopping) await side.reloadTasksAndRestore()
              await side.startInstance(side.taskInstances[index])
            }
            const dates = () => records().filter((row) => row.taskPath === runtime.a.path).map((row) => row.date)
            if (timing === 'move A') {
              Object.assign(side.app, { fileManager: { processFrontMatter: jest.fn() } })
              expect(await side.taskScheduleController.moveTaskToDate(side.taskInstances[0], '2026-07-18')).toBe(true)
              expect(dates()).toEqual(['2026-07-18'])
            } else if (timing.endsWith('stop A')) {
              await side.stopInstance(side.taskInstances[0])
              await side.executionLogService.ensureReconciled()
              expect(dates()).toEqual([])
            }
            const confirmed = saved()
            expect(confirmed).toHaveLength(running ? 1 : 0)
            const logs = () => timing.endsWith('stop A') ? completions().filter((task) => task === path) : completions()
            expect(logs()).toEqual(stopping ? [path] : [])
            await side.onClose()
            const { next, current } = await runtime.upgrade(timing, pending)
            if (!timing.startsWith('settings ')) expect(next.taskInstances[index].state === 'running').toBe(running)
            runtime.resume()
            await pending
            await jest.advanceTimersByTimeAsync(11_000)
            const persisted = saved()
            // Closing the finished tab removes the last ownership evidence.
            // Restoring a stale B would now delete its completion as orphaned.
            if (completed) current.releaseRun(completed.id)
            await next.reloadTasksAndRestore()
            await next.executionLogService.ensureReconciled()
            expect({
              persisted, running: next.taskInstances[index].state === 'running',
              log: logs(), deletes: jest.mocked(next.removeTaskLogForInstanceOnDate).mock.calls
                .filter((args) => !control || !timing.startsWith('settings timeout') || args[3] === path).length,
            }).toEqual({ persisted: confirmed, running, log: stopping ? [path] : [], deletes: 0 })
            if (!control) expect(dates()).toEqual([])
            const oldLaunch = control && timing.startsWith('settings ')
            expect(before.start).toHaveBeenCalledTimes(Number(oldLaunch) + Number(index === 1))
            expect(after.start).toHaveBeenCalledTimes(Number(control && !oldLaunch))
          } finally {
            await side.onClose()
            await runtime.cleanup()
          }
        },
      )

      test.each(['2026-07-15', '2026-07-18'])('does not leave the rejected A timer on %s blocking a retry', async (date) => {
        const runtime = setupViews(control)
        const { first, a, records, before, after } = runtime
        try {
          first.currentDate = new Date(2026, 6, 16)
          runtime.delayRead()
          const pending = first.startInstance(first.taskInstances[0])
          const { next, current } = await runtime.upgrade()
          Object.assign(next.app, { fileManager: { processFrontMatter: jest.fn() } })
          expect(await next.taskScheduleController.moveTaskToDate(next.taskInstances[0], date)).toBe(true)
          expect(records().map((row) => row.date)).toEqual([date])
          runtime.resume()
          await pending
          await jest.advanceTimersByTimeAsync(11_000)
          const note = { path: a.path, taskId: 'a', name: a.basename, isAiTask: true }
          next.taskInstances[0].task.taskId = note.taskId
          const api = new AiRequestHandler({
            unavailableReason: () => null, getManager: () => current, findTask: () => note, taskAtPath: () => note,
            loadRunningTimers: () => next.runningTasksService.loadAll(),
            startAiTask: (id) => next.startAiTaskForRequest(id),
            reconcileInterruptedRuns: () => reconcile(next), stopTaskTimers: async () => 'done', closeRunTabs: () => {},
          })
          const request = { requestId: 'retry', taskId: note.taskId }
          const status = await api.handle({ ...request, op: 'ai-status' })
          const dates = records().map((row) => row.date)
          expect(before.start).not.toHaveBeenCalled()
          expect(after.start).toHaveBeenCalledTimes(control ? 1 : 0)
          const retry = await api.handle({ ...request, op: 'start-ai' })
          expect({
            dates, timers: status?.timers?.length, runs: status?.runs?.length, reason: retry?.reason,
            launched: retry?.runs?.length, dispatches: after.start.mock.calls.length,
          }).toEqual({
            dates: control ? [date] : [], timers: control ? 1 : 0, runs: control ? 1 : 0,
            reason: control ? 'already_running' : undefined, launched: 1, dispatches: 1,
          })
        } finally {
          await runtime.cleanup()
        }
      })

      test.each(['start AI', 'start human', 'stop human'])('protects a completed sibling of A independently of B (%s)', async (action) => {
        const runtime = setupViews(control, true, true)
        const { first, a, before, records } = runtime
        try {
          const sibling = first.taskInstances[3]
          await first.startInstance(sibling)
          const completed = runtime.previous.getActiveRunForTask(a.path)
          expect(completed?.instanceId).toBe(sibling.instanceId)
          await jest.advanceTimersByTimeAsync(1000)
          before.start.mock.calls[0][1].onExit({ status: 'succeeded', exitCode: 0, signal: null })
          await jest.advanceTimersByTimeAsync(1000)
          expect(completed?.status).toBe('succeeded')
          if (action === 'stop human') await first.startInstance(first.taskInstances[2])
          first.currentDate = new Date(2026, 6, 16)
          await first.reloadTasksAndRestore()
          runtime.delayRead()
          const pending = first.startInstance(first.taskInstances[0])
          const { next } = await runtime.upgrade()
          expect(next.taskInstances[0].state).toBe('running')
          expect(next.taskInstances[3].state).toBe('running')
          const b = next.taskInstances[action === 'start AI' ? 1 : 2]
          if (action === 'stop human') await next.stopInstance(b)
          else await next.startInstance(b)
          runtime.resume()
          await pending
          await jest.advanceTimersByTimeAsync(11_000)
          expect({
            original: next.taskInstances[0].state, sibling: next.taskInstances[3].state,
            saved: records().map((row) => row.instanceId).sort(),
          }).toEqual({
            original: control ? 'running' : 'idle', sibling: 'running',
            saved: [sibling.instanceId, ...(control ? [a.basename] : []), ...(action === 'stop human' ? [] : [b.instanceId])].sort(),
          })
        } finally {
          await runtime.cleanup()
        }
      })

      test.each(['stop existing', 'stop new', 'keep new', 'rename back'])('preserves a human timer rename across rollback (%s)', async (action) => {
        const runtime = setupViews(control, true)
        const { first, ordinary, records, completions } = runtime
        try {
          if (action === 'stop existing') await first.startInstance(first.taskInstances[2])
          first.currentDate = new Date(2026, 6, 16)
          await first.reloadTasksAndRestore()
          runtime.delayRead()
          const pending = first.startInstance(first.taskInstances[0])
          const { next } = await runtime.upgrade()
          if (action !== 'stop existing') await next.startInstance(next.taskInstances[2])
          const oldPath = ordinary.path
          ordinary.path = 'TASKS/Renamed.md'
          ordinary.basename = 'Renamed'
          const view = next as unknown as { handleFileRename(file: TFile, old: string): Promise<void> }
          await view.handleFileRename(ordinary, oldPath)
          expect(records().some((row) => row.taskPath === ordinary.path)).toBe(true)
          if (action === 'rename back') {
            const renamed = ordinary.path
            ordinary.path = oldPath
            ordinary.basename = 'Ordinary'
            await view.handleFileRename(ordinary, renamed)
          }
          const stop = action.startsWith('stop')
          if (stop) await next.stopInstance(next.taskInstances[2])
          runtime.resume()
          await pending
          await jest.advanceTimersByTimeAsync(11_000)
          await next.executionLogService.ensureReconciled()
          expect(completions()).toEqual(stop ? [ordinary.path] : [])
          expect(records().filter((row) => row.instanceId === 'human-1').map((row) => row.taskPath))
            .toEqual(stop ? [] : [ordinary.path])
        } finally {
          await runtime.cleanup()
        }
      })

      test.each([false, true])('handles the first queued save spanning reservation release (licensed %s)', async (licensed) => {
        const runtime = setupViews(control, true)
        const { first, before, after, records } = runtime
        try {
          first.currentDate = new Date(2026, 6, 16)
          runtime.delayRead()
          const pending = first.startInstance(first.taskInstances[0])
          const next = licensed ? (await runtime.upgrade()).next : (await runtime.beforeLicense()).board
          runtime.interleaveWrites()
          runtime.resume()
          await jest.advanceTimersByTimeAsync(4)
          const start = next.startInstance(next.taskInstances[2])
          await jest.advanceTimersByTimeAsync(3000)
          await Promise.all([pending, start])
          const saved = records().map((row) => row.instanceId).sort()
          const loading = next.reloadTasksAndRestore()
          await jest.advanceTimersByTimeAsync(3000)
          await loading
          expect({
            saved, a: next.taskInstances[0].state, human: next.taskInstances[2].state,
            launches: before.start.mock.calls.length + after.start.mock.calls.length,
          }).toEqual({
            saved: control ? ['Task', 'human-1'] : ['human-1'], a: control ? 'running' : 'idle',
            human: 'running', launches: control ? 1 : 0,
          })
        } finally {
          await runtime.cleanup()
        }
      })

      test.each(['stay', 'return', 'overlap'])('keeps just the target date after another view moves a running timer (%s)', async (move) => {
        const runtime = setupViews(control, true)
        const { first, records } = runtime
        let other: TaskChuteView | undefined
        try {
          first.currentDate = new Date(2026, 6, 16)
          runtime.delayRead()
          const pending = first.startInstance(first.taskInstances[0])
          const { next, current } = await runtime.upgrade()
          const human = next.taskInstances[2]
          await next.startInstance(human)
          other = runtime.makeBoard(current)
          if (move === 'overlap') {
            runtime.interleaveWrites()
            runtime.resume()
            await jest.advanceTimersByTimeAsync(2)
          }
          const moving = other.runningTasksService.moveRunningTaskToDateStrict({
            instanceId: human.instanceId, targetDate: '2026-07-16',
          })
          if (move === 'overlap') await jest.advanceTimersByTimeAsync(3000)
          expect(await moving).toBe(1)
          if (move === 'return') {
            expect(await other.runningTasksService.moveRunningTaskToDateStrict({
              instanceId: human.instanceId, targetDate: '2026-07-17',
            })).toBe(1)
          }
          runtime.resume()
          await pending
          await jest.advanceTimersByTimeAsync(11_000)
          expect(records().filter((row) => row.taskPath === human.task.path).map((row) => row.date))
            .toEqual([move === 'return' ? '2026-07-17' : '2026-07-16'])
        } finally {
          await other?.onClose()
          await runtime.cleanup()
        }
      })

      test('keeps a pre-existing timer stopped when the old read still includes it', async () => {
        const runtime = setupViews(control, true)
        const { first, records } = runtime
        try {
          const human = first.taskInstances[2]
          await first.startInstance(human)
          first.currentDate = new Date(2026, 6, 16)
          await first.reloadTasksAndRestore()
          runtime.delayRead()
          const pending = first.startInstance(first.taskInstances[0])
          const { next } = await runtime.upgrade('from yesterday')
          await next.stopTaskTimersForRequest(human.task.path)
          expect(records().some((row) => row.taskPath === human.task.path)).toBe(false)
          runtime.resume()
          await pending
          await jest.advanceTimersByTimeAsync(11_000)
          expect(records().some((row) => row.taskPath === human.task.path)).toBe(false)
        } finally {
          await runtime.cleanup()
        }
      })

      test.each([
        ['close tab', null], ['restart terminals', null], ['close board', null],
        ['close tab', 2], ['restart terminals', 2], ['close tab', 4], ['restart terminals', 4],
      ] as const)('keeps the offscreen completion when B stops via %s (delay %s)', async (action, tick) => {
        const runtime = setupViews(control)
        const { first, after, b, records, completions } = runtime
        let replacement: TaskChuteView | undefined
        try {
          first.currentDate = new Date(2026, 6, 16)
          runtime.delayRead()
          const pending = first.startInstance(first.taskInstances[0])
          const { next, current } = await runtime.upgrade()
          await next.startInstance(next.taskInstances[1])
          const run = current.getActiveRunForTask(b.path)
          if (!run || run.mode !== 'terminal') throw new Error('Expected a terminal run')
          next.currentDate = new Date(2026, 6, 16)
          await next.reloadTasksAndRestore()
          await jest.advanceTimersByTimeAsync(1000)
          if (tick !== null) {
            runtime.interleaveWrites()
            runtime.resume()
            await jest.advanceTimersByTimeAsync(tick)
          }
          const pane = next as unknown as { stopTaskForAiRunClose(record: AiRunRecord): Promise<void> }
          const stopping = action === 'restart terminals'
            ? next.stopAiTaskTimersForTerminalRestart()
            : pane.stopTaskForAiRunClose(run)
          if (action === 'close board') await next.onClose()
          if (tick !== null) await jest.advanceTimersByTimeAsync(3000)
          await stopping
          after.start.mock.calls[0][1].onExit({ status: 'stopped', exitCode: null, signal: 'SIGTERM' })
          current.releaseRun(run.id)
          await next.executionLogService.ensureReconciled()
          const beforeReload = completions()
          if (tick === null) {
            expect(beforeReload).toEqual([b.path])
            expect(records().some((row) => row.taskPath === b.path)).toBe(false)
          }

          runtime.resume()
          await pending
          await jest.advanceTimersByTimeAsync(11_000)
          const saved = records().filter((row) => row.taskPath === b.path)
          if (action === 'close board') replacement = runtime.makeBoard(current)
          const board = replacement ?? next
          board.currentDate = new Date(2026, 6, 17)
          const loading = board.reloadTasksAndRestore()
          if (tick !== null) await jest.advanceTimersByTimeAsync(3000)
          await loading
          await board.executionLogService.ensureReconciled()
          // Only the v2 control has also launched A before a delayed restart.
          const expected = control && action === 'restart terminals' && tick !== null ? [b.path, runtime.a.path] : [b.path]
          expect({
            saved, beforeReload: beforeReload.sort(), completed: completions().sort(),
            deletes: jest.mocked(board.removeTaskLogForInstanceOnDate).mock.calls.length,
          }).toEqual({ saved: [], beforeReload: expected, completed: expected, deletes: 0 })
          expect(after.stop).toHaveBeenCalledTimes(expected.length)
          expect(after.start).toHaveBeenCalledTimes(control ? 2 : 1)
        } finally {
          await replacement?.onClose()
          await runtime.cleanup()
        }
      })

      test.each(['before', 'after'])('preserves a human timer started without a license when A settles %s acquisition', async (timing) => {
        const runtime = setupViews(control, true)
        const { first, after, before, records } = runtime
        try {
          first.currentDate = new Date(2026, 6, 16)
          runtime.delayRead()
          const pending = first.startInstance(first.taskInstances[0])
          const { board, license } = await runtime.beforeLicense()
          const human = board.taskInstances[2]
          await board.startInstance(human)
          expect(human.state).toBe('running')
          expect(records().some((row) => row.taskPath === human.task.path)).toBe(true)
          if (timing === 'after') await license()
          runtime.resume()
          await pending
          await jest.advanceTimersByTimeAsync(0)
          if (timing === 'before') await license()
          await jest.advanceTimersByTimeAsync(11_000)
          await board.reloadTasksAndRestore()
          expect({
            saved: records().filter((row) => row.taskPath === human.task.path).length,
            timer: board.taskInstances[2].state,
            startedAt: board.taskInstances[2].startTime,
            aiStarts: before.start.mock.calls.length + after.start.mock.calls.length,
          }).toEqual({ saved: 1, timer: 'running', startedAt: human.startTime, aiStarts: control ? 1 : 0 })
          expect(board.taskInstances[0].state).toBe(control ? 'running' : 'idle')
        } finally {
          await runtime.cleanup()
        }
      })

      test('a closed view resuming loadDay cannot repair the new running task', async () => {
        const runtime = setupViews(control)
        const { a, first, previous, resume, records } = runtime
        try {
          runtime.delayLoadDay()
          const loading = first.reloadTasksAndRestore()
          const { current, next } = await runtime.upgrade()
          await next.startInstance(next.taskInstances[0])
          expect(records()).toHaveLength(1)
          resume()
          await loading
          expect(current.getActiveRunForTask(a.path)?.status).toBe('running')
          expect(records().map((row) => row.taskPath)).toEqual([a.path])
          expect(first.removeTaskLogForInstanceOnDate).not.toHaveBeenCalled()
          if (!control) {
            const repair = jest.fn()
            expect(await previous.coordinateOrphanedTaskStateReconciliation(a.path, undefined, repair)).toBe(false)
            expect(await previous.coordinateInterruptedTaskStateReconciliation('missing', {}, repair)).toBe(false)
            expect(repair).not.toHaveBeenCalled()
          }
        } finally {
          await runtime.cleanup()
        }
      })

      test.each(['before rollback', 'after rollback', 'from yesterday', 'after late licensing'])('B starts %s', async (timing) => {
        const runtime = setupViews(control)
        const { a, b, first, resume, records, after } = runtime
        try {
          first.currentDate = new Date(2026, 6, 16)
          runtime.delayRead()
          const pending = first.startInstance(first.taskInstances[0])
          const { current, next } = await runtime.upgrade(timing)
          expect(records()).toMatchObject([{ taskPath: a.path, date: '2026-07-17' }])
          if (timing !== 'after rollback') await next.startInstance(next.taskInstances[1])
          expect(next.taskInstances[0].state).toBe('running')
          resume()
          await pending
          if (timing === 'after rollback') await next.startInstance(next.taskInstances[1])
          await jest.advanceTimersByTimeAsync(11_000)
          expect(current.getActiveRunForTask(b.path)?.status).toBe('running')
          expect({
            saved: records().map((row) => row.taskPath).sort(),
            first: first.taskInstances[0].state, next: next.taskInstances[0].state,
            activeA: current.getActiveRunForTask(a.path)?.status,
          }).toEqual({
            saved: (control ? [a.path, b.path] : [b.path]).sort(),
            first: control ? 'running' : 'idle', next: control ? 'running' : 'idle',
            activeA: control ? 'running' : undefined,
          })
          expect(after.start).toHaveBeenCalledTimes(control ? 2 : 1)
        } finally {
          await runtime.cleanup()
        }
      })
    })
  })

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

  describe.each(['3.1.3', '3.2.0-beta.8'] as const)('v2 timer handoff from %s', (version) => {
    test.each(['reserved start', 'reserved start with another run', 'orphan repair', 'interrupted repair'])(
      'keeps the task locked until the old view finishes its %s',
      async (scenario) => {
        jest.useFakeTimers()
        const old = loadV2Bundle(version)
        const before = makeRuntime()
        const after = makeRuntime()
        const plugin = createPluginStub()
        const { app } = plugin
        const vault = new Map<string, string>()
        const saved = () => JSON.parse(vault.get('LOGS/running-task.json') ?? '[]') as unknown[]
        Object.assign(app.vault.adapter, before.app.vault.adapter, {
          exists: async (path: string) => vault.has(path),
          read: async (path: string) => vault.get(path),
          write: async (path: string, data: string) => { vault.set(path, data) },
        })
        Object.assign(app.vault, { cachedRead: before.app.vault.cachedRead })
        Object.assign(app.metadataCache, before.app.metadataCache)
        const frontmatter = { ai_task: true, ai_task_host: 'antigravity' }
        const original = makeInstance(frontmatter, before.file)
        const record = makeRecord({ taskPath: before.file.path, instanceId: original.instanceId })
        const sessionState = scenario === 'interrupted repair' ? {
          load: () => [{ record, extraArgs: [] }],
          flush: jest.fn(), saveNow: jest.fn(), scheduleSave: jest.fn(),
        } : undefined
        const previous = new old.AiTaskManager({ ...before.deps, app, sessionState })
        const first = createView({ ...plugin, aiTaskManager: previous })
        first.view.taskInstances = [original]
        let finishStart!: () => void
        const saving = new Promise<void>((done) => { finishStart = done })
        let finishDelete!: () => void
        const deleting = new Promise<void>((done) => { finishDelete = done })
        const service = first.view.runningTasksService
        const remove = service.deleteByInstanceOrPathStrict.bind(service)
        const deletion = jest.spyOn(service, 'deleteByInstanceOrPathStrict').mockImplementation(async (...args) => {
          await deleting
          return remove(...args)
        })
        jest.spyOn(first.view, 'removeTaskLogForInstanceOnDate').mockResolvedValue(undefined)
        const persistStart = async (view: TaskChuteView, instance: TaskInstance) => {
          instance.state = 'running'
          instance.startTime = new Date()
          await view.saveRunningTasksState()
        }
        first.execution.startInstance.mockImplementation(async (instance) => {
          await persistStart(first.view, instance)
          await saving
          return true
        })
        let current: typeof previous | undefined
        let pending: Promise<void> | undefined
        try {
          old.lease.retainAiTaskManager(app, previous)
          if (scenario === 'reserved start with another run') {
            await previous.startRun(before.note('Side', 'cursor'), { mode: 'terminal' })
          }
          const repairing = scenario === 'orphan repair' || scenario === 'interrupted repair'
          if (repairing) {
            await persistStart(first.view, original)
            pending = reconcile(first.view)
          } else {
            pending = first.view.startInstance(original)
          }
          await jest.advanceTimersByTimeAsync(0)
          expect(saved()).toHaveLength(1)
          if (scenario === 'interrupted repair') {
            expect(previous.getRun(record.id)?.status).toBe('interrupted')
            previous.releaseRun(record.id)
            expect(previous.getRuns()).toEqual([])
          }
          expect(previous.hasTaskRunLifecycle(before.file.path)).toBe(!repairing)
          old.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
          current = updatePlugin({ ...after.deps, app })
          const next = createView({ ...plugin, aiTaskManager: current })
          const fresh = makeInstance(frontmatter, before.file)
          next.view.taskInstances = [fresh]
          next.execution.startInstance.mockImplementation(async (instance) => {
            await persistStart(next.view, instance)
            return true
          })
          await next.view.startInstance(fresh)
          const startsBeforeRollback = after.start.mock.calls.length
          finishStart()
          await jest.advanceTimersByTimeAsync(0)
          expect(deletion).toHaveBeenCalledTimes(1)
          if (!startsBeforeRollback) await next.view.startInstance(fresh)
          const startsDuringRollback = after.start.mock.calls.length
          finishDelete()
          await pending
          expect({
            startsBeforeRollback, startsDuringRollback, saved: saved().length,
            active: current.getActiveRunForTask(before.file.path)?.status,
          }).toEqual({ startsBeforeRollback: 0, startsDuringRollback: 0, saved: 0, active: undefined })
          expect(current).toBe(previous)
          expect(next.execution.startInstance).not.toHaveBeenCalled()
          expect(before.start).toHaveBeenCalledTimes(scenario === 'reserved start with another run' ? 1 : 0)
          await next.view.startInstance(fresh)
          expect(after.start).toHaveBeenCalledTimes(1)
          expect(after.start.mock.calls[0][0].terminalFallbackCommand).toBe('agy')
          expect(saved()).toHaveLength(1)
          expect(current.getActiveRunForTask(before.file.path)?.status).toBe('running')
        } finally {
          finishStart()
          finishDelete()
          await pending
          if (current) forgetRetainedAiTaskManager(current)
          old.lease.forgetRetainedAiTaskManager(previous)
          jest.restoreAllMocks()
          jest.useRealTimers()
        }
      },
    )
  })

  test.each(['quota exceeded', 'history evicted'])(
    'keeps an unlinked timer after a completed v2 run is missing from storage (%s)',
    async (reason) => {
      const prior = loadV2Bundle()
      const data = new Map<string, unknown>()
      const storage: AiRunSessionStorageBridge = {
        loadLocalStorage: (key) => data.get(key),
        saveLocalStorage: (key, value) => {
          if (reason === 'quota exceeded' && JSON.stringify(value).length > 4096) {
            throw new Error('Quota exceeded')
          }
          data.set(key, value)
        },
      }
      const before = makePersistentRuntime('codex', storage)
      const after = makePersistentRuntime('codex', storage)
      const previous = new prior.AiTaskManager(before.deps)
      const start = before.deps.dispatchers.codex.start.mockReturnValue({ stop: jest.fn() })
      const inst = makeInstance({ ai_task: true, ai_task_host: 'codex' }, before.file)
      inst.state = 'running'
      const startedAt = new Date()
      inst.startTime = startedAt
      let current: typeof previous | undefined
      jest.useFakeTimers()
      try {
        prior.lease.retainAiTaskManager(before.app, previous)
        const run = await previous.startRun(before.file, { mode: 'headless', instanceId: inst.instanceId })
        const callbacks = start.mock.calls[0][1] as AiRunCallbacks
        if (reason === 'quota exceeded') callbacks.onEvent({ kind: 'assistant-text', text: 'x'.repeat(7000) })
        callbacks.onExit({ status: 'succeeded', exitCode: 0, signal: null })
        if (reason === 'history evicted') {
          for (let index = 1; index <= 12; index++) {
            await previous.startRun(before.note(`Later ${index}`, 'codex'), { mode: 'headless' })
            const later = start.mock.calls[index][1] as AiRunCallbacks
            later.onExit({ status: 'succeeded', exitCode: 0, signal: null })
          }
        }
        previous.persistSessionStateForRendererReload()
        expect(run.status).toBe('succeeded')
        const saved = after.deps.sessionState.load().find(({ record }) => record.id === run.id)
        expect(saved?.record.status).toBe(reason === 'quota exceeded' ? 'starting' : undefined)

        prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
        current = updatePlugin({ ...after.deps, app: before.app })
        const { view } = createView({ ...createPluginStub(), aiTaskManager: current })
        const cleanup = stubInterruptedCleanup(view)
        view.taskInstances = [inst]
        view.currentInstance = inst
        await reconcile(view)
        expect({
          state: inst.state,
          timerDeletes: cleanup.runningTasksDelete.mock.calls.length,
          logDeletes: cleanup.removeTaskLogForInstanceOnDate.mock.calls.length,
        }).toEqual({ state: 'running', timerDeletes: 0, logDeletes: 0 })
        expect(view.currentInstance).toBe(inst)
        expect(inst.startTime).toBe(startedAt)
        expect(current).toBe(previous)
        expect(current.getRun(run.id)).toBe(run)
      } finally {
        if (current) forgetRetainedAiTaskManager(current)
        prior.lease.forgetRetainedAiTaskManager(previous)
        before.deps.sessionState.flush()
        after.deps.sessionState.flush()
        jest.useRealTimers()
        jest.restoreAllMocks()
      }
    },
  )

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
      { taskPath: TASK_PATH },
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
  ] as const)('deleting %s deletes the other as well', async (_label, side, other) => {
    const { view, mutation } = setUp()
    const pair = linkedPair('done')
    view.taskInstances = [pair.source, pair.target]

    await asCapable(view).deleteTask(pair[side])

    expect(mutation.deleteTask).toHaveBeenCalledWith(pair[side])
    expect(mutation.deleteTask).toHaveBeenCalledWith(pair[other])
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

    expect(manager.requestStopForTask).toHaveBeenCalledWith(TASK_PATH)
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

    expect(manager.requestStopForTask).toHaveBeenCalledWith(TASK_PATH)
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
    expect(inst.state).toBe('running')
    expect(inst.startTime?.getTime()).toBe(startedRun.startTime)
    expect(inst.slotKey).toBe(startedRun.slotKey)
    expect(inst.originalSlotKey).toBe(startedRun.originalSlotKey)
    expect(view.currentInstance).toBe(inst)
  })

  test('opens exact Ambient runs in start order even when their timers are already mirrored', () => {
    const { view } = setUp()
    prepareAmbientView(view)
    const inst = makeAmbientInstance()
    inst.state = 'running'
    view.taskInstances = [inst]
    const openRun = jest.fn()
    ;(
      view as unknown as {
        aiRunPaneController: { openRun: jest.Mock }
      }
    ).aiRunPaneController = { openRun }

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

    // AiRunPaneController.openRun owns reveal + uncollapse + selection. The
    // final call therefore leaves the last run from this scheduler tick open.
    expect(openRun.mock.calls.map(([runId]) => runId)).toEqual([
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
