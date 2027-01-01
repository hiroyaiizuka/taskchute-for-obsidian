import type { ChatActivity } from '@/features/ai-task/chat/chatActivity'
import type { SharedChat } from '@/features/ai-task/chat/SharedChatStore'

/** Join local activity, unanswered items and marks by chat id. Preserve remote roles. Times are epoch milliseconds. */
export interface ThreadFacts {
  chat: SharedChat & { role?: 'coordinator' | 'asked' }
  activity?: ChatActivity
  questions: number
  pinnedAt?: number
  closedAt?: number
  /** The id checked by the mark reader. An unscoped close is not evidence for a task. */
  markedChatId?: string
  completedAt?: number
  /** Latest confirmed user send in this chat after resolution. Omit if unverified. Non-task chats clear closedAt. */
  reopenedAt?: number
  /**
   * The caller must match the completed task execution to this chat by run or instance identity.
   * A path alone cannot identify a routine occurrence or a duplicate. Omit uncertain matches.
   */
  completion?: { chatId: string; taskPath: string; endedAt: number }
}

export const THREAD_GROUPS = ['waiting', 'pinned', 'working', 'resting', 'closed'] as const
export type ThreadGroup = (typeof THREAD_GROUPS)[number]

export interface ProjectThreads {
  groups: Record<ThreadGroup, readonly ThreadFacts[]>
  waiting: number
}

function isTimestamp(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15
}

function isClosed({ chat, closedAt, reopenedAt, completion, completedAt, markedChatId }: ThreadFacts): boolean {
  if (chat.task === undefined) return isTimestamp(closedAt)
  if (!isTimestamp(chat.startedAt)) return false
  const endedAt = completion?.chatId === chat.id && completion.taskPath === chat.task &&
    isTimestamp(completion.endedAt) && completion.endedAt > chat.startedAt ? completion.endedAt : -1
  const ended = Math.max(endedAt, isTimestamp(completedAt) ? completedAt : -1)
  const resolvedAt = (markedChatId === chat.id || ended >= chat.startedAt) && isTimestamp(closedAt)
    ? Math.max(ended, closedAt) : ended
  if (resolvedAt < chat.startedAt) return false
  return !isTimestamp(reopenedAt) || reopenedAt <= resolvedAt
}

export function groupOf(thread: ThreadFacts): ThreadGroup {
  const { activity, questions, pinnedAt } = thread
  if (activity === 'waiting' || questions > 0) return 'waiting'
  const closed = isClosed(thread)
  if (!closed && pinnedAt !== undefined) return 'pinned'
  if (activity === 'working') return 'working'
  return closed ? 'closed' : 'resting'
}

/** Keep the input order within each group. Supply the current facts first for each chat id. */
export function projectThreads(project: string, threads: readonly ThreadFacts[]): ProjectThreads {
  const groups: Record<ThreadGroup, ThreadFacts[]> = { waiting: [], pinned: [], working: [], resting: [], closed: [] }
  const seen = new Set<string>()
  for (const thread of threads) {
    const { chat } = thread
    if (seen.has(chat.id)) continue
    seen.add(chat.id)
    if (chat.project !== project || chat.bot !== undefined || chat.role === 'coordinator') continue
    groups[groupOf(thread)].push(thread)
  }
  return { groups, waiting: groups.waiting.length }
}
