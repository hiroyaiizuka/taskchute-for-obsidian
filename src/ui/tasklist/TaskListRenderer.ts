import { Platform } from 'obsidian'
import { renderTaskActionsBadge } from '@/features/task-actions/ui/TaskActionsBadge'
import { renderTaskGoalBadge } from '@/features/goal/ui/TaskGoalBadge'
import { TaskInstance } from '@/types'
import TaskItemActionController from './TaskItemActionController'
import TaskRowController from './TaskRowController'
import type { RecipeProgressSummary } from '@/features/recipe/ui/RecipeIconRenderer'
import { AiTaskRowRenderer } from '@/features/ai-task/ui/AiTaskRowRenderer'
import { matchesAiTaskBoardView } from '@/features/ai-task/services/BoardViewFilter'
import type { AiTaskBoardView } from '@/features/ai-task/types'
import TaskListPointerDrag, { type DragPointer } from './TaskListPointerDrag'
import type { ScopedTranslator } from '@/i18n'
import type { DayListReading } from '@/features/core/services/DayListReading'
import { renderReadingBar, renderReadingEmpty, renderUnreadRow } from './ListReadingParts'

export type TaskListRendererHost = {
  taskList: HTMLElement
  taskInstances: TaskInstance[]
  currentDate: Date
  tv: ScopedTranslator<'taskChuteView'>
  app: {
    workspace: {
      openLinkText: (path: string, sourcePath: string, newLeaf?: boolean) => Promise<void> | void
    }
  }
  sortTaskInstancesByTimeOrder: () => void
  getTimeSlotKeys: () => string[]
  sortByOrder: (instances: TaskInstance[]) => TaskInstance[]
  selectTaskForKeyboard: (inst: TaskInstance, element: HTMLElement) => void
  registerManagedDomEvent: (target: Document | HTMLElement, event: string, handler: EventListener) => void
  handleDragOver: (e: DragPointer, taskItem: HTMLElement, inst: TaskInstance) => void
  handleDrop: (
    e: DragPointer,
    taskItem: HTMLElement,
    inst: TaskInstance,
    payload?: string,
  ) => void
  handleSlotDrop: (e: DragPointer, slot: string, payload?: string) => void
  startInstance: (inst: TaskInstance) => Promise<void> | void
  stopInstance: (inst: TaskInstance) => Promise<void> | void
  duplicateAndStartInstance: (inst: TaskInstance) => Promise<void> | void
  showTaskCompletionModal: (inst: TaskInstance) => Promise<void> | void
  hasCommentData: (inst: TaskInstance) => Promise<boolean>
  showRoutineEditModal: (row: TaskInstance, element: HTMLElement) => void
  toggleRoutine: (row: TaskInstance, element?: HTMLElement) => Promise<void> | void
  showTaskSettingsTooltip: (inst: TaskInstance, element: HTMLElement) => void
  showTaskContextMenu: (e: MouseEvent, inst: TaskInstance) => void
  calculateCrossDayDuration: (start: Date, stop: Date) => number
  /** LEV-500: the estimate box for a row. */
  editEstimate?: (inst: TaskInstance, anchor: HTMLElement) => void
  /** On when left out. */
  isEstimateEnabled?: () => boolean
  /** LEV-500: draws the forecast line into `bar`, from the rows in the order they are drawn. */
  renderDayForecast?: (bar: HTMLElement, orderedInstances: TaskInstance[]) => void
  showStartTimePopup: (inst: TaskInstance, anchor: HTMLElement) => void
  showStopTimePopup: (inst: TaskInstance, anchor: HTMLElement) => void
  showReminderSettingsModal: (inst: TaskInstance) => void
  getRecipeProgressSummary?: (inst: TaskInstance) => Promise<RecipeProgressSummary | null>
  showRecipeRunPopover?: (inst: TaskInstance, anchor: HTMLElement) => void
  isRecipeFeatureEnabled?: () => boolean
  isCollapsibleEnabled: () => boolean
  updateTotalTasksCount: () => void
  showProjectModal?: (inst: TaskInstance) => Promise<void> | void
  showUnifiedProjectModal?: (inst: TaskInstance) => Promise<void> | void
  openProjectInSplit?: (projectPath: string) => Promise<void> | void
  isAiTaskFeatureEnabled?: () => boolean
  editAiTask?: (inst: TaskInstance) => void
  /**
   * Board view filter (human / ai / mixed). RENDER-ONLY: it decides which
   * rows are drawn but never mutates taskInstances, so counts, execution
   * logs, and reminders keep seeing the full list. Absent callback (or the
   * AI Task feature disabled) means 'mixed' — everything renders.
   */
  getAiTaskBoardView?: () => AiTaskBoardView
  /**
   * Comments while working (#181): the running row's 💬, and what opens from
   * it, placed right after the row (a popover's anchor, or a narrow view's panel).
   */
  getRunningComments?: (inst: TaskInstance) => { count: number; open: boolean } | null
  toggleRunningComments?: (inst: TaskInstance) => void
  renderRowComments?: (inst: TaskInstance) => HTMLElement | null
  /** Names the task with this taskId, for the ⚡ tooltip (LEV-338). */
  resolveTaskTitleById?: (taskId: string) => string | undefined
  /** Opens the task's "⚡ Actions" dialog, the same one as the ⚙ menu's. */
  showTaskActions?: (inst: TaskInstance) => void
  /** LEV-421: the task's effective goal, or null (also while goals are off). */
  describeTaskGoal?: (inst: TaskInstance) => { goalName: string; inheritedFromProject: string | null } | null
  /** Opens the task's goal picker, the same one as the ⚙ menu's. */
  showTaskGoalPicker?: (inst: TaskInstance) => void
  /** What the list misses of its day (LEV-863). */
  listReading?: DayListReading
  retryReading?: () => void
  /** When a task that is not read yet was started, if it runs. */
  unreadRunningSince?: (inst: TaskInstance) => Date | undefined
  /** True while the list cannot be rearranged. */
  isReorderHeld?: () => boolean
  tellReorderHeld?: () => void
}

