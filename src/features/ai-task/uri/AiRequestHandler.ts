import { formatDate } from '@/utils/date'
import type { AiRunRecord } from '../types'
import { currentRunId, currentTurnStartedAt, hadRunId } from '../services/aiRunTurns'
import { CLI_ENDED_AT } from '../services/cliExit'
import { findActiveRunByTaskId, holdsTask, isStartOnTheWay, isTimerOfRun } from '../services/taskRunOwner'
import {
  AI_REQUEST_SCHEMA_VERSION,
  type AiRequest,
  type AiRequestParams,
  type AiRequestReason,
  type AiRequestResponse,
  type AiRequestRunInfo,
  type AiRequestScope,
  type AiRequestTarget,
  type AiRequestTaskInfo,
  type AiRequestTimerInfo,
  type RunTimerTarget,
} from './aiRequestProtocol'
import { parseAiRequest, readRequestId } from './parseAiRequest'

/** The part of AiTaskManager a request reads and drives. */
export interface AiRequestManager {
  getRuns(): AiRunRecord[]
  getRun(runId: string): AiRunRecord | undefined
  getActiveRunForTask(taskPath: string): AiRunRecord | undefined
  /** Also true while a start is still on its way (no run record yet). */
  hasTaskRunLifecycle(taskPath: string): boolean
  stopRun(runId: string): void
  /** False when the task had nothing to stop. */
  requestStopForTask(taskPath: string, options?: { evenIfRenamed?: boolean }): boolean
}

export interface AiRequestTaskNote extends AiRequestTaskInfo {
  isAiTask: boolean
}

/** A persisted TaskChute timer (running-task.json). */
export interface AiRequestRunningTimer {
  date: string
  taskPath: string
  taskTitle: string
  taskId?: string
  instanceId?: string
  startTime: string
}

/** Stops this one timer, only while its run is at work, and tells once it is stopped. */
export interface OnlyTimer {
  timer: AiRequestRunningTimer
  atWork: () => boolean
  stopped: () => void
}

export type AiRequestStartOutcome =
  | 'started'
  | 'already-running'
  | 'not-started'
  | 'not-found'
  | 'no-view'

export interface AiRequestHost {
  /** Null when AI tasks can run here, decided as the UI decides it. */
  unavailableReason(): AiRequestReason | null
  getManager(): AiRequestManager | undefined
  findTask(taskId: string): AiRequestTaskNote | null
  taskAtPath(path: string): AiRequestTaskNote | null
  /** Whether the note's AI made the run, also when the note was renamed since. */
  isRunOfTask(run: AiRunRecord, taskPath: string): boolean
  loadRunningTimers(): Promise<AiRequestRunningTimer[]>
  /** ▶ on the AI task, as today's run. */
  startAiTask(taskId: string): Promise<AiRequestStartOutcome>
  /** ■ on every running timer of the note, or on `only` one, whose AI is left to `stopped`. */
  stopTaskTimers(taskPath: string, only?: OnlyTimer): Promise<'done' | 'no-view'>
  /** Puts these finished runs' tabs away, wherever they are shown. Unlike ×, it leaves a timer that is still on. */
  closeRunTabs(runIds: readonly string[]): void
}

type Outcome = Omit<AiRequestResponse, 'schemaVersion' | 'requestId' | 'op' | 'handledAt'>

type Resolved = { task: AiRequestTaskNote } | { failure: Outcome }

const ACTIVE_STATUSES: ReadonlySet<AiRunRecord['status']> = new Set([
  'starting',
  'running',
  'stopping',
])

/**
 * Carries out one obsidian://taskchute request (LEV-459) through the same
 * paths as ▶, ■ and ×, and says what happened. Holds no state of its own:
 * every answer is read from the AI manager and the running timers.
 */
