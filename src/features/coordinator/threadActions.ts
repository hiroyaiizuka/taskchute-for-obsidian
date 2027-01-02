import type { TaskChuteViewController } from '@/app/taskchute/TaskChuteViewController'
import { readDraft, threadAnswerKey, threadDraftKey } from '@/features/ai-task/chat/ChatDraftStore'
import { threadKey } from '@/features/ai-task/chat/ChatThreadStore'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { currentRunId } from '@/features/ai-task/services/aiRunTurns'
import { ACTIVE_STATUSES } from '@/features/ai-task/services/taskRunOwner'
import type { AiRunRecord } from '@/features/ai-task/types'
import { createAiRequestHost } from '@/features/ai-task/uri/aiRequestHost'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'
import { closeChatRun } from '@/features/goal/closeChatRun'
import type { TaskChutePluginLike } from '@/types'
import { groupOf } from './projectThreads'
import type { ThreadListStore, ThreadRow } from './threadList'
import type { ThreadQuestion } from './threadQuestions'
import type { ThreadSource } from './threadSources'
import { canCompleteThread } from './threadStops'

type Permission = Extract<ChatItem, { kind: 'permission' }>
export type ThreadAction =
  | { kind: 'pin'; pinned: boolean }
  | { kind: 'resolve' }
  | { kind: 'question'; question: ThreadQuestion; option: string }
  | { kind: 'cancelQuestion'; question: ThreadQuestion; owns(): boolean }
  | { kind: 'permission'; item: Permission; optionId: string }
export type ThreadActionResult = 'saved' | 'stale' | 'failed' | 'unverified'

interface Subscription {
  current(): boolean
  latest(): ThreadSource | undefined
  refresh: () => void
}

const pending = new WeakMap<TaskChutePluginLike, Map<string, Set<() => void>>>()

/** A normal chat close can fall back to the note's other timer. Pin this stop to one persisted start. */
async function stopTimer(
  plugin: TaskChutePluginLike & { taskChuteViews?: TaskChuteViewController },
  run: AiRunRecord, current: () => boolean,
): Promise<ThreadActionResult> {
  const { taskChuteViews, aiTaskManager: manager } = plugin
  const { taskPath, taskId, instanceId } = run
  if (!taskChuteViews || !manager || !instanceId || !taskId || manager.isResumedChat(run.id)) return 'unverified'
  const host = createAiRequestHost(plugin, taskChuteViews)
  const timers = (await host.loadRunningTimers()).filter(t => t.instanceId === instanceId)
  const timer = timers[0]
  if (timers.length !== 1 || timer.taskPath !== taskPath || timer.taskId !== taskId ||
      !(Date.parse(timer.startTime) <= run.startedAt) || !canCompleteThread(plugin, run, timer)) return 'unverified'
  const atWork = () => current() && manager.getActiveRunForTask(taskPath) === run &&
    canCompleteThread(plugin, run, timer)
  if (!atWork()) return 'stale'
  let stopped = false
  await host.stopTaskTimers(taskPath, { timer, atWork, stopped: () => { stopped = true } })
  return stopped ? 'saved' : atWork() ? 'unverified' : 'stale'
}

function selectable(item: Permission, optionId: string): boolean {
  if (!optionId.trim() || item.answer !== undefined) return false
  const options = item.options.filter(o => o.optionId === optionId)
  if (options.length !== 1) return false
  return options[0].kind === 'reject_once' || (options[0].kind === 'allow_once' && !!item.title.trim() &&
    item.content.length > 0 && item.content.every(part => part.type === 'diff'
      ? !!part.path.trim() && !!(part.oldText?.trim() || part.newText?.trim())
      : part.type === 'content' && part.content.type === 'text' && !!part.content.text.trim()))
}