export default class TaskListRenderer {
  private readonly actions: TaskItemActionController
  private readonly rowController: TaskRowController
  private readonly aiTaskRowRenderer?: AiTaskRowRenderer
  private collapsedByDate = new Map<string, Set<string>>()
  private isDragging = false
  private readonly pointerDrag: TaskListPointerDrag
  /** The headers and the rows, on one grid; the forecast stays outside so it can stick. */
  private rows!: HTMLElement
  /** The line above the rows, if there is one. */
  private bar: HTMLElement | undefined
  /** Rows of tasks whose notes are not read yet. */
  private unread: ReadonlySet<TaskInstance> = new Set()
  private justRead: ReadonlySet<TaskInstance> = new Set()
  private isSlow = false

  constructor(private readonly host: TaskListRendererHost) {
    this.pointerDrag = new TaskListPointerDrag({
      registerManagedDomEvent: (target, event, handler) =>
        this.host.registerManagedDomEvent(target, event, handler),
      handleDragOver: (point, taskItem, inst) => this.host.handleDragOver(point, taskItem, inst),
      handleDrop: (point, taskItem, inst, payload) =>
        this.host.handleDrop(point, taskItem, inst, payload),
      handleSlotDrop: (point, slot, payload) => {
        // Dropping onto a collapsed slot reveals it, the way the native path did.
        this.collapsedSlots.delete(slot)
        this.host.handleSlotDrop(point, slot, payload)
      },
      onDragStateChange: (dragging) => {
        this.isDragging = dragging
      },
    })
    const showProjectModalBound: ((inst: TaskInstance) => Promise<void> | void) | undefined = this.host.showProjectModal
      ? (inst) => this.host.showProjectModal?.(inst)
      : undefined
    const showUnifiedProjectModalBound: ((inst: TaskInstance) => Promise<void> | void) | undefined = this.host.showUnifiedProjectModal
      ? (inst) => this.host.showUnifiedProjectModal?.(inst)
      : undefined
    const openProjectInSplitBound: ((projectPath: string) => Promise<void> | void) | undefined = this.host.openProjectInSplit
      ? (projectPath) => this.host.openProjectInSplit?.(projectPath)
      : undefined

    this.actions = new TaskItemActionController({
      tv: (key, fallback, vars) => this.host.tv(key, fallback, vars),
      app: this.host.app,
      registerManagedDomEvent: (target, event, handler) => this.host.registerManagedDomEvent(target, event, handler),
      showTaskCompletionModal: (inst) => this.host.showTaskCompletionModal(inst),
      hasCommentData: (inst) => this.host.hasCommentData(inst),
      showRoutineEditModal: (row, element) => this.host.showRoutineEditModal(row, element),
      toggleRoutine: (row, element) => this.host.toggleRoutine(row, element),
      showTaskSettingsTooltip: (inst, element) => this.host.showTaskSettingsTooltip(inst, element),
      showProjectModal: showProjectModalBound,
      showUnifiedProjectModal: showUnifiedProjectModalBound,
      openProjectInSplit: openProjectInSplitBound,
      getRunningComments: (inst) => this.host.getRunningComments?.(inst) ?? null,
      toggleRunningComments: (inst) => this.host.toggleRunningComments?.(inst),
    })
    this.rowController = new TaskRowController({
      tv: (key, fallback, vars) => this.host.tv(key, fallback, vars),
      startInstance: (inst) => this.host.startInstance(inst),
      stopInstance: (inst) => this.host.stopInstance(inst),
      duplicateAndStartInstance: (inst) => this.host.duplicateAndStartInstance(inst),
      showStartTimePopup: (inst, anchor) => this.host.showStartTimePopup(inst, anchor),
      showStopTimePopup: (inst, anchor) => this.host.showStopTimePopup(inst, anchor),
      showReminderSettingsModal: (inst) => this.host.showReminderSettingsModal(inst),
      getRecipeProgressSummary: this.host.getRecipeProgressSummary
        ? (inst) => this.host.getRecipeProgressSummary!(inst)
        : undefined,
      showRecipeRunPopover: this.host.showRecipeRunPopover
        ? (inst, anchor) => this.host.showRecipeRunPopover!(inst, anchor)
        : undefined,
      isRecipeFeatureEnabled: this.host.isRecipeFeatureEnabled
        ? () => this.host.isRecipeFeatureEnabled!()
        : undefined,
      calculateCrossDayDuration: (start, stop) => this.host.calculateCrossDayDuration(start, stop),
      editEstimate: this.host.editEstimate
        ? (inst, anchor) => this.host.editEstimate!(inst, anchor)
        : undefined,
      isEstimateEnabled: () => this.showsEstimates(),
      app: this.host.app,
    })
    if (this.host.isAiTaskFeatureEnabled && this.host.editAiTask) {
      this.aiTaskRowRenderer = new AiTaskRowRenderer({
        tv: (key, fallback, vars) => this.host.tv(key, fallback, vars),
        isAiTaskFeatureEnabled: () => this.host.isAiTaskFeatureEnabled!(),
        editAiTask: (inst) => this.host.editAiTask!(inst),
      })
    }
  }

