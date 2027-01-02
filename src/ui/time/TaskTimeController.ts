import { Notice } from 'obsidian'
import type { App } from 'obsidian'
import type { TaskInstance } from '@/types'
import type { SectionConfigService } from '@/services/SectionConfigService'
import ScheduledTimeModal from '../modals/ScheduledTimeModal'
import { createTimePicker } from './TimePickerFactory'
import { resolveStopTimeDate } from '@/utils/resolveStopTimeDate'
import type { ScopedTranslator } from '@/i18n'
import { timerSaveErrorMessage, trackCompletionEdit } from '@/features/core/services/RunningTasksService'

export interface TaskTimeControllerHost {
  tv: ScopedTranslator<'taskChuteView'>
  app: Pick<App, 'vault' | 'fileManager'>
  renderTaskList: () => void
  reloadTasksAndRestore: (options?: { runBoundaryCheck?: boolean }) => Promise<void>
  getInstanceDisplayTitle: (inst: TaskInstance) => string
  persistSlotAssignment: (inst: TaskInstance) => void
  executionLogService: {
    saveTaskLog: (inst: TaskInstance, durationSec: number, options?: { preserveProject?: boolean; timeEdit?: ReturnType<typeof trackCompletionEdit>['prepare'] }) => Promise<void>
  }
  calculateCrossDayDuration: (start?: Date, stop?: Date) => number
  captureAiStop?: (inst: TaskInstance) => () => Promise<void>
  saveRunningTasksState: (next: TaskInstance | undefined, previous: TaskInstance) => Promise<void>
  stopInstance: (inst: TaskInstance, stopTime?: Date) => Promise<void>
  confirmStopNextDay: () => Promise<boolean>
  setCurrentInstance: (inst: TaskInstance | null) => void
  startGlobalTimer: () => void
  restartTimerService: () => void
  removeTaskLogForInstanceOnCurrentDate: (instanceId: string, taskId?: string, start?: Date) => Promise<void>
  getCurrentDate: () => Date
  disambiguateStopTimeDate?: (sameDayDate: Date, nextDayDate: Date) => Promise<'same-day' | 'next-day' | 'cancel'>
  getSectionConfig: () => SectionConfigService
  syncDuplicateSlotWithScheduledTime?: (
    inst: TaskInstance,
    params: { previousScheduledTime?: string; nextScheduledTime?: string },
  ) => Promise<void>
  saveScheduledTime?: (
    inst: TaskInstance,
    scheduledTime: string | undefined,
  ) => Promise<boolean>
  /**
   * Called after an instance has been reset to idle (any path: context menu,
   * settings tooltip, start-time popup clear, TimeEditModal). `wasRunning`
   * reports the state observed before the reset, so hosts can couple side
   * effects (e.g. stopping an AI run) to resets of running instances only.
   */
  onInstanceResetToIdle?: (
    inst: TaskInstance,
    context: { wasRunning: boolean; previousState: TaskInstance['state'] },
  ) => void | Promise<void>
  /** Called when manual time editing transitions running -> done. */
  onInstanceStopped?: (inst: TaskInstance) => void | Promise<void>
  /** Asked before manual time editing starts an idle or finished row; says itself why not. */
  canStart?: (inst: TaskInstance) => Promise<boolean>
  /** Called when manual time editing transitions idle/done -> running. */
  onInstanceStarted?: (inst: TaskInstance) => void | Promise<void>
}

export default class TaskTimeController {
  constructor(private readonly host: TaskTimeControllerHost) {}

  showScheduledTimeEditModal(inst: TaskInstance): void {
    const saveScheduledTime = this.host.saveScheduledTime
    const modal = new ScheduledTimeModal({
      host: {
        tv: this.host.tv,
        app: this.host.app,
        reloadTasksAndRestore: this.host.reloadTasksAndRestore,
        ...(typeof saveScheduledTime === 'function'
          ? {
              saveScheduledTime: (
                instance: TaskInstance,
                scheduledTime: string | undefined,
              ) => saveScheduledTime(instance, scheduledTime),
            }
          : {}),
        onScheduledTimeSaved: async (
          instance,
          params,
        ) => {
          if (typeof this.host.syncDuplicateSlotWithScheduledTime === 'function') {
            await this.host.syncDuplicateSlotWithScheduledTime(instance, params)
          }
        },
      },
      instance: inst,
    })
    modal.open()
  }

