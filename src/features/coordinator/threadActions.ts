import { readDraft } from '@/features/ai-task/chat/ChatDraftStore'
import { threadKey } from '@/features/ai-task/chat/ChatThreadStore'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { currentRunId } from '@/features/ai-task/services/aiRunTurns'
import { ACTIVE_STATUSES, isTimerOfRun } from '@/features/ai-task/services/taskRunOwner'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'
import { closeChatRun } from '@/features/goal/closeChatRun'
import type { TaskChutePluginLike } from '@/types'
import { groupOf } from './projectThreads'
import type { ThreadListStore, ThreadRow } from './threadList'
import type { ThreadQuestion } from './threadQuestions'
import type { ThreadSource } from './threadSources'

type Permission = Extract<ChatItem, { kind: 'permission' }>
export type ThreadAction =
  | { kind: 'pin'; pinned: boolean }
  | { kind: 'resolve' }
  | { kind: 'question'; question: ThreadQuestion; option: string }
  | { kind: 'permission'; item: Permission; optionId: string }
export type ThreadActionResult = 'saved' | 'stale' | 'failed' | 'unverified'

interface Subscription {
  current(): boolean
  latest(): ThreadSource | undefined
  refresh(): void
}

const pending = new WeakMap<TaskChutePluginLike, Set<string>>()

function selectable(item: Permission, optionId: string): boolean {
  if (!optionId.trim() || item.answer !== undefined) return false
  const options = item.options.filter(o => o.optionId === optionId)
  if (options.length !== 1) return false
  return options[0].kind === 'reject_once' || (options[0].kind === 'allow_once' && !!item.title.trim() &&
    item.content.every(part => part.type === 'diff' || (part.type === 'content' && part.content.type === 'text')))
}