  private get collapsedSlots(): Set<string> {
    const key = this.dateKey()
    let set = this.collapsedByDate.get(key)
    if (!set) {
      set = new Set<string>()
      this.collapsedByDate.set(key, set)
    }
    return set
  }

  private dateKey(): string {
    const d = this.host.currentDate
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }

  private toggleSlotCollapse(slot: string): void {
    const slots = this.collapsedSlots
    if (slots.has(slot)) {
      slots.delete(slot)
    } else {
      slots.add(slot)
    }
    this.render()
  }

  /** A row is being dragged; drawing the list again now would drop it. */
  get dragging(): boolean {
    return this.isDragging
  }

  private showsEstimates(): boolean {
    return this.host.isEstimateEnabled?.() ?? true
  }

  render(): void {
    const { taskList, taskInstances } = this.host
    const scrollTop = taskList.scrollTop
    const scrollLeft = taskList.scrollLeft

    this.host.sortTaskInstancesByTimeOrder()
    const reading = this.host.listReading
    const stage = reading?.stage(this.dateKey()) ?? 'nothing'
    const heightBefore = this.bar && taskList.contains(this.bar) ? this.bar.offsetHeight : 0
    const isReadingBar = stage !== 'nothing' || this.bar?.classList.contains('tc-reading') === true
    const hadRows = taskList.querySelector('.task-item') !== null
    this.unread = new Set(reading && stage !== 'nothing' ? reading.unreadRows() : [])
    this.justRead = reading?.takeJustRead() ?? new Set()
    this.isSlow = stage === 'slow'
    this.bar = undefined
    taskList.empty()

    const timeSlots: Record<string, TaskInstance[]> = {}
    this.host.getTimeSlotKeys().forEach((slot) => {
      timeSlots[slot] = []
    })

    const noTimeInstances: TaskInstance[] = []
    const validSlotKeys = new Set(this.host.getTimeSlotKeys())
    this.filterByBoardView([...taskInstances, ...this.unread]).forEach((inst) => {
      const slot = inst.slotKey && inst.slotKey !== 'none' ? inst.slotKey : null
      if (slot && validSlotKeys.has(slot)) {
        timeSlots[slot].push(inst)
      } else if (slot) {
        // Unknown slot key — fallback to no-time group
        noTimeInstances.push(inst)
      } else {
        noTimeInstances.push(inst)
      }
    })

    // Clear collapsed state when feature is disabled
    if (!this.host.isCollapsibleEnabled()) {
      this.collapsedSlots.clear()
    }

    const hasRows = taskInstances.length + this.unread.size > 0
    if (reading && stage !== 'nothing') {
      // Not the forecast: the sum of a part of the list would be wrong.
      this.bar = renderReadingBar(taskList, reading, stage, {
        tv: this.host.tv,
        isToday: new Date().toDateString() === this.host.currentDate.toDateString(),
        hasRows,
        retry: () => this.host.retryReading?.(),
      })
    } else if (this.host.renderDayForecast && this.showsEstimates()) {
      this.bar = taskList.createDiv({ cls: 'tc-forecast', attr: { 'data-testid': 'tc-forecast' } })
      this.host.renderDayForecast(this.bar, this.inDisplayOrder(taskInstances, validSlotKeys))
    }

    this.rows = taskList.createDiv({ cls: 'task-list__rows' })
    if (reading && this.bar && isReadingBar && !hasRows && !reading.knowsTasks) {
      renderReadingEmpty(taskList, this.host.tv)
    } else {
      this.renderNoTimeGroup(noTimeInstances)
      this.host.getTimeSlotKeys().forEach((slot) => {
        this.renderTimeSlotGroup(slot, timeSlots[slot] || [])
      })
    }

    // The reading bar comes and goes by itself: the rows stay under the pointer.
    const grew = hadRows && isReadingBar ? (this.bar?.offsetHeight ?? 0) - heightBefore : 0
    taskList.scrollTop = Math.max(0, scrollTop + grew)
    taskList.scrollLeft = scrollLeft
    this.host.updateTotalTasksCount()
  }

