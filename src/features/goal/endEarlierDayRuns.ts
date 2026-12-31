import { TFile } from 'obsidian'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { readAiTaskConfig } from '@/features/ai-task/services/AiTaskFrontmatterReader'
import { matchesObsidianTaskTitle, readObsidianTaskLinkConfig } from '@/features/ai-task/services/ObsidianTaskLinkConfig'
import { ACTIVE_STATUSES, isTimerOfRun } from '@/features/ai-task/services/taskRunOwner'
import type { AiRunRecord } from '@/features/ai-task/types'
import { RunningTasksService, type RunningTaskRecord } from '@/features/core/services/RunningTasksService'
import type { TaskChutePluginLike } from '@/types'
import { formatDate } from '@/utils/date'
import { resolveTaskDisplayTitle } from '@/utils/taskDisplayTitle'
import { stopTaskOfRun, type SessionTaskEndPlugin } from './sessionTaskEnd'

/** Why the chat of an earlier day is left as it is, and today's AI with it. */
export interface EarlierChatHold {
  runId: string
  reason: 'open' | 'working' | 'asking' | 'unsent' | 'human'
  /** The human task that is still timed. */
  human?: string
  /** A past chat in another tab already explained the refusal. */
  notified?: boolean
}

/** When the last reply of a chat ended, or why the chat is still needed. */
function lastReplyOf(run: AiRunRecord, manager: AiTaskManager, evenIfUsedToday = false, pressedAt?: number): number | EarlierChatHold['reason'] {
  const isLive = ACTIVE_STATUSES.has(run.status)
  const chat = isLive ? manager.getConversation(run.id) : undefined
  const phase = chat?.phase.kind
  // One whose agent ended by itself waits as well as an idle one.
  const isWaiting = phase === 'idle' || phase === 'interrupted'
  if (isWaiting && (chat?.queue.some((draft) => !draft.deliveryWarning && !chat.isOwnRequest(draft)) || (phase === 'interrupted' && chat?.undelivered))) return 'unsent'
  if (!evenIfUsedToday && formatDate(new Date(run.usedAt ?? run.startedAt)) >= formatDate(new Date())) return 'open'
  if (chat && !isWaiting) return chat.needsUser ? 'asking' : 'working'
  if (isLive && !chat) return 'open'
  // Today's resumed timer includes the work after the reply. Only earlier days end at the reply.
  if (isWaiting && pressedAt !== undefined) return pressedAt
  return run.replyEndedAt ?? 'open'
}

/** Whether a chat that held today's AI back still does, by what is in memory. */
export function isStillHeld({ runId, reason }: EarlierChatHold, manager: AiTaskManager): boolean {
  const run = manager.getRun(runId)
  return reason !== 'human' && run !== undefined && ACTIVE_STATUSES.has(run.status) && typeof lastReplyOf(run, manager) === 'string'
}

/**
 * Ends the AI of an earlier day, and its timer as of its last reply, for the
 * AI of today to start. Resolves with why not when it is still needed;
 * 'failed' when the timer could not be read or ended, and all goes on.
 * `evenIfUsedToday`: the user asks for today's, so that it was used today is no need.
 */