  showStartTimePopup(inst: TaskInstance, anchor: HTMLElement): void {
    const rawViewDate = new Date(this.host.getCurrentDate())
    const viewDate = new Date(rawViewDate)
    viewDate.setHours(0, 0, 0, 0)
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    if (viewDate.getTime() > today.getTime()) {
      new Notice(
        this.host.tv(
          'notices.futureTaskPreventedWithPeriod',
          'Cannot start a future task.',
        ),
        2000,
      )
      return
    }

    const toHM = (date?: Date) =>
      date
        ? `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
        : ''

    const popup = createTimePicker()
    popup.show({
      anchor,
      currentValue: toHM(inst.startTime),
      viewDate: rawViewDate,
      validationDate: inst.startTime ? new Date(inst.startTime) : rawViewDate,
      tv: (key, fallback, vars) => this.host.tv(key, fallback, vars),
      onSave: (value: string) => {
        void (async () => {
          if (!value) {
            // Clear start → reset to idle
            if (inst.state === 'running' || inst.state === 'done') {
              await this.resetTaskToIdle(inst)
            }
            return
          }
          if (inst.state === 'idle') {
            await this.transitionToRunningWithStart(inst, value)
          } else if (inst.state === 'running') {
            await this.updateRunningInstanceStartTime(inst, value)
          } else if (inst.state === 'done') {
            const stopStr = toHM(inst.stopTime)
            if (stopStr) {
              const ok = await this.validateStartStopTimes(inst, value, stopStr, rawViewDate)
              if (ok) {
                await this.updateInstanceTimes(inst, value, stopStr)
              }
            } else {
              await this.transitionToRunningWithStart(inst, value)
            }
          }
        })()
      },
      onCancel: () => {},
    })
  }

  showStopTimePopup(inst: TaskInstance, anchor: HTMLElement): void {
    if (!inst.startTime) return

    const viewDate = new Date(this.host.getCurrentDate())
    const toHM = (date?: Date) =>
      date
        ? `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
        : ''

    // For cross-day tasks, use startTime's date for validation
    // so that the time picker doesn't reject past times as "future"
    const isCrossDay = inst.startTime && inst.stopTime
      && !this.isSameDay(inst.startTime, inst.stopTime)
    const validationDate = (() => {
      if (isCrossDay && inst.startTime) {
        return new Date(inst.startTime.getFullYear(), inst.startTime.getMonth(), inst.startTime.getDate())
      }
      return inst.stopTime ? new Date(inst.stopTime) : viewDate
    })()

    const popup = createTimePicker()
    popup.show({
      anchor,
      currentValue: toHM(inst.stopTime),
      viewDate,
      validationDate,
      tv: (key, fallback, vars) => this.host.tv(key, fallback, vars),
      onSave: (value: string) => {
        void (async () => {
          const startStr = toHM(inst.startTime)
          if (!value) {
            // Clear stop → back to running (keep start)
            if (inst.state === 'done') {
              await this.transitionToRunningWithStart(inst, startStr)
            }
            return
          }

          // Running state: use existing logic (buildStopTimeFromStart)
          if (inst.state === 'running') {
            const instStartTime = inst.startTime
            if (startStr && instStartTime) {
              const ok = await this.validateStartStopTimes(inst, startStr, value, viewDate)
              if (!ok) return

              const stopTime = this.buildStopTimeFromStart(instStartTime, value)
              if (stopTime.getTime() > Date.now()) {
                new Notice(
                  this.host.tv(
                    'forms.stopTimeNotFuture',
                    'Stop time cannot be in the future',
                  ),
                )
                return
              }
              await this.host.stopInstance(inst, stopTime)
            }
            return
          }

          // Done state: use resolveStopTimeDate for cross-day handling
          if (startStr && inst.state === 'done') {
            const wasCrossDay = !!(inst.startTime && inst.stopTime
              && !this.isSameDay(inst.startTime, inst.stopTime))

            const resolution = resolveStopTimeDate({
              startTime: inst.startTime!,
              stopTimeStr: value,
              now: new Date(),
              wasCrossDay,
            })

            switch (resolution.type) {
              case 'same-day':
                await this.updateInstanceTimes(inst, startStr, value)
                break
              case 'next-day': {
                const confirmed = await this.host.confirmStopNextDay()
                if (confirmed) {
                  const nextDayStopTime = this.buildStopTimeFromStart(inst.startTime!, value)
                  if (nextDayStopTime.getTime() > Date.now()) {
                    new Notice(
                      this.host.tv('forms.timeNotFuture', 'Time cannot be in the future'),
                    )
                    break
                  }
                  await this.updateInstanceTimes(inst, startStr, value)
                }
                break
              }
              case 'disambiguate': {
                if (this.host.disambiguateStopTimeDate) {
                  const choice = await this.host.disambiguateStopTimeDate(
                    resolution.sameDayDate,
                    resolution.nextDayDate,
                  )
                  if (choice === 'same-day') {
                    await this.updateInstanceTimes(inst, startStr, value)
                  } else if (choice === 'next-day') {
                    await this.updateInstanceTimes(inst, startStr, value, true)
                  }
                  // 'cancel' -> do nothing
                } else {
                  // Fallback: treat as same-day
                  await this.updateInstanceTimes(inst, startStr, value)
                }
                break
              }
              case 'error':
                if (resolution.reason === 'same-time') {
                  new Notice(
                    this.host.tv('forms.startTimeBeforeEnd', 'Scheduled start time must be before end time'),
                  )
                } else {
                  new Notice(
                    this.host.tv('forms.timeNotFuture', 'Time cannot be in the future'),
                  )
                }
                break
            }
            return
          }

          // Fallback for non-done state with startStr
          if (startStr) {
            const ok = await this.validateStartStopTimes(inst, startStr, value, viewDate)
            if (!ok) return
            await this.updateInstanceTimes(inst, startStr, value)
          }
        })()
      },
      onCancel: () => {},
    })
  }

