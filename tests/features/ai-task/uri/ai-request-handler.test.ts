import {
  AiRequestHandler,
  type AiRequestHost,
  type AiRequestManager,
  type AiRequestRunningTimer,
  type AiRequestStartOutcome,
  type AiRequestTaskNote,
} from '@/features/ai-task/uri/AiRequestHandler'
import type { AiRequestReason } from '@/features/ai-task/uri/aiRequestProtocol'
import type { AiRunRecord } from '@/features/ai-task/types'

const HANDLED_AT = '2026-12-09T10:00:00.000Z'
const STARTED_AT = Date.parse('2026-12-09T09:00:00.000Z')
const ENDED_AT = Date.parse('2026-12-09T09:30:00.000Z')

const AI_TASK: AiRequestTaskNote = {
  taskId: 'tc-task-ai',
  path: 'TaskChute/Tasks/AI review.md',
  name: 'AI review',
  isAiTask: true,
}
const OTHER_AI_TASK: AiRequestTaskNote = {
  taskId: 'tc-task-ai-2',
  path: 'TaskChute/Tasks/AI digest.md',
  name: 'AI digest',
  isAiTask: true,
}
const HUMAN_TASK: AiRequestTaskNote = {
  taskId: 'tc-task-human',
  path: 'TaskChute/Tasks/Write report.md',
  name: 'Write report',
  isAiTask: false,
}
const TASKS = [AI_TASK, OTHER_AI_TASK, HUMAN_TASK]

const ACTIVE = new Set(['starting', 'running', 'stopping'])

function run(overrides: Partial<AiRunRecord> & Pick<AiRunRecord, 'id'>): AiRunRecord {
  return {
    taskPath: AI_TASK.path,
    taskName: AI_TASK.name,
    host: 'claude',
    mode: 'terminal',
    status: 'running',
    startedAt: STARTED_AT,
    events: [],
    ...overrides,
  }
}

function timer(task: AiRequestTaskNote, instanceId: string): AiRequestRunningTimer {
  return {
    taskPath: task.path,
    taskTitle: task.name,
    taskId: task.taskId ?? undefined,
    instanceId,
    startTime: '2026-12-09T09:00:00.000Z',
  }
}

class FakeManager implements AiRequestManager {
  runs: AiRunRecord[] = []
  pendingStarts = new Set<string>()
  /** Interrupted by a restart and not yet settled by a TaskChute view. */
  unreconciled = new Set<string>()
  stopRun = jest.fn((runId: string) => {
    const record = this.getRun(runId)
    if (record) record.status = 'stopping'
  })
  requestStopForTask = jest.fn((taskPath: string) => {
    const active = this.getActiveRunForTask(taskPath)
    if (active) active.status = 'stopping'
    return active !== undefined || this.pendingStarts.has(taskPath)
  })

  getRuns(): AiRunRecord[] {
    return [...this.runs]
  }

  getRun(runId: string): AiRunRecord | undefined {
    return this.runs.find((record) => record.id === runId)
  }

  getActiveRunForTask(taskPath: string): AiRunRecord | undefined {
    return this.runs.find(
      (record) => record.host !== 'shell' && record.taskPath === taskPath && ACTIVE.has(record.status),
    )
  }

  hasTaskRunLifecycle(taskPath: string): boolean {
    return (
      this.pendingStarts.has(taskPath) ||
      this.unreconciled.has(taskPath) ||
      this.getActiveRunForTask(taskPath) !== undefined
    )
  }
}

interface Fixture {
  manager: FakeManager
  timers: AiRequestRunningTimer[]
  host: AiRequestHost & {
    startAiTask: jest.Mock<Promise<AiRequestStartOutcome>, [string]>
    reconcileInterruptedRuns: jest.Mock<Promise<void>, []>
    stopTaskTimers: jest.Mock<Promise<'done' | 'no-view'>, [string]>
    closeRunTabs: jest.Mock<void, [readonly string[]]>
  }
  handle: (params: Record<string, string>) => ReturnType<AiRequestHandler['handle']>
}

