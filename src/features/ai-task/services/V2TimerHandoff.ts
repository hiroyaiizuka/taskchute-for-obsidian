import type { TaskInstance } from '@/types'
import type { AiTaskManager, AiTaskStartReservation } from './AiTaskManager'

interface RestoredTimer {
  date: string
  taskPath: string
  instanceId: string
  timerStartedAt: number
  views: Map<TaskInstance, () => void>
  rolledBack: boolean
  resave?: () => Promise<void>
}

function matches(timer: RestoredTimer, instance: TaskInstance): boolean {
  return instance.task.path === timer.taskPath && instance.instanceId === timer.instanceId &&
    instance.startTime?.getTime() === timer.timerStartedAt
}

/**
 * The old view releases its reservation in finally, after rolling back the
 * timer and writing its entire (possibly stale) board. Until then a new view
 * can restore that timer and save other starts or stops on the same day.
 * Keep only the reservations present at acquisition and the latest such save.
 */
export class V2TimerHandoff {
  private readonly pending = new Map<string, {
    reservation: AiTaskStartReservation
    timer?: RestoredTimer
  }>()

  constructor(reservations: Iterable<AiTaskStartReservation>) {
    for (const reservation of reservations) this.pending.set(reservation.taskPath, { reservation })
  }

  restored(date: string, instance: TaskInstance, idle?: () => void): void {
    const entry = this.pending.get(instance.task.path)
    if (!entry || !instance.startTime) return
    const timer = entry.timer ??= {
      date, taskPath: instance.task.path, instanceId: instance.instanceId, timerStartedAt: instance.startTime.getTime(),
      views: new Map(), rolledBack: false,
    }
    if (idle && timer.date === date && matches(timer, instance)) timer.views.set(instance, idle)
  }

  rememberSave(date: string, running: TaskInstance[], save: (rows: TaskInstance[]) => Promise<void>): void {
    if (!this.pending.size) return
    // A second cross-day start preserves today's timers before mounting
    // today's board. The persisted instance ID and start time are already known.
    for (const row of running) this.restored(date, row)
    const timers: RestoredTimer[] = []
    for (const { timer } of this.pending.values()) {
      if (timer?.date === date) timers.push(timer)
    }
    if (!timers.length) return
    // A second old reservation may finish later. Its replay must not bring
    // the first timer back, even if the view has since changed dates.
    const resave = () => save(running.filter((row) => row.state === 'running' &&
      !timers.some((timer) => timer.rolledBack && matches(timer, row))))
    for (const timer of timers) timer.resave = resave
  }

  release(reservation: AiTaskStartReservation, manager: AiTaskManager): void {
    const entry = this.pending.get(reservation.taskPath)
    if (entry?.reservation !== reservation) return
    this.pending.delete(reservation.taskPath)
    const { timer } = entry
    if (!timer || manager.isDisposed() || manager.hasTaskRunLifecycle(reservation.taskPath, timer)) return
    timer.rolledBack = true
    for (const [instance, idle] of timer.views) {
      if (instance.state === 'running' && matches(timer, instance)) idle()
    }
    timer.views.clear()
    void timer.resave?.().catch((error: unknown) => {
      console.warn('[AiTask] Failed to restore timers after v2 rollback', error)
    })
  }
}