/** Bind to the exact publication, including questions and mutable choices, before the UI sees it. */
export function bindActions(
  plugin: TaskChutePluginLike, store: ThreadListStore, row: ThreadRow, source: ThreadSource, watch: Subscription,
) {
  const { id, host, task, role, startedAt } = row.chat
  const { record, live, sessionId } = source
  const { taskId, instanceId, taskPath, id: runId, startedAt: runStart } = record ?? {}
  const file = task && plugin.app.vault.getAbstractFileByPath(task)
  const turn = record && currentRunId(record)
  const permissions = new Map<Permission, string>()
  for (const item of live?.items ?? []) {
    if (item.kind === 'permission' && item.answer === undefined) permissions.set(item, JSON.stringify(item))
  }
  const latest = () => {
    if (task && plugin.app.vault.getAbstractFileByPath(task) !== file) return
    const fresh = watch.latest()
    if (fresh?.chat.host === host && fresh.chat.startedAt === startedAt && fresh.chat.role === role &&
        fresh.chat.task === task && fresh.sessionId === sessionId) return fresh
  }
  const sameRun = () => {
    const fresh = latest()
    if (!fresh || fresh.record !== record || fresh.live !== live || fresh.ambiguous !== source.ambiguous) return
    if (record && (record.id !== runId || record.startedAt !== runStart || currentRunId(record) !== turn || record.taskPath !== taskPath ||
        record.instanceId !== instanceId || record.taskId !== taskId)) return
    return fresh
  }
  const current = () => watch.current() ? sameRun() : undefined
  const confirmation = () => JSON.stringify([id, host, task, role, startedAt, sessionId, row.chat.name, row.chat.status,
    row.activity, row.pinnedAt, row.completedAt, row.closedAt, row.reopenedAt, row.pendingQuestions,
    runId, turn, record?.turns?.startedAt, runId && plugin.aiTaskManager?.getRun(runId)?.status,
    live?.phase.kind, live?.needsUser, [...permissions.values()]])
  const shown = confirmation()
  function unchanged() {
    if (!sameRun() || shown !== confirmation()) return false
    const open = live?.items.filter(item => item.kind === 'permission' && item.answer === undefined) ?? []
    return open.length === permissions.size &&
      open.every(item => item.kind === 'permission' && permissions.get(item) === JSON.stringify(item))
  }

  async function perform(action: ThreadAction): Promise<ThreadActionResult> {
    const manager = plugin.aiTaskManager
    const fresh = current()
    if (!manager || !fresh) return 'stale'
    if (action.kind === 'question' || action.kind === 'cancelQuestion') {
      const { question } = action
      const option = action.kind === 'question' ? action.option : null
      const matches = (q: ThreadSource['questions'][number]) => q.runId === question.runId && q.taskId === question.taskId
      const owner = source.questions.find(matches)
      if (!owner || !fresh.questions.some(matches) || !row.pendingQuestions.includes(question) ||
          (option !== null && !question.options.includes(option))) return 'stale'
      if (action.kind === 'cancelQuestion') {
        if (fresh.ambiguous || row.pendingQuestions.length !== 1 || !action.owns()) return 'stale'
        const notes = await store.questions.read(fresh.questions)
        if (notes.length !== 1 || notes[0].itemId !== question.itemId) return 'stale'
      }
      const result = await store.questions.answer(owner, question, option, () =>
        !!current()?.questions.some(matches) && (action.kind === 'question' || action.owns()))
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
    // A completion mark from before a follow-up cannot settle its interrupted timer.
    if (task && run?.status === 'interrupted') return 'unverified'
    const group = groupOf(row)
    if (group === 'waiting' || group === 'closed') return 'stale'
    const completed = Math.max(row.completedAt ?? -1, row.closedAt ?? -1) >= startedAt
    if (!sessionId || (!run && !completed && (task || row.chat.status === undefined)) ||
        (row.reopenedAt !== undefined && row.reopenedAt > Date.now())) return 'unverified'
    const prompt = chat && run === active ? chat.promptForThreadClose() : undefined
    let copied = false
    const kept = () => {
      const copy = manager.chatRecoveries(true).find(c => c.owner.runId === id && c.owner.sessionId === sessionId)
      const message = copy?.rows[0]
      return !!prompt && copy?.owner.host === host && copy.owner.project === row.chat.project &&
        copy.owner.taskPath === task && !copy.draft && copy.rows.length === 1 && message?.id === prompt.id &&
        message.attempt === prompt.attempt && message.text === prompt.text && message.evidence === 'unknown' &&
        message.intent === 'stopped'
    }
    const held = () => chat?.waiting.length || chat?.undelivered || chat?.holdsRequest || chat?.queue.length ||
      chat?.deliveries.some(d => d.evidence !== 'received' && (copied ? d.message !== prompt?.message : d !== prompt)) ||
      (copied ? !kept() : manager.chatRecovery(id, sessionId, true)) ||
      readDraft(plugin.app, threadAnswerKey(id)).text || readDraft(plugin.app, threadDraftKey(id)).text || readDraft(plugin.app, threadKey(host, sessionId)).text ||
      (run && readDraft(plugin.app, 'run:' + run.id).text)
    if (held()) return 'unverified'
    if (run && ACTIVE_STATUSES.has(run.status)) {
      if (!chat || run !== active || run.status !== 'running' || chat.needsUser) return 'unverified'
      const owner = { runId: run.id, tabId: run.id, host, surface: 'right', sessionId,
        project: row.chat.project, taskPath: task, taskId } as const
      const safe = () => !!sameRun() && manager.liveRunOf(id) === run && manager.getRun(run.id) === run &&
        run.status === 'running' && !chat.needsUser && !held()
      if (task && (run.taskPath || !completed)) {
        // A previous completion never proves the end of a newly timed continuation.
        if (!run.taskPath || completed || run.id !== id) return 'unverified'
        // Use the same owner check as prepareChatClose before touching the timer.
        const canKeep = () => !prompt || manager.canKeepThreadPrompt(owner)
        if (!canKeep()) return 'unverified'
        const stopped = await stopTimer(plugin, run, () => watch.current() && safe() && canKeep())
        if (stopped !== 'saved') return stopped
        const proof = await marks.read(id)
        if (proof.completedAt === undefined || proof.completedAt < startedAt) return 'unverified'
      }
      if (!safe()) return 'stale'
      // Saving completion can advance the list. Recheck the same live turn after I/O.
      // The timer was already handled above, so never give closeChatRun a view to stop it again.
      await closeChatRun({
        app: plugin.app, pathManager: plugin.pathManager,
        aiTaskManager: {
          getRun: (key: string) => manager.getRun(key),
          getRuns: () => manager.getRuns(),
          stopRun: (key: string) => {
            if (key !== run.id || !safe()) return
            if (prompt) {
              if (chat.promptForThreadClose() !== prompt) return
              const result = manager.prepareChatClose(owner, undefined, 'stopped')
              if (result !== 'saved') return
              copied = true
              if (!safe()) return
            }
            manager.stopRun(key)
          },
        },
      }, run.id)
      if (ACTIVE_STATUSES.has(run.status) || chat.phase.kind !== 'ended' || held()) return 'unverified'
    } else if (task && !completed) {
      // A reply status or an interrupted session says nothing about the end of its timer.
      if (!run || run.id !== id || run.taskPath !== task || !instanceId || !taskId ||
          run.endedAt === undefined || !Number.isSafeInteger(run.endedAt) || run.endedAt < startedAt ||
          manager.hasTaskRunLifecycle(task)) return 'unverified'
      const timers = new RunningTasksService(plugin)
      const timer = await timers.findByInstanceOrPathStrict({ instanceId, taskId }).catch(() => null)
      if (timer !== undefined || manager.hasTaskRunLifecycle(task)) return 'unverified'
      if (!current() || manager.getRun(id) !== run || held()) return 'stale'
    }
    const after = await marks.read(id)
    const now = latest()
    if (!now || now.ambiguous || (now.record && now.record !== record) || manager.liveRunOf(id) || held() ||
        (record && currentRunId(record) !== turn) || after.reopenedAt !== row.reopenedAt ||
        (task && manager.hasTaskRunLifecycle(task) && !completed)) return 'stale'
    const at = Date.now()
    await marks.close(id, at)
    const saved = await marks.read(id)
    if (saved.closedAt === undefined || saved.closedAt < at) return 'failed'
    return saved.reopenedAt !== undefined && saved.reopenedAt > saved.closedAt ? 'stale' : 'saved'
  }

  async function apply(action: ThreadAction): Promise<ThreadActionResult> {
    const busy = pending.get(plugin) ?? new Map<string, Set<() => void>>()
    const running = busy.get(id)
    if (running) {
      running.add(watch.refresh)
      return 'stale'
    }
    pending.set(plugin, busy)
    const listeners = new Set([watch.refresh])
    busy.set(id, listeners)
    try {
      return await perform(action)
    } catch {
      return 'failed'
    } finally {
      busy.delete(id)
      for (const refresh of listeners) refresh()
    }
  }
  return { apply, store, shown, unchanged, current }
}