function setUp(
  options: { unavailable?: AiRequestReason; noManager?: boolean } = {},
): Fixture {
  const manager = new FakeManager()
  const timers: AiRequestRunningTimer[] = []
  const host = {
    unavailableReason: () => options.unavailable ?? null,
    getManager: () => (options.noManager ? undefined : manager),
    findTask: (taskId: string) => TASKS.find((task) => task.taskId === taskId) ?? null,
    taskAtPath: (path: string) => TASKS.find((task) => task.path === path) ?? null,
    isRunOfTask: (record: AiRunRecord, path: string) => record.taskPath === path,
    loadRunningTimers: async () => [...timers],
    reconcileInterruptedRuns: jest.fn<Promise<void>, []>(async () => {
      for (const path of manager.unreconciled) {
        for (let i = timers.length - 1; i >= 0; i--) {
          if (timers[i].taskPath === path) timers.splice(i, 1)
        }
      }
      manager.unreconciled.clear()
    }),
    startAiTask: jest.fn<Promise<AiRequestStartOutcome>, [string]>(async () => {
      manager.runs.push(run({ id: 'run-started' }))
      timers.push(timer(AI_TASK, 'inst-started'))
      return 'started'
    }),
    stopTaskTimers: jest.fn<Promise<'done' | 'no-view'>, [string]>(async (taskPath: string) => {
      for (let i = timers.length - 1; i >= 0; i--) {
        if (timers[i].taskPath === taskPath) timers.splice(i, 1)
      }
      manager.requestStopForTask(taskPath)
      return 'done'
    }),
    closeRunTabs: jest.fn<void, [readonly string[]]>((runIds) => {
      manager.runs = manager.runs.filter((record) => !runIds.includes(record.id))
    }),
  }
  const handler = new AiRequestHandler(host, () => new Date(HANDLED_AT))
  return {
    manager,
    timers,
    host,
    handle: (params) => handler.handle({ requestId: 'req-1', ...params }),
  }
}

/** The answer's fields every response carries, around what the op adds. */
function answer(op: string | null, fields: Record<string, unknown>): Record<string, unknown> {
  return { schemaVersion: 1, requestId: 'req-1', op, handledAt: HANDLED_AT, runs: [], ...fields }
}

const AI_TASK_INFO = { taskId: AI_TASK.taskId, path: AI_TASK.path, name: AI_TASK.name }

function taskRunInfo(runId: string, status: string, extra: Record<string, unknown> = {}) {
  return {
    runId,
    kind: 'task',
    status,
    taskId: AI_TASK.taskId,
    taskPath: AI_TASK.path,
    name: AI_TASK.name,
    host: 'claude',
    mode: 'terminal',
    startedAt: '2026-12-09T09:00:00.000Z',
    endedAt: null,
    parentRunId: null,
    tabOpen: true,
    cliEndedAt: null,
    ...extra,
  }
}

describe('AiRequestHandler: the request itself', () => {
  test.each([
    ['missing', {}],
    ['a path', { requestId: '../../secret' }],
    ['a dot', { requestId: 'a.json' }],
    ['too long', { requestId: 'a'.repeat(129) }],
  ])('a requestId that is %s gets no answer and nothing is done', async (_label, params) => {
    const { host } = setUp()
    const handler = new AiRequestHandler(host)
    await expect(handler.handle({ op: 'start-ai', taskId: AI_TASK.taskId ?? '', ...params })).resolves.toBeNull()
    expect(host.startAiTask).not.toHaveBeenCalled()
  })

  test('an unknown op is answered as such', async () => {
    const { handle } = setUp()
    await expect(handle({ op: 'launch' })).resolves.toEqual(
      answer('launch', { ok: false, reason: 'unknown_op', message: 'Unknown op: launch' }),
    )
  })

  test('a missing op is answered as unknown', async () => {
    const { handle } = setUp()
    await expect(handle({})).resolves.toMatchObject({ op: null, ok: false, reason: 'unknown_op' })
  })

  test('an error inside is answered as internal_error', async () => {
    const fixture = setUp()
    fixture.host.startAiTask.mockRejectedValue(new Error('disk full'))
    const response = await fixture.handle({ op: 'start-ai', taskId: 'tc-task-ai' })
    expect(response).toEqual(answer('start-ai', { ok: false, reason: 'internal_error', message: 'disk full' }))
  })
})