  /** False when it could not be saved. `quiet`: whoever asked says that it was done. */
  async resetTaskToIdle(inst: TaskInstance, options: { quiet?: boolean } = {}): Promise<boolean> {
    const previousState = inst.state
    const wasRunning = previousState === 'running'
    try {
      const displayTitle = this.host.getInstanceDisplayTitle(inst)
      const stopAi = wasRunning ? this.host.captureAiStop?.(inst) : undefined
      await this.host.saveRunningTasksState(undefined, inst)
      inst.state = 'idle'
      inst.startTime = undefined
      inst.stopTime = undefined
      inst.comment = undefined
      inst.focusLevel = undefined
      inst.energyLevel = undefined
      inst.estimatedMinutes = undefined
      if (stopAi) await stopAi()
      await this.host.onInstanceResetToIdle?.(inst, { wasRunning, previousState })

      if (inst.instanceId) {
        await this.host.removeTaskLogForInstanceOnCurrentDate(inst.instanceId, inst.task?.taskId)
      }

      this.host.renderTaskList()

      if (!options.quiet) {
        new Notice(
          this.host.tv('notices.restoredToIdle', 'Moved "{title}" back to idle', {
            title: displayTitle,
          }),
        )
      }
      return true
    } catch (error) {
      console.error('[TaskTimeController] Failed to reset task', error)
      new Notice(this.host.tv('notices.taskResetFailed', 'Failed to reset task'))
      return false
    }
  }

  /** Puts a finished row back to running from its own start, as clearing its stop time does. */
  async resumeDone(inst: TaskInstance): Promise<void> {
    if (inst.state !== 'done' || !inst.startTime) return
    const pad = (value: number) => String(value).padStart(2, '0')
    await this.transitionToRunningWithStart(
      inst,
      `${pad(inst.startTime.getHours())}:${pad(inst.startTime.getMinutes())}`,
    )
  }

  /** Puts an idle row's timer back to when it was started, as it was before a reset. */
  async restoreTimer(inst: TaskInstance, startTime: Date): Promise<void> {
    if (inst.state !== 'idle') return
    await this.transitionToRunning(inst, startTime)
  }

