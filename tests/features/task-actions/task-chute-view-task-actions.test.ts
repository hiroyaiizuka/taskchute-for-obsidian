/**
 * When a task's actions run (LEV-338): after the user's own successful start
 * only — not after a refused start, and not when the start mirrors a linked
 * AI routine (AiTaskLinkSync).
 */
import { TFile, WorkspaceLeaf } from 'obsidian'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { TaskChutePluginLike, TaskInstance } from '@/types'
import { FakeWorkspace, Tabs } from './fakeWorkspace'

function createPluginStub(): TaskChutePluginLike {
  return {
    app: {
      vault: {
        getAbstractFileByPath: jest.fn(() => null),
        getMarkdownFiles: jest.fn(() => []),
        getFiles: jest.fn(() => []),
        read: jest.fn(async () => ''),
        modify: jest.fn(),
        create: jest.fn(),
        on: jest.fn(() => ({ detach: jest.fn() })),
        adapter: {
          stat: jest.fn(async () => ({ ctime: Date.now(), mtime: Date.now() })),
          exists: jest.fn(async () => false),
          read: jest.fn(async () => '{}'),
          write: jest.fn(),
          mkdir: jest.fn(),
        },
      },
      metadataCache: {
        getFileCache: jest.fn(() => null),
      },
      workspace: {
        openLinkText: jest.fn(),
      },
      setting: {
        open: jest.fn(),
        openTabById: jest.fn(),
      },
      commands: {
        commands: {},
        executeCommandById: jest.fn(),
      },
    },
    settings: {
      slotKeys: {},
      useOrderBasedSort: true,
      taskFolderPath: 'TASKS',
      projectFolderPath: 'PROJECTS',
      logDataPath: 'LOGS',
      reviewDataPath: 'REVIEWS',
      aiRobotButtonEnabled: false,
      aiTaskEnabled: true,
    },
    saveSettings: jest.fn(),
    pathManager: {
      getTaskFolderPath: () => 'TASKS',
      getProjectFolderPath: () => 'PROJECTS',
      getLogDataPath: () => 'LOGS',
      getReviewDataPath: () => 'REVIEWS',
      ensureFolderExists: jest.fn(),
      getLogYearPath: (year: string | number) => `${year}`,
      ensureYearFolder: jest.fn(async (year: string | number) => `${year}`),
      validatePath: () => ({ valid: true }),
    },
    dayStateService: {
      loadDay: jest.fn(async () => ({
        hiddenRoutines: [],
        deletedInstances: [],
        duplicatedInstances: [],
        slotOverrides: {},
        orders: {},
      })),
      saveDay: jest.fn(async () => undefined),
      consumeLocalStateWrite: jest.fn(() => false),
    },
    routineAliasService: {
      getRouteNameFromAlias: jest.fn((name: string) => name),
      loadAliases: jest.fn().mockResolvedValue({}),
    },
    manifest: {
      id: 'taskchute-plus',
    },
    _notify: jest.fn(),
  } as unknown as TaskChutePluginLike
}

function createView(
  plugin = createPluginStub(),
  leaf = { containerEl: document.createElement('div') } as unknown as WorkspaceLeaf,
) {
  const view = new TaskChuteView(leaf, plugin)
  view.containerEl = document.createElement('div')
  view.renderTaskList = jest.fn()
  const startInstance = jest.fn(async (inst: TaskInstance) => {
    inst.state = 'running'
    return true
  })
  ;(view as unknown as { taskExecutionService: unknown }).taskExecutionService = {
    startInstance,
    stopInstance: jest.fn(async () => true),
  }
  return { view, startInstance }
}

function humanTask(frontmatter: Record<string, unknown>): TaskInstance {
  const file = new TFile()
  file.path = 'TASKS/Stand-up.md'
  file.basename = 'Stand-up'
  return {
    task: { file, frontmatter, path: file.path, name: 'Stand-up' },
    instanceId: 'human-1',
    state: 'idle',
    slotKey: 'none',
  }
}

const ACTIONS = { task_actions: [{ type: 'open_url', url: 'https://zoom.us/j/1' }] }

describe('TaskChuteView task actions', () => {
  let open: jest.SpyInstance

  beforeEach(() => {
    open = jest.spyOn(window, 'open').mockImplementation(() => null)
  })

  afterEach(() => {
    open.mockRestore()
  })

  test('a started task opens its URL once', async () => {
    const { view } = createView()
    const inst = humanTask(ACTIONS)
    view.taskInstances = [inst]
    await view.startInstance(inst)
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith('https://zoom.us/j/1')
  })

  test('a refused start runs nothing', async () => {
    const { view, startInstance } = createView()
    startInstance.mockResolvedValue(false)
    const inst = humanTask(ACTIONS)
    view.taskInstances = [inst]
    await view.startInstance(inst)
    expect(open).not.toHaveBeenCalled()
  })

  test('a start mirrored from a linked AI routine runs nothing', async () => {
    const { view } = createView()
    const inst = humanTask(ACTIONS)
    view.taskInstances = [inst]
    const sync = (view as unknown as { aiTaskLinkSync: { isSyncing: (i: TaskInstance) => boolean } })
      .aiTaskLinkSync
    sync.isSyncing = (candidate) => candidate === inst
    await view.startInstance(inst)
    expect(open).not.toHaveBeenCalled()
  })

  test('a URL set to open to the right goes beside the view the task was started in', async () => {
    const workspace = new FakeWorkspace()
    const [other, pressed] = [workspace.leaf('list 1'), workspace.leaf('list 2')]
    workspace.rootSplit.insert(0, new Tabs([other]))
    const popout = workspace.popout([new Tabs([pressed])])
    const plugin = createPluginStub()
    Object.assign(plugin.app, {
      workspace,
      internalPlugins: { getPluginById: () => ({ enabled: true }) },
    })
    const { view } = createView(plugin, pressed as unknown as WorkspaceLeaf)
    const inst = humanTask({ task_actions: [{ type: 'open_url', url: 'https://a.example/', open_in: 'right' }] })
    view.taskInstances = [inst]
    await view.startInstance(inst)
    await workspace.settled()
    expect(workspace.shown()).toBe('list 1*')
    expect(workspace.shown(popout)).toBe('list 2* | https://a.example/*')
  })

  test('each new start runs the actions again', async () => {
    const { view } = createView()
    const inst = humanTask(ACTIONS)
    view.taskInstances = [inst]
    await view.startInstance(inst)
    inst.state = 'idle'
    await view.startInstance(inst)
    expect(open).toHaveBeenCalledTimes(2)
  })
})