describe('AiRequestHandler: the Pro gate', () => {
  test.each([
    ['start-ai', { taskId: 'tc-task-ai' }],
    ['stop-timer', { taskId: 'tc-task-ai' }],
    ['stop-ai', { runId: 'run-1' }],
    ['close-ai-tabs', { scope: 'all' }],
    ['ai-status', {}],
  ])('without a license, %s does nothing and says unlicensed', async (op, params) => {
    const fixture = setUp({ unavailable: 'unlicensed' })
    fixture.manager.runs.push(run({ id: 'run-1' }), run({ id: 'run-done', status: 'succeeded' }))
    fixture.timers.push(timer(AI_TASK, 'inst-1'))

    const response = await fixture.handle({ op, ...params })

    expect(response).toEqual(
      answer(op, { ok: false, reason: 'unlicensed', message: 'AI tasks are not available here.' }),
    )
    expect(fixture.host.startAiTask).not.toHaveBeenCalled()
    expect(fixture.host.stopTaskTimers).not.toHaveBeenCalled()
    expect(fixture.host.closeRunTabs).not.toHaveBeenCalled()
    expect(fixture.manager.stopRun).not.toHaveBeenCalled()
    expect(fixture.manager.requestStopForTask).not.toHaveBeenCalled()
  })

  test('AI turned off is told apart from no license', async () => {
    const { handle } = setUp({ unavailable: 'ai_disabled' })
    await expect(handle({ op: 'ai-status' })).resolves.toMatchObject({ ok: false, reason: 'ai_disabled' })
  })

  test('a licensed plugin whose AI runtime is not built yet says ai_unavailable', async () => {
    const { handle } = setUp({ noManager: true })
    await expect(handle({ op: 'ai-status' })).resolves.toMatchObject({ ok: false, reason: 'ai_unavailable' })
  })
})