  /** Every row, whatever the board view shows, from the top of the list down. */
  private inDisplayOrder(instances: TaskInstance[], validSlotKeys: Set<string>): TaskInstance[] {
    const slotOf = (inst: TaskInstance) =>
      inst.slotKey && validSlotKeys.has(inst.slotKey) ? inst.slotKey : 'none'
    return ['none', ...this.host.getTimeSlotKeys()].flatMap((slot) =>
      this.host.sortByOrder(instances.filter((inst) => slotOf(inst) === slot)),
    )
  }

  updateTimerDisplay(timerEl: HTMLElement, inst: TaskInstance): void {
    this.rowController.updateTimerDisplay(timerEl, inst)
  }

  /**
   * Apply the board view filter to the rows about to be drawn. Returns the
   * original array untouched for 'mixed' (and when the host has no filter);
   * otherwise a NEW filtered array — host.taskInstances is never mutated
   * (updateTotalTasksCount and every persistence path read the full list).
   */
  private filterByBoardView(instances: TaskInstance[]): TaskInstance[] {
    const boardView = this.host.getAiTaskBoardView?.() ?? 'mixed'
    if (boardView === 'mixed') return instances
    return instances.filter((inst) => matchesAiTaskBoardView(inst, boardView))
  }

  private renderNoTimeGroup(instances: TaskInstance[]): void {
    const collapsible = this.host.isCollapsibleEnabled()
    const isCollapsed = collapsible && this.collapsedSlots.has('none')

    const header = this.rows.createDiv( {
      cls: `time-slot-header other${collapsible ? ' tc-collapsible' : ''}${isCollapsed ? ' collapsed' : ''}`,
    })

    if (collapsible) {
      header.createSpan( {
        cls: `tc-slot-chevron${isCollapsed ? ' collapsed' : ''}`,
        text: isCollapsed ? '\u25B6' : '\u25BC',
      })
      header.createSpan( {
        cls: 'tc-slot-label',
        text: this.host.tv('lists.noTime', 'No time'),
      })
      header.addEventListener('click', () => {
        if (this.isDragging) return
        this.toggleSlotCollapse('none')
      })
    } else {
      header.textContent = this.host.tv('lists.noTime', 'No time')
    }

    this.setupTimeSlotDragHandlers(header, 'none')

    if (!isCollapsed) {
      this.host
        .sortByOrder(instances)
        .forEach((inst, idx) => this.createTaskInstanceItem(inst, 'none', idx))
    }
  }

