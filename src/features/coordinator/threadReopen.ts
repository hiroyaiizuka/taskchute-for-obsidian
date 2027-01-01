import type { App } from 'obsidian'
import { chatThreadStoreOf, type ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import { currentRunId } from '@/features/ai-task/services/aiRunTurns'
import type { AiRunRecord } from '@/features/ai-task/types'
import type { ThreadMarkStore } from './threadMarks'

/** Capture the destination before prompt. A resumed run has a new id but keeps the original chat id. */
export function prepareThreadReopen(
  app: App, marks: ThreadMarkStore, thread: ChatThread, run: AiRunRecord, current: () => boolean,
): ((sentAt: number) => void) | undefined {
  const { id, host, sessionId, project, task, role, startedAt } = thread
  if (!project || !sessionId || role === 'coordinator') return
  const runId = currentRunId(run)
  const { id: recordId, origin, taskPath, taskId, instanceId } = run
  const sameChat = (row?: ChatThread) => row?.id === id && row.host === host && row.sessionId === sessionId &&
    row.project === project && row.task === task && row.role === role && row.startedAt === startedAt &&
    row.goal === undefined && row.bot === undefined
  const matches = () => sameChat(thread) && run.mode === 'chat' && run.status === 'running' &&
    run.id === recordId && currentRunId(run) === runId && run.origin === origin && run.host === host && run.sessionId === sessionId &&
    run.taskPath === taskPath && run.taskId === taskId && run.instanceId === instanceId && (!taskPath || taskPath === task) &&
    (!origin || (origin.project === project && origin.task === task && origin.bot === undefined &&
      origin.goal === undefined && origin.role !== 'coordinator')) && current()
  if (!matches()) return
  const reopen = async (sentAt: number) => {
    if (!matches()) return
    const saved = await marks.read(id)
    if (saved.closedAt === undefined && saved.completedAt === undefined) return
    if (!sameChat(thread) || !sameChat(chatThreadStoreOf(app).find(host, sessionId))) return
    if (task === undefined) {
      if (saved.closedAt !== undefined && sentAt > saved.closedAt) await marks.reopenAfterSend(id, sentAt, { kind: 'chat' })
      return
    }
    const completedAt = saved.completedAt ?? saved.closedAt
    if (completedAt !== undefined && sentAt > Math.max(completedAt, saved.closedAt ?? 0)) {
      await marks.reopenAfterSend(id, sentAt, { kind: 'task', completedAt })
    }
  }
  return sentAt => { void reopen(sentAt).catch(() => console.warn('[AiTask] Could not reopen the project thread')) }
}
