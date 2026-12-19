import { FileSystemAdapter, TFile, parseYaml } from 'obsidian'
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import type { AiSessionLaunchChoice } from '@/features/ai-task/config/aiLaunchChoice'
import type { AiRunRecord } from '@/features/ai-task/types'
import type { AiTaskStartOutcome } from '@/features/task-actions/TaskActionAiTaskStarter'
import type { AiRunExitOutcome } from '@/features/ai-task/services/dispatchers/Dispatcher'
import type { TerminalRunCallbacks, TerminalRunHandle, TerminalRunRequest } from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
import { getToday } from '@/utils/date'

/** A vault, a real AI runtime on a fake terminal, and a TaskChute view that starts a session's task (LEV-607). */
export const VAULT = '/vault'

export function frontmatterOf(content: string): Record<string, unknown> {
  const match = content.match(/^---\n([\s\S]*?)\n---/)
  return match ? (parseYaml(match[1]) as Record<string, unknown>) : {}
}

export function harness(options: { sessionRuntime?: boolean; views?: boolean; conversation?: () => string | null; findStartedWith?: (needle: string) => unknown; cliExit?: boolean; persistent?: boolean } = {}) {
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
    (request) => ({ pid: 1, sessionId: request.sessionId ?? 'pty', write: jest.fn(), stop: jest.fn(), forceKill: jest.fn() }),
  )
  let saved: unknown
  const sessionState = new AiRunSessionStateStore({ loadLocalStorage: () => saved, saveLocalStorage: (_key, next) => { saved = next } })
  /** The CLI exit files the bootstrap would write (see cliExit), by path. */
  const cliExitFiles = new Map<string, string>()
  const cliExitFile = {
    path: (runId: string) => `/tmp/taskchute-${runId}.cli-exit`,
    create: (path: string) => {
      cliExitFiles.set(path, '')
      return true
    },
    read: async (path: string) => {
      const text = cliExitFiles.get(path)
      if (text === undefined) throw new Error(`ENOENT: ${path}`)
      return text
    },
    remove: async (path: string) => {
      cliExitFiles.delete(path)
    },
  }
  const readAndDeleteFile = jest.fn<Promise<string>, [string]>(async () => '')
  const writeTerminalRunLog = jest.fn<Promise<string>, [AiRunRecord, string]>(async () => 'AI/Logs/2026-12/run.md')
  const deps = {
    app, dispatchers: {} as never, sessionState,
    terminal: {
      isSupported: () => true, makeTempFilePath: () => '/tmp/log', readAndDeleteFile,
      dispatcher: options.persistent ? { isPersistent: true, start, attach: jest.fn() } : { start },
      ...(options.cliExit ? { cliExitFile } : {}),
    },
    logWriter: { writeRunLog: async () => '', writeTerminalRunLog, pruneOldLogs: async () => undefined },
    binaryLocator: { resolve: async () => '/bin/agent' },
    sessionHistory: {
      firstMessageOf: async () => options.conversation?.() ?? null,
      findStartedWith: async (_folder: string, needle: string) => options.findStartedWith?.(needle) ?? null,
      canResume: async () => true,
    } as never,
  }
  const manager = new AiTaskManager(deps)
  if (options.sessionRuntime === false) {
    Object.defineProperty(manager, 'prepareSessionRun', { value: undefined })
  }
  const startPickedAiTask = jest.fn(async (file: TFile, _path: string, _taskId: string, choice: AiSessionLaunchChoice): Promise<AiTaskStartOutcome> => {
    const prepared = await manager.prepareSessionRun(file, choice)
    await manager.startPreparedRun(prepared, { instanceId: 'row-1' })
    return 'started'
  })
  const view = {
    startPickedAiTask, reloadTasksAndRestore: jest.fn(async () => undefined),
    settleInterruptedAiRunTimers: jest.fn(async () => undefined), getCurrentDateString: getToday,
  }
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
  /** The terminal of the `index`th start prints `chunk`. */
  const print = (index: number, chunk: string) => {
    start.mock.calls[index][1].onData(chunk)
  }
  return {
    plugin, manager, goal, project, start, startPickedAiTask, showAgentRun, close, trashed, taskNotes, sessionState, files, exit,
    print, deps, cliExitFiles, readAndDeleteFile, writeTerminalRunLog,
  }
}

export type Harness = ReturnType<typeof harness>