export async function endEarlierDayRun(
  plugin: SessionTaskEndPlugin,
  run: AiRunRecord,
  { evenIfUsedToday = false, resumedToday = false, beforeEnd }: {
    evenIfUsedToday?: boolean
    resumedToday?: boolean
    beforeEnd?: () => boolean
  } = {},
): Promise<'ended' | 'failed' | EarlierChatHold> {
  const manager = plugin.aiTaskManager as AiTaskManager
  const pressedAt = resumedToday ? Date.now() : undefined
  const service = new RunningTasksService(plugin as TaskChutePluginLike)
  const frontmatterOf = (path: string) => {
    const file = plugin.app.vault.getAbstractFileByPath(path)
    return file instanceof TFile ? plugin.app.metadataCache.getFileCache(file)?.frontmatter : undefined
  }
  const titleOf = (path: string, name: string) => resolveTaskDisplayTitle(frontmatterOf(path), name) ?? name
  const readTimers = async (): Promise<RunningTaskRecord[]> => {
    // loadAll() takes a file it cannot read for one without timers; this throws.
    await service.findByInstanceOrPathStrict({ taskPath: run.taskPath })
    return service.loadAll()
  }
  const look = (timers: readonly RunningTaskRecord[]): number | EarlierChatHold => {
    const own = timers.filter((timer) => isTimerOfRun(timer, run, manager.getRuns()))
    const link = readObsidianTaskLinkConfig(frontmatterOf(run.taskPath))
    const human = timers.find(({ instanceId, date, taskPath, taskTitle }) =>
      (instanceId !== undefined && instanceId === run.linkedInstanceId) ||
      (link !== null && own.some((timer) => timer.date === date) && matchesObsidianTaskTitle(titleOf(taskPath, taskTitle), link) &&
        readAiTaskConfig(frontmatterOf(taskPath)) === null))
    if (human) return { runId: run.id, reason: 'human', human: titleOf(human.taskPath, human.taskTitle) }
    const reply = lastReplyOf(run, manager, evenIfUsedToday, pressedAt)
    if (typeof reply === 'string') return { runId: run.id, reason: reply }
    const isKnown = own.length < 2 && own.every(({ startTime }) => Date.parse(startTime) <= reply)
    return isKnown ? reply : { runId: run.id, reason: 'open' }
  }
  /** The row that started the AI was stopped, and a second one of that day shares it. Nobody knows when that one ended. */
  const isShared = (timers: readonly RunningTaskRecord[]): boolean => {
    const runs = manager.getRuns()
    return ACTIVE_STATUSES.has(run.status) && !timers.some((timer) => isTimerOfRun(timer, run, runs)) &&
      timers.some((timer) => timer.taskPath === run.taskPath && timer.date < formatDate(new Date()) &&
        !runs.some((other) => isTimerOfRun(timer, other, runs)))
  }
  try {
    const timers = await readTimers()
    const reply = look(timers)
    if (typeof reply !== 'number') return reply
    if (isShared(timers)) return { runId: run.id, reason: 'open' }
    if (beforeEnd && !beforeEnd()) return { runId: run.id, reason: 'open', notified: true }
    await stopTaskOfRun(plugin, run, new Date(reply))
    const left = await readTimers()
    if (left.some((timer) => isTimerOfRun(timer, run, manager.getRuns()))) return 'failed'
    // It may have been used while its timer ended.
    const now = look(left)
    if (now !== reply) return typeof now === 'number' ? { runId: run.id, reason: 'open' } : now
  } catch (error) {
    console.error('[TaskChute] Could not end the AI of an earlier day', error)
    return 'failed'
  }
  if (ACTIVE_STATUSES.has(run.status)) manager.stopRun(run.id)
  else manager.releaseRun(run.id)
  return 'ended'
}

/**
 * The same for all that is left of the note's earlier days: `active` when its
 * AI is still there, and the timers Obsidian left without one as it closed.
 * Those stay when it is not known when they ended, or the chat was used today.
 */
export async function endEarlierDayRuns(
  plugin: SessionTaskEndPlugin,
  taskPath: string,
  active: AiRunRecord | undefined,
): Promise<'ended' | 'failed' | EarlierChatHold> {
  if (active) {
    const outcome = await endEarlierDayRun(plugin, active)
    if (outcome !== 'ended') return outcome
  }
  const manager = plugin.aiTaskManager as AiTaskManager
  const runs = manager.getRuns()
  const today = formatDate(new Date())
  const timers = (await new RunningTasksService(plugin as TaskChutePluginLike).loadAll())
    .filter((timer) => timer.taskPath === taskPath && timer.date < today)
  for (const run of runs.filter(({ status }) => status === 'interrupted')) {
    if (!timers.some((timer) => isTimerOfRun(timer, run, runs))) continue
    const outcome = await endEarlierDayRun(plugin, run)
    if (outcome === 'failed' || (outcome !== 'ended' && outcome.reason === 'human')) return outcome
  }
  return 'ended'
}
