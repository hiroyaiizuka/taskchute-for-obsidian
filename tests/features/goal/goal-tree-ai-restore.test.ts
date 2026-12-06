import type { WorkspaceLeaf } from 'obsidian'
import { GOAL_TREE_RUNS_STORAGE_KEY, GoalTreeView } from '@/features/goal/ui/GoalTreeView'
import type { TaskChutePluginLike } from '@/types'

const openRun = jest.fn()
const mount = jest.fn()
jest.mock('@/features/ai-task/ui/AiRunPaneController', () => ({
  AiRunPaneController: jest.fn().mockImplementation(() => ({ mount, openRun, unmount: jest.fn() })),
}))

type Listener = (record: { id: string; status: string; viewClosed?: boolean }) => void

function setup(stored: unknown, runs: Record<string, { viewClosed?: boolean }>) {
  const storage = new Map<string, unknown>([[GOAL_TREE_RUNS_STORAGE_KEY, stored]])
  const listeners: Listener[] = []
  const manager = {
    getRun: (id: string) => (runs[id] ? { id, status: 'running', ...runs[id] } : undefined),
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
  })
  jest.spyOn(view, 'refresh').mockImplementation(() => undefined)
  jest.spyOn(view as unknown as { registerEvent: () => void }, 'registerEvent').mockImplementation(() => undefined)
  return { view, storage, listeners }
}

describe('GoalTreeView keeps its AI sessions across a restart', () => {
  beforeEach(() => {
    openRun.mockClear()
    mount.mockClear()
  })

  test('shows the sessions it had again when it opens, dropping the ones that are gone', async () => {
    const { view, storage } = setup(['gone', 'closed', 'a', 'b'], { a: {}, b: {}, closed: { viewClosed: true } })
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

  test('forgets a session only when its tab is closed', async () => {
    const { view, storage, listeners } = setup(['a', 'b'], { a: {}, b: {} })
    await view.onOpen()
    listeners.forEach((listener) => listener({ id: 'a', status: 'running' }))
    expect(storage.get(GOAL_TREE_RUNS_STORAGE_KEY)).toEqual(['a', 'b'])
    listeners.forEach((listener) => listener({ id: 'a', status: 'running', viewClosed: true }))
    expect(storage.get(GOAL_TREE_RUNS_STORAGE_KEY)).toEqual(['b'])
  })

  test('remembers a session it is asked to show', async () => {
    const { view, storage } = setup(['a'], { a: {}, c: {} })
    await view.onOpen()
    view.showAgentRun('c')
    expect(storage.get(GOAL_TREE_RUNS_STORAGE_KEY)).toEqual(['a', 'c'])
  })
})
