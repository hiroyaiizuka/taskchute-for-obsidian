import { retirePreviousReleaseAiTaskRuntime } from '@/features/ai-task/registerProcessCleanup'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import * as lease from '@/features/ai-task/services/AiTaskRuntimeLease'
import type { AiRunCallbacks } from '@/features/ai-task/services/dispatchers/Dispatcher'
import type { AiTaskHost } from '@/features/ai-task/types'
import { AiRunPaneController } from '@/features/ai-task/ui/AiRunPaneController'
import { loadV2Bundle, makeRuntime } from './managerHandoffHarness'

const hosts = [
  ['codex', '3.1.3'],
  ['cursor', '3.1.3'],
  ['antigravity', '3.2.0-beta.8'],
] as const

function mountPane(manager: AiTaskManager) {
  const container = document.body.createDiv()
  const pane = new AiRunPaneController({
    manager,
    tv: (_key, fallback) => fallback,
    registerManagedDisposer: () => undefined,
    createTerminalAdapter: () => { throw new Error('Unexpected terminal') },
  })
  pane.mount(container)
  const input = container.querySelector<HTMLInputElement>('.ai-run-pane__composer-input')
  if (!input) throw new Error('Missing composer')
  return { pane, input }
}

async function startV2(host: AiTaskHost, version: Parameters<typeof loadV2Bundle>[0]) {
  const prior = loadV2Bundle(version)
  const before = makeRuntime(host)
  const after = makeRuntime(host)
  const previous = new prior.AiTaskManager(before.deps)
  const start = before.deps.dispatchers[host].start.mockReturnValue({ stop: before.stop })
  const next = after.deps.dispatchers[host].start.mockReturnValue({ stop: after.stop, pid: 123 })
  prior.lease.retainAiTaskManager(before.app, previous)
  const run = await previous.startRun(before.file, { mode: 'headless' })
  const callbacks = start.mock.calls[0][1] as AiRunCallbacks
  let resolve!: (path: string) => void
  const lookup = new Promise<string>((done) => { resolve = done })
  before.resolve.mockReturnValueOnce(lookup)
  return {
    previous, before, after, start, next, run, callbacks,
    resolve: () => resolve('/resolved/agent'),
    startup() {
      prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
      retirePreviousReleaseAiTaskRuntime(before.app)
    },
    acquire() {
      const current = lease.acquireRetainedAiTaskManager(before.app, { ...after.deps, app: before.app })
      expect(current).toBe(previous)
      return previous
    },
    cleanup() {
      lease.forgetRetainedAiTaskManager(previous)
      prior.lease.forgetRetainedAiTaskManager(previous)
    },
  }
}

function flush() {
  return new Promise<void>((done) => setTimeout(done, 0))
}

describe('v2 headless work spanning licensed acquisition', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    document.body.replaceChildren()
  })

  test.each(hosts)('defers the %s retry resolved before acquisition', async (host, version) => {
    const runtime = await startV2(host, version)
    const { before, after, start, next, run, callbacks } = runtime
    try {
      callbacks.onExit({
        status: 'failed', exitCode: null, signal: null,
        launchError: { code: 'ENOENT', message: 'spawn ENOENT' },
      })
      expect(before.resolve).toHaveBeenLastCalledWith(host, { forceRefresh: true })
      runtime.startup()
      runtime.resolve()
      await flush()
      expect(start).toHaveBeenCalledTimes(1)
      expect(next).not.toHaveBeenCalled()
      const current = runtime.acquire()
      await flush()
      expect({ retries: next.mock.calls.length, status: run.status, error: run.errorMessage })
        .toEqual({ retries: 1, status: 'running', error: undefined })
      expect(current.getRun(run.id)).toBe(run)
      expect(next.mock.calls[0][0]).toMatchObject({ binaryPath: '/resolved/agent', prompt: 'Test' })
      expect(after.deps.dispatchers.claude.start).not.toHaveBeenCalled()
      current.stopRun(run.id)
      expect(after.stop).toHaveBeenCalledTimes(1)
    } finally {
      runtime.cleanup()
    }
  })

  describe.each(['before', 'after'])('follow-up lookup resolves %s acquisition', (timing) => {
    test.each(hosts)('preserves the submitted %s input across pane replacement', async (host, version) => {
      const runtime = await startV2(host, version)
      const { previous, before, after, start, next, run, callbacks } = runtime
      let mounted: ReturnType<typeof mountPane> | undefined
      try {
        callbacks.onEvent({ kind: 'init', sessionId: 'session-1' })
        callbacks.onExit({ status: 'succeeded', exitCode: 0, signal: null })
        mounted = mountPane(previous)
        expect(mounted.input.disabled).toBe(false)
        mounted.input.value = 'Continue this session'
        mounted.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        expect(mounted.input.value).toBe('')
        await flush()
        expect(before.resolve).toHaveBeenCalledTimes(2)
        mounted.pane.unmount()
        runtime.startup()
        if (timing === 'before') runtime.resolve()
        await flush()
        expect(start).toHaveBeenCalledTimes(1)
        expect(next).not.toHaveBeenCalled()
        const current = runtime.acquire()
        mounted = mountPane(current)
        if (timing === 'after') runtime.resolve()
        await flush()
        expect({
          sent: next.mock.calls.length,
          history: run.events.filter((event) => event.kind === 'user-text'),
          composer: mounted.input.value,
        }).toEqual({
          sent: 1, history: [{ kind: 'user-text', text: 'Continue this session' }], composer: '',
        })
        expect(current.getRun(run.id)).toBe(run)
        expect(run.status).toBe('running')
        expect(next.mock.calls[0][0]).toMatchObject({
          binaryPath: '/resolved/agent', prompt: 'Continue this session', resumeSessionId: 'session-1',
        })
        expect(after.deps.dispatchers.claude.start).not.toHaveBeenCalled()
        current.stopRun(run.id)
        expect(after.stop).toHaveBeenCalledTimes(1)
      } finally {
        mounted?.pane.unmount()
        runtime.cleanup()
      }
    })
  })
})
