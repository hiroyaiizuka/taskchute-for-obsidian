import { createAiRequestHost } from '@/features/ai-task/uri/aiRequestHost'
import type { AiRunRecord } from '@/features/ai-task/types'
import { getToday } from '@/utils/date'
import type { TaskChutePluginLike } from '@/types'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { TaskChuteViewController } from '@/app/taskchute/TaskChuteViewController'

const TASK_PATH = 'TaskChute/Tasks/AI review.md'

function fakeView(runningPaths: string[] = [], date = getToday()) {
  return {
    getCurrentDateString: jest.fn(() => date),
    hasRunningTimerOnScreen: jest.fn((path: string) => runningPaths.includes(path)),
    startAiTaskForRequest: jest.fn(async () => 'started' as const),
    stopTaskTimersForRequest: jest.fn(async () => undefined),
    reloadTasksAndRestore: jest.fn(async () => undefined),
  }
}

function setUp(views: ReturnType<typeof fakeView>[], app: Record<string, unknown> = {}) {
  const background = fakeView()
  const close = jest.fn()
  const viewController = {
    getViews: () => views as unknown as TaskChuteView[],
    createBackgroundView: jest.fn(async () => ({ view: background as unknown as TaskChuteView, close })),
  } as unknown as Pick<TaskChuteViewController, 'getViews' | 'createBackgroundView'>
  const plugin = {
    app: { workspace: { getLeavesOfType: () => [] }, vault: {}, metadataCache: {}, ...app },
    pathManager: { getTaskFolderPath: () => 'TaskChute/Tasks' },
  } as unknown as TaskChutePluginLike
  return { host: createAiRequestHost(plugin, viewController), background, close, viewController }
}

describe('createAiRequestHost (LEV-459)', () => {
  test('a run stays the task’s own after its note is renamed (LEV-562)', () => {
    const note = { path: 'TaskChute/Tasks/Renamed.md' }
    const { host } = setUp([], {
      vault: {
        getAbstractFileByPath: (path: string) =>
          path === 'TaskChute/Tasks' ? { path, children: [note] } : path === note.path ? note : null,
      },
      metadataCache: { getFileCache: () => ({ frontmatter: { taskId: 'tc-task-ai' } }) },
    })
    const run = { taskPath: TASK_PATH, taskId: 'tc-task-ai' } as AiRunRecord

    expect(host.isRunOfTask(run, note.path)).toBe(true)
    expect(host.isRunOfTask(run, 'TaskChute/Tasks/Another.md')).toBe(false)
  })

  test('start-ai never borrows a view the person is looking at', async () => {
    const open = fakeView()
    const { host, background, close } = setUp([open])

    await expect(host.startAiTask('tc-task-ai')).resolves.toBe('started')

    expect(open.startAiTaskForRequest).not.toHaveBeenCalled()
    expect(background.startAiTaskForRequest).toHaveBeenCalledWith('tc-task-ai')
    expect(close).toHaveBeenCalled()
  })

  test('after start-ai, the views on today read the new timer back in and the others are left alone', async () => {
    const today = fakeView()
    const yesterday = fakeView([], '2000-01-01')
    const { host } = setUp([today, yesterday])

    await host.startAiTask('tc-task-ai')

    expect(today.reloadTasksAndRestore).toHaveBeenCalledWith({ runBoundaryCheck: false, queueIfInProgress: true })
    expect(yesterday.reloadTasksAndRestore).not.toHaveBeenCalled()
  })

  test('stop-timer stops in the view whose row is running and has the others read it back', async () => {
    const yesterday = fakeView()
    const today = fakeView([TASK_PATH])
    const copy = fakeView([TASK_PATH])
    const { host, viewController } = setUp([yesterday, today, copy])

    await expect(host.stopTaskTimers(TASK_PATH)).resolves.toBe('done')

    expect(today.stopTaskTimersForRequest).toHaveBeenCalledWith(TASK_PATH)
    expect(yesterday.stopTaskTimersForRequest).not.toHaveBeenCalled()
    expect(copy.stopTaskTimersForRequest).not.toHaveBeenCalled()
    expect(copy.reloadTasksAndRestore).toHaveBeenCalled()
    expect(yesterday.reloadTasksAndRestore).not.toHaveBeenCalled()
    expect(viewController.createBackgroundView).not.toHaveBeenCalled()
  })

  test('stop-timer with no row running on screen stops in a view of its own', async () => {
    const yesterday = fakeView()
    const { host, background } = setUp([yesterday])

    await host.stopTaskTimers(TASK_PATH)

    expect(yesterday.stopTaskTimersForRequest).not.toHaveBeenCalled()
    expect(background.stopTaskTimersForRequest).toHaveBeenCalledWith(TASK_PATH)
  })

  test('settling interrupted runs loads a view of its own and closes it', async () => {
    const { host, background, close } = setUp([fakeView()])

    await host.reconcileInterruptedRuns()

    expect(background.reloadTasksAndRestore).toHaveBeenCalled()
    expect(close).toHaveBeenCalled()
  })
})
