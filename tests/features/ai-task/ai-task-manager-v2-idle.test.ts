import { syncAiTaskManagerToLicense, type AiTaskLicenseGateHost } from '@/features/ai-task/licenseGate'
import { disposeAiTaskManagerTracked, retirePreviousReleaseAiTaskRuntime } from '@/features/ai-task/registerProcessCleanup'
import * as lease from '@/features/ai-task/services/AiTaskRuntimeLease'
import { TerminalSessionBrokerClient } from '@/features/ai-task/services/TerminalSessionBroker'
import { loadV2Bundle, makeRuntime, updatePlugin } from './managerHandoffHarness'

jest.mock('@/features/ai-task', () => ({ createAiTaskManager: jest.fn() }))
jest.mock('@/features/ai-task/services/BrokerOrphanStore', () => ({
  orphanStorePath: () => 'unused', readOrphans: () => [],
}))

// Exercise the client's real window handover and shutdown cleanup. No file,
// process or transport is involved in resolving the fake broker's shutdown.
function makeClient() {
  const broker = new TerminalSessionBrokerClient({ identity: 'idle-v2-test' })
  const ipc = broker as unknown as {
    readDescriptor(): object
    requestAuthenticatedBrokerShutdown(): Promise<void>
    waitForBrokerStopped(): Promise<boolean>
  }
  jest.spyOn(ipc, 'readDescriptor').mockReturnValue({})
  const request = jest.spyOn(ipc, 'requestAuthenticatedBrokerShutdown').mockResolvedValue()
  jest.spyOn(ipc, 'waitForBrokerStopped').mockResolvedValue(true)
  const shutdown = jest.fn(() => broker.shutdown())
  const detach = jest.fn(() => broker.detach())
  return { broker, request, shutdown, detach, isPersistent: true }
}

function idleRuntime() {
  const old = loadV2Bundle('3.1.3')
  const before = makeRuntime()
  const reload = jest.fn()
  const app = { ...before.app, commands: { executeCommandById: reload } }
  const add = jest.spyOn(window, 'addEventListener')
  const remove = jest.spyOn(window, 'removeEventListener')
  const client = makeClient()
  const dispatcher = { ...before.deps.terminal.dispatcher, ...client }
  const previous = new old.AiTaskManager({
    ...before.deps, app, terminal: { ...before.deps.terminal, dispatcher },
  })
  old.lease.retainAiTaskManager(app, previous)
  const listeners = () => add.mock.calls.filter(([name, listener]) =>
    name.startsWith('taskchute-plus:broker-orphans-') &&
    !remove.mock.calls.some(([event, removed]) => name === event && listener === removed),
  )
  expect(listeners()).toHaveLength(3)
  return {
    app, before, previous, client, reload, listeners,
    schedule: () => old.lease.scheduleAiTaskManagerHotReloadHandoff(previous),
    async cleanup() {
      old.lease.forgetRetainedAiTaskManager(previous)
      await client.broker.shutdown()
    },
  }
}

