import { TaskChuteViewController } from '@/app/taskchute/TaskChuteViewController'
import { VIEW_TYPE_TASKCHUTE } from '@/types'

import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { TaskChutePluginLike } from '@/types'

const STARTED_RUN = {
  runId: 'ai-run-ambient-1',
  path: 'TaskChute/Task/Ambient.md',
  instanceId: 'ambient-instance-1',
  startTime: new Date(2026, 6, 15, 8, 0, 0, 123).getTime(),
  slotKey: '8:00-12:00',
  originalSlotKey: 'none',
}

type MockLeaf = {
  view?: {
    getViewType?: () => string
    syncAmbientAiTaskRuns?: jest.Mock
  }
  setViewState?: jest.Mock<Promise<void>, [unknown]>
  detach?: jest.Mock
}

function createPlugin({
  activeLeaf,
  taskChuteLeaves,
}: {
  activeLeaf: MockLeaf | null
  taskChuteLeaves: MockLeaf[]
}): TaskChutePluginLike {
  return {
    app: {
      workspace: {
        getMostRecentLeaf: jest.fn().mockReturnValue(activeLeaf),
        getLeavesOfType: jest.fn().mockReturnValue(taskChuteLeaves),
      },
    },
  } as unknown as TaskChutePluginLike
}

describe('TaskChuteViewController isViewActive', () => {
  test('returns true when active leaf is TaskChute view', () => {
    const taskChuteLeaf: MockLeaf = {
      view: { getViewType: () => VIEW_TYPE_TASKCHUTE },
    }
    const plugin = createPlugin({
      activeLeaf: taskChuteLeaf,
      taskChuteLeaves: [taskChuteLeaf],
    })

    const controller = new TaskChuteViewController(plugin)

    expect(controller.isViewActive()).toBe(true)
  })

  test('returns false when TaskChute exists only in background leaf', () => {
    const taskChuteLeaf: MockLeaf = {
      view: { getViewType: () => VIEW_TYPE_TASKCHUTE },
    }
    const markdownLeaf: MockLeaf = {
      view: { getViewType: () => 'markdown' },
    }
    const plugin = createPlugin({
      activeLeaf: markdownLeaf,
      taskChuteLeaves: [taskChuteLeaf],
    })

    const controller = new TaskChuteViewController(plugin)

    expect(controller.isViewActive()).toBe(false)
  })
})

