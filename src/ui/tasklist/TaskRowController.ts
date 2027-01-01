import { Notice, Platform } from 'obsidian'
import type { TaskInstance } from '@/types'
import { ReminderIconRenderer } from '@/features/reminder/ui/ReminderIconRenderer'
import { RecipeIconRenderer, type RecipeProgressSummary } from '@/features/recipe/ui/RecipeIconRenderer'
import type { ScopedTranslator } from '@/i18n'
import { matchesAiTaskBoardView } from '@/features/ai-task/services/BoardViewFilter'
import { formatEstimate, readEstimateMinutes } from '@/features/estimate/estimateMinutes'

export interface TaskRowControllerHost {
  tv: ScopedTranslator<'taskChuteView'>
  startInstance: (inst: TaskInstance) => Promise<void> | void
  stopInstance: (inst: TaskInstance) => Promise<void> | void
  duplicateAndStartInstance: (inst: TaskInstance) => Promise<void> | void
  showStartTimePopup: (inst: TaskInstance, anchor: HTMLElement) => void
  showStopTimePopup: (inst: TaskInstance, anchor: HTMLElement) => void
  showReminderSettingsModal: (inst: TaskInstance) => void
  getRecipeProgressSummary?: (inst: TaskInstance) => Promise<RecipeProgressSummary | null>
  showRecipeRunPopover?: (inst: TaskInstance, anchor: HTMLElement) => void
  isRecipeFeatureEnabled?: () => boolean
  calculateCrossDayDuration: (start: Date, stop: Date) => number
  /** LEV-500: opens the estimate box for the row; absent hosts draw no estimate. */
  editEstimate?: (inst: TaskInstance, anchor: HTMLElement) => void
  isEstimateEnabled?: () => boolean
  app: {
    workspace: {
      openLinkText: (path: string, sourcePath: string, newLeaf?: boolean) => Promise<void> | void
    }
  }
}

export default class TaskRowController {
  constructor(private readonly host: TaskRowControllerHost) {}

  /**
   * Register both click and touchend events for mobile compatibility.
   * Only triggers on actual taps (not scrolls) by checking touch movement distance.
   */
  private registerTapEvent(element: HTMLElement, handler: (event: Event) => void): void {
    if (Platform?.isMobile) {
      // On mobile, use touchend only to prevent double-firing with click
      const TAP_THRESHOLD = 10
      let touchStartX = 0
      let touchStartY = 0
      let touchHandled = false

      element.addEventListener('touchstart', (event) => {
        touchHandled = false
        if (event.touches.length > 0) {
          touchStartX = event.touches[0].clientX
          touchStartY = event.touches[0].clientY
          event.stopPropagation()
        }
      })

      element.addEventListener('touchend', (event) => {
        event.stopPropagation()
        event.preventDefault() // Prevent subsequent click event

        if (event.changedTouches.length > 0) {
          const touch = event.changedTouches[0]
          const deltaX = Math.abs(touch.clientX - touchStartX)
          const deltaY = Math.abs(touch.clientY - touchStartY)

          if (deltaX > TAP_THRESHOLD || deltaY > TAP_THRESHOLD) {
            return // Scroll, not tap
          }
        }

        touchHandled = true
        handler(event)
      })

      // Fallback click handler in case touch events don't work
      element.addEventListener('click', (event) => {
        if (touchHandled) {
          // Already handled by touchend, ignore click
          touchHandled = false
          event.stopPropagation()
          return
        }
        handler(event)
      })
    } else {
      // On desktop, use click only
      element.addEventListener('click', handler)
    }
  }

  renderPlayStopButton(taskItem: HTMLElement, inst: TaskInstance, isFutureTask: boolean): void {
    let cls = 'play-stop-button'
    let label = '▶️'
    let title = this.host.tv('buttons.start', 'Start')

    if (isFutureTask) {
      cls += ' future-task-button'
      label = '—'
      title = this.host.tv('notices.futureTaskPrevented', 'Cannot start future tasks')
    } else if (inst.state === 'running') {
      cls += ' stop'
      label = '⏹'
      title = this.host.tv('buttons.stop', 'Stop')
    } else if (inst.state === 'done') {
      label = '☑️'
      title = this.host.tv('buttons.remeasureCompleted', 'Re-measure completed task')
    }

    const button = taskItem.createEl('button', {
      cls,
      text: label,
      attr: { title },
    })

    if (isFutureTask) {
      button.disabled = true
    }

    this.registerTapEvent(button, (e) => {
      void (async () => {
        e.stopPropagation()
        if (isFutureTask) {
          new Notice(this.host.tv('notices.futureTaskPreventedWithPeriod', 'Cannot start a future task.'), 2000)
          return
        }
        if (inst.state === 'running') {
          await this.host.stopInstance(inst)
        } else if (inst.state === 'idle') {
          await this.host.startInstance(inst)
        } else if (inst.state === 'done') {
          await this.host.duplicateAndStartInstance(inst)
        }
      })()
    })
  }