  /** Finishes a row that was never started, with the times given. */
  async completeWithTimes(inst: TaskInstance, startStr: string, stopStr: string): Promise<void> {
    if (inst.state !== 'idle') return
    await this.updateInstanceTimes(inst, startStr, stopStr)
  }

  private async persistTimerChange(inst: TaskInstance, next?: TaskInstance): Promise<boolean> {
    try {
      await this.host.saveRunningTasksState(next, inst)
      return true
    } catch (error) {
      console.error('[TaskTimeController] Timer change failed', error)
      new Notice(timerSaveErrorMessage((key, fallback) => this.host.tv(key, fallback), error)
        ?? this.host.tv('notices.runningTaskSaveFailed', 'Failed to save running task'))
      return false
    }
  }

  private async updateInstanceTimes(
    inst: TaskInstance,
    startStr: string,
    stopStr: string,
    forceCrossDay = false,
  ): Promise<void> {
    const displayTitle = this.host.getInstanceDisplayTitle(inst)
    const wasRunning = inst.state === 'running'
    const wasDone = inst.state === 'done'
    const edit = wasDone ? trackCompletionEdit(inst) : undefined
    const stopAi = wasRunning ? this.host.captureAiStop?.(inst) : undefined
    if (wasRunning && !await this.persistTimerChange(inst)) return
    if (inst.state === 'idle' || inst.state === 'running') inst.state = 'done'
    const base = inst.startTime || this.cloneCurrentDate()
    const [sh, sm] = startStr.split(':').map((n) => parseInt(n, 10))
    const [eh, em] = stopStr.split(':').map((n) => parseInt(n, 10))

    inst.startTime = new Date(base.getFullYear(), base.getMonth(), base.getDate(), sh, sm, 0, 0)
    inst.stopTime = new Date(base.getFullYear(), base.getMonth(), base.getDate(), eh, em, 0, 0)

    if (forceCrossDay || (inst.startTime && inst.stopTime && inst.stopTime <= inst.startTime)) {
      inst.stopTime.setDate(inst.stopTime.getDate() + 1)
    }

    const newSlot = this.host.getSectionConfig().getSlotFromTime(startStr)
    if (inst.slotKey !== newSlot) {
      inst.slotKey = newSlot
      this.host.persistSlotAssignment(inst)
    }

    const durationSec = Math.floor(this.host.calculateCrossDayDuration(inst.startTime, inst.stopTime) / 1000)
    let logFailed = false
    let logError: unknown
    try {
      // Editing a past duration must not relabel it with today's project.
      await this.host.executionLogService.saveTaskLog(inst, durationSec, { preserveProject: wasDone, timeEdit: edit?.prepare })
    } catch (error) {
      logFailed = true
      logError = error
    }

    if (edit && !edit.finish() && !logFailed) {
      this.host.renderTaskList()
      new Notice(this.host.tv('notices.timerSaveFailed', 'Failed to save.'))
      return
    }
    let lifecycleFailed = false
    let lifecycleError: unknown
    if (wasRunning) {
      try {
        if (stopAi) await stopAi()
        await this.host.onInstanceStopped?.(inst)
      } catch (error) {
        lifecycleFailed = true
        lifecycleError = error
      }
    }

    // Preserve the pre-existing failure contract: a log persistence failure
    // still rejects with that same error, after the mandatory stop lifecycle
    // hook has had a chance to synchronize linked AI execution.
    if (logFailed) {
      // Preserve the exact rejection value supplied by the persistence layer.
      throw logError
    }
    if (lifecycleFailed) {
      // Preserve the exact rejection value supplied by the lifecycle layer.
      throw lifecycleError
    }

    this.host.renderTaskList()
    new Notice(
      this.host.tv('notices.taskTimesUpdated', 'Updated times for "{title}"', {
        title: displayTitle,
      }),
    )
  }