describe('AiRequestHandler: start-ai', () => {
  test('starts the AI task and names the run it started', async () => {
    const { handle, host } = setUp()
    const response = await handle({ op: 'start-ai', taskId: 'tc-task-ai' })
    expect(host.startAiTask).toHaveBeenCalledWith('tc-task-ai')
    expect(response).toEqual(
      answer('start-ai', { ok: true, task: AI_TASK_INFO, runs: [taskRunInfo('run-started', 'running')] }),
    )
  })

  test('an AI task already running is left as it is', async () => {
    const fixture = setUp()
    fixture.manager.runs.push(run({ id: 'run-1' }))
    const response = await fixture.handle({ op: 'start-ai', taskId: 'tc-task-ai' })
    expect(fixture.host.startAiTask).not.toHaveBeenCalled()
    expect(response).toEqual(
      answer('start-ai', {
        ok: true,
        reason: 'already_running',
        task: AI_TASK_INFO,
        runs: [taskRunInfo('run-1', 'running')],
      }),
    )
  })

  test('a running timer counts as running, even with its AI finished', async () => {
    const fixture = setUp()
    fixture.timers.push(timer(AI_TASK, 'inst-1'))
    const response = await fixture.handle({ op: 'start-ai', taskId: 'tc-task-ai' })
    expect(fixture.host.startAiTask).not.toHaveBeenCalled()
    expect(response).toMatchObject({ ok: true, reason: 'already_running' })
  })

  test('a run interrupted by a restart is settled first, so the task starts again', async () => {
    const { manager, timers, host, handle } = setUp()
    manager.runs.push(run({ id: 'run-interrupted', status: 'interrupted' }))
    manager.unreconciled.add(AI_TASK.path)
    timers.push(timer(AI_TASK, 'inst-interrupted'))

    const response = await handle({ op: 'start-ai', taskId: AI_TASK.taskId ?? '' })

    expect(host.reconcileInterruptedRuns).toHaveBeenCalledTimes(1)
    expect(host.startAiTask).toHaveBeenCalledWith(AI_TASK.taskId)
    expect(response).toMatchObject({ ok: true, runs: [{ runId: 'run-started' }] })
  })

  test('a start still on its way is answered as already running', async () => {
    const { manager, host, handle } = setUp()
    manager.pendingStarts.add(AI_TASK.path)

    const response = await handle({ op: 'start-ai', taskId: AI_TASK.taskId ?? '' })

    expect(response).toMatchObject({ ok: true, reason: 'already_running' })
    expect(host.startAiTask).not.toHaveBeenCalled()
  })

  test('a run that is over before the start returns is still named', async () => {
    const { manager, host, handle } = setUp()
    manager.runs.push(run({ id: 'run-old', status: 'succeeded', endedAt: ENDED_AT }))
    host.startAiTask.mockImplementationOnce(async () => {
      manager.runs.push(run({ id: 'run-quick', status: 'succeeded', startedAt: STARTED_AT + 1, endedAt: ENDED_AT }))
      return 'started'
    })

    const response = await handle({ op: 'start-ai', taskId: AI_TASK.taskId ?? '' })

    expect(response).toMatchObject({ ok: true, runs: [{ runId: 'run-quick', status: 'succeeded' }] })
  })

  test('a human task is not started', async () => {
    const { handle, host } = setUp()
    const response = await handle({ op: 'start-ai', taskId: 'tc-task-human' })
    expect(host.startAiTask).not.toHaveBeenCalled()
    expect(response).toEqual(
      answer('start-ai', {
        ok: false,
        reason: 'not_ai_task',
        message: 'The task is not an AI task.',
        task: { taskId: 'tc-task-human', path: HUMAN_TASK.path, name: 'Write report' },
      }),
    )
  })

  test('an unknown taskId is not found', async () => {
    const { handle } = setUp()
    await expect(handle({ op: 'start-ai', taskId: 'tc-task-none' })).resolves.toEqual(
      answer('start-ai', { ok: false, reason: 'task_not_found', message: 'No task has taskId tc-task-none.' }),
    )
  })

  test('start-ai without a taskId is refused', async () => {
    const { handle, host } = setUp()
    await expect(handle({ op: 'start-ai' })).resolves.toMatchObject({ ok: false, reason: 'invalid_params' })
    expect(host.startAiTask).not.toHaveBeenCalled()
  })

  test.each([
    ['not-started', 'start_failed'],
    ['no-view', 'view_unavailable'],
    ['not-found', 'task_not_found'],
  ] as const)('a start that ends %s is answered %s', async (outcome, reason) => {
    const fixture = setUp()
    fixture.host.startAiTask.mockResolvedValue(outcome)
    await expect(fixture.handle({ op: 'start-ai', taskId: 'tc-task-ai' })).resolves.toMatchObject({
      ok: false,
      reason,
    })
  })
})

