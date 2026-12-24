import { setIcon } from 'obsidian'
import type { TaskInstance } from '@/types'
import { normalizeReminderTime } from '@/features/reminder/services/ReminderFrontmatterService'
import type { ScopedTranslator } from '@/i18n'
import type { DeleteChoice } from './deleteChoice'

export interface TaskSettingsTooltipHost {
  tv: ScopedTranslator<'taskChuteView'>
  resetTaskToIdle: (inst: TaskInstance) => Promise<void>
  showScheduledTimeEditModal: (inst: TaskInstance) => void | Promise<void>
  showTaskMoveDatePicker: (inst: TaskInstance, anchor: HTMLElement) => void
  duplicateInstance: (inst: TaskInstance) => Promise<TaskInstance | void>
  deleteRoutineTask: (inst: TaskInstance, choice: DeleteChoice) => Promise<void>
  deleteNonRoutineTask: (inst: TaskInstance, choice: DeleteChoice) => Promise<void>
  hasExecutionHistory: (path: string) => Promise<boolean>
  showDeleteConfirmDialog: (inst: TaskInstance) => Promise<DeleteChoice | null>
  showReminderSettingsDialog?: (inst: TaskInstance) => void
  showRecipeSelectModal?: (inst: TaskInstance) => void
  hasRecipeAssigned?: (inst: TaskInstance) => boolean
  isRecipeFeatureEnabled?: () => boolean
  openGoogleCalendarExport?: (inst: TaskInstance) => void
  isGoogleCalendarEnabled?: () => boolean
  showProjectModal?: (inst: TaskInstance) => void
  /** Human ↔ AI (#182); only offered where the AI Task feature is available. */
  showChangeTaskTypeModal?: (inst: TaskInstance) => void
  isAiTaskFeatureEnabled?: () => boolean
  /** "⚡ Actions": what runs when the task starts (LEV-338). */
  showTaskActionsModal?: (inst: TaskInstance) => void
  /** LEV-421: the task's goal, offered only while goals are on and have a folder. */
  isGoalFeatureAvailable?: () => boolean
  describeTaskGoal?: (inst: TaskInstance) => { goalName: string; inheritedFromProject: string | null } | null
  showGoalPicker?: (inst: TaskInstance) => void
  /**
   * LEV-432: without a license (on desktop), "Change task type" stays in the
   * menu and opens the Pro upgrade prompt instead.
   */
  shouldOfferProUpgrade?: () => boolean
  showProUpgradeForTaskType?: () => void
}

export default class TaskSettingsTooltipController {
  /** Tears down the menu that is currently open, if any. */
  private activeDismiss: (() => void) | null = null

  constructor(private readonly host: TaskSettingsTooltipHost) {}

