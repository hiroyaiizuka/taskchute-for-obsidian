import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { ACTIVE_STATUSES, isTimerOfRun } from '@/features/ai-task/services/taskRunOwner'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'
import type { TaskChutePluginLike } from '@/types'
import { stopTaskOfRun, type SessionTaskEndPlugin } from './sessionTaskEnd'

const pending = new WeakMap<object, Set<Promise<void>>>()

export function pendingChatStops(plugin: object): Iterable<Promise<void>> {
  return pending.get(plugin) ?? []
}

/** Stops the timer a chat was started with, and its AI, and closes the chat. */
export async function closeChatRun(plugin: SessionTaskEndPlugin, runId: string, cancelStart?: boolean): Promise<void> {
  const manager = plugin.aiTaskManager as AiTaskManager | undefined
  const record = manager?.getRun(runId)
  if (!manager || !record) return
  const live = ACTIVE_STATUSES.has(record.status)
  if (record.taskPath && plugin.taskChuteViews && !record.origin?.bot) {
    const stops = pending.get(plugin) ?? new Set<Promise<void>>()
    pending.set(plugin, stops)
    const stop = stopTaskOfRun(plugin, record, { closedAt: new Date(), cancelStart })
    stops.add(stop)
    try {
      await stop
    } catch (error) {
      if (live) manager.stopRun(runId)
      throw error
    } finally {
      stops.delete(stop)
    }
  } else if (record.taskPath) await stopTaskOfRun(plugin, record)
  if (live) {
    manager.stopRun(runId)
    return
  }
  // A timer that could not be stopped keeps its chat, for × to be pressed again.
  const timers = await new RunningTasksService(plugin as TaskChutePluginLike).loadAll()
  if (!timers.some((timer) => isTimerOfRun(timer, record, manager.getRuns()))) manager.releaseRun(runId)
}
