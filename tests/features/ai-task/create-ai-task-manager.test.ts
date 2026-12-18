import { createHash } from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import { join } from 'path'

import { createAiTaskManager, type AiTaskPluginLike } from '@/features/ai-task'
import { AI_RUN_SESSION_STATE_STORAGE_KEY } from '@/features/ai-task/services/AiRunSessionStateStore'
import type { TaskChuteSettings } from '@/types'
import { createFakeLicenseManager } from '../license/fakeLicenseManager'

type FactoryModule = typeof import('@/features/ai-task')

function makePlugin(settings: Partial<TaskChuteSettings> = {}): AiTaskPluginLike {
  return {
    app: {
      vault: {},
      metadataCache: {},
      fileManager: {},
    },
    settings: {
      aiTaskEnabled: true,
      aiTaskLogRetentionDays: 30,
      ...settings,
    } as TaskChuteSettings,
    pathManager: {
      getTaskFolderPath: () => 'TaskChute/Task',
      getProjectFolderPath: () => null,
      getLogDataPath: () => 'TaskChute/Log',
      getReviewDataPath: () => 'TaskChute/Review',
      ensureFolderExists: async () => undefined,
      getLogYearPath: (year: string | number) => `TaskChute/Log/${year}`,
      ensureYearFolder: async (year: string | number) => `TaskChute/Log/${year}`,
      validatePath: () => ({ valid: true }),
      getAiLogsPath: () => 'TaskChute/AI/Logs',
      getAiLogsMonthPath: (yearMonth: string) => `TaskChute/AI/Logs/${yearMonth}`,
    },
    licenseManager: createFakeLicenseManager(),
    _log: jest.fn(),
  } as unknown as AiTaskPluginLike
}

