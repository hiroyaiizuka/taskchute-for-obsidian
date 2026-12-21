import { Notice, App, TFile } from 'obsidian'
import { HeatmapService } from '@/features/log/services/HeatmapService'
import type { TaskInstance, TaskChutePluginLike } from '@/types'
import type { SectionConfigService } from '@/services/SectionConfigService'
import { DayStateUnreadableError } from '@/services/dayState/DayStateUnreadableError'
import type { ScopedTranslator } from '@/i18n'
import type { RunningTaskRemoval } from './RunningTasksService'

export interface CrossDayStartPayload {
  instance: TaskInstance
  today: Date
  todayKey: string
}

export interface TaskExecutionHost {
  tv: ScopedTranslator<'taskChuteView'>
  app: App
  plugin: TaskChutePluginLike
  getViewDate(): Date
  getCurrentDateString(): string
  getInstanceDisplayTitle(inst: TaskInstance): string
  renderTaskList(): void
  startGlobalTimer(): void
  restartTimerService(): void
  stopTimers(): void
  saveRunningTasksState(): Promise<void>
  removeRunningTaskRecord: (params: RunningTaskRemoval) => Promise<void>
  sortTaskInstancesByTimeOrder(): void
  saveTaskOrders(): Promise<void>
  executionLogService: {
    saveTaskLog: (inst: TaskInstance, durationSec: number, options?: { strict?: boolean }) => Promise<void>
  }
  setCurrentInstance(inst: TaskInstance | null): void
  getCurrentInstance(): TaskInstance | null
  hasRunningInstances(): boolean
  calculateCrossDayDuration: (start?: Date, stop?: Date) => number
  handleCrossDayStart?: (payload: CrossDayStartPayload) => Promise<void> | void
  isDuplicateInstance?: (inst: TaskInstance) => boolean
  getSectionConfig: () => SectionConfigService
}

export const calculateCrossDayDuration = (startTime?: Date, stopTime?: Date): number => {
  if (!startTime || !stopTime) return 0

  let duration = stopTime.getTime() - startTime.getTime()
  if (duration < 0) {
    duration += 24 * 60 * 60 * 1000
  }
  return duration
}

export class TaskExecutionService {
  constructor(private readonly host: TaskExecutionHost) {}

  /**
   * Start the instance timer. Never rejects. Resolves true when the start
   * flow completed; false when it was refused (future-date guard) or failed
   * midway — in the failure case the optimistic mutations (state, startTime,
   * slot) are rolled back so the instance is not left visibly running with a
   * ticking timer. Callers coupling side effects to a human start (e.g. AI
   * runs) must gate on this flag.
   */
  async startInstance(inst: TaskInstance, writeTargetDate?: (todayKey: string) => Promise<void>): Promise<boolean> {
    const previousState = inst.state
    const previousStartTime = inst.startTime
    const previousSlotKey = inst.slotKey
    const previousOriginalSlotKey = inst.originalSlotKey
    const previousCurrentInstance = this.host.getCurrentInstance()
    try {
      const today = new Date()
      today.setHours(0, 0, 0, 0)
      const viewDate = new Date(this.host.getViewDate())
      viewDate.setHours(0, 0, 0, 0)
      if (viewDate.getTime() > today.getTime()) {
        new Notice(
          this.host.tv(
            'notices.futureTaskPreventedWithPeriod',
            'Cannot start a future task.',
          ),
          2000,
        )
        return false
      }

      try {
        const currentSlot = this.host.getSectionConfig().getCurrentTimeSlot(new Date())
        if (inst.slotKey !== currentSlot) {
          if (!inst.originalSlotKey) inst.originalSlotKey = inst.slotKey
          inst.slotKey = currentSlot
        }
      } catch {
        /* keep original slot */
      }

      inst.state = 'running'
      inst.startTime = new Date()
      this.host.setCurrentInstance(inst)

      const isCrossDayStart = viewDate.getTime() !== today.getTime()
      let crossDayPayload: CrossDayStartPayload | null = null
      if (isCrossDayStart) {
        const y = today.getFullYear()
        const m = String(today.getMonth() + 1).padStart(2, '0')
        const d = String(today.getDate()).toString().padStart(2, '0')
        const todayKey = `${y}-${m}-${d}`
        const isDuplicate = this.host.isDuplicateInstance?.(inst) ?? false
        if (!isDuplicate && writeTargetDate) {
          // A prepared AI request must roll back if its guarded date move fails.
          await writeTargetDate(todayKey)
        } else if (!isDuplicate) {
          try {
            const file = this.host.app.vault.getAbstractFileByPath(inst.task.path)
            if (file instanceof TFile) {
              await this.host.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
                frontmatter.target_date = todayKey
                return frontmatter
              })
            }
          } catch {
            /* target date update best effort */
          }
        }
        inst.date = todayKey
        crossDayPayload = {
          instance: inst,
          today: new Date(today),
          todayKey,
        }
      }

      let handledCrossDay = false
      if (crossDayPayload && typeof this.host.handleCrossDayStart === 'function') {
        try {
          await this.host.handleCrossDayStart(crossDayPayload)
          handledCrossDay = true
        } catch (error) {
          console.error('[TaskExecutionService] handleCrossDayStart failed', error)
          this.host.renderTaskList()
        }
      }
      if (!handledCrossDay) {
        await this.host.saveRunningTasksState()
        this.host.renderTaskList()
      }

      this.host.startGlobalTimer()
      this.host.restartTimerService()

