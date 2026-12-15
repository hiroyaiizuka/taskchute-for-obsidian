import { TFile } from 'obsidian'
import { getAiAgent } from '@/features/ai-task/agents'
import { retirePreviousReleaseAiTaskRuntime } from '@/features/ai-task/registerProcessCleanup'
import {
  AiRunSessionStateStore,
  type AiRunSessionStorageBridge,
} from '@/features/ai-task/services/AiRunSessionStateStore'
import { AiTaskManager, type AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'
import * as lease from '@/features/ai-task/services/AiTaskRuntimeLease'
import type { TerminalRunRequest } from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
import type { AiTaskHost } from '@/features/ai-task/types'

// A bundle of an earlier release. Keep its module graph separate: rebinding
// dependencies does not replace the old frontmatter reader, which defaults
// unknown hosts to Claude, nor the old launch code.
function loadPriorBundle(version: 2 | 3) {
  let bundle!: { AiTaskManager: typeof AiTaskManager; lease: typeof lease }
  jest.isolateModules(() => {
    const api = jest.requireActual<{ AI_TASK_MANAGER_API_VERSION: number }>(
      '@/features/ai-task/services/AiTaskManagerApi',
    )
    jest.replaceProperty(api, 'AI_TASK_MANAGER_API_VERSION', version)
    // Up to 3.1.4 (v3), a task's CLI got no ids.
    const runEnv = jest.requireActual<typeof import('@/features/ai-task/services/AiRunEnv')>(
      '@/features/ai-task/services/AiRunEnv',
    )
    jest.spyOn(runEnv, 'buildAiRunEnv').mockReturnValue({})
    if (version === 2) {
      // 3.1.3 knew these three hosts.
      const types = jest.requireActual<{ AI_TASK_HOSTS: readonly string[] }>('@/features/ai-task/types')
      jest.replaceProperty(types, 'AI_TASK_HOSTS', ['claude', 'codex', 'cursor'])
    }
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
      getFileCache: () => ({
        frontmatter: { ai_task: true, ai_task_host: host, taskId: 'tc-task-1' },
      }),
    },
  }
  const resolve = jest.fn(async (target: AiTaskHost) => `/bin/${getAiAgent(target).command}`)
  const stop = jest.fn()
  const start = jest.fn((request: TerminalRunRequest) => ({
    sessionId: request.sessionId,
    write: jest.fn(),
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
  return { app, file, deps, resolve, start, stop }
}

function makePersistentRuntime(host: AiTaskHost, storage: AiRunSessionStorageBridge) {
  const { deps, file, start, stop } = makeRuntime(host)
  const app = { ...deps.app, commands: { executeCommandById: jest.fn() } }
  const write = jest.fn()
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
        const prior = scenario === 'v2 hot reload' ? loadPriorBundle(2) : { AiTaskManager, lease }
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

  test('a task started after updating from v3 gets its ids', async () => {
    const { app, file, deps, start } = makeRuntime('claude')
    const win: lease.AiTaskRuntimeWindow = {
      setTimeout: () => 1,
      clearTimeout: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    }
    const prior = loadPriorBundle(3)
    const previous = new prior.AiTaskManager({ ...deps })
    prior.lease.retainAiTaskManager(app, previous, win)
    prior.lease.scheduleAiTaskManagerHotReloadHandoff(previous, win)

    const manager =
      lease.acquireRetainedAiTaskManager(app, deps, win, win) ?? new AiTaskManager(deps)
    const run = await manager.startRun(file, { mode: 'terminal' })

    expect(previous.runtimeApiVersion).toBe(3)
    expect(start.mock.calls.map(([request]) => request.envPatch)).toEqual([
      { TCO_TASK_ID: 'tc-task-1', TCO_RUN_ID: run.id },
    ])
  })

  test.each([
    ['claude', 'claude'],
    ['codex', 'codex'],
    ['cursor', 'cursor-agent'],
  ] as const)('reloads once from v2 and keeps the running %s session writable', async (host, command) => {
    const prior = loadPriorBundle(2)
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
