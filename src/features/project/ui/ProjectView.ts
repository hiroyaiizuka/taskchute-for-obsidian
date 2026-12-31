import { chatScreenChanged, type ChatScope } from '@/features/ai-task/chat/chatScreen'
import { isAiTaskLicensed } from '@/features/ai-task/availability'
import { ItemView, Menu, Notice, TFile, setIcon, type ViewStateResult, type WorkspaceLeaf } from 'obsidian'
import { t } from '@/i18n'
import { peekLogFolder } from '@/services/folderNames'
import { VIEW_TYPE_PROJECT, type DayComment, type TaskChutePluginLike, type TaskInstance } from '@/types'
import { viewIconId } from '@/ui/viewIcons'
import { createScreenMenuButton } from '@/ui/navigation/screenMenu'
import { formatDate, formatTime } from '@/utils/date'
import { goalFolderForUi } from '@/features/goal/GoalLinks'
import { goalName } from '@/features/goal/GoalConfig'
import { readLinkedGoal } from '@/features/goal/EffectiveGoal'
import { readGoalSections } from '@/features/goal/GoalNoteSections'
import type { TreeTaskNode } from '@/features/goal/GoalTreeModel'
import { openGoalScreen } from '@/features/goal/registerGoalCommands'
import { keepTouchOnGrip } from '@/features/goal/ui/dragGrip'
import { showUndoNotice } from '@/ui/components/undoNotice'
import { confirmDeleteComment } from '@/features/comments/ui/confirmDeleteComment'
import TaskCompletionController from '@/ui/task/TaskCompletionController'
import { readBackIn } from '@/app/taskchute/inBackgroundView'
import { calculateCrossDayDuration } from '@/features/core/services/TaskExecutionService'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import type { TaskTimerChange, TaskTimerChangeOutcome } from '@/features/core/services/RequestedTaskChange'
import { askNewProjectTask } from '../addProjectTask'
import { confirmAndDeleteProject } from '../deleteProject'
import { openProjectInstructionsEditor, projectDisplayName } from '../instructions/openProjectInstructionsEditor'
import { cardInstance } from '../board/cardInstance'
import { TaskRunComments } from '../board/TaskRunComments'
import { ProjectNoteSyncService } from '../services/ProjectNoteSyncService'
import { canMoveTo, moveTaskCard, needsTimes } from '../board/moveTaskCard'
import { readTaskCards } from '../board/readTaskCards'
import {
  DONE_FILTERS,
  TASK_COLUMNS,
  cardsIn,
  passesDoneFilter,
  type DoneFilter,
  type TaskCard,
  type TaskColumn,
} from '../board/taskBoardModel'
import { cardTime, columnLabel, dayWithWeekday, tickElapsed } from './taskCardText'
import { ProjectCommentsWindow } from './ProjectCommentsWindow'
import { ProjectGoalTab } from './ProjectGoalTab'
import { ProjectMaterialsTab } from './ProjectMaterialsTab'
import { ProjectRulesMemoryTab, type RulesMemorySection } from './ProjectRulesMemoryTab'
import { openSharedChat, startProjectChat } from '@/features/ai-task/ui/chat/showAiChat'
import { iconTextButton } from '@/features/bot/ui/botButton'
import { taskChats } from './taskChats'
import { TaskCardDialog } from './TaskCardDialog'
import { TaskCardDrag } from './TaskCardDrag'
import { askTaskTimes } from './TaskTimesModal'

/** What the "Done" column shows, kept on the device. */
const DONE_FILTER_STORAGE_KEY = 'taskchute-plus.project-done-filter.v1'

const REFRESH_MS = 250
/** The records of a move are written a moment after it; until they are, the card stays where it was dropped. */
const MOVE_SETTLE_MS = 15_000

const ALL_TABS = ['tasks', 'materials', 'rules-memory', 'goal'] as const
export type ProjectTab = (typeof ALL_TABS)[number]

export interface ProjectShowOptions {
  tab?: ProjectTab
  section?: RulesMemorySection
}

interface ProjectViewState {
  path?: string
}

/** The plugin's own views, which the timer is changed through. */
interface TimerPlugin {
  taskChuteViews?: {
    changeTaskTimer(file: TFile, change: TaskTimerChange): Promise<TaskTimerChangeOutcome>
    getViews(): readonly Parameters<typeof readBackIn>[0][]
  }
}

/**
 * One project's screen (LEV-424): its goal, and its tasks as cards in "To do",
 * "Today", "In progress" and "Done". Moving a card does what today's list
 * would: it starts, stops or undoes the task's timer.
 */
