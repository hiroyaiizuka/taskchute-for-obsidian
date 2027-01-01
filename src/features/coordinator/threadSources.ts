import { chatActivity } from '@/features/ai-task/chat/chatActivity'
import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import type { ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { currentRunId } from '@/features/ai-task/services/aiRunTurns'
import type { AiRunRecord } from '@/features/ai-task/types'
import type { TaskLogSnapshot } from '@/types/ExecutionLog'
import type { ThreadFacts } from './projectThreads'
import { threadCompletion, type ThreadExecution } from './threadCompletion'
import type { QuestionSource } from './threadQuestions'

type Chat = ThreadFacts['chat']
type Local = Omit<ChatThread, 'sessionId'> & (
  | { sessionId: string; sessions?: never; items?: readonly ChatItem[] }
  | { sessionId?: never; sessions: readonly string[]; items?: never }
)
type Run = Pick<AiRunRecord, 'id' | 'host' | 'mode' | 'origin' | 'taskName' | 'taskPath' | 'taskId' | 'instanceId' |
  'sessionId' | 'startedAt' | 'turns' | 'replyEndedAt' | 'usedAt' | 'resumedAt'>

export interface ThreadRun {
  /** Original thread id, including for a run returned by liveRunOf after a resume. */
  chatId: string
  record: Run
  role?: Chat['role']
  previous?: boolean
  resumed?: boolean
  restored?: boolean
  live?: Pick<ChatConversation, 'host' | 'sessionId' | 'items' | 'needsUser' | 'phase'>
}

export interface ThreadInput {
  project: string
  shared: readonly Chat[]
  local: readonly Local[]
  runs: readonly ThreadRun[]
  stops?: ReadonlyMap<string, { execution: ThreadExecution; month: TaskLogSnapshot }>
}

export interface ThreadSource extends Pick<ThreadFacts, 'chat' | 'activity' | 'completion'> {
  record?: Run
  ambiguous?: boolean
  sessionId?: string
  live?: ThreadRun['live']
  summary?: string
  questions: QuestionSource[]
  report?: QuestionSource
}

export function lastReply(items: readonly ChatItem[] = []): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.kind === 'reply' && item.text.trim()) {
      return Array.from(item.text.trim().replace(/\s+/gu, ' ')).slice(0, 120).join('')
    }
  }
}

function sessionIds(local: Local): readonly string[] {
  return local.sessions ?? [local.sessionId]
}

function matches(chat: Chat, local: Local | undefined, { record, live, role }: ThreadRun): boolean {
  const { origin, sessionId } = record
  if (record.mode !== 'chat' || record.host !== chat.host || role === 'coordinator') return false
  if (origin && (origin.bot !== undefined || origin.goal !== undefined || origin.role !== chat.role ||
      origin.project !== chat.project || origin.task !== chat.task)) return false
  if (record.taskPath && record.taskPath !== chat.task) return false
  if (!record.taskPath && (record.taskId !== undefined || record.instanceId !== undefined)) return false
  if (live && (live.host !== chat.host || live.sessionId !== sessionId)) return false
  if (local && (!sessionId || !sessionIds(local).includes(sessionId))) return false
  if (record.id === chat.id) return record.startedAt === chat.startedAt
  return !!local && !!sessionId && record.startedAt >= chat.startedAt
}

function unshared(id: string, local: Local | undefined, current: ThreadRun | undefined): Chat | undefined {
  const run = current?.record
  if (local?.startedAt !== undefined) {
    const { host, project, task, role, startedAt, name } = local
    return { id, host, project, task, role, startedAt, updatedAt: startedAt, name, outputs: [] }
  }
  if (!current?.live || !run || run.id !== id || run.host === 'shell' || !run.origin?.project) return
  return { id, host: run.host, name: run.taskName, project: run.origin.project, task: run.origin.task,
    role: run.origin.role ?? current.role, startedAt: run.startedAt, updatedAt: run.startedAt, outputs: [] }
}

