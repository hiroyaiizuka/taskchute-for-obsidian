import type { RunningTaskRecord, RunningTasksService } from '@/features/core/services/RunningTasksService'
import type { TaskInstance } from '@/types'
import type { AiTaskManager, AiTaskStartReservation } from './AiTaskManager'

interface RestoredTimer {
  taskPath: string
  instanceId: string
  timerStartedAt: number
  views: Map<TaskInstance, () => void>
}

interface PendingStart {
  reservation: AiTaskStartReservation
  timers: Map<string, RestoredTimer>
  releasing?: boolean
}

function key(date: string, path: string, id: string, startedAt: number): string {
  return JSON.stringify([date, path, id, startedAt])
}

function byGeneration(rows: RunningTaskRecord[]): Map<string, RunningTaskRecord> {
  const records = new Map<string, RunningTaskRecord>()
  for (const row of rows) {
    const time = Date.parse(row.startTime)
    if (row.instanceId && Number.isFinite(time)) {
      records.set(key(row.date, row.taskPath, row.instanceId, time), row)
    }
  }
  return records
}

/**
 * The old view rolls its timer back by writing a stale board before releasing
 * the reservation. Its read-modify-write can also lose the destination of a
 * concurrent move. Track only the rows changed by confirmed successor writes,
 * separately from deciding which timers belonged to the rejected v2 starts.
 */
export class V2TimerHandoff {
  private readonly pending = new Map<string, PendingStart>()
  // A null value removes only that exact generation (including its old path).
  private readonly changes = new Map<string, RunningTaskRecord | null>()
  private storage?: RunningTasksService

  constructor(reservations: Iterable<AiTaskStartReservation>) {
    for (const reservation of reservations) this.pending.set(reservation.taskPath, { reservation, timers: new Map() })
  }

  get active(): boolean {
    return this.pending.size !== 0
  }

  private identify(date: string, taskPath: string, instanceId: string, timerStartedAt: number) {
    const entry = this.pending.get(taskPath)
    if (!entry || entry.releasing || !instanceId || !Number.isFinite(timerStartedAt)) return
    // v2 reserved a path. A completed run may still own a sibling timer
    // on the same path, so the first row restored need not be the owner.
    const id = key(date, taskPath, instanceId, timerStartedAt)
    let timer = entry.timers.get(id)
    if (!timer) {
      timer = { taskPath, instanceId, timerStartedAt, views: new Map() }
      entry.timers.set(id, timer)
    }
    return timer
  }

  restored(date: string, instance: TaskInstance, idle: () => void): void {
    if (!instance.startTime) return
    this.identify(date, instance.task.path, instance.instanceId, instance.startTime.getTime())?.views.set(instance, idle)
  }

  // Register before the first await, so release queues its repair behind
  // even a first save that still has the rejected timer in its input.
  queued(storage: RunningTasksService, rows: RunningTaskRecord[] = []): void {
    this.storage = storage
    for (const row of rows) {
      if (row.instanceId) this.identify(row.date, row.taskPath, row.instanceId, Date.parse(row.startTime))
    }
  }

  // The old bundle has its own write queue. A stop can see the stale board
  // after v2 wrote it but before our final repair, even inside a locked read.
  current(rows: RunningTaskRecord[]): RunningTaskRecord[] {
    if (!this.changes.size) return rows
    const additions = new Map<string, RunningTaskRecord>()
    for (const row of this.changes.values()) {
      if (row) additions.set(JSON.stringify([row.date, row.instanceId]), row)
    }
    const kept = rows.filter((row) => {
      if (!row.instanceId) return true
      if (this.changes.get(key(row.date, row.taskPath, row.instanceId, Date.parse(row.startTime))) === null) return false
      // Never overwrite a newer generation already present on disk.
      additions.delete(JSON.stringify([row.date, row.instanceId]))
      return true
    })
    return kept.length !== rows.length || additions.size ? [...kept, ...additions.values()] : rows
  }

  committed(operation: 'save' | 'move' | 'rename' | 'delete', before: RunningTaskRecord[], after: RunningTaskRecord[]): void {
    if (!this.active) return
    const previous = byGeneration(before)
    const saved = byGeneration(after)
    for (const id of previous.keys()) {
      if (!saved.has(id)) this.changes.set(id, null)
    }
    for (const [id, row] of saved) {
      const added = !previous.has(id)
      // A stale leaf can still report a stopped timer. Only a confirmed
      // move or rename back can legitimately restore that same generation.
      if (this.changes.get(id) === null && !(added && (operation === 'move' || operation === 'rename'))) continue
      if (added || this.changes.has(id)) this.changes.set(id, row)
    }
  }

  release(reservation: AiTaskStartReservation, manager: AiTaskManager): void {
    const entry = this.pending.get(reservation.taskPath)
    if (entry?.reservation !== reservation || entry.releasing) return
    entry.releasing = true
    void this.reconcile(entry, manager).catch((error: unknown) => {
      console.warn('[AiTask] Failed to restore timers after v2 rollback', error)
    }).finally(() => {
      this.pending.delete(reservation.taskPath)
      if (!this.active) {
        this.changes.clear()
        this.storage = undefined
      }
    })
  }

  private async reconcile(entry: PendingStart, manager: AiTaskManager): Promise<void> {
    for (const [id, timer] of entry.timers) {
      if (manager.hasTaskRunLifecycle(timer.taskPath, timer)) continue
      this.changes.set(id, null)
      for (const [instance, idle] of timer.views) {
        if (instance.state === 'running' && instance.task.path === timer.taskPath &&
            instance.instanceId === timer.instanceId && instance.startTime?.getTime() === timer.timerStartedAt) {
          idle()
        }
      }
    }
    // A legitimate sibling does not exempt the rest of the board from
    // repair. Keep tracking successful changes until this queued read runs.
    await this.storage?.reconcileV2TimerRollback((rows) => this.current(rows))
  }
}
