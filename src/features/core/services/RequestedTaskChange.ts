import type { TFile } from 'obsidian'
import type { TaskInstance } from '@/types'

/** What a screen other than today's list asks of a task's timer (LEV-424). */
export type TaskTimerChange =
  /** ▶: a new run today, or a run finished today going on from its own start. */
  | { kind: 'start' }
  /** ■ on every running timer of the note. `onDone` gets the row of today's list it finished, if one did. */
  | { kind: 'stop'; onDone?: (row: TaskInstance) => void }
  /** Back to not started: running timers and today's last finished run are undone. */
  | { kind: 'reset' }
  /** Done today without having been timed: `HH:mm` to `HH:mm`. */
  | { kind: 'complete'; start: string; stop: string }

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
  /** Lists a routine that is not due today as an extra row; its rule stays as it is. */
  addExtraRow(candidate: TaskInstance): Promise<TaskInstance | null>
  start(row: TaskInstance): Promise<void>
  /** Puts a finished row back to running from its own start. */
  resume(row: TaskInstance): Promise<void>
  complete(row: TaskInstance, start: string, stop: string): Promise<void>
  reset(row: TaskInstance): Promise<void>
  stopTimers(taskPath: string): Promise<void>
  /** Timers of the note still running from the list of another day. */
  loadTimersOffList(taskPath: string): Promise<TaskInstance[]>
  resetTimerOffList(timer: TaskInstance): Promise<void>
  /** Whether starting the row reopens an AI session, which makes the row it needs by itself. */
  reopensSession(row: TaskInstance): boolean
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
        this.reportDone(running, change.onDone)
        return 'changed'

      case 'reset': {
        for (const timer of offList) await this.host.resetTimerOffList(timer)
        const rows = isRunning ? running : this.lastDone(file.path)
        for (const row of rows) await this.host.reset(row)
        if (!isRunning && rows.length === 0) return 'unchanged'
        return rows.every((row) => row.state === 'idle') ? 'changed' : 'failed'
      }

      case 'start': {
        if (isRunning) return 'unchanged'
        const [idle] = this.rowsOf(file.path, 'idle')
        const [done] = this.lastDone(file.path)
        if (!idle && done) {
          await this.host.resume(done)
          return this.isRunning(file.path)
        }
        const row = idle ?? (await this.listToday(file))
        if (!row) return 'not-found'
        const reopens = this.host.reopensSession(row)
        await this.host.start(row)
        return reopens ? 'changed' : this.isRunning(file.path)
      }

      case 'complete': {
        // A running task is stopped, never given times over its own.
        if (isRunning) return 'failed'
        const row = this.rowsOf(file.path, 'idle')[0] ?? (await this.listToday(file))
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

  /** Puts a task that is not on today's list there, and returns its row. */
  private async listToday(file: TFile): Promise<TaskInstance | null> {
    const candidate = await this.host.loadCandidate(file)
    if (!candidate) return null
    try {
      if (candidate.task.isRoutine) return await this.host.addExtraRow(candidate)
      await this.host.moveCandidateToToday(candidate)
      return candidate
    } finally {
      this.host.dropCandidate(candidate)
    }
  }
}
