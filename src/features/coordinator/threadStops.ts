import type { TFile } from 'obsidian'
import type { ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import type { AiRunRecord } from '@/features/ai-task/types'
import { isTimerOfRun } from '@/features/ai-task/services/taskRunOwner'
import type { RunningTaskDeletion, RunningTaskRecord } from '@/features/core/services/RunningTasksService'
import { lateIds } from '@/services/observedRename'
import type { TaskChutePluginLike, TaskInstance } from '@/types'
import { ThreadMarkStore } from './threadMarks'

interface ThreadTimer {
  chatId: string
  host: AiRunRecord['host']
  startedAt: number
  file: TFile
  taskId: string
  instanceId: string
  date: string
  start: number
}

// A reloaded row can be a different object. A later start can reuse the row id.
const timers = new WeakMap<AiRunRecord, ThreadTimer>()

export function captureThreadTimer(row: TaskInstance) {
  const { date, instanceId, task: { file } } = row
  const start = row.startTime?.getTime()
  if (row.state !== 'running' || !file || !date || !instanceId || start === undefined || !Number.isFinite(start)) return
  return (run: AiRunRecord) => {
    const { taskId, origin } = run
    if (run.mode !== 'chat' || run.host === 'shell' || !origin?.project || origin.bot !== undefined ||
        origin.goal !== undefined || origin.role === 'coordinator' ||
        !taskId || run.instanceId !== instanceId || run.taskPath !== file.path || origin.task !== file.path ||
        start > run.startedAt || row.state !== 'running' || row.date !== date || row.instanceId !== instanceId ||
        row.startTime?.getTime() !== start || row.task.file !== file || (row.task.taskId ?? lateIds.get(file)) !== taskId) return
    timers.set(run, { chatId: run.id, host: run.host, startedAt: run.startedAt, file, taskId, instanceId, date, start })
  }
}

type TimedRow = Pick<TaskInstance, 'date' | 'instanceId' | 'startTime'> & {
  task: Pick<TaskInstance['task'], 'path' | 'taskId' | 'file'>
}

function owner(plugin: TaskChutePluginLike, row: TimedRow) {
  const runs = plugin.aiTaskManager?.getRuns?.() ?? []
  const start = row.startTime?.getTime()
  const { instanceId, task } = row
  const matches = runs.filter(run => {
    const timer = timers.get(run)
    return timer && timer.chatId === run.id && timer.host === run.host && timer.startedAt === run.startedAt &&
      timer.instanceId === instanceId && timer.date === row.date && timer.start === start &&
      timer.taskId === run.taskId && timer.taskId === (task.taskId ?? lateIds.get(timer.file)) &&
      timer.file.path === task.path && (!task.file || task.file === timer.file) &&
      plugin.app.vault.getAbstractFileByPath(task.path) === timer.file && run.origin?.task === task.path &&
      isTimerOfRun({ instanceId, startTime: new Date(timer.start).toISOString() }, run, runs)
  })
  if (matches.length === 1) return matches[0]
}

function sameThread(thread: ChatThread, run: AiRunRecord, path: string): boolean {
  return thread.id === run.id && thread.startedAt === run.startedAt && thread.host === run.host &&
    thread.sessionId === run.sessionId && thread.task === path && thread.project === run.origin?.project &&
    thread.role === run.origin?.role && !thread.bot && !thread.goal
}

/** A restored run can have a timer but no surviving proof tying its start to this chat. */
export function canCompleteThread(plugin: TaskChutePluginLike, run: AiRunRecord, timer: RunningTaskRecord): boolean {
  const { date, instanceId, startTime, taskPath, taskId } = timer
  const file = timers.get(run)?.file
  const thread = plugin.aiTaskManager?.getChatThreads()?.find(run.host, run.sessionId)
  return !!file && !!instanceId && !!thread && sameThread(thread, run, taskPath) &&
    Number.isSafeInteger(run.startedAt) && Math.floor(Date.now() / 1000) > Math.floor(run.startedAt / 1000) &&
    owner(plugin, { date, instanceId, startTime: new Date(startTime), task: { path: taskPath, taskId, file } }) === run
}

export function followThreadTimerEdit(plugin: TaskChutePluginLike, row: TaskInstance, next?: TaskInstance): void {
  const run = owner(plugin, row)
  if (!run) return
  if (next?.startTime && next.instanceId === row.instanceId && next.task === row.task && next.date === row.date) {
    timers.get(run)!.start = next.startTime.getTime()
  } else timers.delete(run)
}

export async function completeStoppedThread(
  plugin: TaskChutePluginLike, row: TaskInstance, removed: RunningTaskDeletion,
): Promise<void> {
  const manager = plugin.aiTaskManager
  const paths = plugin.pathManager
  if (!manager || !paths.getAiPath || row.state !== 'done' || !row.stopTime ||
      removed.instanceId !== row.instanceId || removed.taskPath !== row.task.path ||
      removed.taskId !== row.task.taskId || removed.stoppedTimer?.date !== row.date ||
      removed.stoppedTimer?.startMs !== row.startTime?.getTime()) return
  const run = owner(plugin, row)
  if (!run) return
  timers.delete(run)
  const endedAt = row.stopTime.getTime()
  if (!Number.isSafeInteger(run.startedAt) || Math.floor(endedAt / 1000) <= Math.floor(run.startedAt / 1000)) return
  const thread = manager.getChatThreads()?.find(run.host, run.sessionId)
  if (thread && !sameThread(thread, run, row.task.path)) return
  const folder = `${paths.getAiPath()}/Chats`
  const marks = new ThreadMarkStore(plugin.app.vault, () => folder, path => paths.ensureFolderExists(path))
  await marks.complete(run.id, endedAt)
}