  private async updateRunningInstanceStartTime(inst: TaskInstance, startStr: string): Promise<void> {
    const displayTitle = this.host.getInstanceDisplayTitle(inst)
    const base = inst.startTime || this.cloneCurrentDate()
    const [sh, sm] = startStr.split(':').map((n) => parseInt(n, 10))
    const startTime = new Date(base.getFullYear(), base.getMonth(), base.getDate(), sh, sm, 0, 0)
    const slotKey = this.host.getSectionConfig().getSlotFromTime(startStr)
    if (!await this.persistTimerChange(inst, { ...inst, startTime, slotKey })) return
    inst.startTime = startTime
    if (inst.slotKey !== slotKey) {
      inst.slotKey = slotKey
      this.host.persistSlotAssignment(inst)
    }

    this.host.renderTaskList()
    new Notice(
      this.host.tv('notices.runningStartUpdated', 'Updated start time for "{title}"', {
        title: displayTitle,
      }),
    )
  }

  private async transitionToRunningWithStart(inst: TaskInstance, startStr: string): Promise<void> {
    const base = inst.startTime || this.cloneCurrentDate()
    const [sh, sm] = startStr.split(':').map((n) => parseInt(n, 10))
    await this.transitionToRunning(
      inst,
      new Date(base.getFullYear(), base.getMonth(), base.getDate(), sh, sm, 0, 0),
    )
  }

  private async transitionToRunning(inst: TaskInstance, startTime: Date): Promise<void> {
    if ((await this.host.canStart?.(inst)) === false) return
    if (inst.state !== 'done' && inst.state !== 'idle') return
    const displayTitle = this.host.getInstanceDisplayTitle(inst)

    const pad = (value: number) => String(value).padStart(2, '0')
    const slotKey = this.host
      .getSectionConfig()
      .getSlotFromTime(`${pad(startTime.getHours())}:${pad(startTime.getMinutes())}`)
    const next: TaskInstance = { ...inst, state: 'running', startTime, stopTime: undefined, slotKey }
    if (!await this.persistTimerChange(inst, next)) return
    if (inst.state === 'done' && inst.instanceId) {
      // A timer moved to another board still logged its stop on the start day.
      try {
        await this.host.removeTaskLogForInstanceOnCurrentDate(inst.instanceId, inst.task?.taskId, inst.startTime)
      } catch (error) {
        await this.persistTimerChange(next)
        throw error
      }
    }

    const changedSlot = inst.slotKey !== slotKey
    Object.assign(inst, next)
    if (changedSlot) this.host.persistSlotAssignment(inst)

    const viewDate = this.host.getCurrentDate()
    const isTodayView = this.isSameDay(viewDate, new Date())
    if (isTodayView) {
      this.host.setCurrentInstance(inst)
    }

    await this.host.onInstanceStarted?.(inst)
    this.host.renderTaskList()

    if (isTodayView) {
      this.host.startGlobalTimer()
      this.host.restartTimerService()
    }

    new Notice(
      this.host.tv('notices.restoredToRunning', 'Moved "{title}" back to running', {
        title: displayTitle,
      }),
    )
  }

  private cloneCurrentDate(): Date {
    const current = this.host.getCurrentDate()
    return new Date(current.getFullYear(), current.getMonth(), current.getDate())
  }

  private isSameDay(a: Date, b: Date): boolean {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  }

  private toMinutes(value: string): number {
    const [hours, minutes] = value.split(':').map((n) => parseInt(n, 10))
    return hours * 60 + minutes
  }

  private buildStopTimeFromStart(startTime: Date, stopStr: string): Date {
    const [eh, em] = stopStr.split(':').map((n) => parseInt(n, 10))
    const stopTime = new Date(
      startTime.getFullYear(),
      startTime.getMonth(),
      startTime.getDate(),
      eh,
      em,
      0,
      0,
    )
    if (stopTime <= startTime) {
      stopTime.setDate(stopTime.getDate() + 1)
    }
    return stopTime
  }

  private async validateStartStopTimes(
    _inst: TaskInstance,
    startStr: string,
    stopStr: string,
    _viewDate: Date,
  ): Promise<boolean> {
    const startMinutes = this.toMinutes(startStr)
    const stopMinutes = this.toMinutes(stopStr)

    if (startMinutes === stopMinutes) {
      new Notice(
        this.host.tv('forms.startTimeBeforeEnd', 'Scheduled start time must be before end time'),
      )
      return false
    }

    if (startMinutes > stopMinutes) {
      return this.host.confirmStopNextDay()
    }

    return true
  }
}
