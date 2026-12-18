import { TFile } from 'obsidian'

import { AiTaskManager, type AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import type { TerminalAttachmentStorage } from '@/features/ai-task/services/TerminalAttachmentFile'
import type {
  AiTerminalDispatcher,
  TerminalRunCallbacks,
  TerminalRunRequest,
} from '@/features/ai-task/services/dispatchers/TerminalDispatcher'

/**
 * A crash right after a terminal started (LEV-595): what the store wrote is
 * all the next window gets; a save it had only scheduled never happens. With
 * `slowLocalStorage`, nothing written to localStorage reached the disk either;
 * the file of live terminals always does.
 */
class Disk {
  private readonly saved = new Map<string, unknown>()
  file: string | null = null

  constructor(private readonly slowLocalStorage = false) {}

  store(): AiRunSessionStateStore {
    const attachments: TerminalAttachmentStorage = {
      read: () => this.file,
      write: (text) => {
        this.file = text
      },
    }
    return new AiRunSessionStateStore(
      {
        loadLocalStorage: (key) => this.saved.get(key),
        saveLocalStorage: (key, value) => {
          if (!this.slowLocalStorage) this.saved.set(key, JSON.parse(JSON.stringify(value)))
        },
      },
      { timer: { setTimeout: () => 1, clearTimeout: () => undefined, now: () => 0 }, attachments },
    )
  }
}

class Broker implements AiTerminalDispatcher {
  readonly isPersistent = true
  readonly started: TerminalRunRequest[] = []
  readonly attached: string[] = []
  readonly written: Array<[string, string]> = []
  private readonly live = new Set<string>()

  start(request: TerminalRunRequest) {
    this.started.push(request)
    this.live.add(request.sessionId ?? '')
    return this.handle(request.sessionId ?? '')
  }

  attach(sessionId: string, callbacks: TerminalRunCallbacks) {
    this.attached.push(sessionId)
    if (this.live.has(sessionId)) callbacks.onAttached?.(4321, undefined)
    else callbacks.onUnavailable?.(undefined)
    return this.handle(sessionId)
  }

  shutdown(): Promise<void> {
    this.live.clear()
    return Promise.resolve()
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

const starts: Array<[string, (manager: AiTaskManager) => Promise<{ id: string }> | { id: string }]> = [
  ['a task run', (manager) => manager.startRun(taskFile())],
  ['a + terminal', (manager) => manager.startShellSession()],
  ['a new agent session', (manager) => manager.startAgentSession({ host: 'claude', cwd: '/work', name: 'Session', prompt: 'Hi' })],
]

describe('a terminal started just before Obsidian is killed', () => {
  test.each(starts.flatMap(([name, start]) => [
    [`${name}`, false, start] as const,
    [`${name}, before localStorage reached the disk`, true, start] as const,
  ]))('%s comes back in the next window, attached to the same session', async (_name, slowLocalStorage, start) => {
    const disk = new Disk(slowLocalStorage)
    const broker = new Broker()
    const { id } = await start(openWindow(disk, broker))

    const next = openWindow(disk, broker)
    next.sendTerminalInput(id, 'still there?\r')

    expect(broker.attached).toEqual([id])
    expect(next.getRun(id)?.status).toBe('running')
    expect(broker.written).toEqual([[id, 'still there?\r']])
  })

  test('one AI tasks were switched off for does not come back running', async () => {
    const disk = new Disk(true)
    const broker = new Broker()
    const manager = openWindow(disk, broker)
    const { id } = await manager.startRun(taskFile())
    await manager.disposeAndWait()

    const next = openWindow(disk, broker)
    next.sendTerminalInput(id, 'anyone?\r')

    expect(next.getRun(id)?.status).toBe('interrupted')
    expect(broker.written).toEqual([])
    expect(disk.file).toBeNull()
  })
})