describe('TaskChuteViewController activateView', () => {
  // LEV-410: revealLeaf only brings the tab to the front. Without
  // setActiveLeaf the hidden tab the user came from stays current, and the
  // next note they open lands there, out of sight.
  test('returning to an existing TaskChute leaf brings it forward and makes it current', async () => {
    const taskChuteLeaf: MockLeaf = {
      view: { getViewType: () => VIEW_TYPE_TASKCHUTE },
    }
    const calls: string[] = []
    const revealLeaf = jest.fn(async () => {
      calls.push('reveal')
    })
    const setActiveLeaf = jest.fn(() => {
      calls.push('activate')
    })
    const getLeaf = jest.fn()
    const plugin = {
      app: {
        workspace: {
          getLeavesOfType: jest.fn(() => [taskChuteLeaf]),
          getLeaf,
          revealLeaf,
          setActiveLeaf,
        },
      },
    } as unknown as TaskChutePluginLike

    await new TaskChuteViewController(plugin).activateView()

    expect(revealLeaf).toHaveBeenCalledWith(taskChuteLeaf)
    expect(setActiveLeaf).toHaveBeenCalledWith(taskChuteLeaf, { focus: true })
    expect(calls).toEqual(['reveal', 'activate'])
    expect(getLeaf).not.toHaveBeenCalled()
  })

  test('a newly opened TaskChute leaf is also made current', async () => {
    const newLeaf: MockLeaf = { setViewState: jest.fn().mockResolvedValue(undefined) }
    const setActiveLeaf = jest.fn()
    const plugin = {
      app: {
        workspace: {
          getLeavesOfType: jest.fn(() => []),
          getLeaf: jest.fn(() => newLeaf),
          revealLeaf: jest.fn(async () => undefined),
          setActiveLeaf,
        },
      },
    } as unknown as TaskChutePluginLike

    await new TaskChuteViewController(plugin).activateView()

    expect(newLeaf.setViewState).toHaveBeenCalledWith({ type: VIEW_TYPE_TASKCHUTE, active: true })
    expect(setActiveLeaf).toHaveBeenCalledWith(newLeaf, { focus: true })
  })

  // LEV-757: the rows are read while the tab opens. The user may have gone to
  // another screen by then, and today's list must not come back over it.
  test('a screen opened while the list is still loading stays in front', async () => {
    let front: unknown = null
    let finishLoading = (): void => undefined
    const newLeaf: MockLeaf = {
      setViewState: jest.fn<Promise<void>, [unknown]>(() => new Promise((resolve) => { finishLoading = resolve })),
    }
    const plugin = {
      app: {
        workspace: {
          getLeavesOfType: jest.fn(() => []),
          getLeaf: jest.fn(() => newLeaf),
          revealLeaf: jest.fn(async (leaf: unknown) => { front = leaf }),
          setActiveLeaf: jest.fn((leaf: unknown) => { front = leaf }),
        },
      },
    } as unknown as TaskChutePluginLike

    const opening = new TaskChuteViewController(plugin).activateView()
    await new Promise((resolve) => window.setTimeout(resolve, 0))
    const otherScreen = {}
    front = otherScreen
    finishLoading()
    await opening

    expect(front).toBe(otherScreen)
  })

  test('background mode leaves the current leaf alone', async () => {
    const taskChuteLeaf: MockLeaf = {
      view: { getViewType: () => VIEW_TYPE_TASKCHUTE },
    }
    const setActiveLeaf = jest.fn()
    const plugin = {
      app: {
        workspace: {
          getLeavesOfType: jest.fn(() => [taskChuteLeaf]),
          revealLeaf: jest.fn(async () => undefined),
          setActiveLeaf,
        },
      },
    } as unknown as TaskChutePluginLike

    await new TaskChuteViewController(plugin).activateView({ reveal: false })

    expect(setActiveLeaf).not.toHaveBeenCalled()
  })
})

