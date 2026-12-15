import type { Vault } from 'obsidian'
import {
  parseV2TimerBoard, reconcileV2TimerRollback,
  type RunningTaskRecord, type RunningTasksService, type V2TimerFile,
} from '@/features/core/services/RunningTasksService'
import { legacyTimerFile, matchesTimerFile, observeV2TimerRead, releasedTimerGroup } from './V2TimerReadObserver'
import { formatDate } from '@/utils/date'
import type { TaskInstance } from '@/types'
import type { AiTaskManager, AiTaskManagerDeps, AiTaskStartReservation } from './AiTaskManager'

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
  snapshot?: { date: string; rows: Map<string, RunningTaskRecord> }
  unwatch?: () => void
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
 * the reservation. Protect the one day it replaces independently of
 * locating the rejected timer, which may already have been moved or stopped.
 */
export class V2TimerHandoff {
  private readonly pending = new Map<string, PendingStart>()
  // A null value removes only that exact generation (including its old path).
  private readonly changes = new Map<string, RunningTaskRecord | null>()
  private readonly handoffAt = Date.now()
  private readonly cancelled = new Set<string>()
  private readonly vault: Vault
  private readonly group: string | null | undefined
  private file?: V2TimerFile
  private stopped = false
  private storageReady?: Promise<void>
  private finishSetup?: () => void
  // One verified adapter/path per handoff, including later plugin bundles.
  mutationTail?: Promise<void>

  constructor(reservations: Iterable<AiTaskStartReservation>, deps: AiTaskManagerDeps) {
    this.vault = deps.app.vault as Vault
    this.group = releasedTimerGroup(deps.logWriter)
    for (const reservation of reservations) this.pending.set(reservation.taskPath, { reservation, timers: new Map() })
  }

  get active(): boolean {
    return this.pending.size !== 0
  }

