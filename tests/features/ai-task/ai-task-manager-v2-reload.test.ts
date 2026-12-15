import { runInNewContext } from 'node:vm'
import type { AiRunCallbacks } from '@/features/ai-task/services/dispatchers/Dispatcher'
import { loadV2Bundle, makeRuntime } from './managerHandoffHarness'

type V3Bundle = {
  lease: typeof import('@/features/ai-task/services/AiTaskRuntimeLease')
  cleanup: typeof import('@/features/ai-task/registerProcessCleanup')
}

function loadV3Bundle() {
  let bundle!: V3Bundle
  jest.isolateModules(() => {
    bundle = {
      lease: jest.requireActual('@/features/ai-task/services/AiTaskRuntimeLease'),
      cleanup: jest.requireActual('@/features/ai-task/registerProcessCleanup'),
    }
  })
  return bundle
}

const hosts = [
  ['codex', '3.1.3'],
  ['cursor', '3.1.3'],
  ['antigravity', '3.2.0-beta.8'],
] as const

async function startWork(
  host: typeof hosts[number][0],
  version: typeof hosts[number][1],
  kind: string,
) {
  const old = loadV2Bundle(version)
  const before = makeRuntime(host)
  const after = makeRuntime(host)
  const reload = jest.fn()
  const app = { ...before.app, commands: { executeCommandById: reload } }
  const previous = new old.AiTaskManager({ ...before.deps, app })
  const effective = host === 'antigravity' && version === '3.1.3' ? 'claude' : host
  const initial = before.deps.dispatchers[effective].start.mockReturnValue({ stop: jest.fn() })
  const next = after.deps.dispatchers[effective].start.mockReturnValue({ stop: after.stop, pid: 321 })
  old.lease.retainAiTaskManager(app, previous)
  const side = await previous.startRun(before.note('Side', 'cursor'), { mode: 'terminal' })
  const run = await previous.startRun(before.file, { mode: 'headless' })
  const callbacks = initial.mock.calls[0][1] as AiRunCallbacks
  let resolve!: (path: string) => void
  before.resolve.mockReturnValueOnce(new Promise<string>((done) => { resolve = done }))
  let receipt: Promise<string> | undefined
  if (kind === 'retry') {
    callbacks.onExit({
      status: 'failed', exitCode: null, signal: null,
      launchError: { code: 'ENOENT', message: 'spawn ENOENT' },
    })
  } else {
    callbacks.onEvent({ kind: 'init', sessionId: 'session-1' })
    callbacks.onExit({ status: 'succeeded', exitCode: 0, signal: null })
    receipt = previous.followUp(run.id, 'Continue').then((record) => record.id, () => 'rejected')
  }
  await jest.advanceTimersByTimeAsync(0)
  expect(before.resolve).toHaveBeenCalledTimes(3)
  const stale = await previous.prepareRun(before.note('Prepared', 'antigravity'), { mode: 'terminal' })
  old.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
  const first = loadV3Bundle()
  first.cleanup.retirePreviousReleaseAiTaskRuntime(app)
  if (kind !== 'unresolved follow-up') resolve('/resolved/agent')
  await jest.advanceTimersByTimeAsync(1000)
  expect(previous.isDisposed()).toBe(false)
  expect(initial).toHaveBeenCalledTimes(1)
  expect(next).not.toHaveBeenCalled()

  return {
    app, old, first, previous, run, side, before, after, initial, next, receipt, reload, stale,
    resolve: () => resolve('/resolved/agent'),
    acquire(bundle: V3Bundle) {
      return bundle.lease.acquireRetainedAiTaskManager(
        app, { ...after.deps, app }, undefined, undefined, undefined,
        () => bundle.cleanup.reloadRendererOnce(app),
      )
    },
  }
}