  private renderTimeSlotGroup(slot: string, instances: TaskInstance[]): void {
    const collapsible = this.host.isCollapsibleEnabled()
    const isCollapsed = collapsible && this.collapsedSlots.has(slot)

    const header = this.rows.createDiv( {
      cls: `time-slot-header${collapsible ? ' tc-collapsible' : ''}${isCollapsed ? ' collapsed' : ''}`,
    })

    if (collapsible) {
      header.createSpan( {
        cls: `tc-slot-chevron${isCollapsed ? ' collapsed' : ''}`,
        text: isCollapsed ? '\u25B6' : '\u25BC',
      })
      header.createSpan( { cls: 'tc-slot-label', text: slot })
      header.addEventListener('click', () => {
        if (this.isDragging) return
        this.toggleSlotCollapse(slot)
      })
    } else {
      header.textContent = slot
    }

    this.setupTimeSlotDragHandlers(header, slot)

    if (!isCollapsed) {
      this.host
        .sortByOrder(instances)
        .forEach((inst, idx) => this.createTaskInstanceItem(inst, slot, idx))
    }
  }

  private createTaskInstanceItem(inst: TaskInstance, slot: string, idx: number): void {
    if (this.unread.has(inst)) {
      renderUnreadRow(this.rows, inst, slot, {
        tv: this.host.tv,
        isSlow: this.isSlow,
        runningSince: this.host.unreadRunningSince?.(inst),
      })
      return
    }
    const taskItem = this.rows.createDiv( { cls: 'task-item' })
    if (this.justRead.has(inst)) taskItem.classList.add('is-just-read')
    if (inst.task.path) {
      taskItem.setAttribute('data-task-path', inst.task.path)
    }
    if (inst.instanceId) {
      taskItem.setAttribute('data-instance-id', inst.instanceId)
    }
    taskItem.setAttribute('data-slot', slot || 'none')

    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const viewDate = new Date(this.host.currentDate)
    viewDate.setHours(0, 0, 0, 0)
    const isFutureTask = viewDate > today

    if (inst.state === 'done') {
      taskItem.classList.add('completed')
    }

    this.createDragHandle(taskItem, inst, slot, idx)
    this.rowController.renderPlayStopButton(taskItem, inst, isFutureTask)

    // The row takes the list's columns: grip, play, this one, then the trailing
    // controls. Everything textual lives in the column so that a phone can
    // stack the name over the clock by flipping one `flex-direction`, while
    // the controls beside it keep setting the row's height.
    const main = taskItem.createDiv({ cls: 'task-item__main' })
    const badges = this.rowController.renderTaskName(main, inst)
    this.aiTaskRowRenderer?.render(badges, inst)
    const showTaskActions = this.host.showTaskActions
    renderTaskActionsBadge(
      badges,
      inst.task.frontmatter,
      (taskId) => this.host.resolveTaskTitleById?.(taskId),
      showTaskActions ? () => showTaskActions(inst) : undefined,
    )
    const showGoalPicker = this.host.showTaskGoalPicker
    renderTaskGoalBadge(
      badges,
      this.host.describeTaskGoal?.(inst) ?? null,
      showGoalPicker ? () => showGoalPicker(inst) : undefined,
    )
    this.actions.renderProject(main, inst)
    this.rowController.renderTimeRangeDisplay(main, inst)
    this.rowController.renderEstimate(main, inst)
    this.rowController.renderDurationDisplay(main, inst)
    this.actions.renderCommentButton(taskItem, inst)
    this.actions.renderRoutineButton(taskItem, inst)
    this.actions.renderSettingsButton(taskItem, inst)
    this.setupTaskItemEventListeners(taskItem, inst)
    const comments = this.host.renderRowComments?.(inst)
    if (comments) {
      // The row's line moves under its comments (LEV-412); a class, since :has is not allowed.
      if (comments.classList.contains('taskchute-row-comments')) taskItem.classList.add('has-row-comments')
      this.rows.appendChild(comments)
    }
  }