describe('AiRequestHandler: stop-timer', () => {
  test('stops the named task like ■, and says which timer and run', async () => {
    const fixture = setUp()
    fixture.manager.runs.push(run({ id: 'run-1' }))
    fixture.timers.push(timer(AI_TASK, 'inst-1'))

    const response = await fixture.handle({ op: 'stop-timer', taskId: 'tc-task-ai' })

    expect(fixture.host.stopTaskTimers).toHaveBeenCalledWith(AI_TASK.path)
    expect(response).toEqual(
      answer('stop-timer', {
        ok: true,
        task: AI_TASK_INFO,
        runs: [taskRunInfo('run-1', 'stopping')],
        timers: [
          {
            taskId: 'tc-task-ai',
            path: AI_TASK.path,
            name: 'AI review',
            instanceId: 'inst-1',
            startedAt: '2026-12-09T09:00:00.000Z',
          },
        ],
      }),
    )
  })

  test('without a taskId, stops the one AI task running and leaves human tasks alone', async () => {
    const fixture = setUp()
    fixture.timers.push(timer(HUMAN_TASK, 'inst-human'), timer(AI_TASK, 'inst-ai'))
    const response = await fixture.handle({ op: 'stop-timer' })
    expect(fixture.host.stopTaskTimers).toHaveBeenCalledTimes(1)
    expect(fixture.host.stopTaskTimers).toHaveBeenCalledWith(AI_TASK.path)
    expect(fixture.timers.map((t) => t.instanceId)).toEqual(['inst-human'])
    expect(response).toMatchObject({ ok: true, task: AI_TASK_INFO })
  })

  test('without a taskId and two AI tasks running, stops nothing and lists them', async () => {
    const fixture = setUp()
    fixture.timers.push(timer(AI_TASK, 'inst-1'), timer(OTHER_AI_TASK, 'inst-2'))
    const response = await fixture.handle({ op: 'stop-timer' })
    expect(fixture.host.stopTaskTimers).not.toHaveBeenCalled()
    expect(response).toEqual(
      answer('stop-timer', {
        ok: false,
        reason: 'ambiguous',
        message: 'More than one AI task is running; name one with taskId.',
        candidates: [
          AI_TASK_INFO,
          { taskId: 'tc-task-ai-2', path: OTHER_AI_TASK.path, name: 'AI digest' },
        ],
      }),
    )
  })

  test('nothing running is already the state asked for', async () => {
    const { handle, host } = setUp()
    await expect(handle({ op: 'stop-timer', taskId: 'tc-task-ai' })).resolves.toEqual(
      answer('stop-timer', { ok: true, reason: 'not_running', task: AI_TASK_INFO, timers: [] }),
    )
    await expect(handle({ op: 'stop-timer' })).resolves.toEqual(
      answer('stop-timer', { ok: true, reason: 'not_running', timers: [] }),
    )
    expect(host.stopTaskTimers).not.toHaveBeenCalled()
  })

  test('a timer still running afterwards is reported as stop_failed', async () => {
    const fixture = setUp()
    fixture.timers.push(timer(AI_TASK, 'inst-1'))
    fixture.host.stopTaskTimers.mockResolvedValue('done')
    await expect(fixture.handle({ op: 'stop-timer', taskId: 'tc-task-ai' })).resolves.toMatchObject({
      ok: false,
      reason: 'stop_failed',
      timers: [],
    })
  })
})