describe('createAiTaskManager gating', () => {
  test('returns undefined when the AI task feature is disabled', () => {
    const manager = createAiTaskManager(makePlugin({ aiTaskEnabled: false }))
    expect(manager).toBeUndefined()
  })

  test('returns undefined when Platform is unavailable', () => {
    // The shared mock now supplies a desktop Platform, so the defensive path —
    // createAiTaskManager reads Platform?.isDesktop rather than assuming the
    // export exists — needs the absence staged explicitly.
    jest.isolateModules(() => {
      jest.doMock('obsidian', () => ({
        ...jest.requireActual<Record<string, unknown>>('obsidian'),
        Platform: undefined,
      }))
      const mod = require('@/features/ai-task') as FactoryModule
      expect(mod.createAiTaskManager(makePlugin({ aiTaskEnabled: true }))).toBeUndefined()
    })
  })

  test('returns undefined on mobile platforms', () => {
    jest.isolateModules(() => {
      jest.doMock('obsidian', () => ({
        ...jest.requireActual<Record<string, unknown>>('obsidian'),
        Platform: { isDesktop: false, isMobile: true },
      }))
      const mod = require('@/features/ai-task') as FactoryModule
      expect(mod.createAiTaskManager(makePlugin())).toBeUndefined()
    })
  })

  test('returns undefined without an active license, even when enabled on desktop', () => {
    jest.isolateModules(() => {
      jest.doMock('obsidian', () => ({
        ...jest.requireActual<Record<string, unknown>>('obsidian'),
        Platform: { isDesktop: true, isMobile: false },
      }))
      const mod = require('@/features/ai-task') as FactoryModule
      const plugin = makePlugin()
      ;(plugin as { licenseManager?: unknown }).licenseManager = createFakeLicenseManager(false)
      expect(mod.createAiTaskManager(plugin)).toBeUndefined()
    })
  })

  test('returns undefined when no license manager exists at all', () => {
    jest.isolateModules(() => {
      jest.doMock('obsidian', () => ({
        ...jest.requireActual<Record<string, unknown>>('obsidian'),
        Platform: { isDesktop: true, isMobile: false },
      }))
      const mod = require('@/features/ai-task') as FactoryModule
      const plugin = makePlugin()
      delete (plugin as { licenseManager?: unknown }).licenseManager
      // Fails closed: a bootstrap failure must not hand out the paid feature.
      expect(mod.createAiTaskManager(plugin)).toBeUndefined()
    })
  })

  test('creates a manager when enabled on desktop', () => {
    jest.isolateModules(() => {
      jest.doMock('obsidian', () => ({
        ...jest.requireActual<Record<string, unknown>>('obsidian'),
        Platform: { isDesktop: true, isMobile: false },
      }))
      const mod = require('@/features/ai-task') as FactoryModule
      const manager = mod.createAiTaskManager(makePlugin())
      expect(manager).toBeDefined()
      expect(typeof manager?.startRun).toBe('function')
      expect(typeof manager?.dispose).toBe('function')
      manager?.dispose()
    })
  })

  test('constructs the broker client with the same persisted lease retained by the manager', () => {
    jest.isolateModules(() => {
      let constructedOptions: Record<string, unknown> | undefined
      const setLease = jest.fn()
      jest.doMock('obsidian', () => ({
        ...jest.requireActual<Record<string, unknown>>('obsidian'),
        Platform: { isDesktop: true, isMobile: false },
      }))
      jest.doMock(
        '@/features/ai-task/services/TerminalSessionBroker',
        () => ({
          TerminalSessionBrokerClient: class {
            constructor(options: Record<string, unknown>) {
              constructedOptions = options
            }

            setRendererLeaseToken(
              token: string,
              ownerId?: string,
              generation?: number,
            ): Promise<void> {
              setLease(token, ownerId, generation)
              return Promise.resolve()
            }

            detach(): void {}

            shutdown(): Promise<void> {
              return Promise.resolve()
            }
          },
        }),
      )
      const mod = require('@/features/ai-task') as FactoryModule
      const runtimeLease = require(
        '@/features/ai-task/services/AiTaskRuntimeLease'
      ) as typeof import('@/features/ai-task/services/AiTaskRuntimeLease')
      const plugin = makePlugin()
      let persistedGeneration: unknown = 41
      ;(plugin.app.vault as unknown as Record<string, unknown>)['adapter'] = {
        getBasePath: () => '/vault',
      }
      ;(plugin.app as unknown as Record<string, unknown>)['loadLocalStorage'] =
        (key: string) =>
          key ===
          runtimeLease.AI_TASK_TERMINAL_RENDERER_LEASE_GENERATION_STORAGE_KEY
            ? persistedGeneration
            : undefined
      ;(plugin.app as unknown as Record<string, unknown>)['saveLocalStorage'] =
        (key: string, value: unknown) => {
          if (
            key ===
            runtimeLease.AI_TASK_TERMINAL_RENDERER_LEASE_GENERATION_STORAGE_KEY
          ) {
            persistedGeneration = value
          }
        }

      const created = mod.createAiTaskManager(plugin)
      expect(created).toBeDefined()
      const retainedIdentity =
        runtimeLease.getAiTaskRuntimeTerminalLeaseIdentity(
          created as NonNullable<typeof created>,
        )
      expect(retainedIdentity).toBeDefined()
      expect(constructedOptions).toMatchObject({
        rendererLeaseToken: retainedIdentity?.token,
        rendererLeaseOwnerId: retainedIdentity?.ownerId,
        rendererLeaseGeneration: retainedIdentity?.generation,
      })
      expect(setLease).toHaveBeenCalledWith(
        retainedIdentity?.token,
        retainedIdentity?.ownerId,
        retainedIdentity?.generation,
      )
      expect(persistedGeneration).toBe(retainedIdentity?.generation)

      runtimeLease.forgetRetainedAiTaskManager(
        created as NonNullable<typeof created>,
      )
      created?.dispose()
    })
  })

  // LEV-404: Windows terminals live in the broker when Node.js is there to run it.
  test.each([
    ['a Node.js is found', ['C:\\Program Files\\nodejs\\node.exe'], 'BrokerTerminalDispatcher'],
    ['no Node.js is found', [], 'TerminalDispatcher'],
  ])('on Windows, when %s, terminals use the %s', (_label, nodes, expected) => {
    jest.isolateModules(() => {
      jest.doMock('obsidian', () => ({
        ...jest.requireActual<Record<string, unknown>>('obsidian'),
        Platform: { isDesktop: true, isMobile: false },
      }))
      jest.doMock('@/features/ai-task/services/NodeProcessGateway', () => {
        const actual = jest.requireActual<
          typeof import('@/features/ai-task/services/NodeProcessGateway')
        >('@/features/ai-task/services/NodeProcessGateway')
        class WindowsGateway extends actual.NodeProcessGateway {
          getPtyTransport() {
            return 'conpty' as const
          }
          isPtySupported() {
            // The ConPTY probe has not run yet when the manager is built.
            return false
          }
        }
        return { ...actual, NodeProcessGateway: WindowsGateway }
      })
      const locateNodeOnDisk = jest.fn(() => nodes)
      jest.doMock('@/features/ai-task/services/TerminalSessionBroker', () => ({
        locateNodeOnDisk,
        TerminalSessionBrokerClient: class {
          setRendererLeaseToken(): Promise<void> {
            return Promise.resolve()
          }
          detach(): void {}
          shutdown(): Promise<void> {
            return Promise.resolve()
          }
        },
      }))
      const mod = require('@/features/ai-task') as FactoryModule
      const runtimeLease = require(
        '@/features/ai-task/services/AiTaskRuntimeLease'
      ) as typeof import('@/features/ai-task/services/AiTaskRuntimeLease')
      const plugin = makePlugin()
      ;(plugin.app.vault as unknown as Record<string, unknown>)['adapter'] = {
        getBasePath: () => 'C:\\vault',
      }

      const created = mod.createAiTaskManager(plugin)
      const dispatcher = (
        created as unknown as { deps: { terminal: { dispatcher: object } } }
      ).deps.terminal.dispatcher

      expect(locateNodeOnDisk).toHaveBeenCalled()
      expect(dispatcher.constructor.name).toBe(expected)
      runtimeLease.forgetRetainedAiTaskManager(created as NonNullable<typeof created>)
      created?.dispose()
    })
  })

  // LEV-390: the manager asks this device's approvals before every spawn.
  test("wires the working-folder check to this device's approvals", () => {
    jest.isolateModules(() => {
      jest.doMock('obsidian', () => ({
        ...jest.requireActual<Record<string, unknown>>('obsidian'),
        Platform: { isDesktop: true, isMobile: false },
      }))
      const mod = require('@/features/ai-task') as FactoryModule
      const runtimeLease = require(
        '@/features/ai-task/services/AiTaskRuntimeLease'
      ) as typeof import('@/features/ai-task/services/AiTaskRuntimeLease')
      const plugin = makePlugin()
      const storage = new Map<string, unknown>()
      ;(plugin.app.vault as unknown as Record<string, unknown>)['adapter'] = {
        getBasePath: () => '/vault',
      }
      ;(plugin.app as unknown as Record<string, unknown>)['loadLocalStorage'] = (key: string) =>
        storage.get(key)
      ;(plugin.app as unknown as Record<string, unknown>)['saveLocalStorage'] = (
        key: string,
        value: unknown,
      ) => {
        storage.set(key, value)
      }

      const created = mod.createAiTaskManager(plugin)
      const check = (created as unknown as {
        deps: { isWorkingFolderAllowed?: (run: { cwd?: string; cwdIsVault: boolean; trust: boolean }) => boolean }
      }).deps.isWorkingFolderAllowed
      expect(check).toBeDefined()
      const elsewhere = { cwd: '/Users/me/x', cwdIsVault: false, trust: false }
      expect(check?.(elsewhere)).toBe(false)
      expect(check?.({ cwd: '/vault', cwdIsVault: true, trust: false })).toBe(true)
      storage.set('taskchute-plus-ai-approved-folders', ['/Users/me/x'])
      expect(check?.(elsewhere)).toBe(true)

      runtimeLease.forgetRetainedAiTaskManager(created as NonNullable<typeof created>)
      created?.dispose()
    })
  })

  test('wires the lookup of a renamed task note to the task folder (LEV-562)', () => {
    jest.isolateModules(() => {
      jest.doMock('obsidian', () => ({
        ...jest.requireActual<Record<string, unknown>>('obsidian'),
        Platform: { isDesktop: true, isMobile: false },
      }))
      const mod = require('@/features/ai-task') as FactoryModule
      const plugin = makePlugin()
      const note = { path: 'TaskChute/Task/Renamed.md' }
      Object.assign(plugin.app, {
        vault: {
          getAbstractFileByPath: (path: string) =>
            path === 'TaskChute/Task' ? { path, children: [note] } : path === note.path ? note : null,
        },
        metadataCache: { getFileCache: () => ({ frontmatter: { taskId: 'tc-task-1' } }) },
      })
      const manager = mod.createAiTaskManager(plugin)
      const { deps } = manager as unknown as {
        deps: { isOwnedByTaskNote(owner: { taskPath: string; taskId?: string }, taskPath: string): boolean }
      }
      const owner = { taskPath: 'TaskChute/Task/Report.md', taskId: 'tc-task-1' }

      expect(deps.isOwnedByTaskNote(owner, note.path)).toBe(true)
      expect(deps.isOwnedByTaskNote({ ...owner, taskId: 'tc-task-2' }, note.path)).toBe(false)
      manager?.dispose()
    })
  })

  test('returns undefined when the path manager lacks AI log paths', () => {
    jest.isolateModules(() => {
      jest.doMock('obsidian', () => ({
        ...jest.requireActual<Record<string, unknown>>('obsidian'),
        Platform: { isDesktop: true, isMobile: false },
      }))
      const mod = require('@/features/ai-task') as FactoryModule
      const plugin = makePlugin()
      delete (plugin.pathManager as Record<string, unknown>)['getAiLogsPath']
      expect(mod.createAiTaskManager(plugin)).toBeUndefined()
    })
  })
})

