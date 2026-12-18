import { FileSystemAdapter, TFile, parseYaml } from 'obsidian'
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import type { AiSessionLaunchChoice } from '@/features/ai-task/config/aiLaunchChoice'
import type { AiRunExitOutcome } from '@/features/ai-task/services/dispatchers/Dispatcher'
import type { TerminalRunCallbacks, TerminalRunHandle, TerminalRunRequest } from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
import { getToday } from '@/utils/date'

/** A vault, a real AI runtime on a fake terminal, and a TaskChute view that starts a session's task (LEV-607). */
export const VAULT = '/vault'

export function frontmatterOf(content: string): Record<string, unknown> {
  const match = content.match(/^---\n([\s\S]*?)\n---/)
  return match ? (parseYaml(match[1]) as Record<string, unknown>) : {}
}

export function harness(options: { sessionRuntime?: boolean; views?: boolean; conversation?: () => string | null } = {}) {
  const files = new Map<string, { file: TFile; content: string }>()
  const add = (path: string, content = '') => {
    const basename = path.split('/').pop()!.replace(/\.md$/, '')
    const file = Object.assign(new TFile(), { path, basename, extension: 'md', stat: { mtime: 1 } })
    files.set(path, { file, content })
    return file
  }
  const goal = add('Goals/講座を出す.md')
  const project = add('Projects/LP を作る.md')
  const adapter = Object.assign(new FileSystemAdapter(), {
    getBasePath: () => VAULT,
    exists: async (path: string) => path.endsWith('inbox'),
    list: async () => ({ files: [], folders: [] }),
    mkdir: async () => undefined,
    read: async () => '',
  })
  const showAgentRun = jest.fn()
  const trashed: string[] = []
  const app = {
    vault: {
      adapter,
      getAbstractFileByPath: (path: string) => path === 'Tasks'
        ? { path, children: [...files.values()].map(({ file }) => file).filter((file) => file.path.startsWith('Tasks/')) }
        : files.get(path)?.file ?? null,
      cachedRead: async (file: TFile) => files.get(file.path)?.content ?? '',
      read: async (file: TFile) => files.get(file.path)?.content ?? '',
      create: async (path: string, content: string) => add(path, content),
    },
    metadataCache: {
      getFileCache: (file: TFile) => ({ frontmatter: frontmatterOf(files.get(file.path)?.content ?? '') }),
      fileToLinktext: (file: TFile) => file.basename,
      getFirstLinkpathDest: (linkpath: string) =>
        [...files.values()].map(({ file }) => file).find((file) => file.basename === linkpath) ?? null,
      on: () => ({}),
      offref: () => undefined,
    },
    fileManager: {
      trashFile: async (file: TFile) => {
        trashed.push(file.path)
        files.delete(file.path)
      },
    },
    workspace: {
      getLeavesOfType: () => [{ view: { showAgentRun } }],
    },
  }
  const start = jest.fn<TerminalRunHandle, [TerminalRunRequest, TerminalRunCallbacks]>(
    () => ({ pid: 1, sessionId: 'pty', write: jest.fn(), stop: jest.fn(), forceKill: jest.fn() }),
  )
  let saved: unknown
  const sessionState = new AiRunSessionStateStore({ loadLocalStorage: () => saved, saveLocalStorage: (_key, next) => { saved = next } })
  const manager = new AiTaskManager({
    app, dispatchers: {} as never, sessionState,
    terminal: { isSupported: () => true, makeTempFilePath: () => '/tmp/log', dispatcher: { start }, readAndDeleteFile: async () => '' },
    logWriter: { writeRunLog: async () => '', pruneOldLogs: async () => undefined },
    binaryLocator: { resolve: async () => '/bin/agent' },
    sessionHistory: {
      conversationOf: async () => options.conversation?.() ?? null,
      canResume: async () => true,
    } as never,
  })
  if (options.sessionRuntime === false) {
    Object.defineProperty(manager, 'prepareSessionRun', { value: undefined })
  }
  const startPickedAiTask = jest.fn(async (file: TFile, _path: string, _taskId: string, choice: AiSessionLaunchChoice) => {
    const prepared = await manager.prepareSessionRun(file, choice)
    await manager.startPreparedRun(prepared, { instanceId: 'row-1' })
  })
  const view = { startPickedAiTask, reloadTasksAndRestore: jest.fn(async () => undefined), getCurrentDateString: getToday }
  const close = jest.fn()
  const plugin = {
    app,
    settings: { aiTaskEnabled: true, aiTaskDefaultHost: 'claude', goalsFolder: 'Goals', goalFeatureEnabled: true },
    manifest: { id: 'taskchute-plus' },
    pathManager: {
      getTaskFolderPath: () => 'Tasks',
      getAiLogsPath: () => 'AI/Logs',
      getAiLogsMonthPath: () => 'AI/Logs/2026-12',
      getProjectFolderPath: () => 'Projects',
    },
    licenseManager: { isActive: () => true },
    aiTaskManager: manager,
    register: () => undefined,
    ...(options.views === false ? {} : {
      taskChuteViews: { getViews: () => [], createBackgroundView: jest.fn(async () => ({ view, close })) },
    }),
  }
  const taskNotes = () => [...files.values()].filter(({ file }) => file.path.startsWith('Tasks/'))
  /** The terminal of the `index`th start ends (the AI process exits). */
  const exit = (index: number, outcome: AiRunExitOutcome) => {
    start.mock.calls[index][1].onExit(outcome)
  }
  return { plugin, manager, goal, project, start, startPickedAiTask, showAgentRun, close, trashed, taskNotes, sessionState, files, exit }
}

export type Harness = ReturnType<typeof harness>
