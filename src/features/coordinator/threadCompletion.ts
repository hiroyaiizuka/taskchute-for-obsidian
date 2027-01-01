import type { SharedChat } from '@/features/ai-task/chat/SharedChatStore'
import type { AiRunRecord } from '@/features/ai-task/types'
import type { RunTimerTarget } from '@/features/ai-task/uri/aiRequestProtocol'
import type { TaskInstance } from '@/types'
import type { TaskLogSnapshot } from '@/types/ExecutionLog'
import { formatDate, formatTime } from '@/utils/date'
import { isExecutionLogEntryCompleted } from '@/utils/executionLogUtils'
import type { ThreadFacts } from './projectThreads'

export interface ThreadExecution {
  run: Pick<AiRunRecord, 'id' | 'mode' | 'host' | 'startedAt' | 'taskPath' | 'taskId' | 'instanceId'>
  /** The timer bound to the first run when the chat started. */
  target: RunTimerTarget
  /** The actual stopped row. Reloading it from the monthly log loses milliseconds. */
  stopped: Pick<TaskInstance, 'date' | 'instanceId' | 'state' | 'startTime' | 'stopTime'> & {
    task: Pick<TaskInstance['task'], 'path' | 'taskId'>
  }
}

function logTime(date: Date): string {
  return `${formatTime(date)}:${String(date.getSeconds()).padStart(2, '0')}`
}

/** Only a confirmed stop can tie a chat to a monthly entry. A row id can be reused. */
export function threadCompletion(
  chat: Pick<SharedChat, 'id' | 'host' | 'task' | 'startedAt'>,
  execution: ThreadExecution | undefined,
  month: TaskLogSnapshot,
): ThreadFacts['completion'] {
  if (!execution) return
  const { run, target, stopped } = execution
  if (!run || !target?.timer || stopped?.state !== 'done') return
  const { taskPath, taskId, instanceId } = run
  if (!chat.id.trim() || run.id !== chat.id || target.runId !== run.id ||
      run.mode !== 'chat' || run.host !== chat.host || run.startedAt !== chat.startedAt) return
  if (!taskPath.trim() || chat.task !== taskPath || stopped.task.path !== taskPath ||
      !taskId?.trim() || target.taskId !== taskId || stopped.task.taskId !== taskId ||
      !instanceId?.trim() || target.timer.instanceId !== instanceId || stopped.instanceId !== instanceId) return

  const { startTime, stopTime, date } = stopped
  if (!(startTime instanceof Date) || !(stopTime instanceof Date)) return
  const start = startTime.getTime()
  const endedAt = stopTime.getTime()
  if (!Number.isSafeInteger(chat.startedAt) || start !== target.timer.startedAt ||
      start < 0 || start > chat.startedAt || !Number.isFinite(endedAt) ||
      Math.floor(endedAt / 1000) <= Math.floor(chat.startedAt / 1000)) return
  if (date !== formatDate(startTime)) return

  const entries = month.taskExecutions[date]
  if (!Array.isArray(entries)) return
  const matches = entries.filter(entry => entry?.instanceId === instanceId)
  if (matches.length !== 1) return
  const [entry] = matches
  if (entry.taskId !== taskId || entry.taskPath !== taskPath ||
      entry.startTime !== logTime(startTime) || entry.stopTime !== logTime(stopTime) ||
      entry.durationSec !== Math.floor((endedAt - start) / 1000) ||
      (entry.isCompleted !== undefined && typeof entry.isCompleted !== 'boolean') ||
      !isExecutionLogEntryCompleted(entry)) return
  return { chatId: chat.id, taskPath, endedAt }
}