describe('Empty v2 runtime with a persistent terminal client', () => {
  beforeEach(() => { jest.useFakeTimers() })
  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  test.each(['no plugin startup', 'unlicensed', 'another startup', 'failed activation', 'revoked'])(
    'shuts down once by the original deadline without a successor (%s)',
    async (scenario) => {
      const runtime = idleRuntime()
      const { app, previous, client, listeners, reload } = runtime
      const snapshot = () => ({
        shutdowns: client.shutdown.mock.calls.length, requests: client.request.mock.calls.length,
        listeners: listeners().length,
      })
      const stopped = { shutdowns: 1, requests: 1, listeners: 0 }
      try {
        runtime.schedule()
        await jest.advanceTimersByTimeAsync(1000)
        if (scenario !== 'no plugin startup') retirePreviousReleaseAiTaskRuntime(app)
        if (scenario === 'another startup') {
          jest.isolateModules(() => {
            const next = jest.requireActual<typeof import('@/features/ai-task/registerProcessCleanup')>(
              '@/features/ai-task/registerProcessCleanup',
            )
            next.retirePreviousReleaseAiTaskRuntime(app)
          })
        }
        if (scenario === 'failed activation') {
          const disposeAndWait = jest.fn().mockRejectedValue(new Error('Unconfirmed shutdown'))
          const host = {
            app, settings: { aiTaskEnabled: true }, licenseManager: { isActive: () => true },
            pathManager: { getAiLogsPath: jest.fn(), getAiLogsMonthPath: jest.fn() },
            aiTaskManagersPendingDisposal: new Set([{ disposeAndWait }]),
          } as unknown as AiTaskLicenseGateHost
          expect(await syncAiTaskManagerToLicense(host)).toBe(false)
          expect(disposeAndWait).toHaveBeenCalledTimes(1)
        }
        if (scenario === 'revoked') {
          disposeAiTaskManagerTracked({}, previous)
          await jest.advanceTimersByTimeAsync(0)
          expect(snapshot()).toEqual(stopped)
        }
        await jest.advanceTimersByTimeAsync(8999)
        if (scenario !== 'revoked') expect(snapshot()).toEqual({ shutdowns: 0, requests: 0, listeners: 3 })
        await jest.advanceTimersByTimeAsync(1)
        const atDeadline = snapshot()
        await jest.advanceTimersByTimeAsync(60_000)
        expect({ atDeadline, after70s: snapshot() }).toEqual({ atDeadline: stopped, after70s: stopped })
        expect(previous.isDisposed()).toBe(true)
        expect(reload).not.toHaveBeenCalled()
      } finally {
        await runtime.cleanup()
      }
    },
  )

  test('blocks prepared and resolving old starts before acquisition, then leaves the new client alone', async () => {
    const runtime = idleRuntime()
    const { app, previous, before, client, listeners, reload } = runtime
    const oldListeners = listeners()
    const after = makeRuntime()
    let replacement: ReturnType<typeof makeClient> | undefined
    let current: ReturnType<typeof updatePlugin> | undefined
    try {
      const prepared = await previous.prepareRun(before.file, { mode: 'terminal' })
      expect(prepared.host).toBe('claude')
      let resolve!: (path: string) => void
      before.resolve.mockReturnValueOnce(new Promise<string>((done) => { resolve = done }))
      const pending = previous.startRun(before.note('Late', 'antigravity'), { mode: 'terminal' })
      await jest.advanceTimersByTimeAsync(0)
      expect(before.resolve).toHaveBeenCalledTimes(2)
      runtime.schedule()
      retirePreviousReleaseAiTaskRuntime(app)
      resolve('/resolved/old')
      const blocked = { name: 'AiTaskManagerDisposedError' }
      await expect(pending).rejects.toMatchObject(blocked)
      await expect(previous.startPreparedRun(prepared)).rejects.toMatchObject(blocked)
      await expect(previous.startRun(before.file)).rejects.toMatchObject(blocked)
      expect(before.start).not.toHaveBeenCalled()
      await jest.advanceTimersByTimeAsync(9999)
      expect(client.detach).not.toHaveBeenCalled()
      replacement = makeClient()
      const dispatcher = { ...after.deps.terminal.dispatcher, ...replacement }
      current = updatePlugin({ ...after.deps, app, terminal: { ...after.deps.terminal, dispatcher } })
      expect(current).not.toBe(previous)
      await current.startRun(before.file, { mode: 'terminal' })
      await jest.advanceTimersByTimeAsync(12_000)
      expect(after.start.mock.calls[0][0].terminalFallbackCommand).toBe('agy')
      expect(previous.isDisposed()).toBe(true)
      expect(client.detach).toHaveBeenCalledTimes(1)
      expect(client.request).not.toHaveBeenCalled()
      expect(replacement.request).not.toHaveBeenCalled()
      expect(listeners()).toHaveLength(3)
      expect(listeners().some((entry) => oldListeners.includes(entry))).toBe(false)
      expect(reload).not.toHaveBeenCalled()
    } finally {
      if (current) lease.forgetRetainedAiTaskManager(current)
      await replacement?.broker.shutdown()
      await runtime.cleanup()
    }
  })
})
