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
  timers: Map<string, RestoredTimer>
  instanceId?: string
  owner?: RestoredTimer
  snapshot?: Map<string, RunningTaskRecord>
  releasing?: boolean
}

function key(date: string, path: string, id: string, startedAt: number): string {
  return JSON.stringify([date, path, id, startedAt])
}

function timerIdentity(instanceId: string, startedAt: number): string {
  return JSON.stringify([instanceId, startedAt])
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
 * concurrent move. Capture the committed board independently of locating
 * the rejected timer, which may already have been moved or stopped.
 */
export class V2TimerHandoff {
  private readonly pending = new Map<string, PendingStart>()
  // A null value removes only that exact generation (including its old path).
  private readonly changes = new Map<string, RunningTaskRecord | null>()
  private readonly handoffAt = Date.now()
  private readonly cancelled = new Set<string>()
  private storage?: RunningTasksService
  private storageReady?: Promise<void>
  private finishSetup?: () => void

  constructor(reservations: Iterable<AiTaskStartReservation>) {
    for (const reservation of reservations) this.pending.set(reservation.taskPath, { reservation, timers: new Map() })
  }

  get active(): boolean {
    return this.pending.size !== 0
  }

  // onload fences old starts before the configured log folder is known.
  // Only defer the refusal that triggers a v2 board write, never a launch.
  beginStorageSetup(graceMs: number): void {
    if (this.storage || this.storageReady) return
    this.storageReady = new Promise<void>((resolve) => {
      const timeout = window.setTimeout(() => this.endStorageSetup(), graceMs)
      this.finishSetup = () => {
        window.clearTimeout(timeout)
        resolve()
      }
    })
  }

  endStorageSetup(): void {
    this.finishSetup?.()
    this.finishSetup = undefined
  }

  private identify(date: string, taskPath: string, instanceId: string, timerStartedAt: number) {
    const entry = this.pending.get(taskPath)
    if (!entry || entry.releasing || !instanceId || !Number.isFinite(timerStartedAt)) return
    // v2 reserved a path. A completed run may still own a sibling timer
    // on the same path, so the first row restored need not be the owner.
    const id = key(date, taskPath, instanceId, timerStartedAt)
    let timer = entry.timers.get(id)
    if (!timer) {
      timer = { date, taskPath, instanceId, timerStartedAt, views: new Map() }
      entry.timers.set(id, timer)
    }
    return timer
  }

  restored(date: string, instance: TaskInstance, idle: () => void): void {
    if (!instance.startTime) return
    this.identify(date, instance.task.path, instance.instanceId, instance.startTime.getTime())?.views.set(instance, idle)
  }

  beforeRollback(reservation?: AiTaskStartReservation, instanceId?: string): Promise<void> | undefined {
    if (!reservation) return
    const entry = this.pending.get(reservation.taskPath)
    if (entry?.reservation !== reservation) return
    // Even without a readable board, never pass a v2 token to a new start.
    if (!instanceId || entry.releasing) return Promise.resolve()
    entry.instanceId = instanceId
    return this.capture(entry, instanceId)
  }

  private async capture(entry: PendingStart, instanceId: string): Promise<void> {
    if (!this.storage && this.storageReady) await this.storageReady
    if (!this.storage || entry.releasing) return
    // v2 will replace the source board. Prefer the generation restored
    // before any move, even if the destination is now the only saved row.
    entry.owner = [...entry.timers.values()].find((timer) => timer.instanceId === instanceId)
    await this.storage.reconcileV2TimerRollback((rows) => {
      const saved = this.current(rows)
      const source = saved.find((row) => row.instanceId === instanceId && row.taskPath === entry.reservation.taskPath)
      if (!entry.owner && source) {
        entry.owner = this.identify(source.date, source.taskPath, instanceId, Date.parse(source.startTime))
      }
      // v2 gives us only an instance ID. Its old view can replace a day
      // with no remaining rows, even when the timer is now on another day.
      // Trust absence only after a successful read and only for the duration
      // of this rollback. Another reservation may remain pending much longer.
      entry.snapshot = byGeneration(saved)
      return rows
    }).catch((error: unknown) => {
      console.warn('[AiTask] Failed to read timers before v2 rollback', error)
    })
  }

  // Register storage when the plugin or successor view becomes available,
  // and record each queued save before its first await so release queues its
  // repair behind even a first save with the rejected timer in its input.
  queued(storage: RunningTasksService, rows: RunningTaskRecord[] = []): void {
    this.storage = storage
    this.endStorageSetup()
    for (const row of rows) {
      if (row.instanceId) this.identify(row.date, row.taskPath, row.instanceId, Date.parse(row.startTime))
    }
  }

  // The old bundle has its own write queue. A stop can see the stale board
  // after v2 wrote it but before our final repair, even inside a locked read.
  current(rows: RunningTaskRecord[]): RunningTaskRecord[] {
    const expected = new Map(this.changes)
    let captured = false
    for (const { snapshot } of this.pending.values()) {
      if (!snapshot) continue
      captured = true
      // A confirmed save, move, rename or deletion supersedes the snapshot.
      for (const [id, row] of snapshot) {
        if (!expected.has(id)) expected.set(id, row)
      }
    }
    if (!expected.size && !captured) return rows
    const additions = new Map<string, RunningTaskRecord>()
    for (const row of expected.values()) {
      if (row?.instanceId && !this.cancelled.has(timerIdentity(row.instanceId, Date.parse(row.startTime)))) {
        additions.set(JSON.stringify([row.date, row.instanceId]), row)
      }
    }
    const kept = rows.filter((row) => {
      if (!row.instanceId) return true
      const time = Date.parse(row.startTime)
      const change = expected.get(key(row.date, row.taskPath, row.instanceId, time))
      if (change === null || this.cancelled.has(timerIdentity(row.instanceId, time))) return false
      // Only the old view's pre-update rows can have reappeared through
      // its stale board save. Keep newer starts and confirmed changes.
      if (!change && time <= this.handoffAt && captured) return false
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
        this.endStorageSetup()
        this.changes.clear()
        this.cancelled.clear()
        this.storage = undefined
      }
    })
  }

  private async reconcile(entry: PendingStart, manager: AiTaskManager): Promise<void> {
    for (const [id, timer] of entry.timers) {
      if (entry.instanceId && entry.instanceId !== timer.instanceId) continue
      if (entry.owner && entry.owner.timerStartedAt !== timer.timerStartedAt) continue
      if (manager.hasTaskRunLifecycle(timer.taskPath, timer)) continue
      this.changes.set(id, null)
      // A move retains both fields, including when its write is still
      // queued or no view ever opened the destination day.
      this.cancelled.add(timerIdentity(timer.instanceId, timer.timerStartedAt))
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
