import { TFile } from 'obsidian'

import { AiTaskManager, type AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import type {
  AiTerminalDispatcher,
  TerminalRunCallbacks,
  TerminalRunRequest,
} from '@/features/ai-task/services/dispatchers/TerminalDispatcher'

/**
 * A crash right after a terminal started (LEV-595): what the store wrote is
 * all the next window gets; a save it had only scheduled never happens.
 */
class Disk {
  private readonly saved = new Map<string, unknown>()

  store(): AiRunSessionStateStore {
    return new AiRunSessionStateStore(
      {
        loadLocalStorage: (key) => this.saved.get(key),
        saveLocalStorage: (key, value) => this.saved.set(key, JSON.parse(JSON.stringify(value))),
      },
      { timer: { setTimeout: () => 1, clearTimeout: () => undefined, now: () => 0 } },
    )
  }
}

class Broker implements AiTerminalDispatcher {
  readonly isPersistent = true
  readonly started: TerminalRunRequest[] = []
  readonly attached: string[] = []
  readonly written: Array<[string, string]> = []

  start(request: TerminalRunRequest) {
    this.started.push(request)
    return this.handle(request.sessionId ?? '')
  }

  attach(sessionId: string, callbacks: TerminalRunCallbacks) {
    this.attached.push(sessionId)
    callbacks.onAttached?.(4321, undefined)
    return this.handle(sessionId)
  }

  private handle(sessionId: string) {
    return {
      pid: 4321,
      sessionId,
      write: (data: string) => this.written.push([sessionId, data]),
      resize: () => undefined,
      stop: () => undefined,
      forceKill: () => undefined,
    }
  }
}

function openWindow(disk: Disk, broker: Broker): AiTaskManager {
  const deps: AiTaskManagerDeps = {
    app: {
      vault: {
        cachedRead: async () => '# Task\n\n## Prompt\n\nDo the thing\n',
        adapter: { getBasePath: () => '/vault' },
      },
      metadataCache: { getFileCache: () => ({ frontmatter: { ai_task: true } }) },
    },
    dispatchers: {
      claude: { start: jest.fn() },
      codex: { start: jest.fn() },
      cursor: { start: jest.fn() },
      antigravity: { start: jest.fn() },
    },
    binaryLocator: { resolve: async () => '/bin/claude' },
    logWriter: { writeRunLog: async () => undefined, pruneOldLogs: async () => undefined },
    terminal: {
      dispatcher: broker,
      isSupported: () => true,
      makeTempFilePath: (prefix: string) => `/tmp/${prefix}.log`,
      readAndDeleteFile: async () => '',
      getShellPath: () => '/bin/sh',
    },
    getRunMode: () => 'terminal',
    sessionState: disk.store(),
  } as unknown as AiTaskManagerDeps
  return new AiTaskManager(deps)
}

function taskFile(): TFile {
  return Object.assign(new TFile(), { path: 'TaskChute/Task/AI task.md', basename: 'AI task', extension: 'md' })
}

describe('a terminal started just before Obsidian is killed', () => {
  test.each<[string, (manager: AiTaskManager) => Promise<{ id: string }> | { id: string }]>([
    ['a task run', (manager) => manager.startRun(taskFile())],
    ['a + terminal', (manager) => manager.startShellSession()],
    ['a new agent session', (manager) => manager.startAgentSession({ host: 'claude', cwd: '/work', name: 'Session', prompt: 'Hi' })],
  ])('%s comes back in the next window, attached to the same session', async (_name, start) => {
    const disk = new Disk()
    const broker = new Broker()
    const { id } = await start(openWindow(disk, broker))

    const next = openWindow(disk, broker)
    next.sendTerminalInput(id, 'still there?\r')

    expect(broker.attached).toEqual([id])
    expect(next.getRun(id)?.status).toBe('running')
    expect(broker.written).toEqual([[id, 'still there?\r']])
  })
})
