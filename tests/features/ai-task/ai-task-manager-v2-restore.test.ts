import { syncAiTaskManagerToLicense, type AiTaskLicenseGateHost } from '@/features/ai-task/licenseGate'
import { retirePreviousReleaseAiTaskRuntime } from '@/features/ai-task/registerProcessCleanup'
import * as lease from '@/features/ai-task/services/AiTaskRuntimeLease'
import { AI_RUN_SESSION_STATE_STORAGE_KEY } from '@/features/ai-task/services/AiRunSessionStateStore'
import { BrokerTerminalDispatcher } from '@/features/ai-task/services/dispatchers/BrokerTerminalDispatcher'
import type { AiRunCallbacks } from '@/features/ai-task/services/dispatchers/Dispatcher'
import { loadV2Bundle, makePersistentRuntime } from './managerHandoffHarness'

// Run the real license gate, runtime factory and snapshot store with no
// executable lookup, broker transport or child processes.
jest.mock('@/features/ai-task/services/NodeProcessGateway', () => ({
  NodeProcessGateway: jest.fn(() => ({
    getPtyTransport: () => 'node-pty', getWindowsBuildNumber: () => null,
    isPtySupported: () => true, ensurePtyCapability: async () => undefined,
    getPtyUnavailableReason: () => undefined, makeTempFilePath: () => '/tmp/transcript',
  })),
}))
jest.mock('@/features/ai-task/services/BinaryLocator', () => ({
  BinaryLocator: jest.fn(() => ({ resolve: async () => '/bin/agy' })),
}))
jest.mock('@/features/ai-task/services/TerminalSessionBroker', () => ({ TerminalSessionBrokerClient: jest.fn() }))
jest.mock('@/features/ai-task/services/dispatchers/BrokerTerminalDispatcher', () => ({ BrokerTerminalDispatcher: jest.fn() }))

async function closeLastRun(
  version: Parameters<typeof loadV2Bundle>[0], mode: 'terminal' | 'headless', win?: lease.AiTaskRuntimeWindow,
) {
  const old = loadV2Bundle(version)
  const data = new Map<string, unknown>()
  let readOnly = false
  const storage = {
    loadLocalStorage: (key: string) => data.get(key),
    saveLocalStorage: (key: string, value: unknown) => {
      if (readOnly && key === AI_RUN_SESSION_STATE_STORAGE_KEY) throw new Error('Storage full')
      data.set(key, value)
    },
  }
  const before = makePersistentRuntime('codex', storage)
  const after = makePersistentRuntime('codex', storage)
  jest.mocked(BrokerTerminalDispatcher).mockImplementation(() =>
    after.deps.terminal.dispatcher as unknown as BrokerTerminalDispatcher,
  )
  const app = Object.assign(before.app, storage)
  const plugin = {
    app, settings: { aiTaskEnabled: true }, licenseManager: { isActive: () => true },
    pathManager: { getAiLogsPath: () => 'logs', getAiLogsMonthPath: () => 'logs/month' },
  } as unknown as AiTaskLicenseGateHost
  const previous = new old.AiTaskManager(before.deps)
  const headless = before.deps.dispatchers.codex.start.mockReturnValue({ stop: before.stop })
  const run = await previous.startRun(before.file, { mode })
  const exit = { status: 'succeeded', exitCode: 0, signal: null } as const
  if (mode === 'headless') {
    const callbacks = headless.mock.calls[0][1] as AiRunCallbacks
    callbacks.onEvent({ kind: 'init', sessionId: 'closed-conversation' })
    callbacks.onExit(exit)
  }
  previous.persistSessionStateForRendererReload()
  readOnly = true
  if (mode === 'terminal') before.start.mock.calls[0][1].onExit(exit)
  previous.releaseRun(run.id)
  expect(previous.getRuns()).toEqual([])
  expect(after.deps.sessionState.load().map(({ record }) => record.status))
    .toEqual([mode === 'terminal' ? 'running' : 'succeeded'])
  old.lease.retainAiTaskManager(app, previous, win)
  old.lease.scheduleAiTaskManagerHotReloadHandoff(previous)
  return {
    app, plugin, previous, before, after, run,
    enableWrites: () => { readOnly = false },
    cleanup() {
      old.lease.forgetRetainedAiTaskManager(previous)
      if (plugin.aiTaskManager) lease.forgetRetainedAiTaskManager(plugin.aiTaskManager)
    },
  }
}

describe('Replacing an empty v2 whose last session write failed', () => {
  beforeEach(() => { jest.useFakeTimers() })
  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  describe.each(['3.1.3', '3.2.0-beta.8'] as const)('from %s', (version) => {
    test.each(['terminal', 'headless'] as const)('does not reopen a closed %s session on licensed replacement', async (mode) => {
      const runtime = await closeLastRun(version, mode)
      const { app, plugin, previous, before, after } = runtime
      try {
        if (mode === 'terminal') retirePreviousReleaseAiTaskRuntime(app)
        expect(await syncAiTaskManagerToLicense(plugin)).toBe(true)
        const current = plugin.aiTaskManager!
        expect(current).not.toBe(previous)
        const restored = current.getRuns().length
        const started = await current.startRun(before.file, { mode: 'terminal' })
          .then((run) => run.status, (error: Error) => error.name)
        expect({ restored, attachments: after.attach.mock.calls.length, started })
          .toEqual({ restored: 0, attachments: 0, started: 'running' })
        expect(after.start).toHaveBeenCalledTimes(1)
        expect(app.commands.executeCommandById).not.toHaveBeenCalled()

        // The new session is saved as usual and restored on a later cold start.
        runtime.enableWrites()
        current.persistSessionStateForRendererReload()
        lease.forgetRetainedAiTaskManager(current)
        plugin.aiTaskManager = undefined
        expect(await syncAiTaskManagerToLicense(plugin)).toBe(true)
        expect(after.attach).toHaveBeenCalledTimes(1)
        expect(after.attach.mock.calls[0][0]).toBe(after.start.mock.calls[0][0].sessionId)
      } finally {
        runtime.cleanup()
      }
    })
  })

  test.each(['expired', 'other app', 'other window', 'failed retirement'])('still restores without a clean replacement (%s)', async (scenario) => {
    const other = Object.assign(new EventTarget(), {
      setTimeout: window.setTimeout.bind(window), clearTimeout: window.clearTimeout.bind(window),
    })
    const runtime = await closeLastRun('3.1.3', 'terminal', scenario === 'other window' ? other : undefined)
    const { app, plugin, previous, after, run } = runtime
    try {
      if (scenario === 'other app') plugin.app = { ...plugin.app } as typeof plugin.app
      if (scenario === 'failed retirement') {
        jest.spyOn(previous, 'prepareForRendererReload').mockImplementation(() => { throw new Error('Cannot detach') })
      }
      retirePreviousReleaseAiTaskRuntime(plugin.app)
      if (scenario === 'expired') await jest.advanceTimersByTimeAsync(10_000)
      expect(await syncAiTaskManagerToLicense(plugin)).toBe(true)
      await jest.advanceTimersByTimeAsync(0)
      expect(after.attach).toHaveBeenCalledTimes(1)
      expect(plugin.aiTaskManager?.getRuns().map((record) => record.id)).toEqual([run.id])
      expect(app.commands.executeCommandById).toHaveBeenCalledTimes(scenario === 'failed retirement' ? 1 : 0)
    } finally {
      runtime.cleanup()
    }
  })
})