/** Reserve ids before filtering by project. Even a hidden chat can own a turn or session. */
export function threadSources(input: ThreadInput): ThreadSource[] {
  const chats = new Map<string, { shared?: Chat; local?: Local; runs: ThreadRun[]; conflict?: boolean }>()
  const owners = new Map<string, string | null>()
  function claim(key: string, id: string): void {
    owners.set(key, owners.has(key) && owners.get(key) !== id ? null : id)
  }
  function entry(id: string) {
    if (!chats.has(id)) {
      chats.set(id, { runs: [] })
      claim(id, id)
    }
    return chats.get(id)!
  }
  for (const chat of input.shared) {
    const row = entry(chat.id)
    const was = row.shared
    if (!was || chat.updatedAt > was.updatedAt) {
      row.shared = chat
      row.conflict = false
    } else if (chat.updatedAt === was.updatedAt && (was.project !== chat.project || was.host !== chat.host ||
      was.task !== chat.task || was.role !== chat.role || was.bot !== chat.bot || was.startedAt !== chat.startedAt)) {
      row.conflict = true
    }
  }
  for (const local of input.local) {
    const row = entry(local.id)
    const sessions = sessionIds(local)
    if (row.local || !sessions.length || sessions.some(key => !key.trim()) || local.bot !== undefined || local.goal !== undefined ||
        local.role === 'coordinator') row.conflict = true
    row.local = local
    for (const session of sessions) claim(`${local.host}:${session}`, local.id)
  }
  for (const run of input.runs) {
    const { chatId, record } = run
    entry(chatId).runs.push(run)
    claim(record.id, chatId)
    claim(currentRunId(record), chatId)
    for (const id of record.turns?.earlierRunIds ?? []) claim(id, chatId)
    if (record.sessionId) claim(`${record.host}:${record.sessionId}`, chatId)
  }

  const result: ThreadSource[] = []
  for (const [id, { shared, local, runs, conflict }] of chats) {
    if (conflict || !input.project.trim() || runs.some(({ record: { origin }, role }) =>
      role === 'coordinator' || origin?.role === 'coordinator' || origin?.bot !== undefined || origin?.goal !== undefined)) continue
    const active = runs.filter(run => !run.previous)
    const current = active.length === 1 ? active[0] : undefined
    const chat = shared ?? unshared(id, local, current)
    if (!chat || chat.project !== input.project || chat.bot !== undefined || chat.role === 'coordinator') continue
    if (local && (chat.host !== local.host || chat.project !== local.project || chat.task !== local.task || chat.role !== local.role ||
        (local.startedAt !== undefined && local.startedAt !== chat.startedAt))) continue
    if (!shared && local?.startedAt === undefined && (!current || !matches(chat, local, current))) continue

    const source: ThreadSource = { chat: { ...chat }, questions: [], ambiguous: true }
    const stop = input.stops?.get(id)
    if (stop) source.completion = threadCompletion(chat, stop.execution, stop.month)
    result.push(source)
    if (owners.get(id) !== id || (local && sessionIds(local).some(session =>
      owners.get(`${local.host}:${session}`) !== id))) continue
    const valid = runs.filter(run => matches(chat, local, run) && owners.get(run.record.id) === id &&
      (!run.record.sessionId || owners.get(`${run.record.host}:${run.record.sessionId}`) === id))
    const original = valid.filter(run => run.record.id === id)
    const first = (source.completion && stop?.execution.run) ?? (original.length === 1 ? original[0].record : undefined)
    const sameTask = (r: Run) => !!first && r.taskPath === first.taskPath && r.taskId === first.taskId &&
      r.instanceId === first.instanceId
    // A verified resume can own the conversation without owning the original timer or its reports.
    const continuation = current && local?.startedAt === chat.startedAt &&
      (current.restored ? runs.length === 1 : current.resumed && current.record.origin?.task === chat.task) &&
      !!current.record.instanceId && !!current.record.taskId &&
      (first ? first.taskId === current.record.taskId : !runs.some(run => run.record.id === id))
    const verified = !local?.sessions && current && valid.includes(current) && owners.get(currentRunId(current.record)) === id &&
      (!current.record.taskPath || sameTask(current.record) || continuation) ? current : undefined
    source.ambiguous = !!runs.length && !verified
    if (verified) {
      const { record, live } = verified
      source.record = record
      source.chat.updatedAt = Math.max(chat.updatedAt, record.startedAt, record.turns?.startedAt ?? 0,
        record.replyEndedAt ?? 0, record.resumedAt ?? 0, record.usedAt ?? 0)
      source.live = live
      source.sessionId = local?.sessionId
      if (live) source.activity = chatActivity(live)
      source.summary = lastReply(live?.items) ?? lastReply(local?.items)
    } else if (!runs.length && !local?.sessions) {
      source.sessionId = local?.sessionId
      source.summary = lastReply(local?.items)
    }

    if (!chat.task || !first?.taskId || first.taskPath !== chat.task) continue
    const { taskId } = first
    const ids = new Set<string>()
    if (source.completion) ids.add(id)
    for (const run of valid) {
      const r = run.record
      if (!sameTask(r)) continue
      const runId = currentRunId(r)
      if (run === verified && owners.get(runId) === id) source.report = { runId, taskId }
      for (const key of [r.id, runId, ...(r.turns?.earlierRunIds ?? [])]) {
        if (owners.get(key) === id) ids.add(key)
      }
    }
    source.questions = [...ids].map(runId => ({ runId, taskId }))
  }
  return result.sort((a, b) => b.chat.updatedAt - a.chat.updatedAt)
}
