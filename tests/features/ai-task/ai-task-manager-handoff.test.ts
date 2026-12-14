import type { AiRunSessionStorageBridge } from '@/features/ai-task/services/AiRunSessionStateStore'
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import * as lease from '@/features/ai-task/services/AiTaskRuntimeLease'
import { loadV2Bundle, makePersistentRuntime, makeRuntime, updatePlugin } from './managerHandoffHarness'

describe('AI task manager handoff', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  test.each(['first load', 'current hot reload', 'v2 hot reload'])(
    'dispatches Antigravity to agy after %s',
    async (scenario) => {
      const { app, file, deps, resolve, start } = makeRuntime()
      const win: lease.AiTaskRuntimeWindow = {
        setTimeout: () => 1,
        clearTimeout: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      }
      let previous: AiTaskManager | undefined
      if (scenario !== 'first load') {
        const prior = scenario === 'v2 hot reload' ? loadV2Bundle() : { AiTaskManager, lease }
        previous = new prior.AiTaskManager({ ...deps })
        if (scenario === 'v2 hot reload') expect(previous.runtimeApiVersion).toBe(2)
        prior.lease.retainAiTaskManager(app, previous, win)
        prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous, win)
      }

      const adopted = lease.acquireRetainedAiTaskManager(app, deps, win, win)
      const manager = adopted ?? new AiTaskManager(deps)
      const prepared = await manager.prepareRun(file, { mode: 'terminal' })
      await manager.startPreparedRun(prepared)

      expect(start).toHaveBeenCalledTimes(1)
      const [request] = start.mock.calls[0]
      expect(request.terminalFallbackCommand).toBe('agy')
      expect(request.host).toBe('antigravity')
      expect(request.binaryPath).toBe('/bin/agy')
      expect(resolve.mock.calls).toEqual([['antigravity']])
      expect(adopted).toBe(scenario === 'current hot reload' ? previous : undefined)
    },
  )

  test.each([
    ['codex', 'headless'],
    ['cursor', 'terminal'],
  ] as const)('keeps a running v2 %s %s process without a broker', async (host, mode) => {
    const prior = loadV2Bundle()
    const before = makeRuntime(host)
    const after = makeRuntime(host)
    const app = { ...before.app, commands: { executeCommandById: jest.fn(() => false) } }
    before.deps.dispatchers[host].start.mockReturnValue({ stop: before.stop })
    const previous = new prior.AiTaskManager({ ...before.deps, app })
    let current: AiTaskManager | undefined
    jest.useFakeTimers()
    try {
      prior.lease.retainAiTaskManager(app, previous)
      const run = await previous.startRun(before.file, { mode })
      expect(run.status).toBe('running')
      prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
      current = updatePlugin({ ...after.deps, app })
      jest.advanceTimersByTime(lease.AI_TASK_RUNTIME_HANDOFF_GRACE_MS + 1)

      expect(before.stop).not.toHaveBeenCalled()
      expect(app.commands.executeCommandById).not.toHaveBeenCalled()
      expect(current.getActiveRunForTask(before.file.path)).toMatchObject({ id: run.id, status: 'running' })
      if (mode === 'terminal') {
        current.sendTerminalInput(run.id, 'continue\r')
        expect(before.write).toHaveBeenCalledWith('continue\r')
      }
      const next = before.note('Next', 'antigravity')
      const headless = after.deps.dispatchers.antigravity.start
      headless.mockReturnValue({ stop: jest.fn() })
      await current.startRun(next, { mode })
      expect(after.resolve.mock.calls).toEqual([['antigravity']])
      if (mode === 'headless') {
        expect(headless.mock.calls[0][0]).toMatchObject({ binaryPath: '/bin/agy' })
      } else {
        expect(after.start.mock.calls[0][0]).toMatchObject({ host: 'antigravity', terminalFallbackCommand: 'agy' })
      }
      expect(current.getActiveRunForTask(before.file.path)).toBe(run)
      current.stopRun(run.id)
      expect(before.stop).toHaveBeenCalledTimes(1)
    } finally {
      if (current) lease.forgetRetainedAiTaskManager(current)
      prior.lease.forgetRetainedAiTaskManager(previous)
      jest.useRealTimers()
    }
  })

  test('keeps a v2 broker task writable and unique when its latest snapshot exceeds quota', async () => {
    const prior = loadV2Bundle()
    const data = new Map<string, unknown>()
    const storage: AiRunSessionStorageBridge = {
      loadLocalStorage: (key) => data.get(key),
      saveLocalStorage: (key, value) => {
        if (JSON.stringify(value).length > 4096) throw new Error('Quota exceeded')
        data.set(key, value)
      },
    }
    const before = makePersistentRuntime('claude', storage)
    const after = makePersistentRuntime('claude', storage)
    const previous = new prior.AiTaskManager(before.deps)
    let current: AiTaskManager | undefined
    jest.useFakeTimers()
    try {
      prior.lease.retainAiTaskManager(before.app, previous)
      const run = await previous.startRun(before.file, { mode: 'terminal' })
      before.start.mock.calls[0][1].onData('x'.repeat(7000))
      before.deps.sessionState.flush()
      const saved = after.deps.sessionState.load()[0].record
      expect(saved).toMatchObject({ id: run.id, status: 'starting' })
      expect(saved.terminalSessionId).toBeUndefined()

      prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
      current = updatePlugin({ ...after.deps, app: before.app })
      jest.advanceTimersByTime(lease.AI_TASK_RUNTIME_HANDOFF_GRACE_MS + 1)
      current.sendTerminalInput(run.id, 'continue\r')
      const retry = await current.startRun(after.file, { mode: 'terminal' }).then(
        () => 'started again', (error: Error) => error.name,
      )
      expect({
        status: current.getRun(run.id)?.status,
        input: [...before.write.mock.calls, ...after.write.mock.calls],
        starts: before.start.mock.calls.length + after.start.mock.calls.length,
        retry,
      }).toEqual({
        status: 'running',
        input: [['continue\r']],
        starts: 1,
        retry: 'AiRunAlreadyActiveError',
      })
      expect(before.stop).not.toHaveBeenCalled()
      expect(before.detach).not.toHaveBeenCalled()
      expect(after.attach).not.toHaveBeenCalled()
      expect(before.app.commands.executeCommandById).not.toHaveBeenCalled()
    } finally {
      if (current) lease.forgetRetainedAiTaskManager(current)
      prior.lease.forgetRetainedAiTaskManager(previous)
      before.deps.sessionState.flush()
      after.deps.sessionState.flush()
      jest.useRealTimers()
    }
  })

  test.each([
    ['claude', 'claude'],
    ['codex', 'codex'],
    ['cursor', 'cursor-agent'],
  ] as const)('keeps the original %s handle through a v2 update and a v3 reload', async (host, command) => {
    const prior = loadV2Bundle()
    const data = new Map<string, unknown>()
    const storage: AiRunSessionStorageBridge = {
      loadLocalStorage: (key) => data.get(key),
      saveLocalStorage: (key, value) => data.set(key, value),
    }
    const before = makePersistentRuntime(host, storage)
    const after = makePersistentRuntime(host, storage)
    const previous = new prior.AiTaskManager(before.deps)
    let current: AiTaskManager | undefined
    jest.useFakeTimers()
    try {
      prior.lease.retainAiTaskManager(before.app, previous)
      const run = await previous.startRun(before.file, { mode: 'terminal' })
      const generation = prior.lease.getAiTaskRuntimeLeaseGeneration(previous)
      prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
      const deps = { ...after.deps, app: before.app }
      current = updatePlugin(deps)
      expect(current).toBe(previous)
      expect(current.getRun(run.id)).toBe(run)

      // A late unload from the old plugin sees the original object and a newer generation.
      prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous, undefined, 10, generation)
      jest.advanceTimersByTime(lease.AI_TASK_RUNTIME_HANDOFF_GRACE_MS + 1)
      const prepared = await current.prepareRun(before.note('New', 'antigravity'), { mode: 'terminal' })
      await current.startPreparedRun(prepared)
      expect(after.start.mock.calls[0][0]).toMatchObject({
        host: 'antigravity', binaryPath: '/bin/agy', terminalFallbackCommand: 'agy',
      })

      const next = await current.prepareRun(before.note('Next', host), { mode: 'terminal' })
      lease.scheduleAiTaskManagerHotReloadHandoff(current)
      expect(updatePlugin(deps)).toBe(current)
      jest.runOnlyPendingTimers()
      expect(before.app.commands.executeCommandById).not.toHaveBeenCalled()
      expect(before.detach).not.toHaveBeenCalled()
      expect(before.stop).not.toHaveBeenCalled()
      expect(after.attach).not.toHaveBeenCalled()
      current.sendTerminalInput(run.id, 'continue\r')
      expect(before.write).toHaveBeenCalledWith('continue\r')
      expect(after.write).not.toHaveBeenCalled()

      await current.startPreparedRun(next)
      expect(after.start).toHaveBeenCalledTimes(2)
      expect(after.start.mock.calls[1][0]).toMatchObject({
        host, binaryPath: `/bin/${command}`, terminalFallbackCommand: command,
      })
    } finally {
      prior.lease.forgetRetainedAiTaskManager(previous)
      if (current) lease.forgetRetainedAiTaskManager(current)
      after.deps.sessionState.flush()
      jest.useRealTimers()
    }
  })
})