  // onload fences old starts before the configured log folder is known.
  // Only defer the refusal that triggers a v2 board write, never a launch.
  beginStorageSetup(graceMs: number): void {
    if (this.stopped || this.file || this.storageReady) return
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

  rejectReservedStart(
    reservation: AiTaskStartReservation | undefined, instanceId: string | undefined,
    path: string, reject: () => Promise<never>,
  ): Promise<never> | undefined {
    if (!reservation) return
    const entry = this.pending.get(reservation.taskPath)
    if (entry?.reservation !== reservation) return
    // Even without a readable board, never pass a v2 token to a new start.
    if (!instanceId || entry.releasing || entry.instanceId || reservation.taskPath !== path) return reject()
    entry.instanceId = instanceId
    return this.capture(entry, instanceId).then(() => {
      const refusal = reject()
      this.observeRollback(entry)
      return refusal
    })
  }

  private async capture(entry: PendingStart, instanceId: string): Promise<void> {
    // A unique board in the old writer's group is already usable. Waiting
    // for new settings here could outlive the lease and miss a queued stop.
    // A task-folder candidate alone allows observing v2's own read only.
    const indexed = !this.file && this.storageReady
      ? legacyTimerFile(this.vault, this.group, entry.reservation.taskPath)
      : undefined
    if (!this.file && !indexed && this.storageReady) await this.storageReady
    const file = this.file ?? (this.group ? indexed : undefined)
    if (this.stopped || entry.releasing || !file || !this.accepts(file)) return
    // v2 will replace the source board. Prefer the generation restored
    // before any move, even if the destination is now the only saved row.
    entry.owner = [...entry.timers.values()].find((timer) =>
      timer.instanceId === instanceId && timer.timerStartedAt <= this.handoffAt)
    await reconcileV2TimerRollback(file, this, (rows) => {
      if (this.stopped || entry.releasing) return rows
      const saved = this.current(rows)
      this.rememberDay(entry, file, saved)
      return rows
    }).catch((error: unknown) => {
      console.warn('[AiTask] Failed to read timers before v2 rollback', error)
    })
  }

  private rememberDay(entry: PendingStart, file: V2TimerFile, rows: RunningTaskRecord[]): void {
    if (!this.accepts(file) || !entry.instanceId) return
    const matches = rows.filter((row) => row.instanceId === entry.instanceId)
    const { taskPath } = entry.reservation
    if (!matches.length) {
      // Another v2 view can stop A before the pending B save. Trust absence
      // only in a confirmed file, never solely from a task-folder candidate.
      if ((!this.file && !this.group) || (!entry.owner && rows.some((row) => row.taskPath === taskPath))) return
    } else {
      const source = matches[0]
      if (matches.length !== 1 || source.taskPath !== taskPath) return
      const time = Date.parse(source.startTime)
      if (time > this.handoffAt || (entry.owner && entry.owner.timerStartedAt !== time)) return
      entry.owner ??= this.identify(source.date, taskPath, entry.instanceId, time)
      if (!entry.owner) return
    }
    // v2 moves a previous-day start to today's board before dispatch.
    // A move retains the start time. Without A, limit the repair to the
    // day of handoff, even if settings finish loading after midnight.
    const date = formatDate(new Date(entry.owner?.timerStartedAt ?? this.handoffAt))
    this.file = file
    entry.snapshot = { date, rows: byGeneration(rows.filter((row) => row.date === date)) }
  }

  private observeRollback(entry: PendingStart): void {
    if (this.stopped || entry.releasing) return
    const { taskPath } = entry.reservation
    try {
      const file = this.file ?? legacyTimerFile(this.vault, this.group, taskPath)
      if (!file || !this.accepts(file)) return
      entry.unwatch = observeV2TimerRead(file, (raw) => {
        // v2 reads again just before saving the day. Include any stop or
        // move committed after its first read, even when A is now absent.
        if (this.stopped || entry.releasing || !this.accepts(file)) return
        this.rememberDay(entry, file, parseV2TimerBoard(raw))
      })
    } catch { /* A missing or locked adapter cannot provide a verified read. */ }
  }

  stopObserving(): void {
    this.stopped = true
    for (const entry of this.pending.values()) {
      entry.unwatch?.()
      entry.unwatch = undefined
    }
  }

  accepts(file: V2TimerFile): boolean {
    if (this.file && (this.file.path !== file.path || this.file.adapter !== file.adapter)) return false
    return matchesTimerFile(this.vault, this.group, file)
  }

  // Register storage when the plugin or successor view becomes available,
  // and record each queued save before its first await so release queues its
  // repair behind even a first save with the rejected timer in its input.
  queued(storage: RunningTasksService, rows: RunningTaskRecord[] = []): void {
    this.endStorageSetup()
    const file = storage.v2TimerFile()
    if (!this.accepts(file)) return
    this.file = file
    for (const row of rows) {
      if (row.instanceId) this.identify(row.date, row.taskPath, row.instanceId, Date.parse(row.startTime))
    }
  }

  // The old bundle has its own write queue. A stop can see the stale board
  // after v2 wrote it but before our final repair, even inside a locked read.
  current(rows: RunningTaskRecord[]): RunningTaskRecord[] {
    const expected = new Map(this.changes)
    const captured = new Set<string>()
    const reserved = new Set<string>()
    for (const { snapshot, instanceId } of this.pending.values()) {
      if (instanceId) reserved.add(instanceId)
      if (!snapshot) continue
      captured.add(snapshot.date)
      // A confirmed save, move, rename or deletion supersedes the snapshot.
      for (const [id, row] of snapshot.rows) {
        if (!expected.has(id)) expected.set(id, row)
      }
    }
    if (!expected.size && !captured.size) return rows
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
      // Only the stale day can resurrect a stopped timer. Cancellation of
      // a reserved ID requires the exact generation above. For a restarted
      // sibling, prefer the later start even if both predate the handoff.
      const id = JSON.stringify([row.date, row.instanceId])
      if (!change && time <= this.handoffAt && captured.has(row.date) && !reserved.has(row.instanceId)) {
        const saved = additions.get(id)
        if (!saved || time <= Date.parse(saved.startTime)) return false
      }
      // Never overwrite a newer generation already present on disk.
      additions.delete(id)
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
    entry.unwatch?.()
    void this.reconcile(entry, manager).catch((error: unknown) => {
      console.warn('[AiTask] Failed to restore timers after v2 rollback', error)
    }).finally(() => {
      this.pending.delete(reservation.taskPath)
      if (!this.active) {
        this.endStorageSetup()
        this.changes.clear()
        this.cancelled.clear()
        this.file = undefined
      }
    })
  }

  private async reconcile(entry: PendingStart, manager: AiTaskManager): Promise<void> {
    for (const [id, timer] of entry.timers) {
      if (entry.instanceId && (entry.instanceId !== timer.instanceId || timer.timerStartedAt > this.handoffAt)) continue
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
    if (this.file && this.accepts(this.file)) {
      await reconcileV2TimerRollback(this.file, this, (rows) => this.current(rows))
    }
  }
}
