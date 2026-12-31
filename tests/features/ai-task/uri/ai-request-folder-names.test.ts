/** obsidian://taskchute while the vault's folder names are not settled yet (#554), with the real PathService. */

import { Notice, TFile, TFolder } from 'obsidian'
import { registerAiRequestProtocol } from '@/features/ai-task/uri/registerAiRequestProtocol'
import type { AiRunRecord } from '@/features/ai-task/types'
import { PathService } from '@/services/PathService'

type ProtocolHandler = (params: Record<string, string>) => void

const TASK = 'TaskChute/Task/Report.md'
const LOG = 'TaskChute/Log/2026-12-tasks.json'
const LOGS = 'TaskChute/Logs/2026-11-tasks.json'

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

class Vault {
  readonly files: Map<string, string>
  readonly written: string[] = []
  private listings: Promise<void> = Promise.resolve()
  letListingsFinish: () => void = () => undefined

  constructor(paths: string[]) {
    this.files = new Map(paths.map((path) => [path, '{}']))
  }

  /** Every directory listing waits until `letListingsFinish`. */
  holdListings(): void {
    this.listings = new Promise((resolve) => {
      this.letListingsFinish = resolve
    })
  }

  private childPaths(folder: string): string[] {
    const inside = [...this.files.keys()].filter((path) => path.startsWith(`${folder}/`))
    return [...new Set(inside.map((path) => `${folder}/${path.slice(folder.length + 1).split('/')[0]}`))]
  }

  readonly getAbstractFileByPath = (path: string): TFile | TFolder | null => {
    if (this.files.has(path)) {
      return Object.assign(Object.create(TFile.prototype) as TFile, { path, extension: path.split('.').pop() })
    }
    const children = this.childPaths(path)
    if (children.length === 0) return null
    return Object.assign(Object.create(TFolder.prototype) as TFolder, {
      path,
      children: children.map((child) => this.getAbstractFileByPath(child)),
    })
  }

  readonly createFolder = async (): Promise<void> => undefined

  readonly adapter = {
    list: async (path: string) => {
      await this.listings
      const children = this.childPaths(path)
      return {
        files: children.filter((child) => this.files.has(child)),
        folders: children.filter((child) => !this.files.has(child)),
      }
    },
    exists: async (path: string) => this.files.has(path),
    read: async (path: string) => this.files.get(path) ?? '',
    write: async (path: string, data: string) => {
      this.written.push(path)
      this.files.set(path, data)
    },
    remove: async (path: string) => void this.files.delete(path),
    rename: async (from: string, to: string) => {
      this.files.set(to, this.files.get(from) ?? '')
      this.files.delete(from)
    },
    stat: async () => null,
  }

  answers(): Array<Record<string, unknown>> {
    return [...this.files]
      .filter(([path]) => path.includes('/ai-requests/'))
      .map(([, text]) => JSON.parse(text) as Record<string, unknown>)
  }
}