describe('TaskChuteViewController background activation', () => {
  test('creates a non-active tab without revealing it for Ambient execution', async () => {
    const backgroundLeaf: MockLeaf = {
      setViewState: jest.fn().mockResolvedValue(undefined),
    }
    const getLeaf = jest.fn(() => backgroundLeaf)
    const revealLeaf = jest.fn(async () => undefined)
    const plugin = {
      app: {
        workspace: {
          getMostRecentLeaf: jest.fn(() => null),
          getLeavesOfType: jest.fn(() => []),
          getLeaf,
          revealLeaf,
        },
      },
    } as unknown as TaskChutePluginLike

    const controller = new TaskChuteViewController(plugin)
    await controller.activateView({ reveal: false })

    expect(getLeaf).toHaveBeenCalledWith('tab')
    expect(backgroundLeaf.setViewState).toHaveBeenCalledWith({
      type: VIEW_TYPE_TASKCHUTE,
      active: false,
    })
    expect(revealLeaf).not.toHaveBeenCalled()
  })

  test('does not reveal an existing TaskChute leaf in background mode', async () => {
    const taskChuteLeaf: MockLeaf = {
      view: { getViewType: () => VIEW_TYPE_TASKCHUTE },
    }
    const revealLeaf = jest.fn(async () => undefined)
    const plugin = {
      app: {
        workspace: {
          getMostRecentLeaf: jest.fn(() => null),
          getLeavesOfType: jest.fn(() => [taskChuteLeaf]),
          revealLeaf,
        },
      },
    } as unknown as TaskChutePluginLike

    const controller = new TaskChuteViewController(plugin)
    await controller.activateView({ reveal: false })

    expect(revealLeaf).not.toHaveBeenCalled()
  })

  test('creates and closes an isolated background view for Ambient execution', async () => {
    const view = {
      getViewType: () => VIEW_TYPE_TASKCHUTE,
      runDueAmbientAiTasks: jest.fn(),
    }
    const backgroundLeaf: MockLeaf = {
      view,
      setViewState: jest.fn().mockResolvedValue(undefined),
      detach: jest.fn(),
    }
    const plugin = {
      app: {
        workspace: {
          getMostRecentLeaf: jest.fn(() => null),
          getLeaf: jest.fn(() => backgroundLeaf),
          revealLeaf: jest.fn(async () => undefined),
        },
      },
    } as unknown as TaskChutePluginLike

    const controller = new TaskChuteViewController(plugin)
    const session = await controller.createBackgroundView([
      'runDueAmbientAiTasks',
    ])

    expect(session?.view).toBe(view)
    expect(backgroundLeaf.setViewState).toHaveBeenCalledWith({
      type: VIEW_TYPE_TASKCHUTE,
      active: false,
    })
    expect(backgroundLeaf.detach).not.toHaveBeenCalled()

    session?.close()
    session?.close()
    expect(backgroundLeaf.detach).toHaveBeenCalledTimes(1)
  })

  // LEV-689: a tab made for the background view came to the front and took the
  // keyboard from the note the person was typing in.
  describe('out of sight', () => {
    const methods: Array<keyof TaskChuteView> = ['runDueAmbientAiTasks']
    const standIn = { getViewType: () => VIEW_TYPE_TASKCHUTE }

    function openOutOfSight(options: { deferred?: boolean; userLeaves?: MockLeaf[] } = {}) {
      const view = { ...standIn, runDueAmbientAiTasks: jest.fn(), syncAmbientAiTaskRuns: jest.fn() }
      const leaf = {
        view: options.deferred ? standIn : view,
        isDeferred: options.deferred === true,
        loadIfDeferred: jest.fn(async () => {
          leaf.view = view
          leaf.isDeferred = false
        }),
        setViewState: jest.fn().mockResolvedValue(undefined),
        detach: jest.fn(),
      }
      const workspace = {
        getMostRecentLeaf: jest.fn(() => ({ view: { getViewType: () => 'markdown' } })),
        getLeaf: jest.fn(() => leaf),
        setActiveLeaf: jest.fn(),
        createLeafInParent: jest.fn(() => leaf),
        getLeavesOfType: () => options.userLeaves ?? [],
      }
      const controller = new TaskChuteViewController({ app: { workspace } } as unknown as TaskChutePluginLike)
      return { controller, leaf, view, workspace }
    }

    test('opens no tab and leaves the screen in front alone', async () => {
      const { controller, leaf, view, workspace } = openOutOfSight()

      const session = await controller.createBackgroundView(methods)
      expect(session?.view).toBe(view)
      session?.close()

      expect(workspace.getLeaf).not.toHaveBeenCalled()
      expect(workspace.setActiveLeaf).not.toHaveBeenCalled()
      expect(leaf.detach).toHaveBeenCalledTimes(1)
    })

    test('loads the view when Obsidian left a stand-in for it', async () => {
      const { controller, view } = openOutOfSight({ deferred: true })

      expect((await controller.createBackgroundView(methods))?.view).toBe(view)
    })

    test('hears of stops and starts until it closes, after the views on screen', async () => {
      const shown = { ...standIn }
      const { controller, view } = openOutOfSight({ userLeaves: [{ view: shown }] })

      const session = await controller.createBackgroundView(methods)
      expect(controller.getViews()).toEqual([shown, view])
      expect(controller.getView()).toBe(shown)
      controller.syncAmbientAiTaskRuns(shown as never, [STARTED_RUN], '2026-07-15')
      expect(view.syncAmbientAiTaskRuns).toHaveBeenCalledWith([STARTED_RUN], '2026-07-15')

      session?.close()
      expect(controller.getViews()).toEqual([shown])
    })

    test('stays open for its work when the plugin goes, and closes with it', async () => {
      const { controller, leaf } = openOutOfSight()
      const session = await controller.createBackgroundView(methods)

      controller.dispose()
      expect(leaf.detach).not.toHaveBeenCalled()

      session?.close()
      expect(leaf.detach).toHaveBeenCalledTimes(1)
      expect(controller.getViews()).toEqual([])
    })

    test('closes as soon as it is open when the plugin went meanwhile, and nothing works in it', async () => {
      const { controller, leaf } = openOutOfSight()
      const making = controller.createBackgroundView(methods)

      controller.dispose()
      expect(leaf.detach).not.toHaveBeenCalled()

      expect(await making).toBeNull()
      expect(leaf.detach).toHaveBeenCalledTimes(1)
    })

    test('closes when it could not be opened', async () => {
      const { controller, leaf } = openOutOfSight()
      leaf.setViewState.mockRejectedValue(new Error('no view'))

      expect(await controller.createBackgroundView(methods)).toBeNull()
      expect(leaf.detach).toHaveBeenCalledTimes(1)
      expect(controller.getViews()).toEqual([])
    })
  })

  test('opening TaskChute while a background view works opens another tab, which stays', async () => {
    const taskChuteLeaf = () => ({
      view: { getViewType: () => VIEW_TYPE_TASKCHUTE },
      setViewState: jest.fn().mockResolvedValue(undefined),
      detach: jest.fn(),
    })
    const [backgroundLeaf, userLeaf] = [taskChuteLeaf(), taskChuteLeaf()]
    const open: MockLeaf[] = []
    const revealLeaf = jest.fn()
    const getLeaf = jest.fn(() => {
      const leaf = open.length === 0 ? backgroundLeaf : userLeaf
      open.push(leaf)
      return leaf
    })
    const plugin = {
      app: {
        workspace: { getMostRecentLeaf: () => backgroundLeaf, getLeaf, getLeavesOfType: () => open, revealLeaf },
      },
    } as unknown as TaskChutePluginLike
    const controller = new TaskChuteViewController(plugin)
    const session = await controller.createBackgroundView()
    expect(controller.getView()).toBeNull()
    expect(controller.isViewActive()).toBe(false)

    await controller.activateView()

    // Not the tab in front: that is the background view's.
    expect(getLeaf).toHaveBeenLastCalledWith('tab')
    expect(revealLeaf).toHaveBeenCalledWith(userLeaf)
    expect(controller.getView()).toBe(userLeaf.view)
    session?.close()
    expect(userLeaf.detach).not.toHaveBeenCalled()
  })

  test('restores the original leaf immediately and again if background owns focus at close', async () => {
    const originalLeaf: MockLeaf = {
      view: { getViewType: () => VIEW_TYPE_TASKCHUTE },
    }
    const backgroundView = {
      getViewType: () => VIEW_TYPE_TASKCHUTE,
      runDueAmbientAiTasks: jest.fn(),
    }
    let activeLeaf: MockLeaf | null = originalLeaf
    const backgroundLeaf: MockLeaf = {
      view: backgroundView,
      setViewState: jest.fn().mockImplementation(async () => {
        activeLeaf = backgroundLeaf
      }),
      detach: jest.fn(),
    }
    const setActiveLeaf = jest.fn((leaf: MockLeaf) => {
      activeLeaf = leaf
    })
    const plugin = {
      app: {
        workspace: {
          getMostRecentLeaf: jest.fn(() => activeLeaf),
          getLeaf: jest.fn(() => backgroundLeaf),
          setActiveLeaf,
        },
      },
    } as unknown as TaskChutePluginLike

    const controller = new TaskChuteViewController(plugin)
    const session = await controller.createBackgroundView([
      'runDueAmbientAiTasks',
    ])

    expect(setActiveLeaf).toHaveBeenCalledWith(originalLeaf, { focus: false })
    expect(activeLeaf).toBe(originalLeaf)

    // Defensive close-time restoration: Obsidian (or another internal
    // transition) can make the short-lived leaf active again before detach.
    activeLeaf = backgroundLeaf
    session?.close()

    expect(backgroundLeaf.detach).toHaveBeenCalledTimes(1)
    expect(setActiveLeaf).toHaveBeenCalledTimes(2)
    expect(setActiveLeaf).toHaveBeenLastCalledWith(originalLeaf, { focus: false })
    expect(activeLeaf).toBe(originalLeaf)
  })

  test('does not steal focus when the user selected another leaf during Ambient execution', async () => {
    const originalLeaf: MockLeaf = {
      view: { getViewType: () => VIEW_TYPE_TASKCHUTE },
    }
    const userSelectedLeaf: MockLeaf = {
      view: { getViewType: () => 'markdown' },
    }
    const backgroundView = {
      getViewType: () => VIEW_TYPE_TASKCHUTE,
      runDueAmbientAiTasks: jest.fn(),
    }
    let activeLeaf: MockLeaf | null = originalLeaf
    const backgroundLeaf: MockLeaf = {
      view: backgroundView,
      setViewState: jest.fn().mockImplementation(async () => {
        activeLeaf = backgroundLeaf
      }),
      detach: jest.fn(),
    }
    const setActiveLeaf = jest.fn((leaf: MockLeaf) => {
      activeLeaf = leaf
    })
    const plugin = {
      app: {
        workspace: {
          getMostRecentLeaf: jest.fn(() => activeLeaf),
          getLeaf: jest.fn(() => backgroundLeaf),
          setActiveLeaf,
        },
      },
    } as unknown as TaskChutePluginLike

    const controller = new TaskChuteViewController(plugin)
    const session = await controller.createBackgroundView([
      'runDueAmbientAiTasks',
    ])
    expect(activeLeaf).toBe(originalLeaf)
    setActiveLeaf.mockClear()
    activeLeaf = userSelectedLeaf

    session?.close()

    expect(backgroundLeaf.detach).toHaveBeenCalledTimes(1)
    expect(setActiveLeaf).not.toHaveBeenCalled()
    expect(activeLeaf).toBe(userSelectedLeaf)
  })

  test('closes an unusable background leaf', async () => {
    const backgroundLeaf: MockLeaf = {
      view: { getViewType: () => VIEW_TYPE_TASKCHUTE },
      setViewState: jest.fn().mockResolvedValue(undefined),
      detach: jest.fn(),
    }
    const plugin = {
      app: {
        workspace: {
          getMostRecentLeaf: jest.fn(() => null),
          getLeaf: jest.fn(() => backgroundLeaf),
          revealLeaf: jest.fn(async () => undefined),
        },
      },
      _log: jest.fn(),
    } as unknown as TaskChutePluginLike

    const controller = new TaskChuteViewController(plugin)

    await expect(
      controller.createBackgroundView(['runDueAmbientAiTasks']),
    ).resolves.toBeNull()
    expect(backgroundLeaf.detach).toHaveBeenCalledTimes(1)
  })

  test('syncs newly started Ambient runs into open views except the background source', () => {
    const sourceSync = jest.fn()
    const visibleSync = jest.fn()
    const secondVisibleSync = jest.fn()
    const sourceView = {
      getViewType: () => VIEW_TYPE_TASKCHUTE,
      syncAmbientAiTaskRuns: sourceSync,
    }
    const visibleView = {
      getViewType: () => VIEW_TYPE_TASKCHUTE,
      syncAmbientAiTaskRuns: visibleSync,
    }
    const secondVisibleView = {
      getViewType: () => VIEW_TYPE_TASKCHUTE,
      syncAmbientAiTaskRuns: secondVisibleSync,
    }
    const plugin = createPlugin({
      activeLeaf: { view: visibleView },
      taskChuteLeaves: [
        { view: sourceView },
        { view: visibleView },
        // A duplicated leaf reference must not cause a second fan-out.
        { view: visibleView },
        { view: secondVisibleView },
        { view: { getViewType: () => 'markdown' } },
      ],
    })
    const controller = new TaskChuteViewController(plugin)

    controller.syncAmbientAiTaskRuns(
      sourceView as never,
      [STARTED_RUN],
      '2026-07-15',
    )

    expect(sourceSync).not.toHaveBeenCalled()
    expect(visibleSync).toHaveBeenCalledTimes(1)
    expect(visibleSync).toHaveBeenCalledWith(
      [STARTED_RUN],
      '2026-07-15',
    )
    expect(secondVisibleSync).toHaveBeenCalledTimes(1)
  })

  test('isolates an open-view sync failure and continues to later views', () => {
    const error = new Error('stale view')
    const failingSync = jest.fn(() => {
      throw error
    })
    const healthySync = jest.fn()
    const sourceView = {
      getViewType: () => VIEW_TYPE_TASKCHUTE,
      syncAmbientAiTaskRuns: jest.fn(),
    }
    const plugin = createPlugin({
      activeLeaf: null,
      taskChuteLeaves: [
        { view: sourceView },
        {
          view: {
            getViewType: () => VIEW_TYPE_TASKCHUTE,
            syncAmbientAiTaskRuns: failingSync,
          },
        },
        {
          view: {
            getViewType: () => VIEW_TYPE_TASKCHUTE,
            syncAmbientAiTaskRuns: healthySync,
          },
        },
      ],
    })
    plugin._log = jest.fn()
    const controller = new TaskChuteViewController(plugin)

    expect(() =>
      controller.syncAmbientAiTaskRuns(
        sourceView as never,
        [STARTED_RUN],
        '2026-07-15',
      ),
    ).not.toThrow()
    expect(healthySync).toHaveBeenCalledTimes(1)
    expect(plugin._log).toHaveBeenCalledWith(
      'warn',
      '[TaskChute] Failed to sync Ambient run into an open view',
      error,
    )
  })

  test('does not enumerate views when there are no newly started run snapshots', () => {
    const plugin = createPlugin({ activeLeaf: null, taskChuteLeaves: [] })
    const controller = new TaskChuteViewController(plugin)
    const sourceView = {
      getViewType: () => VIEW_TYPE_TASKCHUTE,
      syncAmbientAiTaskRuns: jest.fn(),
    }

    controller.syncAmbientAiTaskRuns(sourceView as never, [], '2026-07-15')

    expect(plugin.app.workspace.getLeavesOfType).not.toHaveBeenCalled()
  })
})

