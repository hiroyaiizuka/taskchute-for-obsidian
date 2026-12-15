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
  const initial = before.deps.dispatchers[host].start.mockReturnValue({ stop: jest.fn() })
  const next = after.deps.dispatchers[host].start.mockReturnValue({ stop: after.stop, pid: 321 })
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
  old.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
  const first = loadV3Bundle()
  first.cleanup.retirePreviousReleaseAiTaskRuntime(app)
  if (kind !== 'unresolved follow-up') resolve('/resolved/agent')
  await jest.advanceTimersByTimeAsync(1000)
  expect(previous.isDisposed()).toBe(false)
  expect(initial).toHaveBeenCalledTimes(1)
  expect(next).not.toHaveBeenCalled()

  return {
    app, old, first, previous, run, side, before, after, initial, next, receipt, reload,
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
})
