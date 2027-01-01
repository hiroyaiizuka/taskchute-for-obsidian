import { inBackgroundView } from '@/app/taskchute/inBackgroundView'
import type { TaskChutePluginLike } from '@/types'
import type { AiRunRecord, AiRunStatus } from '@/features/ai-task/types'
import type { AiRunChangeListener } from '@/features/ai-task/services/AiTaskManager'
import { CLI_ENDED_AT } from '@/features/ai-task/services/cliExit'
import { isTimerOfRun } from '@/features/ai-task/services/taskRunOwner'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'

/** What a TaskChute view offers for stopping a task's timers (as obsidian://taskchute `stop-timer` does). */
interface TimerStoppingView {
  hasRunningTimerOnScreen(taskPath: string): boolean
  stopTaskTimersForRequest(taskPath: string, endedAt?: Date): Promise<void>
  stopTaskOfRun(record: AiRunRecord, endedAt?: Date, cancelStart?: boolean): Promise<void>
  reloadTasksAndRestore(options?: { runBoundaryCheck?: boolean; queueIfInProgress?: boolean }): Promise<void>
}

const STOP_VIEW_METHODS = ['hasRunningTimerOnScreen', 'stopTaskTimersForRequest', 'stopTaskOfRun', 'reloadTasksAndRestore'] as const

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
 * Ends a goal or project session's task with its AI (LEV-607). A run marked
 * endsWithProcess ends its task once: when its CLI ended (/exit or failing;
 * the terminal goes on as a shell), stopping the timers started by then at
 * that time; or, if its CLI's end was never seen, when the run ends on its
 * own, fails, or is stopped. Watches the plugin's current runtime once; call
 * it again whenever that runtime may have changed.
 */
export function watchSessionTaskEnds(plugin: SessionTaskEndPlugin): void {
  const manager = plugin.aiTaskManager as Partial<WatchedManager> | undefined
  if (typeof manager?.onChange !== 'function' || typeof manager.getRuns !== 'function') return
  if (watched.has(manager) || !plugin.taskChuteViews) return
  watched.add(manager)
  const runs = manager.getRuns()
  const lastStatus = new Map(runs.map((record) => [record.id, record.status]))
  const cliEnded = new Set<string>()
  const end = (record: AiRunRecord, endedAt?: number) => {
    const ended = endedAt === undefined ? stopTaskOfRun(plugin, record) : stopTaskTimers(plugin, record.taskPath, endedAt)
    void ended.catch((error: unknown) => {
      console.error('[Goals] Could not end the task of a finished session', error)
    })
  }
  const endAtCli = (record: AiRunRecord) => {
    const endedAt = record[CLI_ENDED_AT]
    if (!record.endsWithProcess || endedAt === undefined || cliEnded.has(record.id)) return false
    cliEnded.add(record.id)
    end(record, endedAt)
    return true
  }
  // One read before this watch began (a reattached run) still ends its task.
  for (const record of runs) endAtCli(record)
  const dispose = manager.onChange((record, change) => {
    if (change === 'persisted') return
    const previous = lastStatus.get(record.id)
    lastStatus.set(record.id, record.status)
    if (!record.endsWithProcess || endAtCli(record) || record[CLI_ENDED_AT] !== undefined) return
    if (!ENDED.has(record.status)) return
    if (previous === undefined || !LIVE.has(previous)) return
    end(record)
  })
  plugin.register?.(() => {
    dispose()
    watched.delete(manager)
  })
}

/** Stops the note's running timers started by `endedAt`, as its ■ does. */
async function stopTaskTimers(plugin: SessionTaskEndPlugin, taskPath: string, endedAt: number): Promise<void> {
  await stopInView(
    plugin,
    taskPath,
    (view) => view.stopTaskTimersForRequest(taskPath, new Date(endedAt)),
    (start) => start <= endedAt,
  )
}

/** A dated CLI exit applies only to the original timer. Closing a chat can also end its surviving shared timer. */
export async function stopTaskOfRun(plugin: SessionTaskEndPlugin, record: AiRunRecord, end?: Date | { closedAt: Date; cancelStart?: boolean }): Promise<void> {
  const runs = (plugin.aiTaskManager as WatchedManager | undefined)?.getRuns() ?? []
  const timers = await new RunningTasksService(plugin as TaskChutePluginLike).loadAll()
  // Another device may have renamed the note, and its timer, while Obsidian was closed.
  const own = timers.find((timer) => isTimerOfRun(timer, record, runs))
  if (end && !(end instanceof Date) && end.cancelStart) {
    if (own) await stopInView(plugin, own.taskPath, view => view.stopTaskOfRun(record, undefined, true))
    return
  }
  const endedAt = end instanceof Date ? end : own ? end?.closedAt : undefined
  await stopInView(plugin, own?.taskPath ?? record.taskPath, (view) => view.stopTaskOfRun(record, endedAt))
}

/** Runs `stop` in the view that shows the note's timer, in any other one, or in the background. */
async function stopInView(
  plugin: SessionTaskEndPlugin,
  taskPath: string,
  stop: (view: TimerStoppingView) => Promise<void>,
  startedInTime: (start: number) => boolean = () => true,
): Promise<void> {
  const views = plugin.taskChuteViews
  if (!views || !taskPath) return
  // Stopped already (■ on its row), or started after the CLI ended: no view needs opening.
  const timers = await new RunningTasksService(plugin as TaskChutePluginLike).loadAll()
  if (!timers.some((timer) => timer.taskPath === taskPath && startedInTime(Date.parse(timer.startTime)))) return
  const shown = views.getViews()
  const owner = shown.find((view) => view.hasRunningTimerOnScreen(taskPath))
  if (owner) {
    await stop(owner)
  } else {
    const stopped = await inBackgroundView(views, [...STOP_VIEW_METHODS], async (view) => {
      await stop(view)
      return 'done' as const
    })
    if (stopped === 'no-view') return
  }
  // Any other view still showing the row running reads the stop back in.
  // One opened meanwhile may still be loading what was there before the stop.
  for (const view of views.getViews()) {
    if (view !== owner && (!shown.includes(view) || view.hasRunningTimerOnScreen(taskPath))) {
      await view.reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
    }
  }
}
