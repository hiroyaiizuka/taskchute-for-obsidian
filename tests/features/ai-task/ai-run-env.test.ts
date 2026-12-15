import { TFile } from 'obsidian'
import { mapAiAgents } from '@/features/ai-task/agents'
import {
  AiRunSessionStateStore,
  type AiRunSessionStorageBridge,
} from '@/features/ai-task/services/AiRunSessionStateStore'
import { AiTaskManager, type AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'
import { TerminalDispatcher } from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
import {
  NodeProcessGateway,
  type SpawnProcessRequest,
} from '@/features/ai-task/services/NodeProcessGateway'
import type { AiRunMode } from '@/features/ai-task/types'

type ProcessExit = (code: number | null, signal: string | null) => void

interface SpawnedChild {
  /** The two variables as the child would read them; absent keys are absent. */
  identity: Record<string, string | undefined>
  stdout(text: string): void
  exit(code: number): void
  failToLaunch(): void
}

const IDS = ['TCO_TASK_ID', 'TCO_RUN_ID']
// Windows ignores case in names, so there a child reads tco_run_id as TCO_RUN_ID.
const STALE = {
  darwin: { TCO_TASK_ID: 'stale-task', TCO_RUN_ID: 'stale-run' },
  win32: { tco_task_id: 'stale-task', Tco_Run_Id: 'stale-run' },
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * The manager, the dispatchers and the gateway's environment are the real
 * ones; only the spawn itself is recorded instead of made.
 */
function createHarness(
  frontmatter: Record<string, unknown>,
  { platform = 'darwin', storage }: {
    platform?: 'darwin' | 'win32'
    storage?: AiRunSessionStorageBridge
  } = {},
) {
  const children: SpawnedChild[] = []
  const gateway = new NodeProcessGateway(undefined, platform)
  jest.spyOn(gateway, 'spawnProcess').mockImplementation((request: SpawnProcessRequest) => {
    let onExit: ProcessExit = () => undefined
    let onStdout: (text: string) => void = () => undefined
    let onLaunchError: (error: { code?: string; message: string }) => void = () => undefined
    const env = request.env ?? {}
    children.push({
      identity: Object.fromEntries(
        Object.entries(env)
          .map(([key, value]) => [platform === 'win32' ? key.toUpperCase() : key, value] as const)
          .filter(([key]) => IDS.includes(key)),
      ),
      stdout: (text) => onStdout(text),
      exit: (code) => onExit(code, null),
      failToLaunch: () => {
        onLaunchError({ code: 'ENOENT', message: 'spawn ENOENT' })
        onExit(null, null)
      },
    })
    return {
      pid: 4242,
      onStdout: (listener) => {
        onStdout = listener
      },
      onStderr: () => undefined,
      onExit: (listener) => {
        onExit = listener
      },
      onLaunchError: (listener) => {
        onLaunchError = listener
      },
      kill: () => undefined,
      writeStdin: () => undefined,
    }
  })

  const deps: AiTaskManagerDeps = {
    app: {
      vault: {
        cachedRead: async () => '## Prompt\n\nDo the thing\n',
        adapter: { getBasePath: () => '/vault' },
      },
      metadataCache: { getFileCache: () => ({ frontmatter }) },
    },
    dispatchers: mapAiAgents((agent) => agent.createDispatcher(gateway)),
    binaryLocator: { resolve: async (host) => `/bin/${host}` },
    logWriter: {
      writeRunLog: async () => undefined,
      pruneOldLogs: async () => undefined,
    },
    terminal: {
      dispatcher: new TerminalDispatcher(gateway),
      isSupported: () => true,
      makeTempFilePath: (prefix) => `/tmp/${prefix}.log`,
      readAndDeleteFile: async () => '',
      getShellPath: () => '/bin/zsh',
    },
    ...(storage ? { sessionState: new AiRunSessionStateStore(storage) } : {}),
  }
  return { manager: new AiTaskManager(deps), children }
}

function makeTaskFile(): TFile {
  const file = new TFile()
  file.path = 'TaskChute/Task/Report.md'
  file.basename = 'Report'
  file.extension = 'md'
  return file
}

const WITH_ID = { ai_task: true, taskId: 'tc-task-1' }
const WITHOUT_ID = { ai_task: true }
const INIT_LINE = `${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-1' })}\n`

describe('task and run identity in the environment of an AI process', () => {
  const savedEnv = process.env

  beforeEach(() => {
    process.env = { ...savedEnv, ...STALE.darwin }
  })

  afterEach(() => {
    process.env = savedEnv
  })

  describe.each<AiRunMode>(['terminal', 'headless'])('%s mode', (mode) => {
    test('a task run gets its own ids in place of inherited ones', async () => {
      const { manager, children } = createHarness(WITH_ID)

      const record = await manager.startRun(makeTaskFile(), { mode })

      expect(record.mode).toBe(mode)
      expect(record.id).toMatch(/^ai-run-\d+-1$/)
      expect(children.map((child) => child.identity)).toEqual([
        { TCO_TASK_ID: 'tc-task-1', TCO_RUN_ID: record.id },
      ])
    })

    test('running the task again gives the new run id', async () => {
      const { manager, children } = createHarness(WITH_ID)
      const first = await manager.startRun(makeTaskFile(), { mode })
      children[0].exit(0)
      await flush()

      const second = await manager.startRun(makeTaskFile(), { mode })

      expect(second.id).not.toBe(first.id)
      expect(children.map((child) => child.identity)).toEqual([
        { TCO_TASK_ID: 'tc-task-1', TCO_RUN_ID: first.id },
        { TCO_TASK_ID: 'tc-task-1', TCO_RUN_ID: second.id },
      ])
    })

    test('a note without a taskId gives the run id alone, never the inherited task id', async () => {
      const { manager, children } = createHarness(WITHOUT_ID)

      const record = await manager.startRun(makeTaskFile(), { mode })

      expect(children.map((child) => child.identity)).toEqual([{ TCO_RUN_ID: record.id }])
    })
  })

  test('a follow-up keeps the ids of the run it continues', async () => {
    const { manager, children } = createHarness(WITH_ID)
    const record = await manager.startRun(makeTaskFile(), { mode: 'headless' })
    children[0].stdout(INIT_LINE)
    children[0].exit(0)
    await flush()

    await manager.followUp(record.id, 'continue')

    expect(children).toHaveLength(2)
    expect(children[1].identity).toEqual({ TCO_TASK_ID: 'tc-task-1', TCO_RUN_ID: record.id })
  })

  test('a follow-up after a reload still has the ids of its run', async () => {
    const stored = new Map<string, unknown>()
    const storage: AiRunSessionStorageBridge = {
      loadLocalStorage: (key) => stored.get(key),
      // localStorage keeps text, so nothing but plain JSON survives.
      saveLocalStorage: (key, value) => stored.set(key, JSON.parse(JSON.stringify(value))),
    }
    const before = createHarness(WITH_ID, { storage })
    const record = await before.manager.startRun(makeTaskFile(), { mode: 'headless' })
    before.children[0].stdout(INIT_LINE)
    before.children[0].exit(0)
    await flush()
    before.manager.prepareForRendererReload()

    const after = createHarness(WITH_ID, { storage })
    await after.manager.followUp(record.id, 'continue')

    expect(after.children.map((child) => child.identity)).toEqual([
      { TCO_TASK_ID: 'tc-task-1', TCO_RUN_ID: record.id },
    ])
  })

  test('the automatic retry of a failed launch keeps the ids', async () => {
    const { manager, children } = createHarness(WITH_ID)
    const record = await manager.startRun(makeTaskFile(), { mode: 'headless' })

    children[0].failToLaunch()
    await flush()

    expect(children).toHaveLength(2)
    expect(children[1].identity).toEqual({ TCO_TASK_ID: 'tc-task-1', TCO_RUN_ID: record.id })
  })

  test('on Windows, inherited ids are removed however their names are written', async () => {
    for (const key of IDS) delete process.env[key]
    Object.assign(process.env, STALE.win32)
    const { manager, children } = createHarness(WITHOUT_ID, { platform: 'win32' })

    const terminal = await manager.startRun(makeTaskFile(), { mode: 'terminal' })
    manager.startShellSession({ parentRunId: terminal.id })
    children[0].exit(0)
    await flush()
    const conversation = await manager.startRun(makeTaskFile(), { mode: 'headless' })

    expect(children.map((child) => child.identity)).toEqual([
      { TCO_RUN_ID: terminal.id },
      {},
      { TCO_RUN_ID: conversation.id },
    ])
  })

  const session = { host: 'claude' as const, cwd: '/work', name: 'Session' }
  test.each<[string, (manager: AiTaskManager, parentRunId: string) => unknown]>([
    ['a + terminal', (manager, parentRunId) => manager.startShellSession({ parentRunId })],
    [
      'a resumed session',
      (manager, parentRunId) =>
        manager.resumeAgentSession({
          ...session,
          sessionId: '4b2c1d3e-0a1b-4c2d-8e3f-abc123abc123',
          parentRunId,
        }),
    ],
    ['a new session', (manager) => manager.startAgentSession({ ...session, prompt: 'Hi' })],
    [
      'a new session with a picked model',
      (manager) =>
        manager.startPickedAgentSession({ ...session, prompt: 'Hi', current: () => true }),
    ],
  ])('%s opened beside a task run has neither, inherited or not', async (_name, open) => {
    const { manager, children } = createHarness(WITH_ID)
    const task = await manager.startRun(makeTaskFile(), { mode: 'terminal' })

    await open(manager, task.id)

    expect(children.map((child) => child.identity)).toEqual([
      { TCO_TASK_ID: 'tc-task-1', TCO_RUN_ID: task.id },
      {},
    ])
  })
})
