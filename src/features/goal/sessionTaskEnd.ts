import type { TaskChutePluginLike } from '@/types'
import type { AiRunRecord, AiRunStatus } from '@/features/ai-task/types'
import type { AiRunChangeListener } from '@/features/ai-task/services/AiTaskManager'
import { CLI_ENDED_AT } from '@/features/ai-task/services/cliExit'
import { currentRunId } from '@/features/ai-task/services/aiRunTurns'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'

/** What a TaskChute view offers for stopping a task's timers (as obsidian://taskchute `stop-timer` does). */
interface TimerStoppingView {
  hasRunningTimerOnScreen(taskPath: string): boolean
  stopTaskTimersForRequest(taskPath: string, endedAt?: Date): Promise<void>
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
    // A run-scoped stop owns this turn's timer, including an exit during its delete.
    const turn = currentRunId(record)
    if (record.pendingTimerStopRunId === turn || record.timerStopRunId === turn) return
    void stopTaskTimers(plugin, record.taskPath, endedAt).catch((error: unknown) => {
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
    end(record, record.endedAt)
  })
  plugin.register?.(() => {
    dispose()
    watched.delete(manager)
  })
}

async function stopTaskTimers(plugin: SessionTaskEndPlugin, taskPath: string, endedAt?: number): Promise<void> {
  const views = plugin.taskChuteViews
  if (!views || !taskPath) return
  // Stopped already (■ on its row, × in TaskChute), or started after the CLI ended: no view needs opening.
  const timers = await new RunningTasksService(plugin as TaskChutePluginLike).loadAll()
  const startedBy = (start: string) => endedAt === undefined || Date.parse(start) <= endedAt
  if (!timers.some((timer) => timer.taskPath === taskPath && startedBy(timer.startTime))) return
  const at = endedAt === undefined ? undefined : new Date(endedAt)
  const shown = views.getViews()
  const owner = shown.find((view) => view.hasRunningTimerOnScreen(taskPath))
  if (owner) {
    await owner.stopTaskTimersForRequest(taskPath, at)
  } else {
    const session = await views.createBackgroundView([...STOP_VIEW_METHODS])
    if (!session) return
    try {
      await session.view.reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
      await session.view.stopTaskTimersForRequest(taskPath, at)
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