      new Notice(
        this.host.tv('notices.taskStarted', 'Started {name}', {
          name: inst.task.name,
        }),
      )
      return true
    } catch (error) {
      console.error('[TaskExecutionService] startInstance failed', error)
      // Roll the optimistic mutations back so the instance does not stay
      // visibly running with a ticking timer after a failed start. inst.date
      // is intentionally kept: the cross-day frontmatter update may already
      // have been persisted, and the in-memory date must match it.
      inst.state = previousState
      inst.startTime = previousStartTime
      inst.slotKey = previousSlotKey
      inst.originalSlotKey = previousOriginalSlotKey
      if (this.host.getCurrentInstance() === inst) {
        this.host.setCurrentInstance(previousCurrentInstance)
      }
      try {
        this.host.renderTaskList()
      } catch {
        /* rollback re-render is best effort */
      }
      new Notice(this.host.tv('notices.taskStartFailed', 'Failed to start task'))
      return false
    }
  }

  /**
   * Stop the instance timer. Never rejects. Resolves true when the instance
   * actually transitioned running -> done (even if a later persistence step
   * failed); false when the call was a no-op because the instance was not
   * running. Callers coupling side effects to a human stop must gate on this.
   * A guarded stop already removed its exact timer. It must propagate log
   * errors and leave other views' running records untouched.
   */
  async stopInstance(inst: TaskInstance, stopTime?: Date, persistence: 'normal' | 'timer-removed' | 'cli-ended' = 'normal'): Promise<boolean> {
    if (inst.state !== 'running') {
      return false
    }
    try {
      inst.state = 'done'
      inst.stopTime = stopTime ?? new Date()

      if (inst.startTime) {
        const duration = this.host.calculateCrossDayDuration(inst.startTime, inst.stopTime)
        inst.actualMinutes = Math.floor(duration / (1000 * 60))
      }

      if (!inst.executedTitle || inst.executedTitle.trim().length === 0) {
        try {
          const resolved = this.host.getInstanceDisplayTitle(inst)
          if (typeof resolved === 'string' && resolved.trim().length > 0) {
            inst.executedTitle = resolved.trim()
          } else if (inst.task?.name) {
            inst.executedTitle = inst.task.name
          }
        } catch {
          if (inst.task?.name) {
            inst.executedTitle = inst.task.name
          }
        }
      }

      if (this.host.getCurrentInstance() === inst) {
        this.host.setCurrentInstance(null)
      }

      // A second play may reuse the same row during the delete or log write.
      const completed = persistence === 'normal' ? inst : { ...inst, task: { ...inst.task } }
      if (persistence !== 'timer-removed') {
        await this.host.removeRunningTaskRecord({
          instanceId: inst.instanceId,
          taskPath: inst.task?.path,
          taskId: inst.task?.taskId,
          ...(persistence === 'cli-ended' ? { timerStartedAt: inst.startTime?.getTime() } : {}),
        })
      }

      const durationSec = Math.floor(
        this.host.calculateCrossDayDuration(completed.startTime, completed.stopTime) / 1000,
      )
      if (persistence === 'timer-removed') {
        await this.host.executionLogService.saveTaskLog(completed, durationSec, { strict: true })
      } else {
        await this.host.executionLogService.saveTaskLog(completed, durationSec)
      }
      if (persistence !== 'normal' && (inst.state !== 'done' || inst.startTime !== completed.startTime)) return false

      // Remove reminder schedule for completed task
      this.host.plugin.reminderManager?.onTaskComplete(
        inst.task.path,
        this.host.isDuplicateInstance?.(inst) === true ? inst.instanceId : undefined,
      )

      if (persistence === 'normal') await this.host.saveRunningTasksState()

      const heatmap = new HeatmapService({
        app: this.host.app,
        pathManager: this.host.plugin.pathManager,
        settings: this.host.plugin.settings,
      })
      try {
        const start = inst.startTime || new Date()
        const yyyy = start.getFullYear()
        const mm = String(start.getMonth() + 1).padStart(2, '0')
        const dd = String(start.getDate()).toString().padStart(2, '0')
        await heatmap.updateDailyStats(`${yyyy}-${mm}-${dd}`)
      } catch {
        /* ignore heatmap failure */
      }

      this.host.sortTaskInstancesByTimeOrder()
      try {
        await this.host.saveTaskOrders()
      } catch (error) {
        // The task is stopped and logged; the skipped day state save is reported where it was skipped.
        if (!(error instanceof DayStateUnreadableError)) throw error
      }
      this.host.renderTaskList()

      const viewDate = this.host.getViewDate()
      const today = new Date()
      const isTodayView =
        viewDate.getFullYear() === today.getFullYear() &&
        viewDate.getMonth() === today.getMonth() &&
        viewDate.getDate() === today.getDate()

      if (isTodayView) {
        if (this.host.hasRunningInstances()) {
          this.host.restartTimerService()
        } else {
          this.host.stopTimers()
        }
      }

      new Notice(
        this.host.tv('notices.taskCompleted', 'Completed {name} ({minutes} min)', {
          name: inst.task.name,
          minutes: inst.actualMinutes ?? 0,
        }),
      )
      return true
    } catch (error) {
      if (persistence === 'timer-removed') throw error
      console.error('[TaskExecutionService] stopInstance failed', error)
      new Notice(this.host.tv('notices.taskStopFailed', 'Failed to stop task'))
      // The running -> done transition happened before anything could throw.
      return true
    }
  }
}

export default TaskExecutionService
