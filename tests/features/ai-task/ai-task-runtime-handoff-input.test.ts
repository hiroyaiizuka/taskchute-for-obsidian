import { TFile } from 'obsidian'
import { AiTaskManager, type AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'
import type { AiRunSessionSnapshot } from '@/features/ai-task/services/AiRunSessionStateStore'
import {
  acquireRetainedAiTaskManager,
  createAiTaskTerminalRendererLeaseIdentity,
  retainAiTaskManager,
  scheduleAiTaskManagerHotReloadHandoff,
  type AiTaskRuntimeWindow,
} from '@/features/ai-task/services/AiTaskRuntimeLease'
import type {
  AiTerminalDispatcher,
  TerminalRunCallbacks,
  TerminalRunHandle,
} from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
import type { AiRunRecord } from '@/features/ai-task/types'

// LEV-603: each plugin instance brings its own broker client, while a live
// terminal keeps writing through the client it was started (or reattached)
// with. The broker takes input only under the newest renderer lease, so every
// such client has to follow each handoff, however many there are.

/** The broker the clients of successive plugin instances share. */
class LeasedBroker {
  activeGeneration = 0
  received: string[] = []
}

/** One plugin instance's broker client. */
class LeasedTerminalDispatcher implements AiTerminalDispatcher {
  readonly isPersistent = true
  rotations = 0
  readonly callbacks: TerminalRunCallbacks[] = []
  private generation = 0

  constructor(private readonly broker: LeasedBroker) {}

  start(request: { sessionId?: string }, callbacks: TerminalRunCallbacks): TerminalRunHandle {
    this.callbacks.push(callbacks)
    return this.handle(request.sessionId ?? 'started')
  }

  attach(sessionId: string, callbacks: TerminalRunCallbacks): TerminalRunHandle {
    this.callbacks.push(callbacks)
    return this.handle(sessionId)
  }

  async setRendererLeaseToken(_token: string, _ownerId?: string, generation = this.generation + 1): Promise<void> {
    this.rotations += 1
    this.generation = generation
    this.broker.activeGeneration = Math.max(this.broker.activeGeneration, generation)
  }

  private handle(sessionId: string): TerminalRunHandle {
    return {
      sessionId,
      write: (data) => {
        if (this.generation === this.broker.activeGeneration) this.broker.received.push(data)
      },
      stop: () => undefined,
    }
  }
}

class FakeRuntimeWindow implements AiTaskRuntimeWindow {
  setTimeout(handler: () => void, timeoutMs: number): number {
    return window.setTimeout(handler, timeoutMs)
  }
  clearTimeout(handle: number): void {
    window.clearTimeout(handle)
  }
  addEventListener(): void {}
  removeEventListener(): void {}
}

function flushPromises(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function makeTaskFile(): TFile {
  const file = new TFile()
  file.path = 'TaskChute/Task/AI task.md'
  file.basename = 'AI task'
  file.extension = 'md'
  return file
}

function restoredSnapshot(): AiRunSessionSnapshot {
  return {
    record: {
      id: 'restored-run',
      taskPath: '',
      taskName: 'Terminal',
      cwd: '/vault/base',
      host: 'shell',
      mode: 'terminal',
      status: 'running',
      startedAt: 1_000,
      terminalSessionId: 'restored-run',
      events: [],
    },
    terminalReplay: '$ ',
    extraArgs: [],
  }
}

function makeDeps(dispatcher: LeasedTerminalDispatcher, snapshots: AiRunSessionSnapshot[] = []): AiTaskManagerDeps {
  const headless = { start: jest.fn(() => ({ pid: 1, stop: jest.fn() })) }
  return {
    app: {
      vault: {
        cachedRead: jest.fn(async () => '# Task\n\n## Prompt\n\nDo the thing\n'),
        adapter: { getBasePath: () => '/vault/base' },
      },
      metadataCache: { getFileCache: jest.fn(() => ({ frontmatter: { ai_task: true } })) },
    },
    dispatchers: { claude: headless, codex: headless, cursor: headless, antigravity: headless },
    binaryLocator: { resolve: jest.fn(async () => '/bin/claude') },
    logWriter: {
      writeRunLog: jest.fn(async () => 'log.md'),
      writeTerminalRunLog: jest.fn(async () => 'log.md'),
      pruneOldLogs: jest.fn(async () => undefined),
    },
    terminal: {
      dispatcher,
      isSupported: () => true,
      getShellPath: () => '/bin/bash',
      makeTempFilePath: (prefix: string) => `/tmp/${prefix}.log`,
      readAndDeleteFile: jest.fn(async () => ''),
    },
    getRunMode: () => 'terminal',
    sessionState: {
      load: jest.fn(() => snapshots),
      scheduleSave: jest.fn(),
      saveNow: jest.fn(),
      flush: jest.fn(),
    },
  }
}

/** One renderer: the first plugin instance and every one that takes over its runtime. */
class Renderer {
  readonly broker = new LeasedBroker()
  readonly dispatchers: LeasedTerminalDispatcher[] = []
  private readonly win = new FakeRuntimeWindow()
  private readonly app = {}
  manager!: AiTaskManager

  async load(snapshots: AiRunSessionSnapshot[] = []): Promise<AiTaskManager> {
    this.manager = new AiTaskManager(makeDeps(this.nextDispatcher(), snapshots))
    retainAiTaskManager(this.app, this.manager, this.win, createAiTaskTerminalRendererLeaseIdentity())
    await flushPromises()
    return this.manager
  }

  /** Disable and enable the plugin: the next instance adopts the live runtime. */
  async reloadPlugin(): Promise<void> {
    scheduleAiTaskManagerHotReloadHandoff(this.manager, this.win)
    const adopted = acquireRetainedAiTaskManager(this.app, makeDeps(this.nextDispatcher()), this.win)
    expect(adopted).toBe(this.manager)
    await flushPromises()
  }

  dispose(): void {
    this.manager.dispose()
  }

  private nextDispatcher(): LeasedTerminalDispatcher {
    const dispatcher = new LeasedTerminalDispatcher(this.broker)
    this.dispatchers.push(dispatcher)
    return dispatcher
  }
}

type Start = (manager: AiTaskManager) => Promise<AiRunRecord>

const starts: Array<[string, Start, AiRunSessionSnapshot[]]> = [
  ['an AI task in terminal mode', (manager) => manager.startRun(makeTaskFile()), []],
  ['a + terminal', async (manager) => manager.startShellSession({}), []],
  [
    'a terminal split beside an AI task',
    async (manager) => manager.startShellSession({ parentRunId: (await manager.startRun(makeTaskFile())).id }),
    [],
  ],
  [
    'a resumed agent session',
    (manager) => manager.resumeAgentSession({ host: 'claude', sessionId: '4b2c1d3e-0a1b-4c2d-8e3f-abc123abc123', cwd: '/vault/base', name: 'Plan' }),
    [],
  ],
  [
    'a terminal reattached when the window opened',
    async (manager) => {
      const restored = manager.getRun('restored-run')
      if (!restored) throw new Error('the terminal was not restored')
      return restored
    },
    [restoredSnapshot()],
  ],
]

describe('a live terminal across repeated plugin reloads', () => {
  test.each(starts)('%s takes input after each of three reloads', async (_name, start, snapshots) => {
    const renderer = new Renderer()
    const manager = await renderer.load(snapshots)
    const record = await start(manager)

    for (const reload of [1, 2, 3]) {
      await renderer.reloadPlugin()
      manager.sendTerminalInput(record.id, `after reload ${reload}\r`)
    }

    expect(record.status).toBe('running')
    expect(renderer.broker.received).toEqual(['after reload 1\r', 'after reload 2\r', 'after reload 3\r'])
    renderer.dispose()
  })

  test('a client is no longer moved to new leases once its terminal has ended and a newer instance took over', async () => {
    const renderer = new Renderer()
    const manager = await renderer.load()
    const record = manager.startShellSession({})
    const [first] = renderer.dispatchers

    await renderer.reloadPlugin()
    first.callbacks[0].onExit({ status: 'succeeded', exitCode: 0, signal: null })
    await flushPromises()
    expect(manager.getRun(record.id)?.status).not.toBe('running')
    const firstRotations = first.rotations
    await renderer.reloadPlugin()
    const secondRotations = renderer.dispatchers[1].rotations
    await renderer.reloadPlugin()
    await renderer.reloadPlugin()

    expect(first.rotations).toBe(firstRotations)
    expect(renderer.dispatchers[1].rotations).toBe(secondRotations)
    renderer.dispose()
  })
})
