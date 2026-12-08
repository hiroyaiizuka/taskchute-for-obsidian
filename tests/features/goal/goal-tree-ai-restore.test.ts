import type { WorkspaceLeaf } from 'obsidian'
import { GOAL_TREE_RUNS_STORAGE_KEY, GoalTreeView } from '@/features/goal/ui/GoalTreeView'
import type { TaskChutePluginLike } from '@/types'

const openRun = jest.fn()
const mount = jest.fn()
const unmount = jest.fn()
jest.mock('@/features/ai-task/ui/AiRunPaneController', () => ({
  AiRunPaneController: jest.fn().mockImplementation(() => ({ mount, openRun, unmount })),
}))

type Listener = (record: { id: string; status: string; viewClosed?: boolean }) => void

function setup(stored: unknown, runs: Record<string, { viewClosed?: boolean; parentRunId?: string }>) {
  const storage = new Map<string, unknown>([[GOAL_TREE_RUNS_STORAGE_KEY, stored]])
  const listeners: Listener[] = []
  const manager = {
    getRun: (id: string) => (runs[id] ? { id, status: 'running', ...runs[id] } : undefined),
    getRuns: () => Object.entries(runs).map(([id, run]) => ({ id, status: 'running', ...run })),
    onChange: (listener: Listener) => {
      listeners.push(listener)
      return () => undefined
    },
  }
  const app = {
    loadLocalStorage: (key: string) => storage.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) => storage.set(key, value),
    workspace: { on: jest.fn(), onLayoutReady: (cb: () => void) => cb() },
    vault: { on: jest.fn() },
    metadataCache: { on: jest.fn() },
  }
  const plugin = {
    app,
    aiTaskManager: manager,
    settings: { goalFeatureEnabled: true, goalsFolder: 'Goals' },
  } as unknown as TaskChutePluginLike
  const leaf = { app } as unknown as WorkspaceLeaf
  const view = new GoalTreeView(leaf, plugin)
  // The ItemView mock puts its own onOpen and elements on the instance.
  Object.assign(view, {
    app,
    leaf,
    containerEl: document.createElement('div'),
    contentEl: document.createElement('div'),
    onOpen: GoalTreeView.prototype.onOpen,
    onClose: GoalTreeView.prototype.onClose,
  })
  jest.spyOn(view, 'refresh').mockImplementation(() => undefined)
  jest.spyOn(view as unknown as { registerEvent: () => void }, 'registerEvent').mockImplementation(() => undefined)
  return { view, storage, listeners, plugin }
}

describe('GoalTreeView keeps its AI sessions across a restart', () => {
  beforeEach(() => {
    openRun.mockClear()
    mount.mockClear()
    unmount.mockClear()
  })

  test('shows the sessions it had again when it opens, dropping the ones the manager no longer has', async () => {
    const { view, storage } = setup(['gone', 'a', 'b'], { a: {}, b: {} })
    await view.onOpen()
    expect(mount).toHaveBeenCalledTimes(1)
    expect(openRun).toHaveBeenCalledWith('b')
    expect(storage.get(GOAL_TREE_RUNS_STORAGE_KEY)).toEqual(['a', 'b'])
  })

  test('makes no pane when it had no sessions', async () => {
    const { view } = setup(null, {})
    await view.onOpen()
    expect(mount).not.toHaveBeenCalled()
  })

  test('a session whose own tab was closed brings back the terminals opened beside it', async () => {
    const { view, storage } = setup(['owner'], { owner: { viewClosed: true }, shell: { parentRunId: 'owner' } })
    await view.onOpen()
    expect(openRun).toHaveBeenCalledWith('shell')
    expect(storage.get(GOAL_TREE_RUNS_STORAGE_KEY)).toEqual(['owner'])
  })

  test('no open session is dropped, however many were opened', async () => {
    const ids = Array.from({ length: 20 }, (_, n) => `r${n}`)
    const { view, storage } = setup([], Object.fromEntries(ids.map((id) => [id, {}])))
    await view.onOpen()
    ids.forEach((id) => view.showAgentRun(id))
    expect(storage.get(GOAL_TREE_RUNS_STORAGE_KEY)).toEqual(ids)
  })

  test('remembers a session it is asked to show', async () => {
    const { view, storage } = setup(['a'], { a: {}, c: {} })
    await view.onOpen()
    view.showAgentRun('c')
    expect(storage.get(GOAL_TREE_RUNS_STORAGE_KEY)).toEqual(['a', 'c'])
  })

  test('a closed view mounts no pane when the layout becomes ready late', async () => {
    const { view } = setup(['a'], { a: {} })
    let ready: (() => void) | null = null
    ;(view as unknown as { app: { workspace: { onLayoutReady: (cb: () => void) => void } } }).app.workspace.onLayoutReady = (cb) => {
      ready = cb
    }
    await view.onOpen()
    await view.onClose()
    ready!()
    expect(mount).not.toHaveBeenCalled()
  })

  test('the sessions come back once AI is turned on after the view opened', async () => {
    const { view, plugin } = setup(['a'], { a: {} }) as ReturnType<typeof setup> & { plugin: { aiTaskManager?: unknown } }
    const manager = plugin.aiTaskManager
    plugin.aiTaskManager = undefined
    await view.onOpen()
    expect(mount).not.toHaveBeenCalled()
    plugin.aiTaskManager = manager
    view.onAiTaskSettingsChanged()
    expect(openRun).toHaveBeenCalledWith('a')
  })

  test('turning AI off takes the pane away, and turning it on brings the sessions back', async () => {
    const { view, plugin, storage } = setup(['a'], { a: {} }) as ReturnType<typeof setup> & { plugin: { aiTaskManager?: unknown } }
    await view.onOpen()
    expect(mount).toHaveBeenCalledTimes(1)
    const manager = plugin.aiTaskManager
    plugin.aiTaskManager = undefined
    view.onAiTaskSettingsChanged()
    expect(unmount).toHaveBeenCalledTimes(1)
    expect(storage.get(GOAL_TREE_RUNS_STORAGE_KEY)).toEqual(['a'])
    plugin.aiTaskManager = manager
    openRun.mockClear()
    view.onAiTaskSettingsChanged()
    expect(mount).toHaveBeenCalledTimes(2)
    expect(openRun).toHaveBeenCalledWith('a')
  })
})
