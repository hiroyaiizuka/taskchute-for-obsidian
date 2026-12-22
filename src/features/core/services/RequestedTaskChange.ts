import type { TFile } from 'obsidian'
import type { TaskInstance } from '@/types'
import type { TaskLogEntry } from '@/types/ExecutionLog'

/** A run as it was before a reset undid it. `entry` is its record, once it was finished. */
export interface UndoneRun {
  instanceId: string
  startTime: Date
  entry: TaskLogEntry | null
}

/** What a screen other than today's list asks of a task's timer (LEV-424). */
export type TaskTimerChange =
  /** ▶: a new run today, or a run finished today going on from its own start. */
  | { kind: 'start' }
  /** ■ on every running timer of the note. `onDone` gets the row of today's list it finished, if one did. */
  | { kind: 'stop'; onDone?: (row: TaskInstance) => void }
  /** Back to not started: running timers and today's last finished run are undone. */
  | { kind: 'reset'; onUndone?: (runs: UndoneRun[]) => void }
  /** What a reset undid, as it was. `onUndone` is not told of runs this cannot bring back. */
  | { kind: 'restore'; runs: readonly UndoneRun[] }
  /** Done today without having been timed: `HH:mm` to `HH:mm`. `again` also after a run finished today. */
  | { kind: 'complete'; start: string; stop: string; again?: boolean }

/** 'unchanged': it was already so. 'not-found': no task note there, or one taken off today's list. */
export type TaskTimerChangeOutcome = 'changed' | 'unchanged' | 'not-found' | 'failed'

export interface RequestedTaskChangeHost {
  /** The rows of today's list. */
  getRows(): readonly TaskInstance[]
  /** Loads the note's row for today without listing it; null when it cannot be listed today. */
  loadCandidate(file: TFile): Promise<TaskInstance | null>
  /** Forgets a candidate, once it has been used. */
  dropCandidate(candidate: TaskInstance): void
  /** Lists a one-off task's candidate today, and gives its note today's date. */
  moveCandidateToToday(candidate: TaskInstance): Promise<void>
  /** Lists the row's task once more today; a routine's rule stays as it is. */
  addExtraRow(row: TaskInstance): Promise<TaskInstance | null>
  /** False when its AI cannot run; the person has been told why. */
  canStart(row: TaskInstance): Promise<boolean>
  start(row: TaskInstance): Promise<void>
  /** Whether anything was written about a finished row. */
  hasComment(row: TaskInstance): Promise<boolean>
  /** Puts a finished row back to running from its own start; its log entry goes. */
  resume(row: TaskInstance): Promise<void>
  complete(row: TaskInstance, start: string, stop: string): Promise<void>
  /** False when it could not be saved. */
  reset(row: TaskInstance): Promise<boolean>
  /** The row's run, to bring back later; null when it could not be. */
  remember(row: TaskInstance): Promise<UndoneRun | null>
  /** Writes a finished run's record again and reads the list in; false when it did not come back. */
  restoreFinished(run: UndoneRun, file: TFile): Promise<boolean>
  /** The timer goes on from when the run started. */
  restoreTimer(row: TaskInstance, run: UndoneRun): Promise<void>
  stopTimers(taskPath: string): Promise<void>
  /** Timers of the note still running from the list of another day. */
  loadTimersOffList(taskPath: string): Promise<TaskInstance[]>
  resetTimerOffList(timer: TaskInstance): Promise<boolean>
  /** Whether the note is an AI session's: starting it reopens its conversation, which makes the row it needs. */
  isSession(file: TFile): boolean
  /** False when the conversation could not be opened again. */
  reopenSession(file: TFile): Promise<boolean>
}

/** Changes a task's timer the way its row on today's list would, whether or not it has one. */
export class RequestedTaskChange {
  constructor(private readonly host: RequestedTaskChangeHost) {}

