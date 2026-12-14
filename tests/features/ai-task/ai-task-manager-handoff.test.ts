import { TFile } from 'obsidian'
import { getAiAgent } from '@/features/ai-task/agents'
import { reloadRendererOnce, retirePreviousReleaseAiTaskRuntime } from '@/features/ai-task/registerProcessCleanup'
import {
  AiRunSessionStateStore,
  type AiRunSessionStorageBridge,
} from '@/features/ai-task/services/AiRunSessionStateStore'
import { AiTaskManager, type AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'
import * as lease from '@/features/ai-task/services/AiTaskRuntimeLease'
import type {
  TerminalRunCallbacks,
  TerminalRunHandle,
  TerminalRunRequest,
} from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
import type { AiTaskHost } from '@/features/ai-task/types'

// 3.1.3 shipped manager API v2 with these three hosts. Keep its module graph
// separate: rebinding dependencies does not replace the old frontmatter reader,
// which defaults unknown hosts to Claude.
function loadV2Bundle() {
  let bundle!: { AiTaskManager: typeof AiTaskManager; lease: typeof lease }
  jest.isolateModules(() => {
    const api = jest.requireActual<{ AI_TASK_MANAGER_API_VERSION: number }>(
      '@/features/ai-task/services/AiTaskManagerApi',
    )
    const types = jest.requireActual<{ AI_TASK_HOSTS: readonly string[] }>('@/features/ai-task/types')
    jest.replaceProperty(api, 'AI_TASK_MANAGER_API_VERSION', 2)
    jest.replaceProperty(types, 'AI_TASK_HOSTS', ['claude', 'codex', 'cursor'])
    bundle = {
      AiTaskManager: jest.requireActual<typeof import('@/features/ai-task/services/AiTaskManager')>(
        '@/features/ai-task/services/AiTaskManager',
      ).AiTaskManager,
      lease: jest.requireActual<typeof lease>('@/features/ai-task/services/AiTaskRuntimeLease'),
    }
  })
  return bundle
}

function makeRuntime(host: AiTaskHost = 'antigravity') {
  const file = new TFile()
  file.path = 'Task.md'
  file.basename = 'Task'
  const app = {
    vault: {
      cachedRead: async () => `---\nai_task: true\nai_task_host: ${host}\n---\n## Prompt\nTest\n`,
      adapter: { getBasePath: () => '/vault' },
    },
    metadataCache: {
      getFileCache: () => ({ frontmatter: { ai_task: true, ai_task_host: host } }),
    },
  }
  const resolve = jest.fn(async (target: AiTaskHost) => `/bin/${getAiAgent(target).command}`)
  const stop = jest.fn()
  const write = jest.fn()
  const start = jest.fn<TerminalRunHandle, [TerminalRunRequest, TerminalRunCallbacks]>((request) => ({
    sessionId: request.sessionId,
    write,
    stop,
  }))
  const headless = { start: jest.fn() }
  const deps = {
    app,
    binaryLocator: { resolve },
    dispatchers: { claude: headless, codex: headless, cursor: headless, antigravity: headless },
    logWriter: { writeRunLog: jest.fn(), pruneOldLogs: jest.fn() },
    terminal: {
      dispatcher: { start },
      isSupported: () => true,
      makeTempFilePath: () => '/tmp/transcript',
      readAndDeleteFile: jest.fn(),
    },
  } satisfies AiTaskManagerDeps
  return { app, file, deps, resolve, start, stop, write }
}

function makePersistentRuntime(host: AiTaskHost, storage: AiRunSessionStorageBridge) {
  const { deps, file, start, stop, write } = makeRuntime(host)
  const app = { ...deps.app, commands: { executeCommandById: jest.fn() } }
  const attach = jest.fn((sessionId: string) => ({ sessionId, write, stop }))
  const detach = jest.fn()
  const dispatcher = { isPersistent: true, start, attach, detach }
  return {
    app, file, start, stop, attach, detach, write,
    deps: {
      ...deps,
      app,
      terminal: { ...deps.terminal, dispatcher },
      sessionState: new AiRunSessionStateStore(storage),
    },
  }
}

function updatePlugin(deps: AiTaskManagerDeps) {
  const { app } = deps
  retirePreviousReleaseAiTaskRuntime(app)
  const retained = lease.acquireRetainedAiTaskManager(
    app, deps, undefined, undefined, undefined, () => reloadRendererOnce(app),
  )
  if (retained) return retained
  const manager = new AiTaskManager(deps)
  lease.retainAiTaskManager(app, manager)
  return manager
}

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
  ] as const)('reloads once from v2 and keeps the running %s session writable', async (host, command) => {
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
      prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous)

      // Plugin startup checks the slot even before the manager factory runs.
      retirePreviousReleaseAiTaskRuntime(before.app)
      retirePreviousReleaseAiTaskRuntime(before.app)
      jest.runOnlyPendingTimers()
      expect(before.app.commands.executeCommandById.mock.calls).toEqual([['app:reload']])
      expect(before.detach).toHaveBeenCalledTimes(1)
      expect(before.stop).not.toHaveBeenCalled()
      expect(previous.isDisposed()).toBe(true)

      // The new renderer has a fresh app and reload guard, with the same stored sessions.
      retirePreviousReleaseAiTaskRuntime(after.app)
      current = new AiTaskManager(after.deps)
      lease.retainAiTaskManager(after.app, current)
      expect(after.attach).toHaveBeenCalledWith(run.id, expect.any(Object))
      expect(current.getRun(run.id)).toMatchObject({ host, status: 'running', terminalSessionId: run.id })

      lease.scheduleAiTaskManagerHotReloadHandoff(current)
      retirePreviousReleaseAiTaskRuntime(after.app)
      expect(lease.acquireRetainedAiTaskManager(after.app, after.deps)).toBe(current)
      jest.runOnlyPendingTimers()
      expect(after.app.commands.executeCommandById).not.toHaveBeenCalled()
      expect(after.attach).toHaveBeenCalledTimes(1)
      expect(after.start).not.toHaveBeenCalled()
      expect(after.stop).not.toHaveBeenCalled()
      current.sendTerminalInput(run.id, 'continue\r')
      expect(after.write).toHaveBeenCalledWith('continue\r')

      after.file.path = 'Next.md'
      after.file.basename = 'Next'
      await current.startRun(after.file, { mode: 'terminal' })
      expect(after.start).toHaveBeenCalledTimes(1)
      expect(after.start.mock.calls[0][0]).toMatchObject({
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