describe('TaskChuteViewController with a TaskChute tab Obsidian has not loaded yet', () => {
  // A tab behind another one when Obsidian opened stays unloaded until it is
  // shown: its view names the type and has none of the view's methods.
  const notLoadedTab = () => ({ view: { getViewType: () => VIEW_TYPE_TASKCHUTE }, isDeferred: true })

  test('getViews lists only the views that are loaded', () => {
    const loaded = { getViewType: () => VIEW_TYPE_TASKCHUTE, getCurrentDateString: () => '2026-12-18' }
    const plugin = createPlugin({
      activeLeaf: null,
      taskChuteLeaves: [notLoadedTab(), { view: loaded }, notLoadedTab()] as MockLeaf[],
    })

    expect(new TaskChuteViewController(plugin).getViews()).toEqual([loaded])
  })

  test('getOrCreateView loads the first TaskChute tab instead of closing every TaskChute tab', async () => {
    const loaded = { getViewType: () => VIEW_TYPE_TASKCHUTE, leaveComment: jest.fn() }
    const tab = {
      ...notLoadedTab(),
      loadIfDeferred: jest.fn(async () => {
        Object.assign(tab, { view: loaded, isDeferred: false })
      }),
    }
    const detachLeavesOfType = jest.fn()
    const plugin = {
      app: {
        workspace: {
          getMostRecentLeaf: jest.fn(() => null),
          getLeavesOfType: jest.fn(() => [tab]),
          detachLeavesOfType,
        },
      },
    } as unknown as TaskChutePluginLike

    const view = await new TaskChuteViewController(plugin).getOrCreateView(['leaveComment'])

    expect(view).toBe(loaded)
    expect(tab.loadIfDeferred).toHaveBeenCalledTimes(1)
    expect(detachLeavesOfType).not.toHaveBeenCalled()
  })
})