describe('AiRequestHandler: stop-ai', () => {
  test('stops the run by runId and leaves the timer running', async () => {
    const fixture = setUp()
    fixture.manager.runs.push(run({ id: 'run-1' }))
    fixture.timers.push(timer(AI_TASK, 'inst-1'))

    const response = await fixture.handle({ op: 'stop-ai', runId: 'run-1' })

    expect(fixture.manager.stopRun).toHaveBeenCalledWith('run-1')
    expect(fixture.host.stopTaskTimers).not.toHaveBeenCalled()
    expect(fixture.timers).toHaveLength(1)
    expect(response).toEqual(answer('stop-ai', { ok: true, runs: [taskRunInfo('run-1', 'stopping')] }))
  })

  test('stops the task’s AI by taskId', async () => {
    const fixture = setUp()
    fixture.manager.runs.push(run({ id: 'run-1' }))
    const response = await fixture.handle({ op: 'stop-ai', taskId: 'tc-task-ai' })
    expect(fixture.manager.requestStopForTask).toHaveBeenCalledWith(AI_TASK.path, { evenIfRenamed: true })
    expect(response).toEqual(
      answer('stop-ai', { ok: true, task: AI_TASK_INFO, runs: [taskRunInfo('run-1', 'stopping')] }),
    )
  })

  test('a start still on its way is stopped as it lands', async () => {
    const fixture = setUp()
    fixture.manager.pendingStarts.add(AI_TASK.path)
    await expect(fixture.handle({ op: 'stop-ai', taskId: 'tc-task-ai' })).resolves.toEqual(
      answer('stop-ai', { ok: true, task: AI_TASK_INFO }),
    )
    expect(fixture.manager.requestStopForTask).toHaveBeenCalledWith(AI_TASK.path, { evenIfRenamed: true })
  })

  test('a finished run is already stopped', async () => {
    const fixture = setUp()
    fixture.manager.runs.push(run({ id: 'run-1', status: 'succeeded', endedAt: ENDED_AT }))
    const response = await fixture.handle({ op: 'stop-ai', runId: 'run-1' })
    expect(fixture.manager.stopRun).not.toHaveBeenCalled()
    expect(response).toEqual(
      answer('stop-ai', {
        ok: true,
        reason: 'not_running',
        runs: [taskRunInfo('run-1', 'succeeded', { endedAt: '2026-12-09T09:30:00.000Z' })],
      }),
    )
  })

  test('an unknown runId is not found', async () => {
    const { handle } = setUp()
    await expect(handle({ op: 'stop-ai', runId: 'run-x' })).resolves.toMatchObject({
      ok: false,
      reason: 'run_not_found',
    })
  })

  test.each([
    ['neither', {}],
    ['both', { taskId: 'tc-task-ai', runId: 'run-1' }],
  ])('%s of taskId and runId is refused', async (_label, params) => {
    const { handle, manager } = setUp()
    await expect(handle({ op: 'stop-ai', ...params })).resolves.toMatchObject({
      ok: false,
      reason: 'invalid_params',
    })
    expect(manager.stopRun).not.toHaveBeenCalled()
  })
})

describe('AiRequestHandler: close-ai-tabs', () => {
  function seedTabs(manager: FakeManager): void {
    manager.runs.push(
      run({ id: 'task-done', status: 'succeeded', endedAt: ENDED_AT }),
      run({ id: 'task-terminal', host: 'shell', taskPath: '', taskName: 'Terminal', parentRunId: 'task-done', status: 'failed' }),
      run({ id: 'task-running', taskPath: OTHER_AI_TASK.path, taskName: OTHER_AI_TASK.name }),
      run({ id: 'goal-session', host: 'shell', taskPath: '', taskName: 'Advance: Ship it', status: 'succeeded' }),
      run({ id: 'goal-running', host: 'shell', taskPath: '', taskName: 'Brainstorm: Grow' }),
      run({ id: 'task-closed', status: 'succeeded', viewClosed: true }),
    )
  }

  test('by default closes the AI tasks’ finished tabs, not the goal and project sessions', async () => {
    const fixture = setUp()
    seedTabs(fixture.manager)
    const response = await fixture.handle({ op: 'close-ai-tabs' })
    expect(fixture.host.closeRunTabs).toHaveBeenCalledWith(['task-done', 'task-terminal'])
    expect(response).toMatchObject({ ok: true })
    expect(response?.runs.map((r) => [r.runId, r.kind, r.status, r.tabOpen])).toEqual([
      ['task-done', 'task', 'succeeded', false],
      ['task-terminal', 'session', 'failed', false],
    ])
  })

  test('a tab still waiting for its log to be written is answered as open', async () => {
    const fixture = setUp()
    seedTabs(fixture.manager)
    fixture.host.closeRunTabs.mockImplementation(() => undefined)
    const response = await fixture.handle({ op: 'close-ai-tabs', runId: 'task-done' })
    expect(response?.runs.map((r) => [r.runId, r.tabOpen])).toEqual([['task-done', true]])
  })

  test('scope=all closes every finished tab, the goal sessions too', async () => {
    const fixture = setUp()
    seedTabs(fixture.manager)
    await fixture.handle({ op: 'close-ai-tabs', scope: 'all' })
    expect(fixture.host.closeRunTabs).toHaveBeenCalledWith(['task-done', 'task-terminal', 'goal-session'])
  })

  test('a taskId closes only that task’s finished tabs', async () => {
    const fixture = setUp()
    seedTabs(fixture.manager)
    fixture.manager.runs.push(
      run({ id: 'other-done', taskPath: OTHER_AI_TASK.path, taskName: OTHER_AI_TASK.name, status: 'stopped' }),
    )
    const response = await fixture.handle({ op: 'close-ai-tabs', taskId: 'tc-task-ai' })
    expect(fixture.host.closeRunTabs).toHaveBeenCalledWith(['task-done', 'task-terminal'])
    expect(response).toMatchObject({ ok: true, task: AI_TASK_INFO })
  })

  test('a runId closes that tab, a goal session included', async () => {
    const fixture = setUp()
    seedTabs(fixture.manager)
    await fixture.handle({ op: 'close-ai-tabs', runId: 'goal-session' })
    expect(fixture.host.closeRunTabs).toHaveBeenCalledWith(['goal-session'])
  })

  test('a runId still running is not closed', async () => {
    const fixture = setUp()
    seedTabs(fixture.manager)
    const response = await fixture.handle({ op: 'close-ai-tabs', runId: 'goal-running' })
    expect(fixture.host.closeRunTabs).not.toHaveBeenCalled()
    expect(response).toMatchObject({ ok: false, reason: 'run_active', runs: [{ runId: 'goal-running' }] })
  })

  test('an unknown scope is refused', async () => {
    const fixture = setUp()
    seedTabs(fixture.manager)
    await expect(fixture.handle({ op: 'close-ai-tabs', scope: 'goals' })).resolves.toEqual(
      answer('close-ai-tabs', {
        ok: false,
        reason: 'invalid_params',
        message: 'scope must be one of: task, all.',
      }),
    )
    expect(fixture.host.closeRunTabs).not.toHaveBeenCalled()
  })
})