  show(inst: TaskInstance, anchor: HTMLElement): void {
    const ownerDocument = anchor.ownerDocument ?? activeDocument
    const ownerWindow = ownerDocument.defaultView ?? window
    this.activeDismiss?.()
    const existing = ownerDocument.querySelector('.task-settings-tooltip')
    existing?.remove()

    const tooltip = createDiv()
    tooltip.className = 'task-settings-tooltip taskchute-tooltip'

    // No close button: it never drew on a tablet, and a menu that closes on
    // the next tap anywhere -- plus Escape -- does not need a second, weaker
    // way out taking up a header row above the first item.
    this.appendMove(inst, tooltip, anchor)
    this.appendDuplicate(inst, tooltip)
    void this.appendDelete(inst, tooltip)
    this.appendReset(inst, tooltip)
    this.appendProject(inst, tooltip)
    this.appendGoal(inst, tooltip)
    this.appendRecipe(inst, tooltip)
    this.appendTaskActions(inst, tooltip)
    this.appendChangeType(inst, tooltip)
    this.appendStartTime(inst, tooltip)
    this.appendReminder(inst, tooltip)
    this.appendGoogleCalendar(inst, tooltip)

    // Add tooltip to DOM first to measure actual dimensions
    tooltip.classList.add('is-measuring')
    ownerDocument.body.appendChild(tooltip)

    const rect = anchor.getBoundingClientRect()
    const tooltipRect = tooltip.getBoundingClientRect()
    const width = Math.max(tooltipRect.width, tooltip.scrollWidth, tooltip.offsetWidth)
    const height = Math.max(tooltipRect.height, tooltip.scrollHeight, tooltip.offsetHeight)

    let top = rect.bottom + 5
    if (top + height > ownerWindow.innerHeight) {
      top = Math.max(rect.top - height - 5, 0)
    }
    let left = rect.left
    if (left + width > ownerWindow.innerWidth) {
      left = Math.max(ownerWindow.innerWidth - width - 10, 0)
    }
    tooltip.style.setProperty('--taskchute-tooltip-left', `${left}px`)
    tooltip.style.setProperty('--taskchute-tooltip-top', `${top}px`)
    tooltip.classList.remove('is-measuring')

    const dismiss = () => {
      tooltip.remove()
      ownerDocument.removeEventListener('pointerdown', handleOutsideInteraction)
      ownerDocument.removeEventListener('keydown', handleKeydown)
      if (this.activeDismiss === dismiss) {
        this.activeDismiss = null
      }
    }

    const handleOutsideInteraction = (event: Event) => {
      // A menu item's own handler removes the tooltip without going through
      // dismiss(), so the listeners outlive it; clear them on the next event.
      if (!tooltip.isConnected) {
        dismiss()
        return
      }
      const target = event.target
      if (!(target instanceof Node)) return
      if (tooltip.contains(target) || target === anchor || anchor.contains(target)) return
      dismiss()
    }

    const handleKeydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      dismiss()
    }