  /**
   * Renders the task name and returns its box of badges so callers can append
   * inline companions (reminder/recipe/AI controls) to the name itself rather
   * than to the row's text column, where they would become siblings of the
   * clock and get stacked under it on a phone.
   *
   * @param parent the row's `.task-item__main` column.
   */
  renderTaskName(parent: HTMLElement, inst: TaskInstance): HTMLElement {
    const displayName = (() => {
      const executed = typeof inst.executedTitle === 'string' ? inst.executedTitle.trim() : ''
      if (inst.state === 'done' && executed.length > 0) {
        return executed
      }
      const displayTitle = typeof inst.task.displayTitle === 'string' ? inst.task.displayTitle.trim() : ''
      if (displayTitle.length > 0) {
        return displayTitle
      }
      return inst.task.name ?? this.host.tv('labels.untitledTask', 'Untitled task')
    })()

    // Container for task name and reminder icon
    const taskNameContainer = parent.createSpan( {
      cls: 'task-name-container',
    })

    const taskName = taskNameContainer.createSpan( {
      cls: 'task-name task-name--accent',
      text: displayName,
    })

    this.registerTapEvent(taskName, (e) => {
      void (async () => {
        e.stopPropagation()
        if (!inst.task.path) {
          return
        }
        try {
          await this.host.app.workspace.openLinkText(inst.task.path, '', false)
        } catch (error) {
          console.error('Failed to open task file', error)
          new Notice(this.host.tv('notices.taskFileOpenFailed', 'Failed to open task file'))
        }
      })()
    })

    const badges = taskNameContainer.createSpan({ cls: 'task-name-badges' })

    // Render reminder icon after task name
    const reminderIconRenderer = new ReminderIconRenderer({
      tv: this.host.tv,
      onClick: (instance) => {
        this.host.showReminderSettingsModal(instance)
      },
    })
    reminderIconRenderer.render(badges, inst)

    if (
      (this.host.isRecipeFeatureEnabled?.() ?? true) &&
      this.host.getRecipeProgressSummary &&
      this.host.showRecipeRunPopover
    ) {
      const recipeIconRenderer = new RecipeIconRenderer({
        tv: this.host.tv,
        getSummary: (instance) => this.host.getRecipeProgressSummary!(instance),
        onClick: (instance, anchor) => this.host.showRecipeRunPopover!(instance, anchor),
      })
      recipeIconRenderer.render(badges, inst)
    }

    return badges
  }

  /** @param parent the row's `.task-item__main` column. */
  renderTimeRangeDisplay(parent: HTMLElement, inst: TaskInstance): void {
    const timeRangeEl = parent.createSpan( { cls: 'task-time-range' })
    const formatTime = (date: Date) => `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`

    const startSpan = timeRangeEl.createSpan({
      cls: 'task-time-start editable',
      attr: { title: this.host.tv('tooltips.startTime', 'Start time') },
    })
    const arrowSpan = timeRangeEl.createSpan( { cls: 'task-time-arrow', text: '→' })
    const stopSpan = timeRangeEl.createSpan({
      cls: 'task-time-stop',
      attr: { title: this.host.tv('tooltips.stopTime', 'End time') },
    })

    const scheduledTime = inst.state === 'idle' && this.host.isEstimateEnabled?.() !== false
      ? inst.task.scheduledTime
      : undefined
    // Determine if we have time values to show
    const hasTimeValues = Boolean(inst.startTime || inst.stopTime || scheduledTime)

    if (inst.startTime) {
      startSpan.textContent = formatTime(inst.startTime)
    } else if (scheduledTime) {
      startSpan.textContent = scheduledTime
      startSpan.classList.add('is-scheduled')
      startSpan.setAttribute('title', this.host.tv('tooltips.scheduledTime', 'Scheduled start time'))
    } else {
      startSpan.textContent = '--:--'
      startSpan.classList.add('idle-placeholder')
    }

    if (inst.startTime && inst.stopTime) {
      stopSpan.textContent = formatTime(inst.stopTime)
      stopSpan.classList.add('editable')
    } else if (inst.startTime && !inst.stopTime) {
      // running state — show clickable placeholder for stop time
      stopSpan.textContent = '--:--'
      stopSpan.classList.add('idle-placeholder', 'editable')
    } else {
      // idle — hide arrow and stop
      arrowSpan.classList.add('is-hidden')
      stopSpan.classList.add('is-hidden')
    }

    // Hide time range by default, show on row hover (unless has values)
    if (!hasTimeValues) {
      timeRangeEl.classList.add('time-hidden')
    }

    this.registerTapEvent(startSpan, (e) => {
      e.stopPropagation()
      this.host.showStartTimePopup(inst, startSpan)
    })

    // Stop span clickable only when startTime exists
    if (inst.startTime) {
      stopSpan.classList.add('editable')
      this.registerTapEvent(stopSpan, (e) => {
        e.stopPropagation()
        this.host.showStopTimePopup(inst, stopSpan)
      })
    }
  }

