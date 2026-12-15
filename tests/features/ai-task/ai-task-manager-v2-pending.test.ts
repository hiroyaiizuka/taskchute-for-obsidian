import { TFile } from 'obsidian'
import { AiTaskLogWriter } from '@/features/ai-task/services/AiTaskLogWriter'
import {
  disposeAiTaskManagerTracked,
  retirePreviousReleaseAiTaskRuntime,
} from '@/features/ai-task/registerProcessCleanup'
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

const missing = {
  status: 'failed', exitCode: null, signal: null,
  launchError: { code: 'ENOENT', message: 'spawn ENOENT' },
} as const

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
  const effective = version === '3.1.3' && host === 'antigravity' ? 'claude' : host
  const start = before.deps.dispatchers[effective].start.mockReturnValue({ stop: before.stop })
  const next = after.deps.dispatchers[effective].start.mockReturnValue({ stop: after.stop, pid: 123 })
  prior.lease.retainAiTaskManager(before.app, previous)
  const run = await previous.startRun(before.file, { mode: 'headless' })
  const callbacks = start.mock.calls[0][1] as AiRunCallbacks
  let resolve!: (path: string) => void
  const lookup = new Promise<string>((done) => { resolve = done })
  before.resolve.mockReturnValueOnce(lookup)
  return {
    previous, before, after, start, next, run, callbacks,
    resolve: () => resolve('/resolved/agent'),
    finish() {
      callbacks.onEvent({ kind: 'init', sessionId: 'session-1' })
      callbacks.onExit({ status: 'succeeded', exitCode: 0, signal: null })
    },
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
    jest.useRealTimers()
    jest.restoreAllMocks()
    document.body.replaceChildren()
  })

  test.each(hosts)('defers the %s retry resolved before acquisition', async (host, version) => {
    const runtime = await startV2(host, version)
    const { before, after, start, next, run, callbacks } = runtime
    try {
      callbacks.onExit(missing)
      expect(before.resolve).toHaveBeenLastCalledWith(host, { forceRefresh: true })
      runtime.startup()
      expect(Object.getOwnPropertyDescriptor(runtime.previous, 'runSequence')?.writable).toBe(true)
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
    test.each(hosts)('a synchronous %s failure leaves no duplicate in history or the log after manual retry', async (host, version) => {
      const runtime = await startV2(host, version)
      const { previous, before, after, next, run } = runtime
      const note = new TFile()
      note.path = 'session.md'
      let content = '## Transcript\n'
      const logWriter = new AiTaskLogWriter({
        app: {
          vault: {
            getAbstractFileByPath: () => note, read: async () => content,
            modify: async (_file, text) => { content = text }, create: jest.fn(),
          },
          fileManager: { trashFile: jest.fn() },
        },
        pathManager: { getAiLogsPath: () => '', getAiLogsMonthPath: () => '', ensureFolderExists: jest.fn() },
        getRetentionDays: () => 0,
      })
      before.deps.logWriter.writeRunLog.mockResolvedValue(note.path)
      Object.assign(after.deps, { logWriter })
      const counts = () => ({
        history: run.events.filter((event) => event.kind === 'user-text').length,
        log: content.match(/> user: Continue/g)?.length ?? 0,
      })
      try {
        runtime.finish()
        const follow = previous.followUp(run.id, 'Continue').catch(() => undefined)
        await flush()
        expect(run.logNotePath).toBe(note.path)
        runtime.startup()
        next.mockImplementationOnce(() => { throw new Error('Cannot start') })
        if (timing === 'after') runtime.acquire()
        runtime.resolve()
        await follow
        if (timing === 'before') runtime.acquire()
        await flush()
        expect(run.status).toBe('failed')
        const failed = counts()
        await previous.followUp(run.id, 'Continue')
        expect(next).toHaveBeenCalledTimes(2)
        const callbacks = next.mock.calls[1][1] as AiRunCallbacks
        callbacks.onExit({ status: 'succeeded', exitCode: 0, signal: null })
        await flush()
        expect({ failed, succeeded: counts() }).toEqual({
          failed: { history: 0, log: 0 }, succeeded: { history: 1, log: 1 },
        })
      } finally {
        runtime.cleanup()
      }
    })

    test.each(hosts)('preserves the submitted %s input across pane replacement', async (host, version) => {
      const runtime = await startV2(host, version)
      const { previous, before, after, start, next, run } = runtime
      let mounted: ReturnType<typeof mountPane> | undefined
      try {
        runtime.finish()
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

  test('a failed v2 lookup retry keeps the original accepted follow-up in history', async () => {
    const runtime = await startV2('codex', '3.1.3')
    const { previous, run, start, next } = runtime
    try {
      runtime.finish()
      const follow = previous.followUp(run.id, 'Already accepted')
      runtime.resolve()
      await follow
      const callbacks = start.mock.calls[1][1] as AiRunCallbacks
      callbacks.onExit(missing)
      runtime.startup()
      await flush()
      expect(next).not.toHaveBeenCalled()
      next.mockImplementationOnce(() => { throw new Error('Retry failed') })
      runtime.acquire()
      await flush()
      expect(next).toHaveBeenCalledTimes(1)
      expect(run.status).toBe('failed')
      expect(run.events.filter((event) => event.kind === 'user-text'))
        .toEqual([{ kind: 'user-text', text: 'Already accepted' }])
    } finally {
      runtime.cleanup()
    }
  })

  test.each(['before', 'after'])(
    'rejects old task, prepared and standalone starts %s acquisition while a follow-up is pending',
    async (timing) => {
      const runtime = await startV2('codex', '3.1.3')
      const { previous, before, after, start, next, run } = runtime
      try {
        runtime.finish()
        const follow = previous.followUp(run.id, 'Continue')
        await flush()
        const prepared = await previous.prepareRun(before.note('Prepared', 'antigravity'), { mode: 'terminal' })
        expect(prepared.host).toBe('claude')
        let resolveStarts!: (path: string) => void
        const binary = new Promise<string>((done) => { resolveStarts = done })
        before.resolve.mockClear().mockReturnValue(binary)
        const task = previous.startRun(before.note('Task start', 'antigravity'), { mode: 'terminal' })
        const session = previous.startAgentSession({ host: 'cursor', cwd: '/vault', name: 'Session', prompt: 'Test' })
        await flush()
        expect(before.resolve.mock.calls.flat().sort()).toEqual(['claude', 'cursor'])
        const reservation = previous.reserveTaskStart(prepared.taskPath)
        const pending = Promise.allSettled([task, session, previous.startPreparedRun(prepared, undefined, reservation)])
        runtime.startup()
        await expect(previous.startRun(before.note('During startup', 'antigravity')))
          .rejects.toMatchObject({ name: 'AiTaskManagerDisposedError' })
        if (timing === 'after') runtime.acquire()
        resolveStarts('/resolved/old')
        expect(await pending).toMatchObject(Array(3).fill({
          status: 'rejected', reason: { name: 'AiTaskManagerDisposedError' },
        }))
        if (timing === 'before') runtime.acquire()
        // v2 was already suspended at the public start's await. Its rejection
        // must leave the reservation with the view until timer rollback ends.
        expect(previous.hasTaskRunLifecycle(prepared.taskPath)).toBe(true)
        previous.releaseTaskStartReservation(reservation)
        expect(previous.hasTaskRunLifecycle(prepared.taskPath)).toBe(false)
        await expect(previous.startPreparedRun(prepared)).rejects.toMatchObject({ name: 'AiTaskManagerDisposedError' })
        expect(before.start).not.toHaveBeenCalled()
        expect(after.start).not.toHaveBeenCalled()
        expect(start).toHaveBeenCalledTimes(1)
        expect(previous.getRuns()).toEqual([run])
        await expect(previous.followUp(run.id, 'Duplicate')).rejects.toMatchObject({ name: 'AiRunAlreadyActiveError' })
        const fresh = await previous.startRun(before.note('Fresh', 'antigravity'), { mode: 'terminal' })
        expect(fresh.id).not.toBe(run.id)
        expect(after.start.mock.calls[0][0]).toMatchObject({ host: 'antigravity', terminalFallbackCommand: 'agy' })
        expect(after.deps.dispatchers.claude.start).not.toHaveBeenCalled()
        runtime.resolve()
        await expect(follow).resolves.toBe(run)
        expect(next).toHaveBeenCalledTimes(1)
        expect(Object.getOwnPropertyDescriptor(previous, 'runSequence')).toMatchObject({ writable: true, value: 2 })
      } finally {
        runtime.cleanup()
      }
    },
  )

  describe.each(['retry', 'follow-up'])('pending %s', (kind) => {
    test.each([
      'stopped', 'expired', 'revoked', 'host changed', 'session changed', 'rebind failed', 'spawn failed', 'acquired twice',
    ])('resolves before acquisition (%s)', async (scenario) => {
      const runtime = await startV2('codex', '3.1.3')
      const { previous, before, after, start, next, run, callbacks } = runtime
      try {
        let receipt: Promise<unknown> | undefined
        if (kind === 'retry') {
          callbacks.onExit(missing)
        } else {
          runtime.finish()
          receipt = previous.followUp(run.id, 'Continue')
        }
        await flush()
        expect(before.resolve).toHaveBeenCalledTimes(2)
        jest.useFakeTimers()
        runtime.startup()
        retirePreviousReleaseAiTaskRuntime(before.app)
        runtime.resolve()
        await Promise.resolve()
        if (receipt) await expect(receipt).resolves.toBe(run)
        expect(previous.getActiveRunForTask(run.taskPath)).toBe(run)
        expect(start).toHaveBeenCalledTimes(1)
        expect(next).not.toHaveBeenCalled()
        if (scenario === 'stopped') previous.stopRun(run.id)
        if (scenario === 'expired') jest.advanceTimersByTime(lease.AI_TASK_RUNTIME_HANDOFF_GRACE_MS)
        if (scenario === 'revoked') disposeAiTaskManagerTracked({}, previous)
        if (scenario === 'host changed') run.host = 'cursor'
        if (scenario === 'session changed') run.sessionId = 'another-session'
        if (scenario === 'rebind failed') Object.defineProperty(previous, 'deps', { writable: false })
        if (scenario === 'spawn failed') next.mockImplementationOnce(() => { throw new Error('Cannot start') })
        const rejected = ['expired', 'revoked', 'rebind failed'].includes(scenario)
        const current = lease.acquireRetainedAiTaskManager(before.app, { ...after.deps, app: before.app })
        expect(current).toBe(rejected ? undefined : previous)
        expect(previous.isDisposed()).toBe(rejected)
        if (scenario === 'acquired twice') runtime.acquire()
        await Promise.resolve()
        expect(next).toHaveBeenCalledTimes(['acquired twice', 'spawn failed'].includes(scenario) ? 1 : 0)
        expect(start).toHaveBeenCalledTimes(1)
        expect(after.deps.dispatchers.cursor.start).not.toHaveBeenCalled()
        expect(after.deps.dispatchers.claude.start).not.toHaveBeenCalled()
        if (scenario === 'acquired twice') {
          expect(run).toMatchObject({ status: 'running', pid: 123 })
          previous.stopRun(run.id)
          expect(after.stop).toHaveBeenCalledTimes(1)
        } else {
          expect(previous.getActiveRunForTask(run.taskPath)).toBeUndefined()
          if (scenario === 'spawn failed') expect(run).toMatchObject({ status: 'failed', errorMessage: 'Cannot start' })
        }
      } finally {
        runtime.cleanup()
        jest.runOnlyPendingTimers()
      }
    })
  })

  test.each(['stopped', 'released', 'session changed', 'ambiguous Claude'])(
    'does not continue an unverified v2 follow-up (%s)',
    async (scenario) => {
      const runtime = await startV2(scenario === 'ambiguous Claude' ? 'antigravity' : 'codex', '3.1.3')
      const { previous, after, start, run } = runtime
      try {
        runtime.finish()
        const pending = previous.followUp(run.id, 'Private follow-up')
        await flush()
        runtime.startup()
        const current = runtime.acquire()
        if (scenario === 'stopped') current.requestStopForTask(run.taskPath)
        if (scenario === 'released') current.releaseRun(run.id)
        if (scenario === 'session changed') run.sessionId = 'different'
        runtime.resolve()
        await expect(pending).rejects.toThrow()
        expect(start).toHaveBeenCalledTimes(1)
        for (const dispatcher of Object.values(after.deps.dispatchers)) {
          expect(dispatcher.start).not.toHaveBeenCalled()
        }
        expect(run.events.filter((event) => event.kind === 'user-text')).toHaveLength(0)
      } finally {
        runtime.cleanup()
      }
    },
  )
})
