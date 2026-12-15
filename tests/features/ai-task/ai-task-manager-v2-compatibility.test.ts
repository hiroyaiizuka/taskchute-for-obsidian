import {
  disposeAiTaskManagerTracked,
  reloadRendererOnce,
  retirePreviousReleaseAiTaskRuntime,
} from '@/features/ai-task/registerProcessCleanup'
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import * as lease from '@/features/ai-task/services/AiTaskRuntimeLease'
import type { AiRunCallbacks } from '@/features/ai-task/services/dispatchers/Dispatcher'
import { loadV2Bundle, makePersistentRuntime, makeRuntime, updatePlugin } from './managerHandoffHarness'

const missingBinary = {
  status: 'failed', exitCode: null, signal: null,
  launchError: { code: 'ENOENT', message: 'spawn ENOENT' },
} as const

describe('Live v2 manager compatibility', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  test.each(['startup', 'direct acquisition'])(
    'retires an empty compatible v2 without reloading and rejects its stale starts (%s)',
    async (phase) => {
      const prior = loadV2Bundle()
      const { file, deps, start, resolve } = makeRuntime()
      const after = makeRuntime()
      const app = { ...deps.app, commands: { executeCommandById: jest.fn() } }
      const broker = { closing: false }
      const dispatcher = { ...deps.terminal.dispatcher, isPersistent: true, broker, detach: jest.fn(), shutdown: jest.fn() }
      const previous = new prior.AiTaskManager({ ...deps, app, terminal: { ...deps.terminal, dispatcher } })
      const dispose = jest.spyOn(previous, 'dispose')
      const retired = jest.fn(() => reloadRendererOnce(app))
      const current = new AiTaskManager({ ...after.deps, app })
      jest.useFakeTimers()
      try {
        prior.lease.retainAiTaskManager(app, previous)
        const prepared = await previous.prepareRun(file, { mode: 'terminal' })
        expect(prepared.host).toBe('claude')
        let finish!: (path: string) => void
        resolve.mockReturnValueOnce(new Promise<string>((done) => { finish = done }))
        const pending = previous.startRun(file, { mode: 'terminal' })
        await jest.advanceTimersByTimeAsync(0)
        expect(resolve).toHaveBeenCalledTimes(2)
        prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
        if (phase === 'startup') {
          retirePreviousReleaseAiTaskRuntime(app)
          retirePreviousReleaseAiTaskRuntime(app)
        }
        expect(lease.acquireRetainedAiTaskManager(
          app, { ...after.deps, app }, undefined, undefined, undefined, retired,
        )).toBeUndefined()
        finish('/resolved/old')
        await expect(pending).rejects.toMatchObject({ name: 'AiTaskManagerDisposedError' })
        await expect(current.startPreparedRun(prepared)).rejects.toMatchObject({ name: 'AiTaskManagerDisposedError' })
        lease.retainAiTaskManager(app, current)
        await current.startRun(file, { mode: 'terminal' })
        jest.advanceTimersByTime(lease.AI_TASK_RUNTIME_HANDOFF_GRACE_MS + 1)
        expect(previous.isDisposed()).toBe(true)
        expect(dispose).not.toHaveBeenCalled()
        expect(broker.closing).toBe(true)
        expect(dispatcher.detach).toHaveBeenCalledTimes(1)
        expect(dispatcher.shutdown).not.toHaveBeenCalled()
        expect(start).not.toHaveBeenCalled()
        expect(current.isDisposed()).toBe(false)
        expect(after.start.mock.calls[0][0]).toMatchObject({ host: 'antigravity', terminalFallbackCommand: 'agy' })
        expect(app.commands.executeCommandById.mock.calls).toEqual([])
        expect(retired).not.toHaveBeenCalled()
      } finally {
        lease.forgetRetainedAiTaskManager(current)
        prior.lease.forgetRetainedAiTaskManager(previous)
        jest.useRealTimers()
      }
    },
  )

  test('without licensed acquisition, v2 cannot launch and the original release timer still expires', async () => {
    const prior = loadV2Bundle()
    const before = makeRuntime('cursor')
    const previous = new prior.AiTaskManager(before.deps)
    jest.useFakeTimers()
    try {
      prior.lease.retainAiTaskManager(before.app, previous)
      await previous.startRun(before.file, { mode: 'terminal' })
      prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
      retirePreviousReleaseAiTaskRuntime(before.app)
      await expect(previous.startRun(before.note('Blocked', 'antigravity'), { mode: 'terminal' }))
        .rejects.toMatchObject({ name: 'AiTaskManagerDisposedError' })
      expect(before.start).toHaveBeenCalledTimes(1)
      jest.advanceTimersByTime(lease.AI_TASK_RUNTIME_HANDOFF_GRACE_MS - 1)
      expect(before.stop).not.toHaveBeenCalled()
      jest.advanceTimersByTime(1)
      expect(before.stop).toHaveBeenCalledTimes(1)
      expect(previous.isDisposed()).toBe(true)
    } finally {
      prior.lease.forgetRetainedAiTaskManager(previous)
      jest.useRealTimers()
    }
  })

  test.each(['before acquisition', 'after acquisition', 'direct acquisition'])(
    'rejects pending and prepared v2 starts (%s)',
    async (timing) => {
      const prior = loadV2Bundle()
      const before = makeRuntime('codex')
      const after = makeRuntime()
      const previous = new prior.AiTaskManager(before.deps)
      const another = new prior.AiTaskManager(before.deps)
      const deps = { ...after.deps, app: before.app }
      const options = { mode: 'terminal' } as const
      const file = before.note('Prepared', 'antigravity')
      const blocked = { name: 'AiTaskManagerDisposedError' }
      try {
        prior.lease.retainAiTaskManager(before.app, previous)
        const live = await previous.startRun(before.file, options)
        const prepared = await previous.prepareRun(file, options)
        expect(prepared.host).toBe('claude')
        // Suspend one request in cachedRead and another at the prepared-start await.
        const pending = Promise.allSettled([
          previous.startRun(before.note('Reading', 'antigravity'), options),
          previous.startPreparedRun(prepared),
        ])
        prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
        if (timing !== 'direct acquisition') retirePreviousReleaseAiTaskRuntime(before.app)
        if (timing === 'before acquisition') await pending
        const current = lease.acquireRetainedAiTaskManager(before.app, deps)
        expect(current).toBe(previous)
        expect(await pending).toMatchObject([
          { status: 'rejected', reason: blocked },
          { status: 'rejected', reason: blocked },
        ])
        await expect(previous.startPreparedRun(prepared)).rejects.toMatchObject(blocked)
        expect(before.start).toHaveBeenCalledTimes(1)
        expect(after.start).not.toHaveBeenCalled()

        await previous.startRun(file, options)
        expect(after.start.mock.calls[0][0].terminalFallbackCommand).toBe('agy')
        expect(previous.getActiveRunForTask(before.file.path)).toBe(live)
        // The adaptation is local to this instance, including the old-start fence.
        expect((await another.prepareRun(file, options)).host).toBe('claude')
      } finally {
        lease.forgetRetainedAiTaskManager(previous)
        prior.lease.forgetRetainedAiTaskManager(previous)
      }
    },
  )

  test.each([
    ['codex', '3.1.3', 'before'],
    ['cursor', '3.1.3', 'before'],
    ['antigravity', '3.2.0-beta.8', 'before'],
    ['codex', '3.1.3', 'after'],
  ] as const)('retries the same v2 %s run once (%s failure %s acquisition)', async (host, version, timing) => {
    const prior = loadV2Bundle(version)
    const before = makeRuntime(host)
    const after = makeRuntime(host)
    const previous = new prior.AiTaskManager(before.deps)
    const originalStart = before.deps.dispatchers[host].start.mockReturnValue({ stop: jest.fn() })
    const nextStart = after.deps.dispatchers[host].start.mockReturnValue({ stop: after.stop })
    try {
      prior.lease.retainAiTaskManager(before.app, previous)
      const run = await previous.startRun(before.file, { mode: 'headless' })
      const first = originalStart.mock.calls[0][1] as AiRunCallbacks
      const failFirstLaunch = (runtime: typeof before) => {
        runtime.resolve.mockResolvedValueOnce('/resolved/agent')
        first.onExit(missingBinary)
        expect(run.status).toBe('starting')
        expect(runtime.resolve).toHaveBeenLastCalledWith(host, { forceRefresh: true })
      }
      if (timing === 'before') failFirstLaunch(before)
      prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
      const current = updatePlugin({ ...after.deps, app: before.app })
      if (timing === 'after') failFirstLaunch(after)
      await Promise.resolve()
      expect({
        retries: nextStart.mock.calls.length, status: run.status, error: run.errorMessage,
      }).toEqual({ retries: 1, status: 'running', error: undefined })
      expect(current.getRun(run.id)).toBe(run)
      expect(originalStart).toHaveBeenCalledTimes(1)
      expect(nextStart.mock.calls[0][0]).toMatchObject({ binaryPath: '/resolved/agent', prompt: 'Test' })
      expect(after.deps.dispatchers.claude.start).not.toHaveBeenCalled()
      const retry = nextStart.mock.calls[0][1] as AiRunCallbacks
      retry.onExit(missingBinary)
      await Promise.resolve()
      expect(run.status).toBe('failed')
      expect(nextStart).toHaveBeenCalledTimes(1)
    } finally {
      lease.forgetRetainedAiTaskManager(previous)
      prior.lease.forgetRetainedAiTaskManager(previous)
    }
  })

  test.each([
    'before acquisition', 'license revoked', 'stop during lookup', 'stop before failure', 'host mismatch',
  ])(
    'does not dispatch a pending v2 retry (%s)',
    async (scenario) => {
      const prior = loadV2Bundle()
      const before = makeRuntime('codex')
      const after = makeRuntime('codex')
      const previous = new prior.AiTaskManager(before.deps)
      const start = before.deps.dispatchers.codex.start.mockReturnValue({ stop: before.stop })
      const stopping = scenario === 'stop during lookup' || scenario === 'stop before failure'
      for (const dispatcher of Object.values(after.deps.dispatchers)) {
        dispatcher.start.mockReturnValue({ stop: after.stop })
      }
      jest.useFakeTimers()
      try {
        prior.lease.retainAiTaskManager(before.app, previous)
        const run = await previous.startRun(before.file, { mode: 'headless' })
        const callbacks = start.mock.calls[0][1] as AiRunCallbacks
        if (scenario !== 'stop before failure') {
          callbacks.onExit(missingBinary)
          expect(before.resolve).toHaveBeenLastCalledWith('codex', { forceRefresh: true })
        }
        prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
        retirePreviousReleaseAiTaskRuntime(before.app)
        if (scenario !== 'before acquisition') {
          const current = lease.acquireRetainedAiTaskManager(before.app, { ...after.deps, app: before.app })
          expect(current).toBe(previous)
          if (scenario === 'license revoked') disposeAiTaskManagerTracked({}, previous)
          if (stopping) previous.stopRun(run.id)
          if (scenario === 'stop before failure') callbacks.onExit(missingBinary)
          if (scenario === 'host mismatch') run.host = 'cursor'
        }
        await Promise.resolve()
        if (scenario === 'before acquisition') {
          expect(start).toHaveBeenCalledTimes(1)
          expect(after.deps.dispatchers.codex.start).not.toHaveBeenCalled()
          jest.advanceTimersByTime(lease.AI_TASK_RUNTIME_HANDOFF_GRACE_MS)
          expect(lease.acquireRetainedAiTaskManager(before.app, after.deps)).toBeUndefined()
        }
        expect(start).toHaveBeenCalledTimes(1)
        for (const dispatcher of Object.values(after.deps.dispatchers)) {
          expect(dispatcher.start).not.toHaveBeenCalled()
        }
        if (scenario === 'license revoked' || scenario === 'before acquisition') {
          expect(previous.isDisposed()).toBe(true)
        } else {
          expect(run.status).toBe(stopping ? 'stopped' : 'failed')
        }
      } finally {
        lease.forgetRetainedAiTaskManager(previous)
        prior.lease.forgetRetainedAiTaskManager(previous)
        jest.runOnlyPendingTimers()
        jest.useRealTimers()
      }
    },
  )

  test('a failed v2 launch cannot retry Claude after the update', async () => {
    const prior = loadV2Bundle()
    const before = makeRuntime()
    const after = makeRuntime()
    const previous = new prior.AiTaskManager(before.deps)
    const originalStart = before.deps.dispatchers.claude.start
    originalStart.mockReturnValue({ stop: jest.fn() })
    const nextStart = after.deps.dispatchers.claude.start
    nextStart.mockReturnValue({ stop: jest.fn() })
    try {
      prior.lease.retainAiTaskManager(before.app, previous)
      const run = await previous.startRun(before.file, { mode: 'headless' })
      expect(run.host).toBe('claude')
      const callbacks = originalStart.mock.calls[0][1] as AiRunCallbacks
      callbacks.onExit(missingBinary)
      expect(run.status).toBe('starting')
      prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
      const current = updatePlugin({ ...after.deps, app: before.app })
      await Promise.resolve()
      expect(originalStart).toHaveBeenCalledTimes(1)
      expect(nextStart).not.toHaveBeenCalled()
      expect(current.getRun(run.id)?.status).toBe('failed')
      // A fresh v3 request for Claude has no fallback ambiguity.
      const next = await current.startRun(before.note('New', 'claude'), { mode: 'headless' })
      const nextCallbacks = nextStart.mock.calls[0][1] as AiRunCallbacks
      nextCallbacks.onExit(missingBinary)
      await Promise.resolve()
      expect(nextStart).toHaveBeenCalledTimes(2)
      expect(next.status).toBe('running')
    } finally {
      lease.forgetRetainedAiTaskManager(previous)
      prior.lease.forgetRetainedAiTaskManager(previous)
    }
  })

  test('a live v2 run never bypasses the broker protocol check', async () => {
    const prior = loadV2Bundle()
    const before = makePersistentRuntime('claude', { loadLocalStorage: jest.fn(), saveLocalStorage: jest.fn() })
    const previous = new prior.AiTaskManager(before.deps)
    Object.defineProperty(previous, 'terminalBrokerProtocol', { value: 1 })
    const getRuns = jest.spyOn(previous, 'getRuns')
    try {
      prior.lease.retainAiTaskManager(before.app, previous)
      await previous.startRun(before.file, { mode: 'terminal' })
      prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
      expect(lease.acquireRetainedAiTaskManager(before.app, before.deps)).toBeUndefined()
      expect(getRuns).not.toHaveBeenCalled()
      expect(before.detach).toHaveBeenCalledTimes(1)
      expect(previous.isDisposed()).toBe(true)
    } finally {
      prior.lease.forgetRetainedAiTaskManager(previous)
      before.deps.sessionState.flush()
    }
  })

  test('a v2 instance with a locked start method retires without partial adoption', async () => {
    const prior = loadV2Bundle()
    const before = makePersistentRuntime('codex', { loadLocalStorage: jest.fn(), saveLocalStorage: jest.fn() })
    const previous = new prior.AiTaskManager(before.deps)
    const original = previous.startRun
    Object.defineProperty(previous, 'startPreparedRun', { value: previous.startPreparedRun })
    try {
      prior.lease.retainAiTaskManager(before.app, previous)
      await previous.startRun(before.file, { mode: 'terminal' })
      prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
      expect(lease.acquireRetainedAiTaskManager(before.app, before.deps)).toBeUndefined()
      expect(previous.startRun).toBe(original)
      expect(previous.runtimeApiVersion).toBe(2)
      expect(previous.isDisposed()).toBe(true)
      expect(before.detach).toHaveBeenCalledTimes(1)
    } finally {
      prior.lease.forgetRetainedAiTaskManager(previous)
      before.deps.sessionState.flush()
    }
  })

  test('a standalone v2 shell stays writable while a new agent session uses agy', async () => {
    const prior = loadV2Bundle()
    const before = makeRuntime()
    const after = makeRuntime()
    const previous = new prior.AiTaskManager({
      ...before.deps,
      terminal: { ...before.deps.terminal, getShellPath: () => '/test/shell' },
    })
    try {
      prior.lease.retainAiTaskManager(before.app, previous)
      const shell = previous.startShellSession()
      prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
      const current = updatePlugin({ ...after.deps, app: before.app })
      expect(current).toBe(previous)
      await current.startAgentSession({ host: 'antigravity', name: 'New', cwd: '/vault', prompt: 'Test' })
      expect(after.start.mock.calls[0][0]).toMatchObject({ host: 'antigravity', terminalFallbackCommand: 'agy' })
      current.sendTerminalInput(shell.id, 'continue\r')
      expect(before.write).toHaveBeenCalledWith('continue\r')
      expect(before.stop).not.toHaveBeenCalled()
    } finally {
      lease.forgetRetainedAiTaskManager(previous)
      prior.lease.forgetRetainedAiTaskManager(previous)
    }
  })
})
