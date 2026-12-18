import type { TaskChutePluginLike } from '@/types'
import type { AiRunRecord, AiRunStatus } from '@/features/ai-task/types'
import type { AiRunChangeListener } from '@/features/ai-task/services/AiTaskManager'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'

/** What a TaskChute view offers for stopping a task's timers (as obsidian://taskchute `stop-timer` does). */
interface TimerStoppingView {
  hasRunningTimerOnScreen(taskPath: string): boolean
  stopTaskTimersForRequest(taskPath: string): Promise<void>
  reloadTasksAndRestore(options?: { runBoundaryCheck?: boolean; queueIfInProgress?: boolean }): Promise<void>
}

const STOP_VIEW_METHODS = ['hasRunningTimerOnScreen', 'stopTaskTimersForRequest', 'reloadTasksAndRestore'] as const

interface WatchedManager {
  getRuns(): AiRunRecord[]
  onChange(listener: AiRunChangeListener): () => void
}

export type SessionTaskEndPlugin = Pick<TaskChutePluginLike, 'app' | 'pathManager'> & {
  aiTaskManager?: unknown
  taskChuteViews?: {
    getViews(): readonly TimerStoppingView[]
    createBackgroundView(
      requiredMethods: Array<(typeof STOP_VIEW_METHODS)[number]>,
    ): Promise<{ view: TimerStoppingView; close(): void } | null>
  }
  register?: (callback: () => void) => void
}

const LIVE: ReadonlySet<AiRunStatus> = new Set(['starting', 'running', 'stopping'])
const ENDED: ReadonlySet<AiRunStatus> = new Set(['succeeded', 'failed', 'stopped'])

/** The runtimes already watched, so each session's end is acted on once. */
const watched = new WeakSet<object>()

/**
 * Ends a goal or project session's task with its AI (LEV-607): when a run
 * marked endsWithProcess ends on its own, fails, or is stopped, its task's
 * running timer is stopped, as `stop-timer` would. Watches the plugin's
 * current runtime once; call it again whenever that runtime may have changed.
 */
export function watchSessionTaskEnds(plugin: SessionTaskEndPlugin): void {
  const manager = plugin.aiTaskManager as Partial<WatchedManager> | undefined
  if (typeof manager?.onChange !== 'function' || typeof manager.getRuns !== 'function') return
  if (watched.has(manager) || !plugin.taskChuteViews) return
  watched.add(manager)
  const lastStatus = new Map(manager.getRuns().map((record) => [record.id, record.status]))
  const dispose = manager.onChange((record, change) => {
    if (change === 'persisted') return
    const previous = lastStatus.get(record.id)
    lastStatus.set(record.id, record.status)
    if (!record.endsWithProcess || !ENDED.has(record.status)) return
    if (previous === undefined || !LIVE.has(previous)) return
    void stopTaskTimers(plugin, record.taskPath).catch((error: unknown) => {
      console.error('[Goals] Could not end the task of a finished session', error)
    })
  })
  plugin.register?.(() => {
    dispose()
    watched.delete(manager)
  })
}

async function stopTaskTimers(plugin: SessionTaskEndPlugin, taskPath: string): Promise<void> {
  const views = plugin.taskChuteViews
  if (!views || !taskPath) return
  // Stopped already (■ on its row, × in TaskChute): no view needs opening.
  const timers = await new RunningTasksService(plugin as TaskChutePluginLike).loadAll()
  if (!timers.some((timer) => timer.taskPath === taskPath)) return
  const shown = views.getViews()
  const owner = shown.find((view) => view.hasRunningTimerOnScreen(taskPath))
  if (owner) {
    await owner.stopTaskTimersForRequest(taskPath)
  } else {
    const session = await views.createBackgroundView([...STOP_VIEW_METHODS])
    if (!session) return
    try {
      await session.view.reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
      await session.view.stopTaskTimersForRequest(taskPath)
    } finally {
      session.close()
    }
  }
  // Any other view still showing the row running reads the stop back in.
  for (const view of shown) {
    if (view !== owner && view.hasRunningTimerOnScreen(taskPath)) {
      await view.reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
    }
  }
}