function setUp(paths: string[], run: AiRunRecord = RUN) {
  const vault = new Vault(paths)
  let handler: ProtocolHandler | undefined
  const unloaders: Array<() => void> = []
  const stopRun = jest.fn()
  const requestStopForTask = jest.fn(() => true)
  const releaseRun = jest.fn()
  const startAiTaskForRequest = jest.fn(async () => 'started' as const)
  const plugin = {
    app: {
      vault,
      workspace: { layoutReady: true, onLayoutReady: (callback: () => void) => callback(), getLeavesOfType: () => [] },
      metadataCache: { getFileCache: () => ({ frontmatter: { ai_task: true, taskId: 'task-1' } }) },
    },
    settings: { aiTaskEnabled: true },
    saveSettings: async () => undefined,
    licenseManager: { isActive: () => true },
    aiTaskManager: {
      getRuns: () => [run],
      getRun: () => run,
      getActiveRunForTask: () => undefined,
      hasTaskRunLifecycle: () => false,
      stopRun,
      requestStopForTask,
      releaseRun,
    },
    pathManager: undefined as unknown as PathService,
    register: (callback: () => void) => unloaders.push(callback),
    registerObsidianProtocolHandler: (_action: string, registered: ProtocolHandler) => {
      handler = registered
    },
  }
  plugin.pathManager = new PathService(plugin as never)
  const view = { reloadTasksAndRestore: async () => undefined, startAiTaskForRequest }
  registerAiRequestProtocol(
    plugin as never,
    { getViews: () => [], createBackgroundView: async () => ({ view, close: () => undefined }) } as never,
  )
  return {
    vault,
    pathManager: plugin.pathManager,
    stopRun,
    requestStopForTask,
    releaseRun,
    startAiTaskForRequest,
    send: (params: Record<string, string>) => handler?.({ action: 'taskchute', ...params }),
    unload: () => unloaders.forEach((callback) => callback()),
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

const notices = () => jest.mocked(Notice).mock.calls.map(([message]) => message)

describe('a request while the folder names are not settled', () => {
  let logged: jest.SpyInstance

  beforeEach(() => {
    jest.mocked(Notice).mockClear()
    logged = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => {
    logged.mockRestore()
  })

  describe('the names are not saved and the startup check is still listing', () => {
    test('ai-status is answered once, after the check', async () => {
      const { vault, pathManager, send } = setUp([TASK, LOG])
      vault.holdListings()
      void pathManager.verifyGroupFolderPath('task')
      send({ op: 'ai-status', requestId: 'req-1' })
      await settle()
      expect(vault.answers()).toEqual([])

      vault.letListingsFinish()
      await settle()

      expect(vault.written).toEqual(['TaskChute/Log/ai-requests/req-1.json.partial'])
      expect(vault.answers()).toMatchObject([{ requestId: 'req-1', ok: true, runs: [{ runId: 'run-1' }] }])
      expect(notices()).toEqual([])
    })

    test('start-ai starts the AI once and is answered', async () => {
      const { vault, startAiTaskForRequest, send } = setUp([TASK, LOG])
      vault.holdListings()
      send({ op: 'start-ai', taskId: 'task-1', requestId: 'req-1' })
      await settle()
      expect(startAiTaskForRequest).not.toHaveBeenCalled()

      vault.letListingsFinish()
      await settle()

      expect(startAiTaskForRequest).toHaveBeenCalledTimes(1)
      expect(vault.answers()).toMatchObject([{ requestId: 'req-1', ok: true, task: { path: TASK } }])
    })

    test('two requests in a row are answered in the order they came', async () => {
      const { vault, send } = setUp([TASK, LOG])
      vault.holdListings()
      send({ op: 'ai-status', requestId: 'first' })
      send({ op: 'ai-status', requestId: 'second' })
      await settle()
      vault.letListingsFinish()
      await settle()

      expect(vault.written).toEqual([
        'TaskChute/Log/ai-requests/first.json.partial',
        'TaskChute/Log/ai-requests/second.json.partial',
      ])
    })

    test.each([
      ['one log folder', [TASK, LOG]],
      ['two log folders', [TASK, LOG, LOGS]],
    ])('nothing happens when the plugin is unloaded meanwhile (%s)', async (_name, paths) => {
      const { vault, stopRun, send, unload } = setUp(paths)
      vault.holdListings()
      send({ op: 'stop-ai', runId: 'run-1', requestId: 'req-1' })
      await settle()
      unload()
      vault.letListingsFinish()
      await settle()

      expect(stopRun).not.toHaveBeenCalled()
      expect(vault.written).toEqual([])
      expect(notices()).toEqual([])
      expect(logged).not.toHaveBeenCalled()
    })
  })

  describe('Log and Logs both hold files and neither is chosen', () => {
    const CHOOSE = 'Both TaskChute/Log and TaskChute/Logs contain files. Choose which folder to use.'

    test.each<Record<string, string>>([
      { op: 'start-ai', taskId: 'task-1' },
      { op: 'stop-timer', taskId: 'task-1' },
      {
        op: 'stop-run-timer',
        taskId: 'task-1',
        runId: 'run-1',
        instanceId: 'row-1',
        timerStartedAt: '2026-12-09T09:00:00.000Z',
      },
    ])('$op is not carried out, and a notice says to choose', async (params) => {
      const { vault, startAiTaskForRequest, stopRun, requestStopForTask, send } = setUp([TASK, LOG, LOGS])
      send({ ...params, requestId: 'req-1' })
      await settle()

      expect(startAiTaskForRequest).not.toHaveBeenCalled()
      expect(stopRun).not.toHaveBeenCalled()
      expect(requestStopForTask).not.toHaveBeenCalled()
      expect(vault.written).toEqual([])
      expect(notices()).toEqual([CHOOSE])
    })

    test('stop-ai with a runId stops the AI once, also after the choice, and a notice says to choose', async () => {
      const { vault, pathManager, stopRun, send } = setUp([TASK, LOG, LOGS])
      send({ op: 'stop-ai', runId: 'run-1', requestId: 'req-1' })
      await settle()
      expect(stopRun.mock.calls).toEqual([['run-1']])
      expect(vault.written).toEqual([])
      expect(notices()).toEqual([CHOOSE])

      await pathManager.chooseFolderName('log', 'Logs')
      await settle()
      expect(stopRun).toHaveBeenCalledTimes(1)
      expect(notices()).toHaveLength(1)
    })

    test('stop-ai with a taskId stops the AI of that task once, also after the choice', async () => {
      const { vault, pathManager, requestStopForTask, send } = setUp([TASK, LOG, LOGS])
      send({ op: 'stop-ai', taskId: 'task-1', requestId: 'req-1' })
      await settle()
      expect(requestStopForTask.mock.calls).toEqual([[TASK, { evenIfRenamed: true }]])
      expect(vault.written).toEqual([])
      expect(notices()).toEqual([CHOOSE])

      await pathManager.chooseFolderName('log', 'Logs')
      await settle()
      expect(requestStopForTask).toHaveBeenCalledTimes(1)
      expect(notices()).toHaveLength(1)
    })

    test('close-ai-tabs closes the tab of an AI that is over, and a notice says to choose', async () => {
      const { vault, releaseRun, send } = setUp([TASK, LOG, LOGS], { ...RUN, status: 'succeeded' })
      send({ op: 'close-ai-tabs', runId: 'run-1', requestId: 'req-1' })
      await settle()

      expect(releaseRun.mock.calls).toEqual([['run-1']])
      expect(vault.written).toEqual([])
      expect(notices()).toEqual([CHOOSE])
    })

    test('choosing afterwards does not start the AI of the old request; the next one is answered', async () => {
      const { vault, pathManager, startAiTaskForRequest, send } = setUp([TASK, LOG, LOGS])
      send({ op: 'start-ai', taskId: 'task-1', requestId: 'old' })
      await settle()
      expect(notices()).toEqual([CHOOSE])

      await pathManager.chooseFolderName('log', 'Logs')
      await settle()
      expect(startAiTaskForRequest).not.toHaveBeenCalled()

      send({ op: 'ai-status', requestId: 'new' })
      await settle()
      expect(vault.answers()).toMatchObject([{ requestId: 'new', ok: true }])
      expect(notices()).toHaveLength(1)
    })

    test('two requests in a row: a notice for each', async () => {
      const { vault, send } = setUp([TASK, LOG, LOGS])
      send({ op: 'ai-status', requestId: 'first' })
      send({ op: 'ai-status', requestId: 'second' })
      await settle()

      expect(vault.written).toEqual([])
      expect(notices()).toEqual([CHOOSE, CHOOSE])
    })

    test('a request without a usable requestId is still ignored', async () => {
      const warned = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
      const { vault, send } = setUp([TASK, LOG, LOGS])
      send({ op: 'ai-status', requestId: '../escape' })
      await settle()

      expect(vault.written).toEqual([])
      expect(notices()).toEqual([])
      expect(warned).toHaveBeenCalledWith('[AiRequest] Ignored a request without a valid requestId', 'ai-status')
      warned.mockRestore()
    })
  })

  test('with only the task folder left to choose, the answer says it failed', async () => {
    const { vault, startAiTaskForRequest, send } = setUp([TASK, 'TaskChute/Tasks/Other.md', LOG])
    send({ op: 'start-ai', taskId: 'task-1', requestId: 'req-1' })
    await settle()

    expect(startAiTaskForRequest).not.toHaveBeenCalled()
    expect(vault.answers()).toMatchObject([{ requestId: 'req-1', ok: false, reason: 'internal_error' }])
    expect(notices()).toEqual([])
  })
})