    // `pointerdown` rather than click + touchend: one event for a mouse, a pen
    // and a finger alike, which is also what removes the need for the timing
    // guard the two-listener version needed to ignore its own opening tap.
    // The tap that opened this menu is a `click`, so it is already past.
    ownerDocument.addEventListener('pointerdown', handleOutsideInteraction)
    ownerDocument.addEventListener('keydown', handleKeydown)
    this.activeDismiss = dismiss
  }

  private appendReset(inst: TaskInstance, tooltip: HTMLElement): void {
    const item = this.iconItem(tooltip, 'rotate-ccw', this.host.tv('buttons.resetToNotStarted', 'Reset to not started'))
    if (inst.state === 'idle') {
      item.classList.add('disabled')
      item.setAttribute('title', this.host.tv('forms.feedbackPrompt', 'This task is not started'))
      return
    }
    item.setAttribute('title', this.host.tv('forms.feedbackDescription', 'Reset the task to its pre-start state'))
    item.addEventListener('click', (event) => {
      void (async () => {
        event.stopPropagation()
        tooltip.remove()
        await this.host.resetTaskToIdle(inst)
      })()
    })
  }

  private appendProject(inst: TaskInstance, tooltip: HTMLElement): void {
    if (!this.host.showProjectModal) {
      return
    }

    const label = this.host.tv('buttons.setProject', '📁 Set project')

    const item = tooltip.createDiv( {
      cls: 'tooltip-item',
      text: label,
      attr: {
        title: this.host.tv('forms.projectDescription', 'Assign or change project'),
      },
    })

    item.addEventListener('click', (event) => {
      event.stopPropagation()
      tooltip.remove()
      this.host.showProjectModal!(inst)
    })
  }

  private appendGoal(inst: TaskInstance, tooltip: HTMLElement): void {
    if (!this.host.showGoalPicker || this.host.isGoalFeatureAvailable?.() !== true) return
    const goal = this.host.describeTaskGoal?.(inst) ?? null
    // Just what the item does; the goal itself shows on the row's 🎯.
    const label = goal
      ? this.host.tv('buttons.changeGoal', '🎯 Change goal')
      : this.host.tv('buttons.setGoal', '🎯 Set goal')
    const item = tooltip.createDiv({
      cls: 'tooltip-item task-goal-menu-item',
      text: label,
      attr: {
        title: this.host.tv('forms.goalDescription', 'Choose what this task is for'),
      },
    })
    item.addEventListener('click', (event) => {
      event.stopPropagation()
      tooltip.remove()
      this.host.showGoalPicker!(inst)
    })
  }

  private appendTaskActions(inst: TaskInstance, tooltip: HTMLElement): void {
    if (!this.host.showTaskActionsModal) return
    const item = tooltip.createDiv({
      cls: 'tooltip-item task-actions-menu-item',
      text: this.host.tv('buttons.taskActions', '⚡ Actions'),
      attr: {
        title: this.host.tv('forms.taskActionsDescription', 'Choose what happens when this task starts'),
      },
    })
    item.addEventListener('click', (event) => {
      event.stopPropagation()
      tooltip.remove()
      this.host.showTaskActionsModal!(inst)
    })
  }

  private appendChangeType(inst: TaskInstance, tooltip: HTMLElement): void {
    if (
      this.host.isAiTaskFeatureEnabled?.() !== true &&
      this.host.shouldOfferProUpgrade?.() === true &&
      this.host.showProUpgradeForTaskType
    ) {
      const item = this.iconItem(tooltip, 'repeat', this.host.tv('changeType.menuItemPro', 'Change task type'), 'task-change-type-pro')
      item.setAttribute('title', this.host.tv('changeType.menuItemTitle', 'Switch between a human task and an AI task'))
      item.addEventListener('click', (event) => {
        event.stopPropagation()
        tooltip.remove()
        this.host.showProUpgradeForTaskType!()
      })
      return
    }
    if (!this.host.showChangeTaskTypeModal || this.host.isAiTaskFeatureEnabled?.() !== true) {
      return
    }
    const item = this.iconItem(tooltip, 'repeat', this.host.tv('changeType.menuItem', 'Change task type'))
    // A running task's timer and AI run move together; stop it first.
    if (inst.state === 'running') {
      item.classList.add('disabled')
      item.setAttribute('title', this.host.tv('changeType.runningTitle', 'Stop the task to change its type'))
      return
    }
    item.setAttribute('title', this.host.tv('changeType.menuItemTitle', 'Switch between a human task and an AI task'))
    item.addEventListener('click', (event) => {
      event.stopPropagation()
      tooltip.remove()
      this.host.showChangeTaskTypeModal!(inst)
    })
  }

  private appendRecipe(inst: TaskInstance, tooltip: HTMLElement): void {
    if (!this.host.showRecipeSelectModal) {
      return
    }
    if (this.host.isRecipeFeatureEnabled && !this.host.isRecipeFeatureEnabled()) {
      return
    }
    const hasRecipe = this.host.hasRecipeAssigned
      ? this.host.hasRecipeAssigned(inst)
      : Boolean(inst.task.recipePath)
    const label = hasRecipe
      ? this.host.tv('buttons.manageRecipe', '🍽 Change or remove recipe')
      : this.host.tv('buttons.setRecipe', '🍽 Set recipe')
    const item = tooltip.createDiv( {
      cls: 'tooltip-item',
      text: label,
      attr: {
        title: this.host.tv('forms.recipeDescription', 'Assign a reusable recipe to this task'),
      },
    })
    item.addEventListener('click', (event) => {
      event.stopPropagation()
      tooltip.remove()
      this.host.showRecipeSelectModal!(inst)
    })
  }

  private appendStartTime(inst: TaskInstance, tooltip: HTMLElement): void {
    const item = tooltip.createDiv( {
      cls: 'tooltip-item',
      text: this.host.tv('buttons.setStartTime', '🕐 Set start time'),
      attr: {
        title: this.host.tv('forms.startTimeInfo', 'Set the scheduled start time. Leave empty to clear it.'),
      },
    })
    item.addEventListener('click', (event) => {
      void (async () => {
        event.stopPropagation()
        tooltip.remove()
        await this.host.showScheduledTimeEditModal(inst)
      })()
    })
  }

  private appendReminder(inst: TaskInstance, tooltip: HTMLElement): void {
    // Skip if host doesn't support reminder settings
    if (!this.host.showReminderSettingsDialog) {
      return
    }

    const reminderTime = normalizeReminderTime(inst.task.reminder_time)
    const hasReminder = reminderTime !== undefined

    let label: string
    if (hasReminder) {
      label = this.host.tv('buttons.reminderSet', "⏰ Reminder ({time})", {
        time: reminderTime,
      })
    } else {
      label = this.host.tv('buttons.setReminder', '⏰ Set reminder')
    }

    const item = tooltip.createDiv( {
      cls: 'tooltip-item',
      text: label,
      attr: {
        title: this.host.tv(
          'forms.reminderDescription',
          'Set a reminder notification time'
        ),
      },
    })

    item.addEventListener('click', (event) => {
      event.stopPropagation()
      tooltip.remove()
      this.host.showReminderSettingsDialog!(inst)
    })
  }

  private appendGoogleCalendar(inst: TaskInstance, tooltip: HTMLElement): void {
    if (!this.host.openGoogleCalendarExport) return

    const enabled = this.host.isGoogleCalendarEnabled
      ? this.host.isGoogleCalendarEnabled()
      : false

    if (!enabled) {
      return
    }

    const item = tooltip.createDiv( {
      cls: "tooltip-item",
      text: this.host.tv("calendar.export.toGoogle", "🗓️ Register calendar"),
      attr: {
        title: this.host.tv(
          "calendar.export.tooltip",
          "Open Google Calendar in browser",
        ),
      },
    })

    item.addEventListener("click", (event) => {
      event.stopPropagation()
      tooltip.remove()
      this.host.openGoogleCalendarExport?.(inst)
    })
  }

  private appendMove(inst: TaskInstance, tooltip: HTMLElement, anchor: HTMLElement): void {
    const item = this.iconItem(tooltip, 'calendar', this.host.tv('buttons.moveTask', 'Move task'))
    item.setAttribute('title', this.host.tv('forms.moveDescription', 'Move the task to another date'))
    item.addEventListener('click', (event) => {
      event.stopPropagation()
      tooltip.remove()
      this.host.showTaskMoveDatePicker(inst, anchor)
    })
  }

  private appendDuplicate(inst: TaskInstance, tooltip: HTMLElement): void {
    const item = this.iconItem(tooltip, 'copy', this.host.tv('buttons.duplicateTask', 'Duplicate task'))
    item.setAttribute('title', this.host.tv('forms.duplicateDescription', 'Insert a duplicate task below'))
    item.addEventListener('click', (event) => {
      void (async () => {
        event.stopPropagation()
        tooltip.remove()
        await this.host.duplicateInstance(inst)
      })()
    })
  }

  /** An operation: Lucide's icon, then its name (things — goals, projects, recipes — keep their emoji). */
  private iconItem(tooltip: HTMLElement, icon: string, label: string, cls = ''): HTMLElement {
    const item = tooltip.createDiv({ cls: `tooltip-item ${cls}`.trim() })
    setIcon(item.createSpan({ cls: 'tooltip-item__icon' }), icon)
    item.createSpan({ text: label })
    return item
  }

  private appendDelete(inst: TaskInstance, tooltip: HTMLElement): void {
    // Deleting shows Lucide's trash, as every delete in the plugin does.
    const item = this.iconItem(tooltip, 'trash-2', this.host.tv('buttons.deleteTask', 'Delete task'), 'delete-item')
    item.addEventListener('click', (event) => {
      event.stopPropagation()
      tooltip.remove()
      void this.host.showDeleteConfirmDialog(inst).then(async (choice) => {
        if (!choice) {
          return
        }

        const hasHistory = await this.host.hasExecutionHistory(inst.task.path ?? '')
        if (inst.task.isRoutine || hasHistory) {
          await this.host.deleteRoutineTask(inst, choice)
        } else {
          await this.host.deleteNonRoutineTask(inst, choice)
        }
      })
    })
  }
}