// LEV-595: the plugin keeps live terminals in a file beside localStorage, one
// per vault and Obsidian profile (app.appId), in the temporary directory.
describe('createAiTaskManager and the file of live terminals', () => {
  let dir: string
  let vault: string
  const written: string[] = []

  beforeEach(() => {
    dir = fs.mkdtempSync(join(os.tmpdir(), 'taskchute-create-'))
    vault = join(dir, 'vault')
    fs.mkdirSync(vault)
  })

  afterEach(() => {
    for (const file of written.splice(0)) fs.rmSync(file, { force: true })
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  /** Where a profile's live terminals are, worked out here as well. */
  function fileOf(appId: string): string {
    const mark = createHash('sha256').update(`taskchute-plus:${vault}\n${appId}`).digest('hex').slice(0, 24)
    return join(os.tmpdir(), `taskchute-plus-ai-terminals-${mark}.json`)
  }

  function liveTerminal(runId: string): string {
    const record = {
      id: runId,
      taskPath: 'TaskChute/Task/AI.md',
      taskName: 'AI',
      host: 'claude',
      status: 'running',
      mode: 'terminal',
      startedAt: 1_000,
      terminalSessionId: runId,
      events: [],
    }
    return JSON.stringify({ version: 1, runs: [{ record, extraArgs: [] }] })
  }

  function keepLiveTerminal(appId: string, runId: string): void {
    fs.writeFileSync(fileOf(appId), liveTerminal(runId), { mode: 0o600 })
  }

  /**
   * The status the manager of this profile gives the run, or undefined when it
   * does not know it. `localStorage` is what the profile's localStorage holds.
   */
  function statusInProfile(appId: string, runId: string, localStorage?: string): string | undefined {
    written.push(fileOf(appId))
    let status: string | undefined
    jest.isolateModules(() => {
      jest.doMock('obsidian', () => ({
        ...jest.requireActual<Record<string, unknown>>('obsidian'),
        Platform: { isDesktop: true, isMobile: false },
      }))
      jest.doMock('@/features/ai-task/services/TerminalSessionBroker', () => ({
        ...jest.requireActual<Record<string, unknown>>('@/features/ai-task/services/TerminalSessionBroker'),
        TerminalSessionBrokerClient: class {
          setRendererLeaseToken(): Promise<void> {
            return Promise.resolve()
          }
          attach(): void {}
          detach(): void {}
          shutdown(): Promise<void> {
            return Promise.resolve()
          }
        },
      }))
      const mod = require('@/features/ai-task') as FactoryModule
      const runtimeLease = require(
        '@/features/ai-task/services/AiTaskRuntimeLease'
      ) as typeof import('@/features/ai-task/services/AiTaskRuntimeLease')
      const plugin = makePlugin()
      const app = plugin.app as unknown as Record<string, unknown>
      ;(app.vault as Record<string, unknown>)['adapter'] = { getBasePath: () => vault }
      app['appId'] = appId
      app['loadLocalStorage'] = (key: string) =>
        key === AI_RUN_SESSION_STATE_STORAGE_KEY && localStorage ? JSON.parse(localStorage) : undefined
      app['saveLocalStorage'] = () => undefined
      const manager = mod.createAiTaskManager(plugin)
      status = manager?.getRun(runId)?.status
      if (manager) runtimeLease.forgetRetainedAiTaskManager(manager)
      manager?.dispose()
    })
    return status
  }

  test('a terminal the file of this profile names comes back, though localStorage never had it', () => {
    keepLiveTerminal('profile-a', 'run-a')

    expect(statusInProfile('profile-a', 'run-a')).toBe('running')
  })

  test('another Obsidian profile on the same vault has a file of its own', () => {
    // Profile A only has the terminal in localStorage; its manager writes the file.
    expect(statusInProfile('profile-a', 'run-a', liveTerminal('run-a'))).toBe('running')
    expect(fs.existsSync(fileOf('profile-a'))).toBe(true)

    expect(statusInProfile('profile-b', 'run-a')).toBeUndefined()
  })
})
