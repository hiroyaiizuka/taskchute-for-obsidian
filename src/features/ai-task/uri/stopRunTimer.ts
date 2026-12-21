import type { TaskChutePluginLike, TaskInstance } from '@/types'
import type { TFile } from 'obsidian'
import type { RunningTasksService, RunningTaskRecord } from '@/features/core/services/RunningTasksService'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { currentRunId } from '../services/aiRunTurns'
import { CLI_ENDED_AT } from '../services/cliExit'
import { holdsTask, isOwnedByTaskNote } from '../services/taskRunOwner'
import { readAiTaskConfig } from '../services/AiTaskFrontmatterReader'
import type { AiRunRecord } from '../types'
import type { AiRequestManager } from './AiRequestHandler'
import type { AiRequestTaskInfo, RunTimerTarget } from './aiRequestProtocol'

export type RunTimerResult =
  | 'run_replaced' | 'view_unavailable' | 'stop_failed' | 'not_running'
  | { task: AiRequestTaskInfo; run: AiRunRecord; timer: RunningTaskRecord }

export interface GuardedTimerStop {
  timer: RunningTaskRecord
  current: () => boolean
  markTimerCompleted: () => Date | undefined
  select: (records: readonly RunningTaskRecord[]) => RunningTaskRecord | undefined
}

type CompleteTimer = (stop: GuardedTimerStop) => Promise<boolean | 'no-view'>

export async function stopRunTimer(
  plugin: TaskChutePluginLike,
  manager: AiRequestManager,
  storage: RunningTasksService,
  target: RunTimerTarget,
  runningRows: () => TaskInstance[],
  complete: CompleteTimer,
): Promise<RunTimerResult> {
  const { taskId, runId } = target
  const { app } = plugin
  const folder = plugin.pathManager.getTaskFolderPath()
  const findNote = () => {
    const files = listFilesInFolder(app, folder, { markdownOnly: true })
    let match: TFile | undefined
    for (const file of files) {
      const cache = app.metadataCache.getFileCache(file)
      if (!cache) return undefined
      if (extractTaskIdFromFrontmatter(cache.frontmatter) !== taskId) continue
      if (match) return undefined
      match = file
    }
    return match
  }
  const note = findNote()
  const runs = manager.getRuns().filter((candidate) => currentRunId(candidate) === runId)
  if (!note || runs.length !== 1) return 'run_replaced'
  const run = runs[0]
  const task = { taskId, path: note.path, name: note.basename }
  const { instanceId, timerStartedAt } = run
  const current = () =>
    plugin.aiTaskManager === manager && manager.getRun(run.id) === run &&
    currentRunId(run) === runId && run.host !== 'shell' && run.taskId === taskId &&
    run.instanceId === instanceId && run.timerStartedAt === timerStartedAt &&
    note.path === task.path && findNote() === note && !!readAiTaskConfig(app.metadataCache.getFileCache(note)?.frontmatter) &&
    isOwnedByTaskNote(app, folder, run, task.path) &&
    !manager.getRuns().some((other) => other !== run && holdsTask(other) &&
      (other.taskId === taskId || other.taskPath === task.path || currentRunId(other) === runId))
  if (!current() || (target.timer &&
    (target.timer.instanceId !== instanceId || target.timer.startedAt !== timerStartedAt))) return 'run_replaced'
  const related = (record: RunningTaskRecord) =>
    record.taskPath === task.path || record.taskId === taskId || (!!instanceId && record.instanceId === instanceId)
  const visible = () => runningRows().filter((row) =>
    row.task.path === task.path || row.task.taskId === taskId || row.instanceId === instanceId)
  if (!holdsTask(run)) {
    return storage.inspectTimers((records) =>
      current() && !holdsTask(run) && !manager.hasTaskRunLifecycle(task.path) && !records.some(related) && !visible().length
        ? 'not_running' : 'run_replaced')
  }
  if (!instanceId || !Number.isFinite(timerStartedAt) || run.status !== 'running') return 'run_replaced'
  const running = () => run.status === 'running' && holdsTask(run)
  const claimed = () => run.pendingTimerStopRunId === runId || run.timerStopRunId === runId
  const sessionEnded = () => run.endsWithProcess === true && claimed() && !holdsTask(run) &&
    (run[CLI_ENDED_AT] !== undefined || run.endedAt !== undefined) && !manager.hasTaskRunLifecycle(task.path)
  const ownsTimer = () => current() && (running() || sessionEnded()) && visible().every((row) =>
    row.task.path === task.path && row.task.taskId === taskId && row.instanceId === instanceId &&
    row.startTime?.getTime() === timerStartedAt)
  const select = (records: readonly RunningTaskRecord[]) => {
    const candidates = records.filter(related)
    const record = candidates[0]
    if (candidates.length !== 1 || !ownsTimer() || record.taskId !== taskId || record.taskPath !== task.path ||
      record.instanceId !== instanceId || Date.parse(record.startTime) !== timerStartedAt) return undefined
    return record
  }
  const timer = await storage.inspectTimers(select)
  if (!timer || !running() || !current() || claimed()) return 'run_replaced'

  const stop: GuardedTimerStop = {
    timer,
    current: ownsTimer,
    markTimerCompleted: () => {
      if (run.endsWithProcess) run.timerStopRunId = runId
      const end = run[CLI_ENDED_AT] ?? run.endedAt
      return end === undefined ? undefined : new Date(end)
    },
    select: (records) => {
      const latest = select(records)
      return latest?.date === timer.date ? latest : undefined
    },
  }
  run.pendingTimerStopRunId = runId
  try {
    const completed = await complete(stop)
    if (completed === 'no-view') return 'view_unavailable'
    if (!completed) return 'run_replaced'
  } finally {
    try {
      // The session watcher deferred this exit. If the row never transitioned,
      // apply the exit once through the same guarded stop, never by path.
      if (run.timerStopRunId !== runId && sessionEnded() && ownsTimer()) await complete(stop)
    } finally {
      if (run.pendingTimerStopRunId === runId) delete run.pendingTimerStopRunId
    }
  }

  // No await between the final ownership check and signalling this conversation.
  return storage.inspectTimers((records): RunTimerResult => {
    if (!ownsTimer() || records.some(related) || visible().length) return 'run_replaced'
    if (running()) manager.stopRun(run.id)
    if (currentRunId(run) !== runId) return 'run_replaced'
    if (run.status === 'running' && holdsTask(run)) return 'stop_failed'
    return { task, run: { ...run }, timer }
  })
}
