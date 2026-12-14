import { TFile } from 'obsidian'
import { AiTaskManager, type AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'
import * as lease from '@/features/ai-task/services/AiTaskRuntimeLease'
import type { TerminalRunRequest } from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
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

function makeRuntime() {
  const file = new TFile()
  file.path = 'Task.md'
  file.basename = 'Task'
  const app = {
    vault: {
      cachedRead: async () => '---\nai_task: true\nai_task_host: antigravity\n---\n## Prompt\nTest\n',
      adapter: { getBasePath: () => '/vault' },
    },
    metadataCache: {
      getFileCache: () => ({ frontmatter: { ai_task: true, ai_task_host: 'antigravity' } }),
    },
  }
  const resolve = jest.fn(async (host: AiTaskHost) => `/bin/${host === 'antigravity' ? 'agy' : host}`)
  const start = jest.fn((request: TerminalRunRequest) => ({
    sessionId: request.sessionId,
    write: jest.fn(),
    stop: jest.fn(),
  }))
  const headless = { start: jest.fn() }
  const deps: AiTaskManagerDeps = {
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
  }
  return { app, file, deps, resolve, start }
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
})
