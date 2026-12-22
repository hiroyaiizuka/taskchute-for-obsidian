import { Notice, TFile } from 'obsidian'
import TaskMoveCalendar, {
  TaskMoveCalendarFactory,
  TaskMoveCalendarHandle,
  TaskMoveCalendarOptions,
} from '../components/TaskMoveCalendar'
import type { TaskInstance, TaskData } from '@/types'
import type { ScopedTranslator } from '@/i18n'

export interface TaskScheduleControllerHost {
  tv: ScopedTranslator<'taskChuteView'>
  getInstanceDisplayTitle: (inst: TaskInstance) => string
  reloadTasksAndRestore: (options?: { runBoundaryCheck?: boolean }) => Promise<void>
  removeDuplicateInstanceFromCurrentDate?: (inst: TaskInstance) => Promise<void>
  /** Awaited before a move reads or writes anything; rejects when it must not go on */
  readyToChange?: (inst: TaskInstance, ...days: string[]) => Promise<void> | undefined
  /** Check if the instance is a duplicate (exists in dayState.duplicatedInstances) */
  isDuplicateInstance?: (inst: TaskInstance) => boolean
  /** Move a duplicate instance to a different date without modifying the original file */
  moveDuplicateInstanceToDate?: (inst: TaskInstance, dateStr: string) => Promise<void>
  /** Temporarily hide routine instance on a specific date (used for past move and old target date cleanup) */
  hideRoutineInstanceForDate?: (inst: TaskInstance, dateStr: string) => Promise<void>
  /** Keep non-routine slot assignment when moving task across dates */
  moveNonRoutineSlotOverrideToDate?: (inst: TaskInstance, dateStr: string) => Promise<void>
  /**
   * Keep a live timer record on the same date as a running task after a move.
   * Returns the number of persisted records moved so the controller can
   * compensate if the structural task move fails.
   */
  moveRunningTaskToDate?: (inst: TaskInstance, dateStr: string) => Promise<number>
  /**
   * Called once the move has been written, before the reload. A linked AI
   * routine uses it to move its partner to the same date (#183) and returns
   * how many such tasks moved along, so one notice can cover them all.
   */
  onInstanceMoved?: (inst: TaskInstance, dateStr: string) => Promise<number>
  app: {
    vault: {
      getAbstractFileByPath: (path: string) => unknown
    }
    fileManager: {
      processFrontMatter: (
        file: TFile,
        handler: (frontmatter: Record<string, unknown>) => void,
      ) => Promise<void>
    }
  }
  getCurrentDate: () => Date
  registerDisposer: (cleanup: () => void) => void
}

export interface TaskScheduleControllerDependencies {
  createCalendar: TaskMoveCalendarFactory
}

const defaultDependencies: TaskScheduleControllerDependencies = {
  createCalendar: (options: TaskMoveCalendarOptions) => new TaskMoveCalendar(options),
}

export default class TaskScheduleController {
  private activeMoveCalendar: TaskMoveCalendarHandle | null = null

  constructor(
    private readonly host: TaskScheduleControllerHost,
    private readonly dependencies: TaskScheduleControllerDependencies = defaultDependencies,
  ) {}

  showTaskMoveDatePicker(inst: TaskInstance, anchor: HTMLElement): void {
    if (this.activeMoveCalendar) {
      this.activeMoveCalendar.close()
      this.activeMoveCalendar = null
    }

    const current = this.host.getCurrentDate()
    const initialDate = this.normalizeDate(current)

    const calendar = this.dependencies.createCalendar({
      anchor,
      initialDate,
      today: new Date(),
      onSelect: async (isoDate) => {
        await this.moveTaskToDate(inst, isoDate)
      },
      onClose: () => {
        if (this.activeMoveCalendar === calendar) {
          this.activeMoveCalendar = null
        }
      },
      registerDisposer: (cleanup) => this.host.registerDisposer(cleanup),
    })

    this.activeMoveCalendar = calendar
    calendar.open()
  }

  async clearTaskTargetDate(inst: TaskInstance): Promise<void> {
    const displayTitle = this.host.getInstanceDisplayTitle(inst)
    const file = this.resolveTaskFile(inst.task)
    if (!(file instanceof TFile)) {
      return
    }

    try {
      await this.host.app.fileManager.processFrontMatter(file, (frontmatter) => {
        if (frontmatter.target_date) {
          delete frontmatter.target_date
        }
        return frontmatter
      })
      new Notice(
        this.host.tv('notices.taskMoveCleared', 'Cleared destination for "{title}"', {
          title: displayTitle,
        }),
      )
      await this.host.reloadTasksAndRestore()
    } catch (error) {
      console.error('[TaskScheduleController] Failed to clear target date', error)
      new Notice(
        this.host.tv('notices.taskMoveClearFailed', 'Failed to clear task destination'),
      )
    }
  }

