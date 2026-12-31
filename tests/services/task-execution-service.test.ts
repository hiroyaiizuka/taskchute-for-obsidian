import { Notice, TFile } from 'obsidian'
import TaskExecutionService from '@/features/core/services/TaskExecutionService'
import { HeatmapService } from '@/features/log/services/HeatmapService'
import type { TaskExecutionHost } from '@/features/core/services/TaskExecutionService'
import type { TaskInstance, TaskChutePluginLike } from '@/types'
import { SectionConfigService } from '@/services/SectionConfigService'
import { DayStateUnreadableError } from '@/services/dayState/DayStateUnreadableError'

describe('TaskExecutionService', () => {
  beforeEach(() => {
    jest
      .spyOn(HeatmapService.prototype, 'updateDailyStats')
      .mockResolvedValue(undefined as unknown as Awaited<ReturnType<HeatmapService['updateDailyStats']>>)
  })

  afterEach(() => {
    try {
      jest.useRealTimers()
    } catch {
      /* no-op if timers were not mocked */
    }
    jest.clearAllMocks()
  })

  const createHost = (overrides: Partial<TaskExecutionHost> = {}): TaskExecutionHost => {
    const plugin = {
      app: {
        vault: { getAbstractFileByPath: jest.fn(), read: jest.fn().mockResolvedValue('# Task') },
        fileManager: { processFrontMatter: jest.fn(), trashFile: jest.fn() },
      },
      pathManager: {
        getLogDataPath: jest.fn(() => '/logs'),
        getLogYearPath: jest.fn(() => '/logs/2025'),
        ensureYearFolder: jest.fn(async () => '/logs/2025'),
        getReviewDataPath: jest.fn(() => '/review'),
      },
    } as unknown as TaskChutePluginLike

    const host: TaskExecutionHost = {
      tv: (key, fallback) => fallback,
      app: plugin.app,
      plugin,
      getViewDate: () => new Date('2025-01-02T00:00:00.000Z'),
      getCurrentDateString: () => '2025-01-02',
      getSectionConfig: () => new SectionConfigService(),
      getInstanceDisplayTitle: () => 'Sample',
      renderTaskList: jest.fn(),
      startGlobalTimer: jest.fn(),
      restartTimerService: jest.fn(),
      stopTimers: jest.fn(),
      saveRunningTasksState: jest.fn().mockResolvedValue(undefined),
      removeRunningTaskRecord: jest.fn().mockResolvedValue(undefined),
      sortTaskInstancesByTimeOrder: jest.fn(),
      saveTaskOrders: jest.fn().mockResolvedValue(undefined),
      executionLogService: { saveTaskLog: jest.fn().mockResolvedValue(undefined) },
      handleCrossDayStart: jest.fn().mockResolvedValue(undefined),
      setCurrentInstance: jest.fn(),
      getCurrentInstance: jest.fn().mockReturnValue(null),
      hasRunningInstances: jest.fn().mockReturnValue(true),
      calculateCrossDayDuration: jest.fn().mockReturnValue(3_600_000),
      ...overrides,
    }

    return host
  }

  const createMockTFile = (path: string): TFile => {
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

  it('starts instance and persists running state', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2025-01-02T09:00:00.000Z'))
    const host = createHost()
    const service = new TaskExecutionService(host)
    const instance: TaskInstance = {
      task: {
        file: null,
        frontmatter: {},
        path: 'TASKS/sample.md',
        name: 'Sample',
      },
      instanceId: 'inst-1',
      state: 'idle',
      slotKey: 'none',
    }

    const started = await service.startInstance(instance)

    expect(started).toBe(true)
    expect(instance.state).toBe('running')
    expect(instance.startTime).toBeInstanceOf(Date)
    expect(host.handleCrossDayStart).not.toHaveBeenCalled()
    expect(host.saveRunningTasksState).toHaveBeenCalled()
    expect(host.renderTaskList).toHaveBeenCalled()
    expect(host.restartTimerService).toHaveBeenCalled()
    expect(host.stopTimers).not.toHaveBeenCalled()
    expect(host.setCurrentInstance).toHaveBeenCalledWith(instance)
    expect(host.startGlobalTimer).toHaveBeenCalled()
  })

  it('stops instance and writes execution log', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2025-01-02T12:00:00.000Z'))

    const host = createHost({
      getCurrentInstance: jest.fn().mockReturnValue({}),
      hasRunningInstances: jest.fn().mockReturnValue(false),
    })
    const service = new TaskExecutionService(host)
    const instance: TaskInstance = {
      task: {
        file: null,
        frontmatter: {},
        path: 'TASKS/sample.md',
        name: 'Sample',
        taskId: 'tc-task-sample',
      },
      instanceId: 'inst-1',
      state: 'running',
      slotKey: 'none',
      startTime: new Date('2025-01-01T08:00:00.000Z'),
    }

    const stopped = await service.stopInstance(instance)

    expect(stopped).toBe(true)
    expect(instance.state).toBe('done')
    expect(instance.stopTime).toBeInstanceOf(Date)
    expect(instance.actualMinutes).toBe(60)
    expect(instance.executedTitle).toBe('Sample')
    expect(host.executionLogService.saveTaskLog).toHaveBeenCalledWith(instance, 3600)
    expect(host.removeRunningTaskRecord).toHaveBeenCalledWith({
      instanceId: 'inst-1',
      taskPath: 'TASKS/sample.md',
      taskId: 'tc-task-sample',
      stoppedTimer: { date: '2025-01-02', startMs: instance.startTime?.getTime() },
    })
    expect(host.sortTaskInstancesByTimeOrder).toHaveBeenCalled()
    expect(host.saveTaskOrders).toHaveBeenCalled()
    expect(host.renderTaskList).toHaveBeenCalled()
    expect(host.stopTimers).toHaveBeenCalled()
    expect(host.restartTimerService).not.toHaveBeenCalled()
  })

  describe('stopping a task when the task order cannot be saved', () => {
    const stopWith = async (saveTaskOrdersError: Error) => {
      jest.useFakeTimers().setSystemTime(new Date('2025-01-02T12:00:00.000Z'))
      jest.spyOn(console, 'error').mockImplementation(() => undefined)
      const noticeMock = Notice as unknown as jest.Mock
      noticeMock.mockClear()
      const host = createHost({
        getViewDate: () => new Date('2025-01-02T00:00:00.000Z'),
        hasRunningInstances: jest.fn().mockReturnValue(false),
        saveTaskOrders: jest.fn().mockRejectedValue(saveTaskOrdersError),
      })
      const instance: TaskInstance = {
        task: { file: null, frontmatter: {}, path: 'TASKS/sample.md', name: 'Sample' },
        instanceId: 'inst-1',
        state: 'running',
        slotKey: 'none',
        startTime: new Date('2025-01-02T11:00:00.000Z'),
      }
      const stopped = await new TaskExecutionService(host).stopInstance(instance)
      return {
        stopped,
        logSaved: (host.executionLogService.saveTaskLog as jest.Mock).mock.calls.length,
        rendered: (host.renderTaskList as jest.Mock).mock.calls.length,
        timersStopped: (host.stopTimers as jest.Mock).mock.calls.length,
        notices: noticeMock.mock.calls.map((call) => String(call[0])),
      }
    }

    it('completes the stop when the day state month could not be read', async () => {
      expect(await stopWith(new DayStateUnreadableError('2025-01'))).toEqual({
        stopped: true,
        logSaved: 1,
        rendered: 1,
        timersStopped: 1,
        notices: ['Completed {name} ({minutes} min)'],
      })
    })

    it('reports a failed stop for any other failure', async () => {
      expect(await stopWith(new Error('disk full'))).toEqual({
        stopped: true,
        logSaved: 1,
        rendered: 0,
        timersStopped: 0,
        notices: ['Failed to stop task'],
      })
    })
  })

  it('moves cross-day non-routine tasks to today immediately', async () => {
    const current = new Date('2025-01-02T09:00:00.000Z')
    jest.useFakeTimers().setSystemTime(current)

    const handleCrossDayStart = jest.fn().mockResolvedValue(undefined)
    const host = createHost({
      getViewDate: () => new Date('2025-01-01T00:00:00.000Z'),
      handleCrossDayStart,
      renderTaskList: jest.fn(),
    })
    const mockFile = createMockTFile('TASKS/past.md')
    ;(host.app.vault.getAbstractFileByPath as jest.Mock).mockReturnValue(mockFile)
    ;(host.app.fileManager.processFrontMatter as jest.Mock).mockImplementation(
      async (_file: TFile, cb: (frontmatter: Record<string, unknown>) => Record<string, unknown>) => {
        cb({})
      },
    )
    const service = new TaskExecutionService(host)
    const instance: TaskInstance = {
      task: {
        file: mockFile,
        frontmatter: {},
        path: 'TASKS/past.md',
        name: 'Past Task',
      },
      instanceId: 'inst-1',
      state: 'idle',
      slotKey: 'none',
    }

    await service.startInstance(instance)

    expect(handleCrossDayStart).toHaveBeenCalledTimes(1)
    expect(host.app.fileManager.processFrontMatter).toHaveBeenCalledTimes(1)
    expect(host.app.fileManager.processFrontMatter).toHaveBeenCalledWith(
      mockFile,
      expect.any(Function),
    )
    const [payload] = handleCrossDayStart.mock.calls[0]
    expect(payload.instance).toBe(instance)
    expect(payload.today.getFullYear()).toBe(2025)
    expect(payload.today.getMonth()).toBe(0)
    expect(payload.today.getDate()).toBe(2)
    expect(payload.todayKey).toBe('2025-01-02')
    expect(instance.state).toBe('running')
    expect(instance.date).toBe('2025-01-02')
    expect(host.saveRunningTasksState).not.toHaveBeenCalled()
  })

  it('sets target_date for cross-day routine tasks', async () => {
    const current = new Date('2025-01-02T09:00:00.000Z')
    jest.useFakeTimers().setSystemTime(current)

    const handleCrossDayStart = jest.fn().mockResolvedValue(undefined)
    const host = createHost({
      getViewDate: () => new Date('2025-01-01T00:00:00.000Z'),
      handleCrossDayStart,
      renderTaskList: jest.fn(),
    })
    const mockFile = createMockTFile('TASKS/routine.md')
    ;(host.app.vault.getAbstractFileByPath as jest.Mock).mockReturnValue(mockFile)
    ;(host.app.fileManager.processFrontMatter as jest.Mock).mockImplementation(
      async (_file: TFile, cb: (frontmatter: Record<string, unknown>) => Record<string, unknown>) => {
        cb({})
      },
    )
    const service = new TaskExecutionService(host)
    const instance: TaskInstance = {
      task: {
        file: mockFile,
        frontmatter: {},
        path: 'TASKS/routine.md',
        name: 'Routine Task',
        isRoutine: true,
      },
      instanceId: 'inst-1',
      state: 'idle',
      slotKey: 'none',
    }

    await service.startInstance(instance)

    expect(handleCrossDayStart).toHaveBeenCalledTimes(1)
    expect(host.app.fileManager.processFrontMatter).toHaveBeenCalledTimes(1)
    expect(host.app.fileManager.processFrontMatter).toHaveBeenCalledWith(
      mockFile,
      expect.any(Function),
    )
    const [payload] = handleCrossDayStart.mock.calls[0]
    expect(payload.instance).toBe(instance)
    expect(payload.todayKey).toBe('2025-01-02')
    expect(instance.state).toBe('running')
    expect(instance.date).toBe('2025-01-02')
    expect(host.saveRunningTasksState).not.toHaveBeenCalled()
  })

  it('cross-day routine start sets target_date to todayKey in frontmatter', async () => {
    const current = new Date('2025-02-22T01:22:00.000Z')
    jest.useFakeTimers().setSystemTime(current)

    const capturedFrontmatter: Record<string, unknown> = {}
    const handleCrossDayStart = jest.fn().mockResolvedValue(undefined)
    const host = createHost({
      getViewDate: () => new Date('2025-02-21T00:00:00.000Z'),
      handleCrossDayStart,
      renderTaskList: jest.fn(),
    })
    const mockFile = createMockTFile('TASKS/english.md')
    ;(host.app.vault.getAbstractFileByPath as jest.Mock).mockReturnValue(mockFile)
    ;(host.app.fileManager.processFrontMatter as jest.Mock).mockImplementation(
      async (_file: TFile, cb: (frontmatter: Record<string, unknown>) => Record<string, unknown>) => {
        cb(capturedFrontmatter)
      },
    )
    const service = new TaskExecutionService(host)
    const instance: TaskInstance = {
      task: {
        file: mockFile,
        frontmatter: {},
        path: 'TASKS/english.md',
        name: 'English Conversation',
        isRoutine: true,
      },
      instanceId: 'inst-eng',
      state: 'idle',
      slotKey: 'none',
    }

    await service.startInstance(instance)

    expect(capturedFrontmatter.target_date).toBe('2025-02-22')
    expect(instance.date).toBe('2025-02-22')
  })

  it('does not set target_date for cross-day duplicated routine tasks', async () => {
    const current = new Date('2025-01-02T09:00:00.000Z')
    jest.useFakeTimers().setSystemTime(current)

    const handleCrossDayStart = jest.fn().mockResolvedValue(undefined)
    const host = createHost({
      getViewDate: () => new Date('2025-01-01T00:00:00.000Z'),
      handleCrossDayStart,
      renderTaskList: jest.fn(),
    }) as TaskExecutionHost & {
      isDuplicateInstance?: (inst: TaskInstance) => boolean
    }
    host.isDuplicateInstance = jest.fn().mockReturnValue(true)

    const mockFile = createMockTFile('TASKS/routine.md')
    ;(host.app.vault.getAbstractFileByPath as jest.Mock).mockReturnValue(mockFile)
    ;(host.app.fileManager.processFrontMatter as jest.Mock).mockImplementation(
      async (_file: TFile, cb: (frontmatter: Record<string, unknown>) => Record<string, unknown>) => {
        cb({})
      },
    )
    const service = new TaskExecutionService(host)
    const instance: TaskInstance = {
      task: {
        file: mockFile,
        frontmatter: {},
        path: 'TASKS/routine.md',
        name: 'Routine Task',
        isRoutine: true,
      },
      instanceId: 'inst-dup-routine',
      state: 'idle',
      slotKey: 'none',
    }

    await service.startInstance(instance)

    expect(host.isDuplicateInstance).toHaveBeenCalledWith(instance)
    expect(host.app.fileManager.processFrontMatter).not.toHaveBeenCalled()
    expect(handleCrossDayStart).toHaveBeenCalledTimes(1)
    expect(instance.state).toBe('running')
    expect(instance.date).toBe('2025-01-02')
  })

  it('cross-day routine start completes even if processFrontMatter fails', async () => {
    const current = new Date('2025-01-02T09:00:00.000Z')
    jest.useFakeTimers().setSystemTime(current)

    const handleCrossDayStart = jest.fn().mockResolvedValue(undefined)
    const host = createHost({
      getViewDate: () => new Date('2025-01-01T00:00:00.000Z'),
      handleCrossDayStart,
      renderTaskList: jest.fn(),
    })
    const mockFile = createMockTFile('TASKS/routine.md')
    ;(host.app.vault.getAbstractFileByPath as jest.Mock).mockReturnValue(mockFile)
    ;(host.app.fileManager.processFrontMatter as jest.Mock).mockRejectedValue(
      new Error('file locked'),
    )
    const service = new TaskExecutionService(host)
    const instance: TaskInstance = {
      task: {
        file: mockFile,
        frontmatter: {},
        path: 'TASKS/routine.md',
        name: 'Routine Task',
        isRoutine: true,
      },
      instanceId: 'inst-1',
      state: 'idle',
      slotKey: 'none',
    }

    await service.startInstance(instance)

    expect(handleCrossDayStart).toHaveBeenCalledTimes(1)
    expect(instance.state).toBe('running')
    expect(instance.date).toBe('2025-01-02')
  })

  it('does not resave running tasks after handleCrossDayStart for routine cross-day start', async () => {
    const current = new Date('2025-01-02T09:00:00.000Z')
    jest.useFakeTimers().setSystemTime(current)

    const host = createHost({
      getViewDate: () => new Date('2025-01-01T00:00:00.000Z'),
      handleCrossDayStart: jest.fn().mockImplementation(async () => {
        return undefined
      }),
      saveRunningTasksState: jest.fn().mockImplementation(async () => {
        return undefined
      }),
      renderTaskList: jest.fn().mockImplementation(() => {
        return undefined
      }),
    })
    const mockFile = createMockTFile('TASKS/routine.md')
    ;(host.app.vault.getAbstractFileByPath as jest.Mock).mockReturnValue(mockFile)

    const service = new TaskExecutionService(host)
    const instance: TaskInstance = {
      task: {
        file: mockFile,
        frontmatter: {},
        path: 'TASKS/routine.md',
        name: 'Routine Task',
        isRoutine: true,
      },
      instanceId: 'inst-1',
      state: 'idle',
      slotKey: 'none',
    }

    await service.startInstance(instance)

    expect(host.saveRunningTasksState).not.toHaveBeenCalled()
    expect(host.renderTaskList).not.toHaveBeenCalled()
  })

  it('stopInstance skips timer control on past-date view', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2025-01-03T12:00:00.000Z'))

    const host = createHost({
      // viewDate is Jan 2 (yesterday), system is Jan 3 (today)
      getViewDate: () => new Date('2025-01-02T00:00:00.000Z'),
      getCurrentInstance: jest.fn().mockReturnValue(null),
      hasRunningInstances: jest.fn().mockReturnValue(false),
    })
    const service = new TaskExecutionService(host)
    const instance: TaskInstance = {
      task: {
        file: null,
        frontmatter: {},
        path: 'TASKS/sample.md',
        name: 'Sample',
        taskId: 'tc-task-sample',
      },
      instanceId: 'inst-1',
      state: 'running',
      slotKey: 'none',
      startTime: new Date('2025-01-02T08:00:00.000Z'),
    }

    await service.stopInstance(instance)

    expect(instance.state).toBe('done')
    expect(host.executionLogService.saveTaskLog).toHaveBeenCalled()
    expect(host.removeRunningTaskRecord).toHaveBeenCalledWith(expect.objectContaining({ instanceId: 'inst-1' }))
    expect(host.saveRunningTasksState).not.toHaveBeenCalled()
    // Timer control should NOT happen on past-date view
    expect(host.stopTimers).not.toHaveBeenCalled()
    expect(host.restartTimerService).not.toHaveBeenCalled()
  })

  it('handles heatmap update failure gracefully', async () => {
    const host = createHost({
      plugin: {
        app: {
          vault: { getAbstractFileByPath: jest.fn(), read: jest.fn().mockResolvedValue('# Task') },
          fileManager: { processFrontMatter: jest.fn(), trashFile: jest.fn() },
        },
        pathManager: {
          getLogDataPath: jest.fn(),
          getLogYearPath: jest.fn(),
          ensureYearFolder: jest.fn(),
          getReviewDataPath: jest.fn(),
        },
      } as unknown as TaskChutePluginLike,
    })
    const service = new TaskExecutionService(host)
    const instance: TaskInstance = {
      task: {
        file: null,
        frontmatter: {},
        path: 'TASKS/sample.md',
        name: 'Sample',
      },
      instanceId: 'inst-1',
      state: 'running',
      slotKey: 'none',
      startTime: new Date('2025-01-01T08:00:00.000Z'),
    }

    jest
      .spyOn(HeatmapService.prototype, 'updateDailyStats')
      .mockRejectedValueOnce(new Error('network'))

    await expect(service.stopInstance(instance)).resolves.toBe(true)
  })

  describe('start/stop success flags (AI coupling contract)', () => {
    const makeIdleInstance = (path = 'TASKS/sample.md'): TaskInstance => ({
      task: {
        file: null,
        frontmatter: {},
        path,
        name: 'Sample',
      },
      instanceId: 'inst-flag',
      state: 'idle',
      slotKey: 'none',
    })

    it('startInstance refuses a future view date: returns false and leaves the instance idle', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2025-01-02T09:00:00.000Z'))
      const host = createHost({
        getViewDate: () => new Date('2025-01-05T00:00:00.000Z'),
      })
      const service = new TaskExecutionService(host)
      const instance = makeIdleInstance()

      const started = await service.startInstance(instance)

      expect(started).toBe(false)
      expect(instance.state).toBe('idle')
      expect(host.setCurrentInstance).not.toHaveBeenCalled()
      expect(host.startGlobalTimer).not.toHaveBeenCalled()
    })

    const crossDayHost = (overrides: Partial<TaskExecutionHost>) => {
      jest.useFakeTimers().setSystemTime(new Date(2025, 0, 2, 9))
      return createHost({
        getViewDate: () => new Date(2025, 0, 1),
        persistCrossDayRunningTasks: jest.fn().mockResolvedValue(undefined),
        ...overrides,
      })
    }

    it('refuses a cross-day start when the timer cannot be saved, leaving yesterday alone', async () => {
      const host = crossDayHost({ persistCrossDayRunningTasks: jest.fn().mockRejectedValue(new Error('write failed')) })
      const instance = { ...makeIdleInstance(), date: '2025-01-01' }
      const writeDate = jest.fn()
      expect(await new TaskExecutionService(host).startInstance(instance, writeDate)).toBe(false)
      expect(instance).toMatchObject({ state: 'idle', date: '2025-01-01' })
      expect(writeDate).not.toHaveBeenCalled()
      expect(host.handleCrossDayStart).not.toHaveBeenCalled()
      expect(host.startGlobalTimer).not.toHaveBeenCalled()
    })

    it('keeps a cross-day start whose timer is saved when the day state cannot be', async () => {
      const host = crossDayHost({ handleCrossDayStart: jest.fn().mockRejectedValue(new Error('write failed')) })
      const instance = makeIdleInstance()
      instance.task.file = createMockTFile(instance.task.path)
      jest.mocked(host.app.vault.getAbstractFileByPath).mockReturnValue(instance.task.file)
      expect(await new TaskExecutionService(host).startInstance(instance)).toBe(true)
      expect(instance).toMatchObject({ state: 'running', date: '2025-01-02' })
      expect(host.removeRunningTaskRecord).not.toHaveBeenCalled()
      expect(host.saveRunningTasksState).not.toHaveBeenCalled()
      expect(host.startGlobalTimer).toHaveBeenCalled()
    })

    it.each([1, 0])('a refused date write removes only its own timer (%i removed)', async removed => {
      const host = crossDayHost({})
      const instance: TaskInstance = { ...makeIdleInstance(), date: '2025-01-01' }
      host.removeRunningTaskRecord = jest.fn().mockResolvedValue(removed)
      const startMs = new Date(2025, 0, 2, 9).getTime()
      const started = await new TaskExecutionService(host).startInstance(instance, async () => {
        // A stop that claimed the saved timer has already completed the row.
        if (removed === 0) instance.state = 'done'
        throw new Error('locked')
      })
      expect(started).toBe(false)
      expect(host.removeRunningTaskRecord).toHaveBeenCalledWith(expect.objectContaining({
        instanceId: 'inst-flag', stoppedTimer: { date: '2025-01-02', startMs },
      }))
      expect(instance.state).toBe(removed ? 'idle' : 'done')
      expect(instance.startTime?.getTime()).toBe(removed ? undefined : startMs)
      expect(host.handleCrossDayStart).not.toHaveBeenCalled()
    })

    it('startInstance returns false when the start flow throws midway', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2025-01-02T09:00:00.000Z'))
      const host = createHost({
        saveRunningTasksState: jest.fn().mockRejectedValue(new Error('disk full')),
      })
      const service = new TaskExecutionService(host)
      const instance = makeIdleInstance()

      const started = await service.startInstance(instance)

      expect(started).toBe(false)
    })

    it('startInstance rolls the optimistic mutations back when the flow throws midway', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2025-01-02T09:00:00.000Z'))
      const previousCurrent = makeIdleInstance('TASKS/previous.md')
      let currentInstance: TaskInstance | null = previousCurrent
      const host = createHost({
        saveRunningTasksState: jest.fn().mockRejectedValue(new Error('disk full')),
        getCurrentInstance: jest.fn(() => currentInstance),
        setCurrentInstance: jest.fn((next) => {
          currentInstance = next
        }),
        getSectionConfig: () =>
          ({ getCurrentTimeSlot: () => '8:00-12:00' }) as unknown as ReturnType<
            TaskExecutionHost['getSectionConfig']
          >,
      })
      const service = new TaskExecutionService(host)
      const instance = makeIdleInstance()
      instance.slotKey = '12:00-16:00'

      const started = await service.startInstance(instance)

      expect(started).toBe(false)
      // The instance must not be left visibly running with a ticking timer.
      expect(instance.state).toBe('idle')
      expect(instance.startTime).toBeUndefined()
      expect(instance.slotKey).toBe('12:00-16:00')
      expect(instance.originalSlotKey).toBeUndefined()
      expect(currentInstance).toBe(previousCurrent)
      expect(host.setCurrentInstance).toHaveBeenLastCalledWith(previousCurrent)
      // The rollback re-renders so the row reflects the restored state.
      expect(host.renderTaskList).toHaveBeenCalled()
    })

    it('a double stop claims the timer once and emits only the completion notice', async () => {
      const host = createHost({ removeRunningTaskRecord: jest.fn().mockResolvedValueOnce(1).mockResolvedValue(0) })
      const service = new TaskExecutionService(host)
      const inst: TaskInstance = { ...makeIdleInstance(), state: 'running', startTime: new Date(1000) }
      await Promise.all([service.stopInstance(inst), service.stopInstance(inst)])
      expect(host.removeRunningTaskRecord).toHaveBeenCalledTimes(1)
      expect(host.executionLogService.saveTaskLog).toHaveBeenCalledTimes(1)
      expect(Notice).toHaveBeenCalledTimes(1)
    })

    it('stopInstance no-ops on a non-running instance and returns false', async () => {
      const host = createHost()
      const service = new TaskExecutionService(host)
      const instance = makeIdleInstance()

      const stopped = await service.stopInstance(instance)

      expect(stopped).toBe(false)
      expect(instance.state).toBe('idle')
      expect(host.executionLogService.saveTaskLog).not.toHaveBeenCalled()
    })

    it('stopInstance returns true when the transition to done happened even if a later step fails', async () => {
      const host = createHost({
        saveTaskOrders: jest.fn().mockRejectedValue(new Error('save broke')),
      })
      const service = new TaskExecutionService(host)
      const instance: TaskInstance = {
        ...makeIdleInstance(),
        state: 'running',
        startTime: new Date('2025-01-01T08:00:00.000Z'),
      }

      const stopped = await service.stopInstance(instance)

      expect(stopped).toBe(true)
      expect(instance.state).toBe('done')
    })
  })
})
