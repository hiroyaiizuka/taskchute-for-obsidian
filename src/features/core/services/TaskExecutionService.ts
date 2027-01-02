import { notifyNoteChanged, readRowNote, requireTaskNote, TaskNoteChanged } from '@/services/taskNoteIdentity'
import { Notice, App, TFile } from 'obsidian'
import { REOPENED_AT_KEY } from '@/features/project/board/taskBoardModel'
import { HeatmapService } from '@/features/log/services/HeatmapService'
import type { TaskInstance, TaskChutePluginLike } from '@/types'
import type { SectionConfigService } from '@/services/SectionConfigService'
import { DayStateUnreadableError } from '@/services/dayState/DayStateUnreadableError'
import type { ScopedTranslator } from '@/i18n'
import { formatDate, getToday } from '@/utils/date'
import { parseTaskLogSnapshot } from '@/utils/executionLogUtils'
import { readEstimateMinutes } from '@/features/estimate/estimateMinutes'
import { copyTaskProject, refreshTaskProject } from '@/features/project/taskProject'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { readTaskFrontmatter } from '@/utils/taskFrontmatter'
import type { PathService } from '@/services/PathService'
import type { StopDestination } from '@/features/log/services/ExecutionLogDeltaWriter'
import { completeStoppedThread } from '@/features/coordinator/threadStops'
import { isDetachedTimer, liveTimer, readStopNoteId, taskFromRunningRecord, timerSaveErrorMessage, timerSelector, TimerWriteUnconfirmedError, type RunningTaskDeletion } from './RunningTasksService'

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
  saveRunningTasksState(started?: TaskInstance): Promise<void>
  removeRunningTaskRecord: (params: RunningTaskDeletion) => Promise<number | void>
  sortTaskInstancesByTimeOrder(): void
  saveTaskOrders(): Promise<void>
  executionLogService: {
    saveTaskLog: (inst: TaskInstance, durationSec: number, options?: { stop: StopDestination }) => Promise<void>
  }
  setCurrentInstance(inst: TaskInstance | null): void
  getCurrentInstance(): TaskInstance | null
  hasRunningInstances(): boolean
  calculateCrossDayDuration: (start?: Date, stop?: Date) => number
  persistCrossDayRunningTasks?: (todayKey: string, instance: TaskInstance) => Promise<void>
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
  private readonly stopping = new WeakSet<TaskInstance>()

  constructor(private readonly host: TaskExecutionHost) {}

  /**
   * Start the instance timer. Never rejects. Resolves true when the start
   * flow completed; false when it was refused (future-date guard) or failed
   * midway — in the failure case the optimistic mutations (state, startTime,
   * slot) are rolled back so the instance is not left visibly running with a
   * ticking timer. Callers coupling side effects to a human start (e.g. AI
   * runs) must gate on this flag.
   */
  async startInstance(
    inst: TaskInstance,
    writeTargetDate?: (todayKey: string) => Promise<void>,
    announce: (message: string) => void = message => { new Notice(message) },
  ): Promise<boolean> {
    const previousDate = inst.date
    let savedTimer: RunningTaskDeletion | undefined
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
        if (!isDuplicate && !writeTargetDate) {
          const file = inst.task.file
          if (!(file instanceof TFile)) throw new TaskNoteChanged()
          requireTaskNote(this.host.app, inst.task, await readRowNote(this.host.app, file), { ...inst, state: previousState }, file)
          inst.task.path = file.path
        }
        inst.date = todayKey
        // A refused start must not hide yesterday's row or move a duplicate.
        if (this.host.handleCrossDayStart && this.host.persistCrossDayRunningTasks) {
          await this.host.persistCrossDayRunningTasks(todayKey, inst)
          savedTimer = timerSelector(inst, todayKey)
        }
        if (!isDuplicate && writeTargetDate) {
          // A prepared AI request must roll back if its guarded date move fails.
          await writeTargetDate(todayKey)
        } else if (!isDuplicate) {
          try {
            const file = inst.task.file
            if (file instanceof TFile) {
              await this.host.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
                requireTaskNote(this.host.app, inst.task, frontmatter, inst, file)
                frontmatter.target_date = todayKey
                return frontmatter
              })
            } else throw new TaskNoteChanged()
          } catch (error) {
            if (error instanceof TaskNoteChanged) throw error
            /* target date update best effort */
          }
        }
        crossDayPayload = {
          instance: inst,
          today: new Date(today),
          todayKey,
        }
      }

      if (crossDayPayload && this.host.handleCrossDayStart) {
        try {
          await this.host.handleCrossDayStart(crossDayPayload)
        } catch (error) {
          // The timer is already saved, so the task keeps running.
          console.error('[TaskExecutionService] handleCrossDayStart failed', error)
          this.host.renderTaskList()
        }
      } else {
        inst.date = crossDayPayload?.todayKey ?? this.host.getCurrentDateString()
        await this.host.saveRunningTasksState(inst)
        this.host.renderTaskList()
      }

      this.host.startGlobalTimer()
      this.host.restartTimerService()

      announce(
        this.host.tv('notices.taskStarted', 'Started {name}', {
          name: inst.task.name,
        }),
      )
      return true
    } catch (error) {
      console.error('[TaskExecutionService] startInstance failed', error)
      // A caller can drop a duplicate that failed to start, so an unconfirmed
      // timer must not outlive it.
      const leftover = savedTimer ?? (error instanceof TimerWriteUnconfirmedError && inst.isDuplicate
        ? timerSelector(inst, this.host.getCurrentDateString()) : undefined)
      if (leftover) {
        try {
          const removed = await this.host.removeRunningTaskRecord(leftover)
          // A stop or a later start has already claimed the saved timer and the row.
          if (savedTimer && removed === 0) return false
        } catch (cleanupError) {
          console.warn('[TaskExecutionService] failed start cleanup', cleanupError)
        }
      }
      inst.date = previousDate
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
      if (notifyNoteChanged(error)) return false
      new Notice(timerSaveErrorMessage((key, fallback) => this.host.tv(key, fallback), error)
        ?? this.host.tv('notices.taskStartFailed', 'Failed to start task'))
      return false
    }
  }

  isStopping(inst: TaskInstance): boolean {
    return this.stopping.has(inst)
  }

  private prepareStop(
    inst: TaskInstance,
    selector: RunningTaskDeletion,
    finish: (row: TaskInstance, stop: StopDestination) => Promise<void>,
    selectedRow?: () => boolean,
  ) {
    const { app, plugin } = this.host
    const paths = plugin.pathManager as Partial<PathService>
    const base = paths.peekGroupFolderPath?.('log')
    const { instanceId, taskPath, taskId, stoppedTimer } = selector
    if (!base || !instanceId || !taskPath || !stoppedTimer) return false

    const { vault } = app
    const { adapter } = vault
    const folder = vault.getAbstractFileByPath(base)
    const file = vault.getAbstractFileByPath(taskPath)
    const active = paths.captureEstablishedRead?.(['log']) ?? (() => paths.canVerify?.() !== false)
    const isCurrent = () => !!folder && app.vault === vault && vault.adapter === adapter &&
      vault.getAbstractFileByPath(base) === folder
    const detached = isDetachedTimer(inst)
    const current = () => (!detached || selectedRow?.() === true) && active() && isCurrent() && plugin.pathManager === paths &&
      paths.peekGroupFolderPath?.('log') === base && vault.getAbstractFileByPath(taskPath) === file &&
      (!inst.task.file || inst.task.file === file) && inst.task.taskId === taskId && inst.task.path === taskPath &&
      inst.instanceId === instanceId && inst.startTime?.getTime() === stoppedTimer.startMs &&
      (inst.date ?? this.host.getCurrentDateString()) === stoppedTimer.date
    if (!current()) return false

    const startTime = new Date(stoppedTimer.startMs)
    const date = formatDate(startTime)
    const month = base + '/' + date.slice(0, 7) + '-tasks.json'
    const accepted = { ...inst, startTime, task: { ...inst.task } }
    let unlinked = false
    selector.stop = {
      instance: inst,
      current,
      prepare: async (path, row) => {
        if (path !== base || !current()) return false
        // The note of a live timer may have got its ID after the start.
        if (!detached && !row.taskId && file instanceof TFile && !liveTimer(plugin, row)) {
          const fields = await readTaskFrontmatter(app, file)
          if (!fields || extractTaskIdFromFrontmatter(fields) !== taskId) return false
        }
        if (await adapter.exists(month)) {
          const raw = await adapter.read(month)
          if (!raw.trim()) return false
          const rows = parseTaskLogSnapshot(raw, { throwOnError: true }).taskExecutions[date] ?? []
          if (!Array.isArray(rows) || rows.some(r => r.instanceId === instanceId)) return false
        }
        if (detached || !file) accepted.task = taskFromRunningRecord(row)
        else {
          const task = { ...inst.task }
          const read = await refreshTaskProject({ app, plugin }, task)
          if ((!read && row.taskId) || !current()) return false
          accepted.task = { ...task, taskId: row.taskId }
          if (read) {
            // The row on screen follows the note's project too.
            const frontmatter = { ...inst.task.frontmatter }
            copyTaskProject(frontmatter, task.frontmatter)
            const { project, projectPath, projectTitle } = task
            unlinked = !!inst.task.projectPath && !projectPath
            Object.assign(inst.task, { frontmatter, project, projectPath, projectTitle })
          }
        }
        if (detached || !file || !row.taskId) {
          accepted.task.taskId ??= await readStopNoteId(plugin, row)
          accepted.executedTitle = row.taskTitle
          accepted.slotKey = row.slotKey ?? 'none'
        }
        return current()
      },
      finish: startedFile => finish(accepted, { base, isCurrent, startedFile, unlinked }),
    }
    return true
  }

  /**
   * Stop the instance timer. Never rejects. Resolves true when the instance
   * actually transitioned running -> done (even if a later persistence step
   * failed). A stale or unconfirmed deletion cannot complete a timer.
   * Callers coupling side effects to a human stop must gate on this.
   */
  async stopInstance(inst: TaskInstance, stopTime?: Date, selectedRow?: () => boolean): Promise<boolean> {
    if (inst.state !== 'running' || this.stopping.has(inst)) {
      return false
    }
    this.stopping.add(inst)
    const ended = stopTime ?? new Date()
    let completed = false
    try {
      const selector = timerSelector(inst, this.host.getCurrentDateString())
      const finish = async (accepted = inst, stop?: StopDestination) => {
        inst.state = 'done'
        completed = true
        inst.stopTime = ended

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

        const durationSec = Math.floor(
          this.host.calculateCrossDayDuration(inst.startTime, inst.stopTime) / 1000,
        )
        if (stop) {
          accepted.executedTitle ??= inst.executedTitle
          accepted.stopTime = ended
          // For the row on screen, and for its log when its times are edited later.
          inst.estimatedMinutes = readEstimateMinutes(accepted) ?? undefined
          await this.host.executionLogService.saveTaskLog(accepted, durationSec, { stop })
        } else await this.host.executionLogService.saveTaskLog(inst, durationSec)
      }
      const detached = isDetachedTimer(inst)
      if ((detached || this.host.plugin.pathManager?.requireGroupFolderPath) &&
          !this.prepareStop(inst, selector, finish, selectedRow)) {
        new Notice(this.host.tv('notices.taskStopFailed', 'Failed to stop task'))
        return false
      }
      const removed = await this.host.removeRunningTaskRecord(selector)
      if (removed === 0) {
        new Notice(this.host.tv('notices.taskStopFailed', 'Failed to stop task'))
        return false
      }
      if (!completed) await finish()

      if (!detached) {
        if (removed === 1) {
          void completeStoppedThread(this.host.plugin, inst, selector).catch(() => {
            console.warn('[TaskExecutionService] Could not save the chat completion')
          })
        }
        this.endReminder(inst)
        await this.countAfterPutBack(inst)
      }

      await this.updateHeatmap(inst)

      this.host.sortTaskInstancesByTimeOrder()
      try {
        if (!detached) await this.host.saveTaskOrders()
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
      console.error('[TaskExecutionService] stopInstance failed', error)
      new Notice(this.host.tv('notices.taskStopFailed', 'Failed to stop task'))
      return completed
    } finally {
      this.stopping.delete(inst)
    }
  }

  /** What a finished run needs besides its log, also when it was not timed. */
  async afterCompleted(inst: TaskInstance): Promise<void> {
    this.endReminder(inst)
    await this.countAfterPutBack(inst)
    await this.updateHeatmap(inst)
  }

  /**
   * A task put back on the project screen counts only runs after that. One done
   * since with an earlier time given counts too, so the mark goes.
   */
  private async countAfterPutBack(inst: TaskInstance): Promise<void> {
    const file = this.host.app.vault.getAbstractFileByPath(inst.task.path)
    const reopened: unknown = inst.task.frontmatter?.[REOPENED_AT_KEY]
    if (!(file instanceof TFile) || typeof reopened !== 'string' || !inst.stopTime) return
    if (inst.stopTime.getTime() > Date.parse(reopened)) return
    try {
      await this.host.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
        if (frontmatter[REOPENED_AT_KEY] === reopened) delete frontmatter[REOPENED_AT_KEY]
      })
    } catch (error) {
      console.warn('[TaskExecutionService] Could not clear when the task was put back', error)
    }
  }

  /** Goes by the row alone: the list may have moved to another day while the run was saved. */
  private endReminder(inst: TaskInstance): void {
    if ((inst.date ?? this.host.getCurrentDateString()) !== getToday()) return
    this.host.plugin.reminderManager?.onTaskComplete(
      inst.task.path,
      inst.isDuplicate || this.host.isDuplicateInstance?.(inst) ? inst.instanceId : undefined,
    )
  }

  private async updateHeatmap(inst: TaskInstance): Promise<void> {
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
  }
}

export default TaskExecutionService