  private createDragHandle(taskItem: HTMLElement, inst: TaskInstance, slot: string, idx: number): void {
    const isDraggable = inst.state !== 'done'
    // No `draggable` attribute: the grip is driven by Pointer Events (see
    // TaskListPointerDrag), which is the only path iPadOS ever fires.
    const dragHandle = taskItem.createDiv( {
      cls: 'drag-handle',
      attr: isDraggable
        ? { title: this.host.tv('tooltips.dragToMove', 'Drag to move') }
        : { title: this.host.tv('tooltips.completedTask', 'Completed task') },
    })

    if (!isDraggable) {
      dragHandle.classList.add('disabled')
    }

    const svg = dragHandle.createSvg('svg', {
      attr: { viewBox: '0 0 12 16', width: '12', height: '16' },
      cls: 'drag-handle-icon',
    })
    const dots = [
      { cx: '2', cy: '2' },
      { cx: '8', cy: '2' },
      { cx: '2', cy: '8' },
      { cx: '8', cy: '8' },
      { cx: '2', cy: '14' },
      { cx: '8', cy: '14' },
    ]
    dots.forEach(({ cx, cy }) => {
      svg.createSvg('circle', { attr: { cx, cy, r: '1.5' } })
    })

    if (isDraggable && this.host.isReorderHeld?.()) {
      this.host.registerManagedDomEvent(dragHandle, 'pointerdown', () => this.host.tellReorderHeld?.())
    } else if (isDraggable) {
      // The index counts rows in the RENDERED (board-view filtered) list, so
      // the drop side resolves the source by the instanceId — a positional
      // lookup against the unfiltered slot list would hit the wrong task
      // under a 'human'/'ai' board view. The slot::idx prefix stays for
      // legacy payload compatibility.
      this.pointerDrag.attachHandle(
        dragHandle,
        taskItem,
        `${slot ?? 'none'}::${idx}::${inst.instanceId}`,
      )
    }
    this.registerTapEvent(dragHandle, (e) => {
      e.stopPropagation()
      this.host.selectTaskForKeyboard(inst, taskItem)
    })
  }

  /**
   * Register both click and touchend events for mobile compatibility.
   * Only triggers on actual taps (not scrolls) by checking touch movement distance.
   */
  private registerTapEvent(element: HTMLElement, handler: (event: Event) => void): void {
    element.addEventListener('click', handler)

    if (Platform?.isMobile) {
      const TAP_THRESHOLD = 10
      let touchStartX = 0
      let touchStartY = 0

      element.addEventListener('touchstart', (event) => {
        if (event.touches.length > 0) {
          touchStartX = event.touches[0].clientX
          touchStartY = event.touches[0].clientY
          event.stopPropagation()
        }
      })

      element.addEventListener('touchend', (event) => {
        event.stopPropagation()

        if (event.changedTouches.length > 0) {
          const touch = event.changedTouches[0]
          const deltaX = Math.abs(touch.clientX - touchStartX)
          const deltaY = Math.abs(touch.clientY - touchStartY)

          if (deltaX > TAP_THRESHOLD || deltaY > TAP_THRESHOLD) {
            return // Scroll, not tap
          }
        }

        event.preventDefault()
        handler(event)
      })
    }
  }

  private setupTaskItemEventListeners(taskItem: HTMLElement, inst: TaskInstance): void {
    this.host.registerManagedDomEvent(taskItem, 'contextmenu', (event) => {
      if (!(event instanceof MouseEvent)) return
      event.preventDefault()
      this.host.showTaskContextMenu(event, inst)
    })
    this.setupTaskItemDragDrop(taskItem, inst)
    this.host.registerManagedDomEvent(taskItem, 'click', (event) => {
      if (!(event instanceof MouseEvent)) return
      const target = event.target
      if (!(target instanceof HTMLElement)) {
        return
      }
      if (target.closest('button, a, input, textarea, .drag-handle, [contenteditable="true"]')) {
        return
      }
      this.host.selectTaskForKeyboard(inst, taskItem)
    })
  }

  /**
   * Drop targets are hit-tested from the pointer position rather than
   * listened to, so a row only has to announce which instance it stands for.
   */
  private setupTaskItemDragDrop(taskItem: HTMLElement, inst: TaskInstance): void {
    this.pointerDrag.registerRow(taskItem, inst)
  }

  private setupTimeSlotDragHandlers(header: HTMLElement, slot: string): void {
    this.pointerDrag.registerSlotHeader(header, slot)
  }
}
