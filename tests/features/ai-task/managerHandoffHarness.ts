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

// 3.0.9-beta.18 and 3.1.3 shipped manager API v2 with these three hosts. Keep its module graph
// separate: rebinding dependencies does not replace the old frontmatter reader,
// which defaults unknown hosts to Claude.
export function loadV2Bundle(version: '3.0.9-beta.18' | '3.1.3' | '3.2.0-beta.8' = '3.1.3') {
  let bundle!: { AiTaskManager: typeof AiTaskManager; lease: typeof lease }
  jest.isolateModules(() => {
    const api = jest.requireActual<{ AI_TASK_MANAGER_API_VERSION: number }>(
      '@/features/ai-task/services/AiTaskManagerApi',
    )
    const types = jest.requireActual<{ AI_TASK_HOSTS: readonly string[] }>('@/features/ai-task/types')
    jest.replaceProperty(api, 'AI_TASK_MANAGER_API_VERSION', 2)
    const hosts = ['claude', 'codex', 'cursor']
    if (version === '3.2.0-beta.8') hosts.push('antigravity')
    jest.replaceProperty(types, 'AI_TASK_HOSTS', hosts)
    bundle = {
      AiTaskManager: jest.requireActual<typeof import('@/features/ai-task/services/AiTaskManager')>(
        '@/features/ai-task/services/AiTaskManager',
      ).AiTaskManager,
      lease: jest.requireActual<typeof lease>('@/features/ai-task/services/AiTaskRuntimeLease'),
    }
  })
  return bundle
}

export function makeRuntime(host: AiTaskHost = 'antigravity') {
  const hosts = new Map<string, AiTaskHost>()
  function note(name: string, agent: AiTaskHost) {
    const file = new TFile()
    file.path = `${name}.md`
    file.basename = name
    hosts.set(file.path, agent)
    return file
  }
  const file = note('Task', host)
  const app = {
    vault: {
      cachedRead: async (task: TFile) =>
        `---\nai_task: true\nai_task_host: ${hosts.get(task.path)}\n---\n## Prompt\nTest\n`,
      adapter: { getBasePath: () => '/vault' },
    },
    metadataCache: {
      getFileCache: (task: TFile) => ({ frontmatter: { ai_task: true, ai_task_host: hosts.get(task.path) } }),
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
  const deps = {
    app,
    binaryLocator: { resolve },
    dispatchers: {
      claude: { start: jest.fn() },
      codex: { start: jest.fn() },
      cursor: { start: jest.fn() },
      antigravity: { start: jest.fn() },
    },
    logWriter: { writeRunLog: jest.fn(), pruneOldLogs: jest.fn() },
    terminal: {
      dispatcher: { start },
      isSupported: () => true,
      makeTempFilePath: () => '/tmp/transcript',
      readAndDeleteFile: jest.fn(),
    },
  } satisfies AiTaskManagerDeps
  return { app, file, note, deps, resolve, start, stop, write }
}

export function makePersistentRuntime(host: AiTaskHost, storage: AiRunSessionStorageBridge) {
  const { deps, file, note, start, stop, write } = makeRuntime(host)
  const app = { ...deps.app, commands: { executeCommandById: jest.fn() } }
  const attach = jest.fn((sessionId: string) => ({ sessionId, write, stop }))
  const detach = jest.fn()
  const dispatcher = { isPersistent: true, start, attach, detach }
  return {
    app, file, note, start, stop, attach, detach, write,
    deps: {
      ...deps,
      app,
      terminal: { ...deps.terminal, dispatcher },
      sessionState: new AiRunSessionStateStore(storage),
    },
  }
}

export function updatePlugin(deps: AiTaskManagerDeps) {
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