export class ProjectView extends ItemView {
  private path: string | null = null
  private cards: TaskCard[] = []
  /** Cards just moved, and until when they are shown there whatever the records say. */
  private readonly moved = new Map<string, { column: TaskColumn; until: number }>()
  /** Tasks whose move is being written. */
  private readonly moving = new Set<string>()
  private readonly logs: ExecutionLogService
  private doneFilter: DoneFilter = 'today'
  /** Not `headerEl`: that is the header Obsidian gives the tab, which other plugins (Pane Relief, Hover Editor) add to. */
  private screenHeaderEl: HTMLElement | null = null
  private goalEl: HTMLElement | null = null
  private boardEl: HTMLElement | null = null
  private materialsEl: HTMLElement | null = null
  private materials: ProjectMaterialsTab | null = null
  private rulesMemoryEl: HTMLElement | null = null
  private rulesMemory: ProjectRulesMemoryTab | null = null
  private goalTabEl: HTMLElement | null = null
  private goalTab: ProjectGoalTab | null = null
  private tabsEl: HTMLElement | null = null
  private tab: ProjectTab = 'tasks'
  private dialog: TaskCardDialog | null = null
  private comments: ProjectCommentsWindow | null = null
  private refreshTimer = 0
  private settleTimer = 0
  private dayTimer = 0
  private loads = 0
  private closed = false
  private readonly drag = new TaskCardDrag({
    root: () => this.contentEl,
    columnSelector: '.project-screen__column',
    onOver: (card, column) => this.markColumn(card, column),
    onDrop: (card, column) => this.dropCard(card, column),
    // Whatever changed while it was held.
    onEnd: () => this.scheduleRefresh(),
  })

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: TaskChutePluginLike,
    /** Shown inside another screen, which has the ☰ and the tab. */
    private readonly within?: { onDeleted: () => void },
  ) {
    super(leaf)
    this.logs = new ExecutionLogService(plugin)
  }

  getViewType(): string {
    return VIEW_TYPE_PROJECT
  }

  getIcon(): string {
    return viewIconId('projects')
  }

  getDisplayText(): string {
    const file = this.projectFile()
    return file ? projectDisplayName(this.plugin, file) : t('taskChuteView.navigation.projects', 'Projects')
  }

  getState(): Record<string, unknown> {
    return { ...super.getState(), path: this.path ?? undefined }
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const path = (state as ProjectViewState | null)?.path
    if (typeof path === 'string') this.choose(path)
    await super.setState(state, result)
    await this.refresh()
  }

  /** Shows a project, when this is inside another screen. */
  async show(path: string, options?: ProjectShowOptions): Promise<void> {
    this.choose(path)
    if (options?.tab) {
      this.showTab(options.tab, options.section)
    }
    await this.refresh()
  }

  private choose(path: string): void {
    if (path === this.path) return
    this.path = path
    this.cards = []
    this.moved.clear()
    this.showTab('tasks')
    chatScreenChanged(this.app)
  }

  async onOpen(): Promise<void> {
    this.closed = false
    const stored: unknown = this.app.loadLocalStorage(DONE_FILTER_STORAGE_KEY)
    this.doneFilter = DONE_FILTERS.find((filter) => filter === stored) ?? 'today'
    this.contentEl.empty()
    this.contentEl.addClass('project-screen')
    this.screenHeaderEl = this.contentEl.createDiv({ cls: 'project-screen__header' })
    this.goalEl = this.contentEl.createDiv({ cls: 'project-screen__goal' })
    this.renderTabs()
    this.boardEl = this.contentEl.createDiv({ cls: 'project-screen__board' })
    this.materialsEl = this.contentEl.createDiv({ cls: 'project-materials' })
    this.materials = new ProjectMaterialsTab(this.materialsEl, {
      plugin: this.plugin,
      getProject: () => this.projectFile(),
      getTaskPaths: () => this.cards.flatMap((card) => notePaths(card.task)),
      open: (file) => void this.openMaterial(file),
    })
    this.rulesMemoryEl = this.contentEl.createDiv({ cls: 'tc-project-panel tc-project-rules-memory' })
    this.rulesMemory = new ProjectRulesMemoryTab(this.rulesMemoryEl, {
      plugin: this.plugin,
      getProject: () => this.projectFile(),
      openFile: (file) => void this.openMaterial(file),
      onChanged: () => this.scheduleRefresh(),
    })
    this.goalTabEl = this.contentEl.createDiv({ cls: 'tc-project-panel tc-project-goal' })
    this.goalTab = new ProjectGoalTab(this.goalTabEl, {
      plugin: this.plugin,
      getProject: () => this.projectFile(),
      onChanged: () => this.scheduleRefresh(),
    })
    this.showTab('tasks')

    this.containerEl.addClass('project-screen-frame')
    this.comments = new ProjectCommentsWindow({
      root: this.containerEl,
      plugin: this.plugin,
      getProject: () => this.projectFile(),
      getCards: () => this.cards,
      openCard: (path) => this.openCard(path),
      reloadLists: () => this.reloadLists(),
    })

    const schedule = () => this.scheduleRefresh()
    this.registerEvent(this.app.metadataCache.on('changed', schedule))
    this.registerEvent(this.app.vault.on('delete', schedule))
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      if (this.path === oldPath) {
        this.path = file.path
        this.app.workspace.requestSaveLayout()
      } else if (this.path?.startsWith(`${oldPath}/`)) {
        this.path = file.path + this.path.slice(oldPath.length)
        this.app.workspace.requestSaveLayout()
      }
      schedule()
    }))
    this.register(this.plugin.sharedChats?.onChange(schedule) ?? (() => undefined))
    // Timers and runs are in files of their own, which change no note.
    const recorded = (file: { path: string }) => {
      const logFolder = peekLogFolder(this.plugin.pathManager)
      if (logFolder && file.path.startsWith(`${logFolder}/`) && file.path.endsWith('.json')) schedule()
    }
    this.registerEvent(this.app.vault.on('modify', recorded))
    this.registerEvent(this.app.vault.on('create', recorded))
    const auxTabChanged = () => {
      if (this.tab === 'materials' || this.tab === 'rules-memory') schedule()
    }
    // A file that is not a note changes no metadata when it is written.
    this.registerEvent(
      this.app.vault.on('modify', (file) => {
        if (this.materials?.shows(file.path) || this.rulesMemory?.shows(file.path)) auxTabChanged()
      }),
    )
    this.registerEvent(this.app.vault.on('create', auxTabChanged))
    // What a note links to is known a moment after the note.
    this.registerEvent(this.app.metadataCache.on('resolved', auxTabChanged))
    // The day may have changed while the tab was out of sight.
    this.registerEvent(
      this.app.workspace.on('active-leaf-change', (leaf) => {
        if (leaf === this.leaf) schedule()
      }),
    )
    this.registerInterval(window.setInterval(() => this.boardEl && tickElapsed(this.boardEl), 1000))
    // After a restart the notes are not read in yet when the tab comes back.
    this.app.workspace.onLayoutReady(schedule)
    await Promise.resolve()
  }

  async onClose(): Promise<void> {
    this.closed = true
    this.drag.cancel()
    this.dialog?.close()
    this.comments?.destroy()
    this.rulesMemory?.destroy()
    this.goalTab?.destroy()
    window.clearTimeout(this.refreshTimer)
    window.clearTimeout(this.settleTimer)
    window.clearTimeout(this.dayTimer)
    this.contentEl.empty()
    await Promise.resolve()
  }

  /** Goals turned on or off, or their folder moved (viewNotifications). */
  onGoalFeatureSettingsChanged(): void {
    this.scheduleRefresh()
  }

  /** AI turned on or off (notifyAiTaskSettingsChanged). */
  onAiTaskSettingsChanged(): void {
    this.scheduleRefresh()
  }

  /** The chats about this project. */
  chatScope(): ChatScope {
    const file = this.projectFile()
    return {
      title: file ? `📁 ${projectDisplayName(this.plugin, file)}` : this.getDisplayText(),
      project: file?.path,
      has: ({ project }) => project !== undefined && project === this.path,
    }
  }

  private projectFile(): TFile | null {
    const file = this.path ? this.app.vault.getAbstractFileByPath(this.path) : null
    return file instanceof TFile ? file : null
  }

  private scheduleRefresh(): void {
    window.clearTimeout(this.refreshTimer)
    this.refreshTimer = window.setTimeout(() => void this.refresh(), REFRESH_MS)
  }

  /** The columns are of a day: a tab left open past midnight moves on to the next. */
  private refreshTomorrow(): void {
    const now = new Date()
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1)
    window.clearTimeout(this.dayTimer)
    this.dayTimer = window.setTimeout(() => void this.refresh(), tomorrow.getTime() - now.getTime())
  }

  /** Reads the project again and draws it. */
  private async refresh(): Promise<void> {
    const load = ++this.loads
    const file = this.projectFile()
    if (this.closed || !this.screenHeaderEl) return
    this.refreshTomorrow()
    if (!file) {
      this.renderHeader(null)
      void this.comments?.update()
      this.goalEl?.empty()
      this.showTab('tasks')
      this.tabsEl?.hide()
      if (!this.boardEl) return
      this.boardEl.empty()
      // Until the vault is read in, the note may only not be known yet.
      if (this.path && this.app.workspace.layoutReady) {
        this.boardEl.createEl('p', { cls: 'project-screen__missing', text: t('projectScreen.missing', 'Project not found.') })
      }
      return
    }
    this.renderHeader(file)
    this.syncTabs()
    this.tabsEl?.show()
    try {
      const [cards] = await Promise.all([
        readTaskCards(this.plugin, this.logs, file.path, new Date()),
        // The tasks are shown whether or not the goal can be.
        this.renderGoal(file, load).catch((error: unknown) => {
          console.warn('[ProjectScreen] Could not read the goal', error)
        }),
      ])
      if (load !== this.loads || this.closed) return
      this.cards = cards
    } catch (error) {
      console.error('[ProjectScreen] Could not read the tasks', error)
      return
    }
    this.renderBoard()
    if (this.tab === 'materials') this.materials?.render()
    await this.renderDetailTab()
    if (load !== this.loads || this.closed) return
    void this.dialog?.update()
    void this.comments?.update()
  }

  private renderHeader(file: TFile | null): void {
    const header = this.screenHeaderEl
    if (!header) return
    const name = file ? projectDisplayName(this.plugin, file) : null
    // Drawn again only when it changed: the ☰ panel or a focused button would go with it.
    const now = new Date()
    const today = formatDate(now)
    const canTalk = this.plugin.aiTaskManager !== undefined
    const key = file ? `${file.path}\n${name}\n${today}\n${canTalk}` : ''
    if (header.dataset.key === key) return
    header.dataset.key = key
    header.empty()
    const heading = header.createDiv({ cls: 'taskchute-screen-heading project-screen__heading' })
    if (!this.within) createScreenMenuButton(heading, this.plugin, null)
    if (!file || name === null) return
    heading.createEl('h2', { cls: 'project-screen__title', text: `📁 ${name}`, attr: { title: name } })
    heading.createSpan({ cls: 'project-screen__date', text: `${t('projectScreen.today', 'Today')} ${dayWithWeekday(today, now)}` })
    this.renderIconButton(heading, 'pencil', t('projectScreen.edit', 'Edit'), () => {
      void openProjectInstructionsEditor(this.plugin, file, { onSaved: () => this.scheduleRefresh() })
    })
    const more = this.renderIconButton(heading, 'more-horizontal', t('projectBoard.cardMenu', 'More'), () => {
      const rect = more.getBoundingClientRect()
      this.projectMenu(file, name).showAtPosition({ x: rect.left, y: rect.bottom })
    })
    if (canTalk) {
      iconTextButton(header, 'message-circle', t('bot.talk', 'Talk'), () => void startProjectChat(this.app, file.path)).addClass('project-screen__talk')
    }
    const add = header.createEl('button', {
      cls: 'mod-cta project-screen__add',
      attr: { type: 'button' },
      text: t('projectScreen.addTask', 'Add task'),
    })
    add.addEventListener('click', () => askNewProjectTask(this.plugin, file, name, () => this.scheduleRefresh()))
    if (this.within) return
    // The tab and the line above the screen carry the project's name; Obsidian reads it only once.
    ;(this.leaf as { updateHeader?: () => void }).updateHeader?.()
    ;(this as { titleEl?: HTMLElement }).titleEl?.setText(name)
  }

  private renderIconButton(parent: HTMLElement, icon: string, label: string, onClick: () => void): HTMLButtonElement {
    const button = parent.createEl('button', {
      cls: 'clickable-icon project-screen__icon-button',
      attr: { type: 'button', 'aria-label': label, title: label },
    })
    setIcon(button, icon)
    button.addEventListener('click', onClick)
    return button
  }

  private projectMenu(file: TFile, name: string): Menu {
    const menu = new Menu()
    menu.addItem((item) =>
      item
        .setTitle(t('projectScreen.openNote', 'Open note'))
        .setIcon('file-text')
        .onClick(() => void this.openNote(file.path)),
    )
    menu.addItem((item) =>
      item
        .setTitle(t('goals.tree.delete', 'Delete'))
        .setIcon('trash-2')
        .setWarning(true)
        .onClick(() => {
          void confirmAndDeleteProject(this.app, this.plugin.pathManager, file, name).then((deleted) => {
            if (!deleted) return
            if (this.within) this.within.onDeleted()
            else this.leaf.detach()
          })
        }),
    )
    return menu
  }

  private async openNote(path: string): Promise<void> {
    await this.app.workspace.openLinkText(path, '', 'tab')
  }

  private visibleTabs(): readonly ProjectTab[] {
    return isAiTaskLicensed(this.plugin) ? ALL_TABS : ['tasks', 'materials', 'goal']
  }

  private renderTabs(): void {
    const label = t('projectScreen.tabs.label', 'What to show')
    this.tabsEl = this.contentEl.createDiv({
      cls: 'ai-board-view-switch project-screen__tabs',
      attr: { role: 'group', 'aria-label': label },
    })
    this.syncTabs()
  }

  private syncTabs(): void {
    const tabs = this.tabsEl
    if (!tabs) return
    const licensed = isAiTaskLicensed(this.plugin)
    const key = `${String(licensed)}\n${t('projectScreen.tabs.tasks', 'Tasks')}`
    if (tabs.dataset.key !== key) {
      tabs.dataset.key = key
      tabs.empty()
      for (const tab of this.visibleTabs()) {
        const button = tabs.createEl('button', {
          cls: 'ai-board-view-switch__segment',
          attr: { type: 'button', 'data-tab': tab },
          text: projectTabLabel(tab),
        })
        button.addEventListener('click', () => this.showTab(tab))
      }
    }
    if (!licensed && this.tab === 'rules-memory') {
      this.showTab('tasks')
      return
    }
    tabs.querySelectorAll<HTMLElement>('[data-tab]').forEach((button) => {
      const isActive = button.dataset.tab === this.tab
      button.classList.toggle('is-active', isActive)
      button.setAttribute('aria-pressed', String(isActive))
    })
  }

  private showTab(requested: ProjectTab, section?: RulesMemorySection): void {
    const tab: ProjectTab = requested === 'rules-memory' && !isAiTaskLicensed(this.plugin) ? 'tasks' : requested
    this.tab = tab
    this.syncTabs()
    this.goalEl?.toggle(tab !== 'goal')
    this.boardEl?.toggle(tab === 'tasks')
    this.materialsEl?.toggle(tab === 'materials')
    this.rulesMemoryEl?.toggle(tab === 'rules-memory')
    this.goalTabEl?.toggle(tab === 'goal')
    if (tab === 'materials') this.materials?.render()
    this.rulesMemory?.setTargetSection(section ?? null)
    void this.renderDetailTab(section)
  }

  private async renderDetailTab(section?: RulesMemorySection): Promise<void> {
    try {
      if (this.tab === 'rules-memory') {
        await this.rulesMemory?.render()
        if (section && this.tab === 'rules-memory') this.rulesMemory?.focusSection(section)
      } else if (this.tab === 'goal') {
        await this.goalTab?.render()
      }
    } catch (error) {
      console.warn('[ProjectScreen] Could not read project details', error)
    }
  }

  /** Not as a link: a name with "#" in it would be cut there. */
  private async openMaterial(file: TFile): Promise<void> {
    const leaf = this.app.workspace.getLeaf('tab')
    await leaf.openFile(file)
    // A file Obsidian has no view for was handed to its app, and the tab is left with nothing in it.
    if (leaf.view.getViewType() === 'empty') leaf.detach()
  }

  /** The goal the project is for, with its purpose and success line; nothing without one. */
  private async renderGoal(file: TFile, load: number): Promise<void> {
    const row = this.goalEl
    if (!row) return
    const folder = goalFolderForUi(this.plugin.settings)
    const goal = folder
      ? readLinkedGoal(this.app, file.path, this.app.metadataCache.getFileCache(file)?.frontmatter, folder)
      : null
    const sections = goal ? readGoalSections(await this.app.vault.cachedRead(goal)) : null
    if (load !== this.loads) return
    row.empty()
    if (!goal || !sections) return
    const name = goalName(goal.basename)
    const link = row.createEl('button', {
      cls: 'project-screen__goal-name',
      text: `🎯 ${name}`,
      attr: { type: 'button', 'aria-label': t('projectScreen.openGoal', 'Open the goal "{name}"', { name }) },
    })
    link.addEventListener('click', () => void openGoalScreen(this.plugin, goal.path))
    const section = (label: string, text: string) => {
      const line = text.replace(/\s+/g, ' ').trim()
      if (!line) return
      const box = row.createSpan({ cls: 'project-screen__goal-part', attr: { title: text.trim() } })
      box.createSpan({ cls: 'project-screen__goal-label', text: label })
      box.createSpan({ text: line })
    }
    section(t('projectScreen.purpose', 'Purpose'), sections.purpose)
    section(t('projectScreen.successLine', 'Success line'), sections.successLine)
  }

  /** The cards, each where it was just moved to until the records say so too. */
  private placedCards(): TaskCard[] {
    const now = Date.now()
    return this.cards.map((card) => {
      const moved = this.moved.get(card.task.path)
      if (!moved) return card
      if (!this.moving.has(card.task.path) && (moved.column === card.column || moved.until <= now)) {
        this.moved.delete(card.task.path)
        return card
      }
      // Its run is still the one from before the move.
      return moved.column === card.column ? card : { ...card, column: moved.column, run: null, commentCount: 0 }
    })
  }

  private renderBoard(): void {
    const board = this.boardEl
    // A card being dragged would go with the board; its drop draws it again.
    if (!board || this.drag.active) return
    this.drag.cancel()
    const scrolled = new Map(
      Array.from(board.querySelectorAll<HTMLElement>('.project-screen__cards')).map((list) => [list.dataset.column, list.scrollTop]),
    )
    const focused = board.ownerDocument.activeElement
    const focusedPath = focused?.instanceOf(HTMLElement) && board.contains(focused) ? focused.dataset.path : undefined
    board.empty()
    const cards = this.placedCards()
    for (const column of TASK_COLUMNS) {
      const list = this.renderColumn(board, column, cards)
      list.scrollTop = scrolled.get(column) ?? 0
    }
    if (focusedPath) {
      const card = Array.from(board.querySelectorAll<HTMLElement>('.project-screen__card')).find(
        (el) => el.dataset.path === focusedPath,
      )
      card?.focus({ preventScroll: true })
    }
  }

  private renderColumn(board: HTMLElement, column: TaskColumn, cards: readonly TaskCard[]): HTMLElement {
    const box = board.createDiv({ cls: 'project-board-column project-screen__column', attr: { 'data-column': column } })
    const header = box.createDiv({ cls: 'project-board-column__header' })
    header.createSpan({ cls: 'project-board-column__title', text: columnLabel(column) })
    if (column === 'done') this.renderDoneFilter(header)
    const list = box.createDiv({
      cls: 'project-board-column__cards project-screen__cards',
      attr: { 'data-column': column },
    })
    const today = formatDate(new Date())
    const shown = cardsIn(cards, column).filter(
      (card) => column !== 'done' || this.moved.has(card.task.path) || passesDoneFilter(card, this.doneFilter, today),
    )
    for (const card of shown) this.renderCard(list, card)
    if (shown.length === 0) {
      list.createDiv({
        cls: 'project-screen__empty',
        text: column === 'done' ? t('projectScreen.emptyDone', 'Nothing yet.') : t('projectScreen.empty', 'Drag here'),
      })
    }
    return list
  }

  private renderDoneFilter(header: HTMLElement): void {
    const label = t('projectScreen.filter.label', 'Tasks shown as done')
    const button = this.renderIconButton(header, 'filter', label, () => {
      const menu = new Menu()
      for (const filter of DONE_FILTERS) {
        menu.addItem((item) =>
          item
            .setTitle(doneFilterLabel(filter))
            .setChecked(filter === this.doneFilter)
            .onClick(() => {
              this.doneFilter = filter
              this.app.saveLocalStorage(DONE_FILTER_STORAGE_KEY, filter)
              this.renderBoard()
            }),
        )
      }
      const rect = button.getBoundingClientRect()
      menu.showAtPosition({ x: rect.left, y: rect.bottom })
    })
    button.classList.add('project-screen__filter')
    button.classList.toggle('is-narrowed', this.doneFilter !== 'all')
  }

  private renderCard(list: HTMLElement, card: TaskCard): void {
    const { task } = card
    const el = list.createEl('button', {
      cls: 'project-board-card project-screen__card',
      attr: { type: 'button', 'data-path': task.path },
    })
    const gripLabel = t('projectBoard.actions.drag', 'Drag to move')
    const grip = el.createSpan({ cls: 'project-board-card__grip', attr: { 'aria-label': gripLabel, title: gripLabel } })
    setIcon(grip, 'grip-vertical')
    keepTouchOnGrip(grip)
    this.drag.attach(el, grip)

    const body = el.createSpan({ cls: 'project-screen__card-body' })
    body.createSpan({ cls: 'project-board-card__title', text: task.name })

    const time = cardTime(card, new Date())
    if (time || card.isRoutine || task.isAi || task.subtasks.length > 0 || card.commentCount > 0) {
      const bottom = body.createSpan({ cls: 'project-screen__card-bottom' })
      const running = card.column === 'running' ? card.runningSince : null
      bottom.createSpan({
        cls: `project-screen__card-time${running ? ' is-running' : ''}`,
        text: time,
        attr: running ? { 'data-since': running } : {},
      })
      const counts = bottom.createSpan({ cls: 'project-screen__card-counts' })
      const mark = (text: string, label: string) => counts.createSpan({ text, attr: { 'aria-label': label, title: label } })
      if (card.isRoutine) mark('🔁', t('projectScreen.routine', 'Routine'))
      if (task.isAi) mark('🤖', t('projectScreen.aiTask', 'AI task'))
      if (task.subtasks.length > 0) {
        counts.createSpan({ text: t('projectScreen.subtasks', 'Subtasks {count}', { count: task.subtasks.length }) })
      }
      if (card.commentCount > 0) {
        const label = t('taskChuteView.comments.count', '{count} comments', { count: card.commentCount })
        mark(`💬 ${card.commentCount}`, label)
      }
    }
    el.addEventListener('click', (event) => {
      event.preventDefault()
      if (!this.drag.tookClick(el)) this.openCard(task.path)
    })
  }

  private openCard(path: string): void {
    const dialog = new TaskCardDialog({
      app: this.app,
      getCard: () => this.placedCards().find((card) => card.task.path === path),
      move: (card, to) => this.moveCard(card, to),
      openNote: (notePath) => void this.openNote(notePath),
      commentsOf: (card) => this.commentsOf(card),
      editCompletion: (card) => {
        const row = cardInstance(this.app, card)
        if (row && card.run) void this.showCompletion(row, card.run.date)
      },
      chatsOf: (card) => taskChats(this.plugin, card.task.path, new Date()),
      openChat: (id) => void openSharedChat(this.app, id),
    })
    dialog.setCloseCallback(() => {
      if (this.dialog === dialog) this.dialog = null
    })
    this.dialog = dialog
    dialog.open()
  }

  private commentsOf(card: TaskCard): TaskRunComments | null {
    const row = cardInstance(this.app, card)
    return row && card.run ? this.runComments(row, card.run.date) : null
  }

  /** The comments of a run, written to the project note and shown by today's list as if written there. */
  private runComments(row: TaskInstance, date: string): TaskRunComments {
    return new TaskRunComments(this.plugin, { instanceId: row.instanceId, date }, async (change) => {
      // First, or a list still without the change could save its day over it.
      await this.reloadLists()
      try {
        await new ProjectNoteSyncService(this.app, this.plugin.pathManager).syncRunningTaskComment(row, change)
      } catch (error) {
        console.error('[ProjectScreen] Could not write the comment to the project note', error)
        new Notice(
          t('taskChuteView.project.noteSyncFailed', 'Failed to update project note: {message}', {
            message: error instanceof Error ? error.message : String(error),
          }),
        )
      }
      this.scheduleRefresh()
    })
  }

  /** The completion dialog today's list opens from a finished row. */
  private async showCompletion(row: TaskInstance, date: string): Promise<void> {
    const comments = this.runComments(row, date)
    let written: DayComment[] = await comments.list()
    const then = (change: Promise<void>, redraw: () => void) =>
      void change
        .then(async () => {
          written = await comments.list()
          redraw()
        })
        .catch((error: unknown) => {
          console.error('[ProjectScreen] Could not save a comment', error)
          new Notice(t('projectScreen.dialog.commentFailed', 'Could not save the comment.'))
        })
    const remove = (comment: DayComment, redraw: () => void) =>
      void confirmDeleteComment(this.app, comment).then((confirmed) => {
        if (confirmed) then(comments.remove(comment), redraw)
      })
    await new TaskCompletionController({
      tv: (key, fallback, vars) => t(`taskChuteView.${key}`, fallback, vars),
      renderTaskList: () => {
        void this.reloadLists()
        this.scheduleRefresh()
      },
      getInstanceDisplayTitle: (inst) => inst.task.displayTitle ?? inst.task.name,
      calculateCrossDayDuration,
      getCurrentDate: () => new Date(),
      app: this.app,
      plugin: this.plugin,
      appendCommentDelta: (dateKey, entry) => this.logs.appendCommentDelta(dateKey, entry),
      loggedEntry: (instanceId, startTime) => this.logs.loggedEntry(instanceId, startTime),
      getRunningComments: () => written,
      deleteRunningComment: (_row, comment, redraw) => remove(comment, redraw),
      updateRunningComment: (_row, comment, text, redraw) =>
        text.trim() ? then(comments.update(comment, text), redraw) : remove(comment, redraw),
    }).showTaskCompletionModal(row)
  }

  /** The open lists read in what was written here. */
  private async reloadLists(): Promise<void> {
    for (const view of (this.plugin as TimerPlugin).taskChuteViews?.getViews() ?? []) {
      try {
        await readBackIn(view)
      } catch (error) {
        // What was written is saved; the other lists still have to show it.
        console.error('[ProjectScreen] A list could not read a change back in', error)
      }
    }
  }

  private cardAt(el: HTMLElement): TaskCard | undefined {
    return this.placedCards().find((card) => card.task.path === el.dataset.path)
  }

  /** Marks the column a card is held over: where it would land, or in red where it cannot. */
  private markColumn(el: HTMLElement, column: HTMLElement | null): void {
    this.boardEl?.querySelectorAll('.project-screen__column').forEach((other) => {
      other.classList.remove('is-drop-target', 'is-refused')
      other.querySelector('.project-screen__refusal')?.remove()
    })
    const card = this.cardAt(el)
    const to = column ? columnId(column) : null
    if (!card || !column || !to || to === card.column) return
    if (canMoveTo(card, to)) {
      column.classList.add('is-drop-target')
      return
    }
    column.classList.add('is-refused')
    const refusal = column.createDiv({ cls: 'project-screen__refusal' })
    setIcon(refusal, 'circle-x')
    refusal.createSpan({ text: t('projectScreen.routineRefused', 'Not for a routine') })
  }

  private dropCard(el: HTMLElement, column: HTMLElement): void {
    const card = this.cardAt(el)
    const to = columnId(column)
    if (card && to) void this.moveCard(card, to)
  }

  private async moveCard(card: TaskCard, to: TaskColumn): Promise<void> {
    const { path, name } = card.task
    if (to === card.column || this.moving.has(path)) return
    if (!canMoveTo(card, to)) {
      new Notice(t('projectScreen.routineStays', 'A routine cannot be put back.'))
      return
    }
    let finished: TaskInstance | null = null
    let undo: (() => Promise<void>) | null = null
    const failed = t('projectScreen.moveFailed', 'Could not move the task.')
    const moved = await this.showMoved(path, to, failed, async () => {
      const times = needsTimes(card, to) ? await askTaskTimes(this.app, name, () => formatTime(new Date())) : undefined
      if (times === null) return false
      const host = {
        app: this.app,
        changeTimer: (file: TFile, change: TaskTimerChange) =>
          this.changeTimer(file, change.kind === 'stop' ? { ...change, onDone: (row) => (finished = row) } : change),
      }
      undo = await moveTaskCard(host, card, to, new Date(), times)
      return true
    })
    if (moved && (card.column === 'running' || card.column === 'done') && to !== 'running' && to !== 'done') {
      this.tellPutBack(card, to, undo)
    }
    if (finished && !this.closed) {
      // Its comments are on the day of the list it was on, whenever it started.
      const { date, startTime } = finished as TaskInstance
      await this.showCompletion(finished, date ?? formatDate(startTime ?? new Date()))
    }
  }

  /** Shows the card in a column while `write` makes it so; false when it did not. */
  private async showMoved(path: string, to: TaskColumn, failed: string, write: () => Promise<boolean>): Promise<boolean> {
    this.moving.add(path)
    this.moved.set(path, { column: to, until: Date.now() + MOVE_SETTLE_MS })
    this.renderBoard()
    let written = false
    try {
      written = await write()
      // The person may have taken a while over the times.
      if (written) this.moved.set(path, { column: to, until: Date.now() + MOVE_SETTLE_MS })
      else this.moved.delete(path)
    } catch (error) {
      console.error('[ProjectScreen] Could not move the task', error)
      this.moved.delete(path)
      new Notice(failed)
    } finally {
      this.moving.delete(path)
      if (!this.closed) {
        await this.refresh()
        window.clearTimeout(this.settleTimer)
        this.settleTimer = window.setTimeout(() => void this.refresh(), MOVE_SETTLE_MS)
      }
    }
    return written
  }

  /** Putting a card back takes its run off the records, so it can be taken back. */
  private tellPutBack(card: TaskCard, to: TaskColumn, undo: (() => Promise<void>) | null): void {
    const { path, name } = card.task
    const message = t('projectScreen.putBack', 'Moved "{title}" to {column}', { title: name, column: columnLabel(to) })
    if (!undo) {
      new Notice(message)
      return
    }
    showUndoNotice(message, () => {
      if (this.moving.has(path)) return
      const failed = t('projectScreen.undoFailed', 'Could not undo the move.')
      void this.showMoved(path, card.column, failed, async () => {
        await undo()
        return true
      })
    })
  }

  private async changeTimer(file: TFile, change: TaskTimerChange): Promise<TaskTimerChangeOutcome> {
    return (await (this.plugin as TimerPlugin).taskChuteViews?.changeTaskTimer(file, change)) ?? 'failed'
  }
}

/** A task's note, and those of the tasks under it. */
function notePaths(task: TreeTaskNode): string[] {
  return [task.path, ...task.subtasks.flatMap(notePaths)]
}

function columnId(column: HTMLElement): TaskColumn | null {
  return TASK_COLUMNS.find((id) => id === column.dataset.column) ?? null
}

function doneFilterLabel(filter: DoneFilter): string {
  switch (filter) {
    case 'today':
      return t('projectScreen.filter.today', 'Started today')
    case 'week':
      return t('projectScreen.filter.week', 'Last 7 days')
    case 'all':
      return t('projectScreen.filter.all', 'All')
  }
}

function projectTabLabel(tab: ProjectTab): string {
  switch (tab) {
    case 'tasks':
      return t('projectScreen.tabs.tasks', 'Tasks')
    case 'materials':
      return t('projectScreen.tabs.materials', 'Outputs')
    case 'rules-memory':
      return t('projectScreen.tabs.rulesMemory', 'Rules & memory')
    case 'goal':
      return t('projectScreen.tabs.goal', 'Goal')
  }
}
