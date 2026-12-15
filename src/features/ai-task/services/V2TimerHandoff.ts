import type { RunningTaskRecord, RunningTasksService } from '@/features/core/services/RunningTasksService'
import type { TaskInstance } from '@/types'
import type { AiTaskManager, AiTaskStartReservation } from './AiTaskManager'

interface RestoredTimer {
  date: string
  taskPath: string
  instanceId: string
  timerStartedAt: number
  views: Map<TaskInstance, () => void>
}

interface PendingStart {
  reservation: AiTaskStartReservation
  timer?: RestoredTimer
  releasing?: boolean
}

// Changes are scoped to one board date. null means this exact timer was removed.
type TimerChanges = Map<string, RunningTaskRecord | null>

function key(path: string, id: string, startedAt: number): string {
  return JSON.stringify([path, id, startedAt])
}

function byGeneration(rows: RunningTaskRecord[], date: string): Map<string, RunningTaskRecord> {
  const records = new Map<string, RunningTaskRecord>()
  for (const row of rows) {
    const time = Date.parse(row.startTime)
    if (row.date === date && row.instanceId && Number.isFinite(time)) {
      records.set(key(row.taskPath, row.instanceId, time), row)
    }
  }
  return records
}

function mergeChanges(rows: RunningTaskRecord[], date: string, changes: TimerChanges) {
  const additions = new Map<string, RunningTaskRecord>()
  for (const row of changes.values()) {
    if (row?.instanceId) additions.set(row.instanceId, row)
  }
  const kept = rows.filter((row) => {
    if (row.date !== date || !row.instanceId) return true
    if (changes.get(key(row.taskPath, row.instanceId, Date.parse(row.startTime))) === null) return false
    // Never overwrite a newer generation already present on disk.
    additions.delete(row.instanceId)
    return true
  })
  if (kept.length !== rows.length || additions.size) return [...kept, ...additions.values()]
}

/**
 * A v2 view writes its stale board before releasing its timer reservation.
 * Keep only confirmed changes from successor views while that write is
 * outstanding. A stop can use a different TaskInstance on another board.
 */
export class V2TimerHandoff {
  private readonly pending = new Map<string, PendingStart>()
  private readonly changes = new Map<string, TimerChanges>()
  private storage?: RunningTasksService

  constructor(reservations: Iterable<AiTaskStartReservation>) {
    for (const reservation of reservations) this.pending.set(reservation.taskPath, { reservation })
  }

  get active(): boolean {
    return this.pending.size !== 0
  }

  private identify(date: string, taskPath: string, instanceId: string, timerStartedAt: number) {
    const entry = this.pending.get(taskPath)
    if (!entry || !instanceId || !Number.isFinite(timerStartedAt)) return
    const timer = entry.timer ??= { date, taskPath, instanceId, timerStartedAt, views: new Map() }
    if (timer.date === date && timer.instanceId === instanceId && timer.timerStartedAt === timerStartedAt) {
      return timer
    }
  }

  restored(date: string, instance: TaskInstance, idle: () => void): void {
    if (!instance.startTime) return
    this.identify(date, instance.task.path, instance.instanceId, instance.startTime.getTime())?.views.set(instance, idle)
  }

  committed(storage: RunningTasksService, before: RunningTaskRecord[], after: RunningTaskRecord[]): void {
    if (!this.active) return
    // Cross-day starts and off-screen stops can precede mounting the board.
    for (const row of before) {
      if (row.instanceId) this.identify(row.date, row.taskPath, row.instanceId, Date.parse(row.startTime))
    }
    const dates = new Set([...this.pending.values()].map((entry) => entry.timer?.date))
    for (const date of dates) {
      if (!date) continue
      const previous = byGeneration(before, date)
      const saved = byGeneration(after, date)
      const changes = this.changes.get(date) ?? new Map<string, RunningTaskRecord | null>()
      for (const id of previous.keys()) {
        if (!saved.has(id)) changes.set(id, null)
      }
      for (const [id, row] of saved) {
        // A stale leaf can still report a stopped timer. Only a move
        // back from another date restores that exact start time.
        if (changes.get(id) === null && !before.some((source) =>
          source.date !== date && source.instanceId === row.instanceId &&
          source.taskPath === row.taskPath && source.startTime === row.startTime,
        )) continue
        if (!previous.has(id) || changes.has(id)) changes.set(id, row)
      }
      if (changes.size) {
        this.changes.set(date, changes)
        this.storage = storage
      }
    }
  }

  release(reservation: AiTaskStartReservation, manager: AiTaskManager): void {
    const entry = this.pending.get(reservation.taskPath)
    if (entry?.reservation !== reservation || entry.releasing) return
    entry.releasing = true
    void this.reconcile(entry.timer, manager).catch((error: unknown) => {
      console.warn('[AiTask] Failed to restore timers after v2 rollback', error)
    }).finally(() => {
      this.pending.delete(reservation.taskPath)
      if (!this.active) {
        this.changes.clear()
        this.storage = undefined
      }
    })
  }

  private async reconcile(timer: RestoredTimer | undefined, manager: AiTaskManager): Promise<void> {
    if (!timer || manager.hasTaskRunLifecycle(timer.taskPath, timer)) return
    for (const [instance, idle] of timer.views) {
      if (instance.state === 'running' && instance.task.path === timer.taskPath &&
          instance.instanceId === timer.instanceId && instance.startTime?.getTime() === timer.timerStartedAt) {
        idle()
      }
    }
    timer.views.clear()
    const changes = this.changes.get(timer.date)
    if (!changes || !this.storage) return
    // Keep listening through already queued stops. Another v2 reservation
    // on this date may still write the old generation back a second time.
    changes.set(key(timer.taskPath, timer.instanceId, timer.timerStartedAt), null)
    await this.storage.reconcileV2TimerRollback((rows) => mergeChanges(rows, timer.date, changes))
  }
}
