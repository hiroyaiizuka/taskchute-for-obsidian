import { registerAiRequestProtocol } from '@/features/ai-task/uri/registerAiRequestProtocol'
import { aiRequestUnavailableReason } from '@/features/ai-task/uri/aiRequestHost'
import type { AiRunRecord } from '@/features/ai-task/types'
import type { AiTaskAvailabilityHost } from '@/features/ai-task/availability'

type ProtocolHandler = (params: Record<string, string>) => void

class MemoryAdapter {
  files = new Map<string, string>()
  writes: string[] = []

  async write(path: string, data: string): Promise<void> {
    this.writes.push(path)
    this.files.set(path, data)
  }
  async exists(path: string): Promise<boolean> {
    return this.files.has(path)
  }
  async remove(path: string): Promise<void> {
    this.files.delete(path)
  }
  async rename(from: string, to: string): Promise<void> {
    this.files.set(to, this.files.get(from) ?? '')
    this.files.delete(from)
  }
  async list(): Promise<{ files: string[]; folders: string[] }> {
    return { files: [], folders: [] }
  }
  async stat(): Promise<null> {
    return null
  }
}

const RUN: AiRunRecord = {
  id: 'run-1',
  taskPath: '',
  taskName: 'Advance: Ship it',
  host: 'shell',
  mode: 'terminal',
  status: 'running',
  startedAt: Date.parse('2026-12-09T09:00:00.000Z'),
  events: [],
}

function setUp(options: { licensed: boolean; layoutReady?: boolean }) {
  const adapter = new MemoryAdapter()
  const handlers = new Map<string, ProtocolHandler>()
  const unloaders: Array<() => void> = []
  const layoutCallbacks: Array<() => void> = []
  const plugin = {
    app: {
      workspace: {
        onLayoutReady: (callback: () => void) => {
          if (options.layoutReady === false) layoutCallbacks.push(callback)
          else callback()
        },
        getLeavesOfType: () => [],
      },
      vault: { adapter, getAbstractFileByPath: () => null },
      metadataCache: { getFileCache: () => null },
    },
    settings: { aiTaskEnabled: true },
    pathManager: {
      getLogDataPath: () => 'TaskChute/Logs',
      getTaskFolderPath: () => 'TaskChute/Tasks',
      ensureFolderExists: async () => undefined,
      getAiLogsPath: () => 'TaskChute/AI/Logs',
      getAiLogsMonthPath: (month: string) => `TaskChute/AI/Logs/${month}`,
    },
    licenseManager: { isActive: () => options.licensed },
    aiTaskManager: {
      getRuns: () => [RUN],
      getRun: () => RUN,
      getActiveRunForTask: () => undefined,
      hasTaskRunLifecycle: () => false,
      stopRun: jest.fn(),
      requestStopForTask: jest.fn(),
      releaseRun: jest.fn(),
    },
    register: (callback: () => void) => unloaders.push(callback),
    registerObsidianProtocolHandler: (action: string, handler: ProtocolHandler) => {
      handlers.set(action, handler)
    },
  }
  const viewController = { getViews: () => [], createBackgroundView: async () => null }
  registerAiRequestProtocol(plugin as never, viewController as never)
  return {
    adapter,
    send: (params: Record<string, string>) =>
      handlers.get('taskchute')?.({ action: 'taskchute', ...params }),
    unload: () => unloaders.forEach((callback) => callback()),
    finishLayout: () => layoutCallbacks.forEach((callback) => callback()),
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

function answerAt(adapter: MemoryAdapter, requestId: string): Record<string, unknown> | undefined {
  const raw = adapter.files.get(`TaskChute/Logs/ai-requests/${requestId}.json`)
  return raw === undefined ? undefined : (JSON.parse(raw) as Record<string, unknown>)
}

describe('obsidian://taskchute', () => {
  test('answers in <log folder>/ai-requests/<requestId>.json', async () => {
    const { adapter, send } = setUp({ licensed: true })
    send({ op: 'ai-status', requestId: 'req-1' })
    await settle()
    expect(answerAt(adapter, 'req-1')).toMatchObject({
      schemaVersion: 1,
      requestId: 'req-1',
      op: 'ai-status',
      ok: true,
      runs: [{ runId: 'run-1', kind: 'session', status: 'running', name: 'Advance: Ship it' }],
      timers: [],
    })
  })

  test('without a license the answer is unlicensed and nothing runs', async () => {
    const { adapter, send } = setUp({ licensed: false })
    send({ op: 'stop-ai', runId: 'run-1', requestId: 'req-1' })
    await settle()
    expect(answerAt(adapter, 'req-1')).toMatchObject({ ok: false, reason: 'unlicensed', runs: [] })
  })

  test('a request without a usable requestId writes nothing', async () => {
    const { adapter, send } = setUp({ licensed: true })
    send({ op: 'ai-status', requestId: '../escape' })
    send({ op: 'ai-status' })
    await settle()
    expect(adapter.files.size).toBe(0)
  })

  test('requests are answered one at a time, in the order they came', async () => {
    const { adapter, send } = setUp({ licensed: true })
    send({ op: 'ai-status', requestId: 'first' })
    send({ op: 'launch', requestId: 'second' })
    await settle()
    expect(adapter.writes).toEqual([
      'TaskChute/Logs/ai-requests/first.json.partial',
      'TaskChute/Logs/ai-requests/second.json.partial',
    ])
    expect(answerAt(adapter, 'second')).toMatchObject({ ok: false, reason: 'unknown_op', op: 'launch' })
  })

  test('waits for the workspace to be restored, and answers nothing once unloaded', async () => {
    const { adapter, send, unload, finishLayout } = setUp({ licensed: true, layoutReady: false })
    send({ op: 'ai-status', requestId: 'req-1' })
    await settle()
    expect(adapter.files.size).toBe(0)
    unload()
    finishLayout()
    await settle()
    expect(adapter.files.size).toBe(0)
  })
})

describe('aiRequestUnavailableReason', () => {
  function host(overrides: Partial<AiTaskAvailabilityHost> = {}): AiTaskAvailabilityHost {
    return {
      settings: { aiTaskEnabled: true },
      pathManager: {
        getAiLogsPath: () => 'TaskChute/AI/Logs',
        getAiLogsMonthPath: (month: string) => `TaskChute/AI/Logs/${month}`,
      },
      licenseManager: { isActive: () => true },
      aiTaskManager: {},
      ...overrides,
    }
  }

  test('null when the UI would offer AI tasks', () => {
    expect(aiRequestUnavailableReason(host())).toBeNull()
  })

  test('no license is unlicensed, whatever the setting says', () => {
    expect(
      aiRequestUnavailableReason(
        host({ licenseManager: { isActive: () => false }, settings: { aiTaskEnabled: false } }),
      ),
    ).toBe('unlicensed')
  })

  test('the setting turned off is ai_disabled', () => {
    expect(aiRequestUnavailableReason(host({ settings: { aiTaskEnabled: false } }))).toBe('ai_disabled')
  })

  test('licensed and on but with no runtime yet is ai_unavailable', () => {
    expect(aiRequestUnavailableReason(host({ aiTaskManager: undefined }))).toBe('ai_unavailable')
  })
})