  async apply(file: TFile, change: TaskTimerChange): Promise<TaskTimerChangeOutcome> {
    const running = this.rowsOf(file.path, 'running')
    const offList = await this.host.loadTimersOffList(file.path)
    const isRunning = running.length + offList.length > 0

    switch (change.kind) {
      case 'stop':
        if (!isRunning) return 'unchanged'
        await this.host.stopTimers(file.path)
        if (this.rowsOf(file.path, 'running').length > 0) return 'failed'
        if ((await this.host.loadTimersOffList(file.path)).length > 0) return 'failed'
        this.reportDone(running, change.onDone)
        return 'changed'

      case 'reset': {
        let saved = true
        const rows = isRunning ? running : this.lastDone(file.path)
        const runs = change.onUndone ? await Promise.all(rows.map((row) => this.host.remember(row))) : []
        for (const timer of offList) saved = (await this.host.resetTimerOffList(timer)) && saved
        for (const row of rows) saved = (await this.host.reset(row)) && saved
        if (!isRunning && rows.length === 0) return 'unchanged'
        if (!saved) return 'failed'
        const known = runs.filter((run) => run !== null)
        if (offList.length === 0 && known.length === rows.length) change.onUndone?.(known)
        return 'changed'
      }

      case 'restore': {
        // Started or done again since: that run stays.
        const ids = new Set(change.runs.map((run) => run.instanceId))
        const again = this.host.getRows().some((row) => ids.has(row.instanceId) && row.state !== 'idle')
        if (isRunning || again) return 'failed'
        for (const run of change.runs) {
          if (run.entry) {
            if (!(await this.host.restoreFinished(run, file))) return 'failed'
            continue
          }
          const idle = this.rowsOf(file.path, 'idle')
          const row = idle.find((it) => it.instanceId === run.instanceId) ?? idle.at(0) ?? (await this.listToday(file))
          if (!row) return 'not-found'
          await this.host.restoreTimer(row, run)
        }
        return 'changed'
      }

      case 'start': {
        if (isRunning) return 'unchanged'
        if (this.host.isSession(file)) return (await this.host.reopenSession(file)) ? 'changed' : 'failed'
        const idle = this.rowsOf(file.path, 'idle').at(0)
        const [done] = this.lastDone(file.path)
        if (!idle && done) {
          // What was written about the run would go with it, so that run stays and another starts.
          if (await this.host.hasComment(done)) {
            if (!(await this.host.canStart(done))) return 'failed'
            const extra = await this.host.addExtraRow(done)
            if (!extra) return 'failed'
            await this.host.start(extra)
          } else {
            await this.host.resume(done)
          }
          return this.isRunning(file.path)
        }
        const row = idle ?? (await this.listToday(file, (candidate) => this.host.canStart(candidate)))
        if (row === 'refused') return 'failed'
        if (!row) return 'not-found'
        await this.host.start(row)
        return this.isRunning(file.path)
      }

      case 'complete': {
        // A running task is stopped, never given times over its own.
        if (isRunning || !isPast(change.start, change.stop, new Date())) return 'failed'
        const idle = this.rowsOf(file.path, 'idle').at(0)
        const done = this.lastDone(file.path).at(0)
        if (!idle && done && !change.again) return 'unchanged'
        const row = idle ?? (await (done ? this.host.addExtraRow(done) : this.listToday(file)))
        if (!row) return 'not-found'
        await this.host.complete(row, change.start, change.stop)
        return 'changed'
      }
    }
  }

  private isRunning(path: string): TaskTimerChangeOutcome {
    return this.rowsOf(path, 'running').length > 0 ? 'changed' : 'failed'
  }

  private rowsOf(path: string, state: TaskInstance['state']): TaskInstance[] {
    return this.host.getRows().filter((row) => row.state === state && row.task.path === path)
  }

  /** The note's run that finished last today, or none. */
  private lastDone(path: string): TaskInstance[] {
    const stoppedAt = (row: TaskInstance) => row.stopTime?.getTime() ?? 0
    return this.rowsOf(path, 'done').sort((a, b) => stoppedAt(b) - stoppedAt(a)).slice(0, 1)
  }

  /** Tells of the row that finished last among those that were running. */
  private reportDone(ran: readonly TaskInstance[], onDone?: (row: TaskInstance) => void): void {
    const ids = new Set(ran.map((row) => row.instanceId))
    const [done] = ran.length > 0 ? this.lastDone(ran[0].task.path ?? '') : []
    if (done && ids.has(done.instanceId)) onDone?.(done)
  }

  /** Puts a task that is not on today's list there, and returns its row. One not `accepted` keeps its own day. */
  private async listToday(file: TFile): Promise<TaskInstance | null>
  private async listToday(
    file: TFile,
    accepted: (candidate: TaskInstance) => Promise<boolean>,
  ): Promise<TaskInstance | 'refused' | null>
  private async listToday(
    file: TFile,
    accepted?: (candidate: TaskInstance) => Promise<boolean>,
  ): Promise<TaskInstance | 'refused' | null> {
    const candidate = await this.host.loadCandidate(file)
    if (!candidate) return null
    try {
      if (accepted && !(await accepted(candidate))) return 'refused'
      if (candidate.task.isRoutine) return await this.host.addExtraRow(candidate)
      await this.host.moveCandidateToToday(candidate)
      return candidate
    } finally {
      this.host.dropCandidate(candidate)
    }
  }
}

/** Whether today had `start` before `stop`, and both are over: a run never ends tomorrow or later today. */
function isPast(start: string, stop: string, now: Date): boolean {
  const minutes = (time: string) => {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(time)
    return match ? Number(match[1]) * 60 + Number(match[2]) : NaN
  }
  return minutes(start) < minutes(stop) && minutes(stop) <= now.getHours() * 60 + now.getMinutes()
}