  /**
   * The duration column: elapsed time while running, the measured total once
   * done, and nothing at all otherwise. An idle row used to render an empty
   * `.task-duration-placeholder` here to keep the grid's track count fixed;
   * the list's shared columns keep its place now.
   *
   * @param parent the row's `.task-item__main` column.
   */
  renderDurationDisplay(parent: HTMLElement, inst: TaskInstance): void {
    if (inst.state === 'done' && this.showsEstimateWithActual(inst)) return
    if (inst.state === 'done' && inst.startTime && inst.stopTime) {
      const durationEl = parent.createSpan( { cls: 'task-duration' })
      const duration = this.host.calculateCrossDayDuration(inst.startTime, inst.stopTime)
      const hours = Math.floor(duration / 3600000)
      const minutes = Math.floor((duration % 3600000) / 60000) % 60
      durationEl.textContent = `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`
      const durationLabel = this.host.tv('tooltips.duration', 'Duration')
      const isCrossDay = inst.startTime.getDate() !== inst.stopTime.getDate()
      durationEl.setAttribute(
        'title',
        isCrossDay
          ? `${durationLabel} (${this.host.tv('tooltips.crossDayTask', 'Cross-day task')})`
          : durationLabel,
      )
    } else if (inst.state === 'running') {
      const timerEl = parent.createSpan({
        cls: 'task-timer-display',
        attr: { title: this.host.tv('tooltips.elapsedTime', 'Elapsed time') },
      })
      this.updateTimerDisplay(timerEl, inst)
    }
  }

  /**
   * LEV-500: the estimate, between the clock and the duration. Pressing it opens the
   * box to type one. A finished row shows the estimate it was finished with and
   * the measured time beside it, and is no longer editable. AI tasks have no
   * estimate: they run beside the person's day, not in it.
   *
   * @param parent the row's `.task-item__main` column.
   */
  renderEstimate(parent: HTMLElement, inst: TaskInstance): void {
    const edit = this.estimateEditor()
    if (!edit || !matchesAiTaskBoardView(inst, 'human')) return
    const done = inst.state === 'done'
    if (done && !this.showsEstimateWithActual(inst)) return

    const label = this.host.tv('estimate.tooltip', 'Estimate')
    const minutes = done ? inst.estimatedMinutes ?? null : readEstimateMinutes(inst)
    const cell = parent.createSpan({ cls: 'tc-estimate-cell' })
    const el = cell.createSpan({
      cls: 'tc-estimate' + (minutes === null ? ' is-empty' : ''),
      text: minutes === null ? '—' : formatEstimate(minutes),
      attr: { 'data-testid': 'tc-estimate' },
    })
    if (done) {
      const actual = Math.floor(this.host.calculateCrossDayDuration(inst.startTime!, inst.stopTime!) / 60000)
      el.classList.toggle('is-exceeded', minutes !== null && actual > minutes)
      // A narrow list has no room for the measured time beside it.
      const both = `${label} ${el.textContent} → ${this.host.tv('tooltips.duration', 'Duration')} ${formatEstimate(actual)}`
      el.setAttribute('role', 'img')
      el.setAttribute('title', both)
      el.setAttribute('aria-label', both)
      cell.createSpan({
        cls: 'tc-estimate-actual',
        text: `→ ${formatEstimate(actual)}`,
        attr: { title: this.host.tv('tooltips.duration', 'Duration') },
      })
      return
    }

    el.setAttribute('role', 'button')
    el.setAttribute('tabindex', '0')
    el.setAttribute('title', label)
    el.setAttribute('aria-label', label)
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      e.stopPropagation()
      edit(inst, el)
    })
    this.registerTapEvent(el, (e) => {
      e.stopPropagation()
      edit(inst, el)
    })
  }

  /** Undefined while estimates are off. */
  private estimateEditor(): TaskRowControllerHost['editEstimate'] {
    return this.host.isEstimateEnabled?.() === false ? undefined : this.host.editEstimate
  }

  /** A finished row whose estimate was kept: its measured time is drawn beside the estimate. */
  private showsEstimateWithActual(inst: TaskInstance): boolean {
    return Boolean(this.estimateEditor())
      && inst.estimatedMinutes !== undefined
      && Boolean(inst.startTime && inst.stopTime)
      && matchesAiTaskBoardView(inst, 'human')
  }

  updateTimerDisplay(timerEl: HTMLElement, inst: TaskInstance): void {
    if (!inst.startTime) return
    const now = new Date()
    const elapsed = now.getTime() - inst.startTime.getTime()
    const hours = Math.floor(elapsed / 3600000)
    const minutes = Math.floor((elapsed % 3600000) / 60000)
    const seconds = Math.floor((elapsed % 60000) / 1000)
    timerEl.textContent = `${hours.toString().padStart(2, '0')}:${minutes
      .toString()
      .padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`
  }
}