  /**
   * Moves `inst` to `dateStr` and resolves whether it moved. `quiet` skips
   * the notice and the reload, for a task moved along with another one whose
   * own move reports and reloads once for both.
   */
  async moveTaskToDate(
    inst: TaskInstance,
    dateStr: string,
    options: { quiet?: boolean } = {},
  ): Promise<boolean> {
    const sourceDateKey = this.formatDateKey(this.host.getCurrentDate())
    let runningRecordMoved = false
    let structuralMoveCompleted = false

    try {
      const oldTarget = this.parseTargetDateString((inst.task?.frontmatter as Record<string, unknown> | undefined)?.target_date)
      const { state } = inst
      const ready = this.host.readyToChange?.(inst, dateStr, oldTarget ?? dateStr)
      if (ready) await ready
      if (inst.state !== state) throw new Error('The task was started or stopped before it could move')
      // Check if this is a duplicate instance
      const isDuplicate = this.host.isDuplicateInstance?.(inst) ?? false

      // Moving a running duplicate onto the date that already owns it would
      // first append the same instanceId and then remove both entries from
      // that same DayState. Treat that operation as an idempotent no-op.
      if (
        isDuplicate &&
        inst.state === 'running' &&
        dateStr === sourceDateKey
      ) {
        return true
      }

      const isPastDate = this.isPastDateString(dateStr, this.host.getCurrentDate())
      const shouldHideRoutineToday = inst.task?.isRoutine === true && isPastDate
      const previousTargetDate = this.parseTargetDateString(
        (inst.task?.frontmatter as Record<string, unknown> | undefined)?.target_date,
      )
      const shouldHidePreviousTarget =
        inst.task?.isRoutine === true &&
        !!previousTargetDate &&
        previousTargetDate !== dateStr

      // Persisted timer ownership moves first. If this strict storage boundary
      // fails, no frontmatter or DayState mutation has happened yet. When a
      // later structural mutation fails, the catch block restores the timer
      // record to the source board date.
      if (
        inst.state === 'running' &&
        dateStr !== sourceDateKey &&
        this.host.moveRunningTaskToDate
      ) {
        const movedCount = await this.host.moveRunningTaskToDate(inst, dateStr)
        if (movedCount <= 0) {
          throw new Error(
            'Running task record was not found; task move was aborted',
          )
        }
        runningRecordMoved = true
      }

      if (isDuplicate && this.host.moveDuplicateInstanceToDate) {
        // For duplicate instances, move via dayState without modifying the original file
        await this.host.moveDuplicateInstanceToDate(inst, dateStr)
        if (this.host.removeDuplicateInstanceFromCurrentDate) {
          await this.host.removeDuplicateInstanceFromCurrentDate(inst)
        }
      } else {
        // For non-duplicate instances, modify the file's frontmatter (original behavior)
        const file = this.resolveTaskFile(inst.task)
        if (file instanceof TFile) {
          await this.host.app.fileManager.processFrontMatter(file, (frontmatter) => {
            frontmatter.target_date = dateStr
            return frontmatter
          })
        }
        if (inst.task?.isRoutine !== true && this.host.moveNonRoutineSlotOverrideToDate) {
          await this.host.moveNonRoutineSlotOverrideToDate(inst, dateStr)
        }
        if (shouldHideRoutineToday && this.host.hideRoutineInstanceForDate) {
          const currentDateKey = this.formatDateKey(this.host.getCurrentDate())
          await this.host.hideRoutineInstanceForDate(inst, currentDateKey)
        }
        if (shouldHidePreviousTarget && this.host.hideRoutineInstanceForDate && previousTargetDate) {
          await this.host.hideRoutineInstanceForDate(inst, previousTargetDate)
        }
        if (this.host.removeDuplicateInstanceFromCurrentDate) {
          await this.host.removeDuplicateInstanceFromCurrentDate(inst)
        }
      }

      if (runningRecordMoved) inst.date = dateStr
      structuralMoveCompleted = true
      if (options.quiet) return true
      const movedAlong = (await this.host.onInstanceMoved?.(inst, dateStr)) ?? 0

      new Notice(
        movedAlong > 0
          ? this.host.tv('notices.taskMoveSuccessMany', 'Moved {count} tasks to {date}', {
              count: movedAlong + 1,
              date: dateStr,
            })
          : this.host.tv('notices.taskMoveSuccess', 'Moved task to {date}', {
              date: dateStr,
            }),
      )
      await this.host.reloadTasksAndRestore()
      return true
    } catch (error) {
      if (
        runningRecordMoved &&
        !structuralMoveCompleted &&
        this.host.moveRunningTaskToDate
      ) {
        try {
          const restored = await this.host.moveRunningTaskToDate({ ...inst, date: dateStr }, sourceDateKey)
          if (restored === 0) {
            console.error(
              '[TaskScheduleController] Running-task move compensation matched no record',
            )
          }
        } catch (compensationError) {
          console.error(
            '[TaskScheduleController] Failed to compensate running-task move',
            compensationError,
          )
        }
      }
      console.error('[TaskScheduleController] Failed to move task', error)
      new Notice(this.host.tv('notices.taskMoveFailed', 'Failed to move task'))
      return false
    }
  }

  closeActiveCalendar(): void {
    if (this.activeMoveCalendar) {
      this.activeMoveCalendar.close()
      this.activeMoveCalendar = null
    }
  }

  private resolveTaskFile(task: TaskData): TFile | null {
    if (!task?.path) return null
    const abstract = this.host.app.vault.getAbstractFileByPath(task.path)
    return abstract instanceof TFile ? abstract : null
  }

  private normalizeDate(date: Date): Date {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate())
  }

  private parseTargetDateString(targetDate: unknown): string | undefined {
    if (typeof targetDate !== 'string') return undefined
    const match = targetDate.match(/^(\d{4})-(\d{2})-(\d{2})$/u)
    if (!match) return undefined
    return targetDate
  }

  private isPastDateString(target: string, base: Date): boolean {
    const match = target.match(/^(\d{4})-(\d{2})-(\d{2})$/u)
    if (!match) return false
    const [, y, m, d] = match
    const targetDate = new Date(Number(y), Number(m) - 1, Number(d))
    const baseDate = new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate(),
    )
    return targetDate.getTime() < baseDate.getTime()
  }

  private formatDateKey(date: Date): string {
    const y = date.getFullYear()
    const m = (date.getMonth() + 1).toString().padStart(2, '0')
    const d = date.getDate().toString().padStart(2, '0')
    return `${y}-${m}-${d}`
  }
}