describe('AiRequestHandler: ai-status', () => {
  test('reports every run and the AI tasks’ running timers, and changes nothing', async () => {
    const fixture = setUp()
    fixture.manager.runs.push(
      run({ id: 'run-1' }),
      run({ id: 'goal-session', host: 'shell', taskPath: '', taskName: 'Advance: Ship it', status: 'succeeded' }),
    )
    fixture.timers.push(timer(AI_TASK, 'inst-1'), timer(HUMAN_TASK, 'inst-human'))

    const response = await fixture.handle({ op: 'ai-status' })

    expect(response).toEqual(
      answer('ai-status', {
        ok: true,
        runs: [
          taskRunInfo('run-1', 'running'),
          {
            runId: 'goal-session',
            kind: 'session',
            status: 'succeeded',
            taskId: null,
            taskPath: null,
            name: 'Advance: Ship it',
            host: 'shell',
            mode: 'terminal',
            startedAt: '2026-12-09T09:00:00.000Z',
            endedAt: null,
            parentRunId: null,
            tabOpen: true,
            cliEndedAt: null,
          },
        ],
        timers: [
          {
            taskId: 'tc-task-ai',
            path: AI_TASK.path,
            name: 'AI review',
            instanceId: 'inst-1',
            startedAt: '2026-12-09T09:00:00.000Z',
          },
        ],
      }),
    )
    expect(fixture.manager.stopRun).not.toHaveBeenCalled()
    expect(fixture.host.closeRunTabs).not.toHaveBeenCalled()
  })

  test('with a taskId, reports only that task', async () => {
    const fixture = setUp()
    fixture.manager.runs.push(
      run({ id: 'run-1' }),
      run({ id: 'run-other', taskPath: OTHER_AI_TASK.path, taskName: OTHER_AI_TASK.name }),
    )
    const response = await fixture.handle({ op: 'ai-status', taskId: 'tc-task-ai' })
    expect(response).toEqual(
      answer('ai-status', { ok: true, task: AI_TASK_INFO, runs: [taskRunInfo('run-1', 'running')], timers: [] }),
    )
  })
})