export class AiRequestHandler {
  constructor(
    private readonly host: AiRequestHost,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Null, and nothing done, when the request has no usable requestId to answer to. */
  async handle(params: AiRequestParams): Promise<AiRequestResponse | null> {
    const requestId = readRequestId(params)
    if (!requestId) return null
    let outcome: Outcome
    try {
      outcome = await this.run(params)
    } catch (error) {
      console.error('[AiRequest] Request failed', error)
      outcome = failure('internal_error', error instanceof Error ? error.message : String(error))
    }
    return {
      schemaVersion: AI_REQUEST_SCHEMA_VERSION,
      requestId,
      op: params['op'] ?? null,
      ...outcome,
      handledAt: this.now().toISOString(),
    }
  }

  private async run(params: AiRequestParams): Promise<Outcome> {
    // The paid line: nothing below runs without the license the UI asks for.
    const unavailable = this.host.unavailableReason()
    if (unavailable) return failure(unavailable, 'AI tasks are not available here.')
    const manager = this.host.getManager()
    if (!manager) return failure('ai_unavailable', 'AI tasks are not ready yet.')

    const parsed = parseAiRequest(params)
    if (!parsed.ok) return failure(parsed.reason, parsed.message)
    return this.dispatch(parsed.request, manager)
  }

  private dispatch(request: AiRequest, manager: AiRequestManager): Promise<Outcome> | Outcome {
    switch (request.op) {
      case 'start-ai':
        return this.startAi(request.taskId, manager)
      case 'stop-timer':
        return this.stopTimer(request.taskId, manager)
      case 'stop-run-timer':
        return this.stopRunTimer(request.target, manager)
      case 'stop-ai':
        return this.stopAi(request.target, manager)
      case 'close-ai-tabs':
        return this.closeTabs(request.target, request.scope, manager)
      case 'ai-status':
        return this.status(request.taskId, manager)
    }
  }

  private async startAi(taskId: string, manager: AiRequestManager): Promise<Outcome> {
    const resolved = this.resolveAiTask(taskId)
    if ('failure' in resolved) return resolved.failure
    const { task } = resolved
    // Of this note, or of another one with its taskId: the task has one AI.
    const activeRun = () =>
      manager.getActiveRunForTask(task.path) ?? findActiveRunByTaskId(manager.getRuns(), taskId)
    const alreadyRunning = async (): Promise<Outcome> => {
      const timers = await this.timersOf(task.path)
      const active = activeRun()
      const runs = manager.getRuns()
      const isOver = !active && !manager.hasTaskRunLifecycle(task.path) && !isStartOnTheWay() && timers.length > 0 &&
        timers.every((timer) => runs.some((run) => !ACTIVE_STATUSES.has(run.status) && isTimerOfRun(timer, run, runs) &&
          // Another device that starts the same row again uses the same id.
          Date.parse(timer.startTime) <= run.startedAt))
      return {
        ok: true,
        reason: 'already_running',
        task: taskInfo(task),
        runs: active ? [this.runInfo(active, manager)] : [],
        ...(isOver ? { aiRunning: false } : {}),
      }
    }
    if (
      manager.hasTaskRunLifecycle(task.path) ||
      activeRun() ||
      // One of another day, left on without its AI, does not hold back today's.
      (await this.timersOf(task.path)).some((timer) => timer.date === formatDate(this.now()))
    ) {
      return alreadyRunning()
    }

    const runIdsBefore = new Set(manager.getRuns().map((run) => run.id))
    switch (await this.host.startAiTask(taskId)) {
      case 'started':
        return {
          ok: true,
          task: taskInfo(task),
          runs: this.startedRunsOf(task.path, runIdsBefore, manager).map((run) => this.runInfo(run, manager)),
        }
      case 'already-running':
        return alreadyRunning()
      case 'not-started':
        return failure('start_failed', 'The AI task did not start; Obsidian shows why.', task)
      case 'not-found':
        return failure('task_not_found', `No task has taskId ${taskId}.`)
      case 'no-view':
        return failure('view_unavailable', 'Could not open a TaskChute view.', task)
    }
  }

  private async stopTimer(taskId: string | undefined, manager: AiRequestManager): Promise<Outcome> {
    let task: AiRequestTaskNote
    if (taskId) {
      const resolved = this.resolveAiTask(taskId)
      if ('failure' in resolved) return resolved.failure
      task = resolved.task
    } else {
      const running = await this.runningAiTasks()
      if (running.length === 0) {
        return { ok: true, reason: 'not_running', runs: [], timers: [] }
      }
      if (running.length > 1) {
        return {
          ...failure('ambiguous', 'More than one AI task is running; name one with taskId.'),
          candidates: running.map(taskInfo),
        }
      }
      task = running[0]
    }

    const before = await this.timersOf(task.path)
    if (before.length === 0) {
      return { ok: true, reason: 'not_running', task: taskInfo(task), runs: [], timers: [] }
    }
    const runsBefore = this.activeRunsOf(task.path, manager)
    if ((await this.host.stopTaskTimers(task.path)) === 'no-view') {
      return failure('view_unavailable', 'Could not open a TaskChute view.', task)
    }
    const after = await this.timersOf(task.path)
    const stopped = before.filter((timer) => !after.some((left) => sameTimer(left, timer)))
    const runs = runsBefore.map((run) => manager.getRun(run.id) ?? run).map((run) => this.runInfo(run, manager))
    const timers = stopped.map((timer) => this.timerInfo(timer))
    if (after.length > 0) {
      return { ...failure('stop_failed', 'The timer is still running.', task), runs, timers }
    }
    return { ok: true, task: taskInfo(task), runs, timers }
  }

  /** ■ on the timer of this run alone, never on a later turn, run or timer of the note. */
  private async stopRunTimer({ taskId, runId, timer: asked }: RunTimerTarget, manager: AiRequestManager): Promise<Outcome> {
    const run = manager.getRuns().find((candidate) => isTaskRun(candidate) && currentRunId(candidate) === runId)
    const note = run && this.host.taskAtPath(run.taskPath)
    // A copy of the note has the same taskId, and may be found first.
    const resolved = note?.taskId === taskId ? { task: note } : this.resolveAiTask(taskId)
    if ('failure' in resolved) return resolved.failure
    const { task } = resolved
    const replaced = () => failure('run_replaced', 'That run or its timer is no longer the one at work.', task)
    const stopping = run?.status === 'stopping'
    // Obsidian closing ended the AI, not its timer.
    const cutOff = run?.status === 'interrupted'
    const timers = await this.timersOf(task.path)
    if (!run || !(stopping || cutOff ? timers.length > 0 : holdsTask(run))) {
      return timers.length > 0 || (!stopping && manager.hasTaskRunLifecycle(task.path))
        ? replaced()
        : { ok: true, reason: 'not_running', task: taskInfo(task), runs: [], timers: [] }
    }
    const own = timers.filter((entry) => isTimerOfRun(entry, run, manager.getRuns()))
    // Two days can hold one id, and a start can be edited: the run is of the day it began on.
    const timer = own.length < 2 ? own[0] : own.find((entry) => entry.date === formatDate(new Date(run.startedAt)))
    if (!timer || (asked && (asked.instanceId !== timer.instanceId || asked.startedAt !== Date.parse(timer.startTime)))) {
      return replaced()
    }
    // An AI told to stop may be gone before its timer is stopped.
    const atWork = () => currentRunId(run) === runId && (cutOff ? isTimerOfRun(timer, run, manager.getRuns()) : holdsTask(run) || run.status === 'stopped')
    const aiAtWork = () => atWork() && holdsTask(run) && run.status !== 'stopping'
    // A row can be played again while its AI stops: a run's own timer starts before its AI.
    // One that joined the AI at work (▶) starts after it, and is refused here too.
    if (!cutOff && !aiAtWork() && Date.parse(timer.startTime) > currentTurnStartedAt(run)) return replaced()
    let timerStopped = false
    const stopped = () => {
      timerStopped = true
      if (aiAtWork()) manager.stopRun(run.id)
    }
    if ((await this.host.stopTaskTimers(task.path, { timer, atWork, stopped })) === 'no-view') {
      return failure('view_unavailable', 'Could not open a TaskChute view.', task)
    }
    const left = (await this.timersOf(task.path)).some((entry) => entry.date === timer.date && entry.startTime === timer.startTime && sameTimer(entry, timer))
    if (aiAtWork() || (left && atWork())) return failure('stop_failed', 'The timer or its AI is still running.', task)
    if (!timerStopped || currentRunId(run) !== runId) return replaced()
    return { ok: true, task: taskInfo(task), runs: [this.runInfo(run, manager)], timers: [this.timerInfo(timer)] }
  }

  private stopAi(target: AiRequestTarget, manager: AiRequestManager): Outcome {
    if ('runId' in target) {
      const run = findRun(manager, target.runId)
      if (!run) return failure('run_not_found', `No run has runId ${target.runId}.`)
      if (hadRunId(run, target.runId)) {
        // That turn is over. What runs now is a later one, not asked about.
        return { ok: true, reason: 'not_running', runs: [] }
      }
      if (!ACTIVE_STATUSES.has(run.status)) {
        return { ok: true, reason: 'not_running', runs: [this.runInfo(run, manager)] }
      }
      manager.stopRun(run.id)
      return { ok: true, runs: [this.runInfo(manager.getRun(run.id) ?? run, manager)] }
    }

    const resolved = this.resolveAiTask(target.taskId)
    if ('failure' in resolved) return resolved.failure
    const { task } = resolved
    const active = this.activeRunsOf(task.path, manager)
    // Also stops a start still on its way, as soon as it lands.
    const found = manager.requestStopForTask(task.path, { evenIfRenamed: true })
    // A manager kept from an earlier version does not know the renamed note.
    for (const run of active) {
      if (manager.getRun(run.id)?.status !== 'stopping') manager.stopRun(run.id)
    }
    if (!found && active.length === 0 && !manager.hasTaskRunLifecycle(task.path)) {
      return { ok: true, reason: 'not_running', task: taskInfo(task), runs: [] }
    }
    const runs = active.map((run) => this.runInfo(manager.getRun(run.id) ?? run, manager))
    return { ok: true, task: taskInfo(task), runs }
  }

  private closeTabs(
    target: AiRequestTarget | undefined,
    scope: AiRequestScope,
    manager: AiRequestManager,
  ): Outcome {
    const runs = manager.getRuns()
    let targets: AiRunRecord[]
    let task: AiRequestTaskNote | undefined
    if (target && 'runId' in target) {
      const run = findRun(manager, target.runId)
      if (!run) return failure('run_not_found', `No run has runId ${target.runId}.`)
      if (ACTIVE_STATUSES.has(run.status)) {
        return { ...failure('run_active', 'The run has not finished.'), runs: [this.runInfo(run, manager)] }
      }
      targets = [run]
    } else if (target) {
      const resolved = this.resolveAiTask(target.taskId)
      if ('failure' in resolved) return resolved.failure
      task = resolved.task
      const path = task.path
      targets = tabsOf(runs, (run) => isTaskRun(run) && this.host.isRunOfTask(run, path)).filter(isClosable)
    } else {
      // Terminals, and sessions resumed without a task, hold none: only 'all' takes them.
      targets = (scope === 'all' ? runs : tabsOf(runs, isTaskRun)).filter(isClosable)
    }

    this.host.closeRunTabs(targets.map((run) => run.id))
    // A closed tab's run is released from the manager; one still writing its
    // log closes once that is done, and says tabOpen until then.
    const closed = targets.map((run) => {
      const left = manager.getRun(run.id)
      return { ...this.runInfo(left ?? run, manager), tabOpen: left !== undefined && left.viewClosed !== true }
    })
    return { ok: true, ...(task ? { task: taskInfo(task) } : {}), runs: closed }
  }

  private async status(taskId: string | undefined, manager: AiRequestManager): Promise<Outcome> {
    if (!taskId) {
      const timers = await this.loadAiTimers()
      return {
        ok: true,
        runs: manager.getRuns().map((run) => this.runInfo(run, manager)),
        timers: timers.map((timer) => this.timerInfo(timer)),
      }
    }
    const resolved = this.resolveAiTask(taskId)
    if ('failure' in resolved) return resolved.failure
    const { task } = resolved
    const runs = tabsOf(manager.getRuns(), (run) => isTaskRun(run) && this.host.isRunOfTask(run, task.path))
    const timers = await this.timersOf(task.path)
    return {
      ok: true,
      task: taskInfo(task),
      runs: runs.map((run) => this.runInfo(run, manager)),
      timers: timers.map((timer) => this.timerInfo(timer)),
    }
  }

  private resolveAiTask(taskId: string): Resolved {
    const task = this.host.findTask(taskId)
    if (!task) return { failure: failure('task_not_found', `No task has taskId ${taskId}.`) }
    if (!task.isAiTask) {
      return { failure: failure('not_ai_task', 'The task is not an AI task.', task) }
    }
    return { task }
  }

  /** The runs that hold the task: not a session's shell left after its CLI ended (LEV-607). */
  private activeRunsOf(taskPath: string, manager: AiRequestManager): AiRunRecord[] {
    return manager
      .getRuns()
      .filter((run) => isTaskRun(run) && holdsTask(run) && this.host.isRunOfTask(run, taskPath))
  }

  /** The run this start made, still going or (a quick one) already over. */
  private startedRunsOf(
    taskPath: string,
    runIdsBefore: ReadonlySet<string>,
    manager: AiRequestManager,
  ): AiRunRecord[] {
    const active = this.activeRunsOf(taskPath, manager)
    if (active.length > 0) return active
    const started = manager
      .getRuns()
      .filter((run) => isTaskRun(run) && run.taskPath === taskPath && !runIdsBefore.has(run.id))
      .sort((a, b) => b.startedAt - a.startedAt)
    return started.slice(0, 1)
  }

  private async timersOf(taskPath: string): Promise<AiRequestRunningTimer[]> {
    return (await this.host.loadRunningTimers()).filter((timer) => timer.taskPath === taskPath)
  }

  private async loadAiTimers(): Promise<AiRequestRunningTimer[]> {
    return (await this.host.loadRunningTimers()).filter(
      (timer) => this.host.taskAtPath(timer.taskPath)?.isAiTask === true,
    )
  }

  /** The AI tasks with a running timer, one entry per note. */
  private async runningAiTasks(): Promise<AiRequestTaskNote[]> {
    const byPath = new Map<string, AiRequestTaskNote>()
    for (const timer of await this.loadAiTimers()) {
      const task = this.host.taskAtPath(timer.taskPath)
      if (task) byPath.set(task.path, task)
    }
    return [...byPath.values()]
  }

  private runInfo(run: AiRunRecord, manager: AiRequestManager): AiRequestRunInfo {
    const taskRun = isTaskRun(run)
    const parent = run.parentRunId === undefined ? undefined : manager.getRun(run.parentRunId)
    return {
      runId: currentRunId(run),
      kind: taskRun ? 'task' : 'session',
      status: run.status,
      taskId: taskRun ? (run.taskId ?? this.host.taskAtPath(run.taskPath)?.taskId ?? null) : null,
      taskPath: taskRun ? run.taskPath : null,
      name: run.taskName,
      host: run.host,
      mode: run.mode,
      startedAt: new Date(currentTurnStartedAt(run)).toISOString(),
      endedAt: run.endedAt === undefined ? null : new Date(run.endedAt).toISOString(),
      parentRunId: parent ? currentRunId(parent) : (run.parentRunId ?? null),
      tabOpen: run.viewClosed !== true,
      [CLI_ENDED_AT]: run[CLI_ENDED_AT] === undefined ? null : new Date(run[CLI_ENDED_AT]).toISOString(),
    }
  }

  private timerInfo(timer: AiRequestRunningTimer): AiRequestTimerInfo {
    return {
      taskId: timer.taskId ?? this.host.taskAtPath(timer.taskPath)?.taskId ?? null,
      path: timer.taskPath,
      name: timer.taskTitle,
      instanceId: timer.instanceId ?? null,
      startedAt: timer.startTime || null,
    }
  }
}

function failure(reason: AiRequestReason, message: string, task?: AiRequestTaskNote): Outcome {
  return { ok: false, reason, message, ...(task ? { task: taskInfo(task) } : {}), runs: [] }
}

function taskInfo(task: AiRequestTaskNote): AiRequestTaskInfo {
  return { taskId: task.taskId, path: task.path, name: task.name }
}

/** The conversation (or terminal) a turn's run id belongs to, also an earlier turn's. */
function findRun(manager: AiRequestManager, runId: string): AiRunRecord | undefined {
  const runs = manager.getRuns()
  return runs.find((run) => currentRunId(run) === runId) ?? runs.find((run) => hadRunId(run, runId))
}

/** An AI task's own run; goal and project sessions and terminals are not. */
function isTaskRun(run: AiRunRecord): boolean {
  return run.host !== 'shell' && run.taskPath.length > 0
}

/** Finished, with its tab still open. */
function isClosable(run: AiRunRecord): boolean {
  return !ACTIVE_STATUSES.has(run.status) && run.viewClosed !== true
}

/** The runs `isOwner` picks and the terminals opened beside them (their tabs share a row). */
function tabsOf(runs: readonly AiRunRecord[], isOwner: (run: AiRunRecord) => boolean): AiRunRecord[] {
  const ownerIds = new Set(runs.filter(isOwner).map((run) => run.id))
  return runs.filter(
    (run) => ownerIds.has(run.id) || (run.parentRunId !== undefined && ownerIds.has(run.parentRunId)),
  )
}

function sameTimer(a: AiRequestRunningTimer, b: AiRequestRunningTimer): boolean {
  return a.instanceId !== undefined
    ? a.instanceId === b.instanceId
    : a.taskPath === b.taskPath && a.startTime === b.startTime
}