/** Bind to the exact publication, including questions and mutable choices, before the UI sees it. */
export function bindActions(
  plugin: TaskChutePluginLike, store: ThreadListStore, row: ThreadRow, source: ThreadSource, watch: Subscription,
): (action: ThreadAction) => Promise<ThreadActionResult> {
  const { id, host, task, role, startedAt } = row.chat
  const { record, live, sessionId } = source
  const { taskId, instanceId, taskPath } = record ?? {}
  const turn = record && currentRunId(record)
  const permissions = new Map<Permission, string>()
  for (const item of live?.items ?? []) {
    if (item.kind === 'permission' && item.answer === undefined) permissions.set(item, JSON.stringify(item))
  }
  const latest = () => {
    const fresh = watch.latest()
    if (fresh?.chat.host === host && fresh.chat.startedAt === startedAt && fresh.chat.role === role &&
        fresh.chat.task === task && fresh.sessionId === sessionId) return fresh
  }
  const current = () => {
    if (!watch.current()) return
    const fresh = latest()
    if (!fresh || fresh.record !== record || fresh.live !== live || fresh.ambiguous !== source.ambiguous) return
    if (record && (currentRunId(record) !== turn || record.taskPath !== taskPath ||
        record.instanceId !== instanceId || record.taskId !== taskId)) return
    return fresh
  }

  async function perform(action: ThreadAction): Promise<ThreadActionResult> {
    const manager = plugin.aiTaskManager
    const fresh = current()
    if (!manager || !fresh) return 'stale'
    if (action.kind === 'question') {
      const { question, option } = action
      const matches = (q: ThreadSource['questions'][number]) => q.runId === question.runId && q.taskId === question.taskId
      const owner = fresh.questions.find(matches)
      if (!owner || !row.pendingQuestions.includes(question) || !question.options.includes(option)) return 'stale'
      const result = await store.questions.answer(owner, question, option, () => !!current()?.questions.some(matches))
      return result === 'invalid' ? 'stale' : result
    }
    if (fresh.ambiguous) return 'unverified'
    const run = record && manager.getRun(record.id)
    if (record && run !== record) return 'stale'
    const chat = run && manager.getConversation(run.id)
    const active = manager.liveRunOf(id)
    if (active && active !== run) return 'stale'
    if (action.kind === 'permission') {
      const { item, optionId } = action
      if (!run || run !== active || run.status !== 'running' || !chat || chat !== live ||
          !sessionId || run.sessionId !== sessionId || chat.phase.kind !== 'working' ||
          !chat.items.includes(item) || permissions.get(item) !== JSON.stringify(item) || !selectable(item, optionId)) return 'stale'
      chat.answer(item.id, optionId)
      // answer resolves the pending question. Only the transcript confirms which choice won.
      await Promise.resolve()
      const answered = chat.items.find(i => i.id === item.id)
      return answered?.kind === 'permission' && answered.answer === optionId ? 'saved' : 'unverified'
    }

    const { marks } = store
    const before = await marks.read(id)
    if (!current() || before.completedAt !== row.completedAt || before.pinnedAt !== row.pinnedAt || before.closedAt !== row.closedAt ||
        before.reopenedAt !== row.reopenedAt) return 'stale'
    if (action.kind === 'pin') {
      const at = action.pinned ? Date.now() : null
      await marks.setPinned(id, at)
      return (await marks.read(id)).pinnedAt === (at ?? undefined) ? 'saved' : 'failed'
    }
    if (groupOf(row) === 'waiting') return 'stale'
    const completed = row.completedAt !== undefined || row.closedAt !== undefined
    if (!sessionId || (!run && !completed && (task || row.chat.status === undefined))) return 'unverified'
    const held = () => chat?.waiting.length || chat?.undelivered || chat?.holdsRequest ||
      chat?.deliveries.some(d => d.evidence !== 'received') || manager.chatRecovery(id, sessionId) ||
      readDraft(plugin.app, threadKey(host, sessionId)).text || (run && readDraft(plugin.app, 'run:' + run.id).text)
    if (held()) return 'unverified'
    if (run && ACTIVE_STATUSES.has(run.status)) {
      if (!chat || run !== active || run.status !== 'running' || chat.needsUser) return 'unverified'
      if (run.taskPath) {
        if (completed || !instanceId || !taskId || manager.isResumedChat(run.id)) return 'unverified'
        const timers = await new RunningTasksService(plugin).loadAll()
        const matching = timers.filter(t => t.instanceId === instanceId || t.taskPath === taskPath)
        const timer = matching[0]
        if (matching.length !== 1 || timer.taskPath !== taskPath || timer.taskId !== taskId ||
            !isTimerOfRun(timer, run, manager.getRuns()) || !(Date.parse(timer.startTime) <= run.startedAt)) return 'unverified'
      } else if (task && !completed) return 'unverified'
      if (!current() || manager.liveRunOf(id) !== run || manager.getRun(run.id) !== run || held()) return 'stale'
      await closeChatRun(plugin, run.id)
      if (ACTIVE_STATUSES.has(run.status) || chat.phase.kind !== 'ended' || held()) return 'unverified'
    }
    const after = await marks.read(id)
    if (task && !completed && after.completedAt === undefined) return 'unverified'
    const now = latest()
    if (!now || now.ambiguous || (now.record && now.record !== record) || manager.liveRunOf(id) ||
        (record && currentRunId(record) !== turn) || after.reopenedAt !== row.reopenedAt) return 'stale'
    const at = Date.now()
    await marks.close(id, at)
    const saved = await marks.read(id)
    return saved.closedAt !== undefined && saved.closedAt >= at ? 'saved' : 'failed'
  }

  return async action => {
    const busy = pending.get(plugin) ?? new Set<string>()
    if (busy.has(id)) return 'stale'
    pending.set(plugin, busy)
    busy.add(id)
    try {
      return await perform(action)
    } catch {
      return 'failed'
    } finally {
      busy.delete(id)
      watch.refresh()
    }
  }
}