describe('v2 handoff across unlicensed plugin reloads', () => {
  beforeEach(() => { jest.useFakeTimers() })
  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  describe.each(['retry', 'accepted follow-up', 'unresolved follow-up'])('%s', (kind) => {
    test.each(hosts)('another v3 bundle adopts %s work exactly once', async (host, version) => {
      const work = await startWork(host, version, kind)
      const { app, old, first, previous, run, side, before, after, initial, next, receipt, reload } = work
      const licensed = loadV3Bundle()
      try {
        expect(first.lease.acquireRetainedAiTaskManager).not.toBe(old.lease.acquireRetainedAiTaskManager)
        expect(licensed.cleanup.retirePreviousReleaseAiTaskRuntime).not.toBe(first.cleanup.retirePreviousReleaseAiTaskRuntime)
        licensed.cleanup.retirePreviousReleaseAiTaskRuntime(app)
        expect(next).not.toHaveBeenCalled()
        const current = work.acquire(licensed)
        if (kind === 'unresolved follow-up') work.resolve()
        await jest.advanceTimersByTimeAsync(12_000)
        expect({
          same: current === previous, sent: next.mock.calls.length, status: run.status,
          pid: run.pid, receipt: await receipt, reloads: reload.mock.calls, stops: before.stop.mock.calls.length,
        }).toEqual({
          same: true, sent: 1, status: 'running', pid: 321,
          receipt: kind === 'retry' ? undefined : run.id, reloads: [], stops: 0,
        })
        expect(initial).toHaveBeenCalledTimes(1)
        expect(next.mock.calls[0][0]).toMatchObject({
          prompt: kind === 'retry' ? 'Test' : 'Continue',
          resumeSessionId: kind === 'retry' ? undefined : 'session-1',
        })
        expect(run.events.filter((event) => event.kind === 'user-text')).toHaveLength(kind === 'retry' ? 0 : 1)
        expect(after.deps.dispatchers.claude.start).not.toHaveBeenCalled()
        expect(work.acquire(licensed)).toBe(previous)
        expect(next).toHaveBeenCalledTimes(1)
        await expect(previous.startPreparedRun(work.stale)).rejects.toMatchObject({ name: 'AiTaskManagerDisposedError' })
        const fresh = await previous.prepareRun(before.note('New', 'antigravity'), { mode: 'terminal' })
        await previous.startPreparedRun(fresh)
        expect(after.start).toHaveBeenCalledTimes(1)
        expect(after.start.mock.calls[0][0]).toMatchObject({ host: 'antigravity', terminalFallbackCommand: 'agy' })
        previous.sendTerminalInput(side.id, 'continue\r')
        expect(before.write).toHaveBeenCalledWith('continue\r')
        const active = next.mock.calls[0][1] as AiRunCallbacks
        active.onExit({ status: 'succeeded', exitCode: 0, signal: null })
        expect(previous.getActiveRunForTask(run.taskPath)).toBeUndefined()
        await previous.startRun(before.file, { mode: 'headless' })
        expect(next).toHaveBeenCalledTimes(2)
      } finally {
        licensed.lease.forgetRetainedAiTaskManager(previous)
        old.lease.forgetRetainedAiTaskManager(previous)
      }
    })
  })

  test.each(['acquire', 'stop', 'revoke', 'expire', 'incompatible broker', 'foreign guard', 'missing guard'])(
    'several startup-only bundles share the original deadline and queue (%s)',
    async (scenario) => {
      const work = await startWork('codex', '3.1.3', 'accepted follow-up')
      const { app, old, previous, run, before, initial, next, reload } = work
      const licensed = loadV3Bundle()
      try {
        for (let index = 0; index < 2; index++) {
          loadV3Bundle().cleanup.retirePreviousReleaseAiTaskRuntime(app)
          await jest.advanceTimersByTimeAsync(1000)
          await expect(previous.startRun(before.note('Blocked', 'antigravity'), { mode: 'terminal' }))
            .rejects.toMatchObject({ name: 'AiTaskManagerDisposedError' })
          expect(before.start).toHaveBeenCalledTimes(1)
          expect(initial).toHaveBeenCalledTimes(1)
          expect(next).not.toHaveBeenCalled()
        }
        if (scenario === 'stop') previous.stopRun(run.id)
        if (scenario === 'revoke') licensed.cleanup.disposeAiTaskManagerTracked({}, previous)
        if (scenario === 'expire') {
          await jest.advanceTimersByTimeAsync(old.lease.AI_TASK_RUNTIME_HANDOFF_GRACE_MS - 3001)
          expect(previous.isDisposed()).toBe(false)
          await jest.advanceTimersByTimeAsync(1)
          expect(previous.isDisposed()).toBe(true)
        }
        if (scenario === 'incompatible broker') Object.defineProperty(previous, 'terminalBrokerProtocol', { value: 1 })
        if (scenario === 'foreign guard' || scenario === 'missing guard') {
          const root = window as unknown as { __taskchutePlusAiTaskRuntimeLeaseV1__: { pendingV2ToV3: unknown } }
          root.__taskchutePlusAiTaskRuntimeLeaseV1__.pendingV2ToV3 =
            scenario === 'foreign guard' ? Object.freeze({ manager: {}, slot: {} }) : undefined
        }
        const current = work.acquire(licensed)
        await jest.advanceTimersByTimeAsync(12_000)
        const adopted = scenario === 'acquire' || scenario === 'stop'
        expect(current).toBe(adopted ? previous : undefined)
        expect(next).toHaveBeenCalledTimes(scenario === 'acquire' ? 1 : 0)
        expect(previous.getActiveRunForTask(run.taskPath)).toBe(scenario === 'acquire' ? run : undefined)
        const unsafe = ['incompatible broker', 'foreign guard', 'missing guard'].includes(scenario)
        expect(reload).toHaveBeenCalledTimes(unsafe ? 1 : 0)
      } finally {
        licensed.lease.forgetRetainedAiTaskManager(previous)
        old.lease.forgetRetainedAiTaskManager(previous)
      }
    },
  )

  test.each(['retry', 'unresolved follow-up'])('never replays an ambiguous v2 Claude %s', async (kind) => {
    const work = await startWork('antigravity', '3.1.3', kind)
    const licensed = loadV3Bundle()
    try {
      expect(work.run.host).toBe('claude')
      licensed.cleanup.retirePreviousReleaseAiTaskRuntime(work.app)
      expect(work.acquire(licensed)).toBe(work.previous)
      work.resolve()
      await jest.advanceTimersByTimeAsync(0)
      if (work.receipt) expect(await work.receipt).toBe('rejected')
      expect(work.initial).toHaveBeenCalledTimes(1)
      for (const dispatcher of Object.values(work.after.deps.dispatchers)) {
        expect(dispatcher.start).not.toHaveBeenCalled()
      }
    } finally {
      licensed.lease.forgetRetainedAiTaskManager(work.previous)
      work.old.lease.forgetRetainedAiTaskManager(work.previous)
    }
  })

  test.each(['popout', 'fake map', 'fake set', 'old protocol', 'failed preparation', 'failed fence', 'failed detach'])(
    'only skips reload for a verifiably empty and retired v2 (%s)',
    async (scenario) => {
      const old = loadV2Bundle()
      const current = loadV3Bundle()
      const { deps } = makeRuntime()
      const app = { ...deps.app, commands: { executeCommandById: jest.fn() } }
      const terminal = scenario === 'failed detach' ? {
        ...deps.terminal,
        dispatcher: {
          ...deps.terminal.dispatcher, isPersistent: true, broker: { closing: false, socket: {} },
          detach: () => { throw new Error('Client still attached') },
        },
      } : deps.terminal
      const previous = new old.AiTaskManager({ ...deps, app, terminal })
      const popout = runInNewContext('({ runs: new Map(), pendingStarts: new Set() })') as {
        runs: Map<string, never>; pendingStarts: Set<string>
      }
      expect(popout.runs).not.toBeInstanceOf(Map)
      expect(popout.pendingStarts).not.toBeInstanceOf(Set)
      Object.assign(previous, popout)
      if (scenario === 'fake map') Object.assign(previous, { runs: { size: 0, values: () => [] } })
      if (scenario === 'fake set') Object.assign(previous, { pendingStarts: { size: 0, has: () => false } })
      if (scenario === 'old protocol') Object.defineProperty(previous, 'terminalBrokerProtocol', { value: 1 })
      if (scenario === 'failed preparation') {
        jest.spyOn(previous, 'prepareForRendererReload').mockImplementation(() => { throw new Error('Cannot detach') })
      }
      if (scenario === 'failed fence') Object.defineProperty(previous, 'disposed', { writable: false })
      try {
        old.lease.retainAiTaskManager(app, previous)
        old.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
        current.cleanup.retirePreviousReleaseAiTaskRuntime(app)
        current.cleanup.retirePreviousReleaseAiTaskRuntime(app)
        if (['fake map', 'fake set', 'old protocol', 'failed fence'].includes(scenario)) {
          expect(current.cleanup.isRendererReloadRequested(app)).toBe(true)
        }
        // Only a licensed replacement has a reason to detach an idle client.
        expect(current.lease.acquireRetainedAiTaskManager(
          app, { ...deps, app }, undefined, undefined, undefined, () => current.cleanup.reloadRendererOnce(app),
        )).toBeUndefined()
        await jest.advanceTimersByTimeAsync(12_000)
        expect(app.commands.executeCommandById.mock.calls).toEqual(scenario === 'popout' ? [] : [['app:reload']])
        expect(current.lease.acquireRetainedAiTaskManager(app, deps)).toBeUndefined()
      } finally {
        old.lease.forgetRetainedAiTaskManager(previous)
      }
    },
  )
})
