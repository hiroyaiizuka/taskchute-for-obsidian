import type { ChatScope } from '@/features/ai-task/chat/chatScreen'
import { viewIconId } from '@/ui/viewIcons'
import { createScreenMenuButton } from '@/ui/navigation/screenMenu'
import { createAddRowButton } from '@/ui/components/rowButtons'
import { aiPickerWithin, deferPickerRedraw } from '@/features/goal/ui/AiLaunchPicker'
import { keepTouchOnGrip } from '@/features/goal/ui/dragGrip'
import { CARD_DRAG_THRESHOLD_PX, edgeScrollAt } from './cardDragScroll'
import { openProjectScreen } from '@/features/project/ui/openProjectScreen'
import { EventRef, ItemView, Menu, Notice, TFile, WorkspaceLeaf, setIcon } from 'obsidian'

import type { TaskChutePluginLike } from '@/types'
import type { PathService } from '@/services/PathService'
import {
  ProjectBoardItem,
  ProjectBoardStatus,
  ProjectFolderUnsetError,
} from '@/types'
import { ProjectBoardService } from '@/services/projects'
import { t, type TranslationKey, type Variables } from '@/i18n'
import { ProjectEditModal, type ProjectEditValue } from '@/features/project/instructions/ui/ProjectEditModal'
import {
  aiTemplateFile,
  offersCreateWithAi,
  projectSessionUnavailableReason,
  startCreatedProjectSession,
} from '@/features/goal/createWithAi'
import { notifyPickChanged } from '@/features/goal/pickedLaunchSupport'
import { brainstormProjectFromBoard, openProjectInstructionsEditor } from '@/features/project/instructions/openProjectInstructionsEditor'
import { ProjectInstructionsStore, aiRoomsRoot, projectsFolderOf } from '@/features/project/instructions/ProjectInstructionsStore'
import { projectGoalFieldOptions, saveProjectGoal } from '@/features/project/instructions/projectGoalField'
import { confirmAndDeleteProject } from '@/features/project/deleteProject'

function formatDateStamp(date: Date = new Date()): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function normalizeBoardStatus(value: unknown): ProjectBoardStatus | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  if (normalized === 'done' || normalized === 'completed') return 'done'
  if (
    normalized === 'in-progress'
    || normalized === 'in_progress'
    || normalized === 'in progress'
  ) {
    return 'in-progress'
  }
  if (normalized === 'todo' || normalized === 'to-do' || normalized === 'not started') {
    return 'todo'
  }
  return null
}

type BoardCard = ProjectBoardItem & { revision?: number }

// A redraw may reuse these items after the underlying TFile has changed.
function toCard(item: ProjectBoardItem): BoardCard {
  return { ...item, revision: item.file?.stat?.mtime }
}

interface OptimisticProjectState {
  status: ProjectBoardStatus
  order: number
  updated: string
  completed?: string
}

const MAX_METADATA_SYNC_ATTEMPTS = 5

export const VIEW_TYPE_PROJECT_BOARD = 'taskchute-project-board' as const

interface StatusDefinition {
  id: ProjectBoardStatus
  label: string
}

export class ProjectBoardView extends ItemView {
  private readonly plugin: TaskChutePluginLike
  private readonly boardService: ProjectBoardService
  private readonly instructionsStore: ProjectInstructionsStore
  private readonly maxCardsPerColumn = 10

  private items: BoardCard[] = []
  private statusDefs: StatusDefinition[] = []
  private loadError: Error | null = null
  private stopFolderWatch?: () => void
  private dragPath: string | null = null
  private currentDropTarget: HTMLElement | null = null
  private dragElement: HTMLElement | null = null
  /** A card's grip held down (beginCardDrag); `started` once it moved far enough to be a drag. */
  private cardDrag: {
    pointerId: number
    card: HTMLElement
    path: string
    startX: number
    startY: number
    lastX: number
    lastY: number
    started: boolean
    scrollFrame: number | null
    stop: () => void
  } | null = null
  /** The card whose next click a drag (or a press on its grip) must not turn into opening the project. */
  private swallowClickOn: HTMLElement | null = null
  private dropIndicatorCard: HTMLElement | null = null
  private dropHint: {
    status: ProjectBoardStatus
    anchorPath: string | null
    position: 'before' | 'after' | 'empty'
  } | null = null
  private expandedStatuses = new Set<ProjectBoardStatus>()
  private readonly pendingBrainstorms = new WeakMap<TFile, { status: ProjectBoardStatus; revision?: number }>()
  private optimisticItems = new Map<string, OptimisticProjectState>()
  private metadataSyncWaits = new Map<string, Promise<void>>()
  private metadataSyncAttempts = new Map<string, number>()

  constructor(
    leaf: WorkspaceLeaf,
    plugin: TaskChutePluginLike,
    options: {
      boardService?: ProjectBoardService
    } = {},
  ) {
    super(leaf)
    this.plugin = plugin
    this.boardService = options.boardService ?? new ProjectBoardService(plugin)
    this.instructionsStore = new ProjectInstructionsStore(
      plugin.app,
      aiRoomsRoot(plugin.pathManager),
      projectsFolderOf(plugin.pathManager),
    )
  }

  getViewType(): string {
    return VIEW_TYPE_PROJECT_BOARD
  }

  getIcon(): string {
    return viewIconId('projects')
  }

  getDisplayText(): string {
    return this.translate('taskChuteView.navigation.projects', 'Projects')
  }

  async onOpen(): Promise<void> {
    this.stopFolderWatch?.()
    this.containerEl.empty()
    this.containerEl.addClass('project-board-view')

    const paths: Partial<PathService> = this.plugin.pathManager
    let closed = false
    let loaded = false
    const established = paths.captureEstablishedRead?.(['project'])
    const active = () => !closed && (paths.canVerify?.() !== false || established?.() === true)
    const usingGroup = () => !paths.getChosenProjectFolderPath?.()
    const redraw = () => {
      if (!active()) return
      this.loadData()
      this.render()
      loaded = true
    }
    const load = async () => {
      if (!active()) return
      if (usingGroup() && paths.peekGroupFolderPath?.('project') === null && !paths.hasConflictingFolders?.('project')) {
        await paths.verifyGroupFolderPath?.('project', () => !closed && usingGroup())
      }
      redraw()
    }
    const changed = (kind: string) => {
      if (loaded && kind === 'project' && usingGroup()) redraw()
    }
    const verified = paths.onFolderVerified?.(changed)
    const chosen = paths.onFolderChosen?.(changed)
    const resume = paths.onWindowRestored?.(() => {
      if (!loaded) void load()
    })
    this.stopFolderWatch = () => {
      closed = true
      verified?.()
      chosen?.()
      resume?.()
    }
    if (this.app.workspace?.layoutReady === false) {
      this.app.workspace.onLayoutReady(() => { void load() })
    } else {
      await load()
    }
  }

  /** The chats about any project. */
  chatScope(): ChatScope {
    return { title: this.getDisplayText(), has: ({ project }) => project !== undefined }
  }

  /** Goals turned on or off, or their folder moved: draw the board again. */
  onGoalFeatureSettingsChanged(): void {
    this.render()
  }

  async onClose(): Promise<void> {
    this.stopFolderWatch?.()
    this.stopFolderWatch = undefined
    aiPickerWithin(this.containerEl)?.()
    this.cancelCardDrag()
    this.containerEl.empty()
    this.containerEl.removeClass('project-board-view')
    await Promise.resolve()
  }

  private loadData(): void {
    this.loadError = null
    this.items = []

    try {
      this.items = this.boardService.loadProjectItems().map(toCard)
    } catch (error) {
      this.loadError = error instanceof Error ? error : new Error(String(error))
      this.items = []
    }

    this.statusDefs = [
      { id: 'todo', label: this.translate('projectBoard.status.todo', 'To do') },
      { id: 'in-progress', label: this.translate('projectBoard.status.inProgress', 'In progress') },
      { id: 'done', label: this.translate('projectBoard.status.done', 'Done') },
    ]
  }

  private translate(
    key: TranslationKey,
    fallback: string,
    vars?: Variables,
  ): string {
    return t(key, fallback, vars)
  }

  private compareItems(a: ProjectBoardItem, b: ProjectBoardItem): number {
    if (typeof a.order === 'number' && typeof b.order === 'number') return a.order - b.order
    if (typeof a.order === 'number') return -1
    if (typeof b.order === 'number') return 1
    return a.displayTitle.localeCompare(b.displayTitle, undefined, { sensitivity: 'base' })
  }

  private render(): void {
    const container = this.containerEl
    if (deferPickerRedraw(container, () => {
      if (!container.isConnected || !container.classList.contains('project-board-view')) return
      const focused = container.ownerDocument.activeElement
      const path = focused?.classList.contains('project-board-card__ai') && container.contains(focused)
        ? focused.closest<HTMLElement>('[data-path]')?.dataset.path : undefined
      this.render()
      if (path) {
        const card = Array.from(container.querySelectorAll<HTMLElement>('[data-path]')).find(el => el.dataset.path === path)
        card?.querySelector<HTMLElement>('.project-board-card__ai')?.focus({ preventScroll: true })
      }
    })) return
    // The cards are drawn again, so a drag in progress has nothing left to drop.
    this.cancelCardDrag()
    this.clearDropState()
    container.empty()

    if (this.loadError instanceof ProjectFolderUnsetError) {
      this.renderFolderUnset(container)
      return
    }

    if (this.loadError) {
      this.renderGenericError(container, this.loadError)
      return
    }

    const header = container.createDiv( { cls: 'project-board-view__header' })
    const heading = header.createDiv({ cls: 'taskchute-screen-heading' })
    createScreenMenuButton(heading, this.plugin, 'projects')
    heading.createEl('h2', { text: this.translate('projectBoard.heading', 'Projects') })
    const create = header.createEl('button', {
      cls: 'mod-cta project-board-view__create',
      attr: { type: 'button' },
      text: this.translate('projectBoard.create', 'Create project'),
    })
    create.addEventListener('click', () => this.handleCreateProject('todo'))

    const body = container.createDiv( {
      cls: 'project-board-view__body',
      attr: { 'data-layout': 'fixed' },
    })
    const columnsWrapper = body.createDiv( { cls: 'project-board-columns' })

    this.statusDefs.forEach((definition) => {
      const column = columnsWrapper.createDiv( {
        cls: 'project-board-column',
        attr: { 'data-status': definition.id },
      })

      this.renderColumnHeader(column, definition)
      this.renderColumnCards(column, definition.id)
      createAddRowButton(column, this.translate('projectBoard.newProject', 'Add project'))
        .addEventListener('click', () => this.handleCreateProject(definition.id))
    })
  }

  private renderColumnHeader(parent: HTMLElement, definition: StatusDefinition): void {
    const header = parent.createDiv( { cls: 'project-board-column__header' })
    header.createSpan( { cls: 'project-board-column__title', text: definition.label })
  }

  private renderColumnCards(parent: HTMLElement, status: ProjectBoardStatus): void {
    const list = parent.createDiv( {
      cls: 'project-board-column__cards',
      attr: { 'data-scroll-region': 'cards' },
    })
    // Read back by the drag (cardDropAt), which finds the column under the pointer.
    list.dataset.status = status

    const cards = this.items
      .filter((item) => item.status === status)
      .sort((a, b) => this.compareItems(a, b))

    let isExpanded = this.expandedStatuses.has(status)
    if (isExpanded && cards.length <= this.maxCardsPerColumn) {
      this.expandedStatuses.delete(status)
      isExpanded = false
    }

    const visibleCards = isExpanded ? cards : cards.slice(0, this.maxCardsPerColumn)
    visibleCards.forEach((item) => {
      const card = list.createEl('button', {
        cls: 'project-board-card',
        attr: {
          'data-status': item.status,
          'data-path': item.path,
        },
      })
      // Moved by the grip at its left, with a mouse or a finger, as every row in the plugin.
      const gripLabel = this.translate('projectBoard.actions.drag', 'Drag to move')
      const grip = card.createSpan({ cls: 'project-board-card__grip', attr: { 'aria-label': gripLabel, title: gripLabel } })
      setIcon(grip, 'grip-vertical')
      keepTouchOnGrip(grip)
      grip.addEventListener('pointerdown', (event) => this.beginCardDrag(event, card, item.path, true))
      // With a mouse or a pen the card itself drags too; a finger keeps to the grip, so a swipe still scrolls.
      card.addEventListener('pointerdown', (event) => {
        if (event.pointerType === 'touch') return
        const target = event.target as Node | null
        if (target?.instanceOf(Element) && (grip.contains(target) || target.closest('.project-board-card__menu, .project-board-card__ai'))) return
        this.beginCardDrag(event, card, item.path, false)
      })
      // Only the name (LEV-421's goal line was taken off the card: the edit dialog shows it).
      const text = card.createSpan({ cls: 'project-board-card__text' })
      text.createSpan({ cls: 'project-board-card__title', text: item.displayTitle })
      this.renderCardInstructionsMark(text, item)
      if (offersCreateWithAi(this.plugin)) this.renderBrainstormButton(card, item)
      this.renderCardMenuButton(card, item)
      card.addEventListener('click', (event) => {
        event.preventDefault()
        if (this.swallowClickOn === card) {
          this.swallowClickOn = null
          return
        }
        void this.handleOpenProject(item)
      })
      card.addEventListener('contextmenu', (event) => {
        event.preventDefault()
        this.cardMenu(item).showAtMouseEvent(event)
      })
    })

    if (!isExpanded && cards.length > this.maxCardsPerColumn) {
      const loadMoreButton = list.createEl('button', {
        cls: 'project-board-column__load-more',
        text: this.translate('projectBoard.loadMore', 'Load more'),
        attr: { type: 'button' },
      })
      loadMoreButton.addEventListener('click', () => this.handleLoadMore(status))
    }
  }

  /** The 📜 beside the name when the project has AI instructions (LEV-419). */
  private renderCardInstructionsMark(parent: HTMLElement, item: ProjectBoardItem): void {
    const file = item.file ?? this.app.vault.getAbstractFileByPath(item.path)
    let hasInstructions = false
    try {
      hasInstructions = file instanceof TFile && this.instructionsStore.hasInstructions(file)
    } catch (error) {
      console.warn('[ProjectBoard] Could not look up the project instructions', error)
    }
    if (!hasInstructions) return
    const label = t('projectInstructions.cardHasMark', 'Has AI instructions')
    const mark = parent.createSpan({
      cls: 'project-board-card__instructions-mark',
      attr: { 'aria-label': label, title: label },
    })
    setIcon(mark, 'scroll-text')
  }

  private renderBrainstormButton(card: HTMLElement, item: BoardCard): void {
    const label = t('projectInstructions.brainstorm', 'Brainstorm with AI')
    const reason = projectSessionUnavailableReason(this.plugin)
    const button = card.createSpan({
      cls: 'project-board-card__ai',
      attr: { role: 'button', 'aria-label': label, 'aria-haspopup': 'menu',
        title: reason ?? label, tabindex: '0', 'aria-disabled': String(!!reason) },
    })
    setIcon(button, 'bot')
    const path = item.path
    const file = item.file ?? this.app.vault.getAbstractFileByPath(path)
    const current = () => {
      if (!(file instanceof TFile) || file.path !== path || file.stat?.mtime !== item.revision
        || this.app.vault.getAbstractFileByPath(path) !== file) return false
      // The index can change after the TFile has acquired its new timestamp.
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter
      return !item.frontmatter || (item.frontmatter.title === fm?.title && item.frontmatter.goal === fm?.goal)
    }
    const refresh = (status?: string) => {
      if (!this.containerEl.isConnected || !this.containerEl.classList.contains('project-board-view')) return
      if (!status && current()) return
      this.optimisticItems.delete(path)
      this.reloadItemsPreservingState()
      const latest = this.items.find(entry => entry.path === path && entry.file === file)
      const observed = normalizeBoardStatus(status)
      if (latest?.status === 'todo' && observed && observed !== latest.status) {
        // A reorder writes the card's column back to the note. Use the status
        // observed during the write until the metadata cache can supply it.
        latest.status = observed
        latest.frontmatter = { ...latest.frontmatter, status: observed }
        const watching = this.pendingBrainstorms.has(latest.file)
        this.pendingBrainstorms.set(latest.file, { status: observed, revision: latest.revision })
        if (watching) this.render()
        else this.renderWhenIndexed(path, latest.file)
      } else {
        this.render()
      }
    }
    button.addEventListener('click', event => {
      event.preventDefault()
      event.stopPropagation()
      const currentReason = projectSessionUnavailableReason(this.plugin)
      button.title = currentReason ?? label
      button.setAttribute('aria-disabled', String(!!currentReason))
      if (currentReason) {
        new Notice(currentReason)
        return
      }
      if (!button.isConnected) return
      if (!(file instanceof TFile) || !current()) {
        notifyPickChanged()
        refresh()
        return
      }
      void brainstormProjectFromBoard(this.plugin, file, button, current).then(refresh)
    })
    button.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) button.click()
    })
    button.addEventListener('keyup', event => {
      if (event.key !== ' ') return
      event.preventDefault()
      event.stopPropagation()
    })
  }

  /** The card's "⋯": the same menu as a right-click (and as the goal tree's ⋯). */
  private renderCardMenuButton(card: HTMLElement, item: ProjectBoardItem): void {
    const label = t('projectBoard.cardMenu', 'More')
    const button = card.createSpan({
      cls: 'project-board-card__menu',
      attr: { role: 'button', 'aria-label': label, 'aria-haspopup': 'menu', title: label, tabindex: '0' },
    })
    setIcon(button, 'more-horizontal')
    button.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      this.cardMenu(item).showAtMouseEvent(event)
    })
    // Enter or Space on the ⋯ opens its menu, not the card's note: the card is
    // the button around it, which would otherwise take both keys as its own click.
    button.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      event.stopPropagation()
      const rect = button.getBoundingClientRect()
      this.cardMenu(item).showAtPosition({ x: rect.left, y: rect.bottom })
    })
    button.addEventListener('keyup', (event) => {
      if (event.key !== ' ') return
      event.preventDefault()
      event.stopPropagation()
    })
  }

  /** Its note, edit (name, goal, AI instructions) and delete, like the goal tree's project ⋯. */
  private cardMenu(item: ProjectBoardItem): Menu {
    const menu = new Menu()
    menu.addItem((menuItem) =>
      menuItem
        .setTitle(t('projectScreen.openNote', 'Open note'))
        .setIcon('file-text')
        .onClick(() => {
          void this.app.workspace.openLinkText(item.path, '', 'tab')
        }),
    )
    menu.addItem((menuItem) =>
      menuItem
        .setTitle(t('goals.tree.edit', 'Edit'))
        .setIcon('pencil')
        .onClick(() => {
          void this.handleEditProject(item)
        }),
    )
    menu.addItem((menuItem) =>
      menuItem
        .setTitle(t('goals.tree.delete', 'Delete'))
        .setIcon('trash-2')
        .setWarning(true)
        .onClick(() => {
          void this.handleDeleteProject(item)
        }),
    )
    return menu
  }

  private async handleDeleteProject(item: ProjectBoardItem): Promise<void> {
    const file = item.file ?? this.app.vault.getAbstractFileByPath(item.path)
    if (!(file instanceof TFile)) return
    if (await confirmAndDeleteProject(this.app, this.plugin.pathManager, file, item.displayTitle)) {
      // Keep any other card's move that the metadata cache has not caught up with yet.
      this.optimisticItems.delete(item.path)
      this.reloadItemsPreservingState()
      this.render()
    }
  }

  private clearDropState(): void {
    this.setCardDropIndicator(null)
    this.setDropTarget(null)
    this.dropHint = null
  }

  private renderFolderUnset(parent: HTMLElement): void {
    const wrapper = parent.createDiv( { cls: 'project-board-view__message' })
    wrapper.createEl('h3', { text: this.translate('projectBoard.errors.folderUnsetTitle', 'Project folder not configured') })
    wrapper.createEl('p', { text: this.translate('projectBoard.errors.folderUnsetBody', 'Open settings and choose a folder for your project notes before using the project board.') })
  }

  private renderGenericError(parent: HTMLElement, error: Error): void {
    const wrapper = parent.createDiv( { cls: 'project-board-view__message' })
    wrapper.createEl('h3', { text: this.translate('projectBoard.errors.genericTitle', 'Unable to load projects') })
    wrapper.createEl('p', { text: error.message })
  }

  private handleCreateProject(status: ProjectBoardStatus): void {
    const create = async ({ title, goalPath }: ProjectEditValue, template: TFile | null = null) => {
      let createdItem: ProjectBoardItem
      try {
        createdItem = await this.boardService.createProject({ title, status, ...(template ? { templatePath: template.path } : {}) })
        if (goalPath) await saveProjectGoal(this.app, this.plugin.settings, createdItem.file, goalPath)
      } catch (error) {
        console.error('[ProjectBoard] Failed to create project', error)
        new Notice(this.translate('projectCreate.error', 'Failed to create project'))
        throw error
      }
      const filtered = this.items.filter((item) => item.path !== createdItem.path)
      this.items = [toCard(createdItem), ...filtered]
      this.render()
      this.scheduleMetadataRefresh(createdItem.path, createdItem.status)
      return createdItem
    }
    new ProjectEditModal({
      app: this.app,
      mode: 'create',
      ...projectGoalFieldOptions(this.app, this.plugin.settings, null),
      onSubmit: async (value) => {
        await create(value)
      },
      onSubmitWithAi: offersCreateWithAi(this.plugin)
        ? async (value) => {
            // Said before anything is made, so the dialog stays open.
            const reason = projectSessionUnavailableReason(this.plugin)
            if (reason) {
              new Notice(reason)
              throw new Error(reason)
            }
            const template = aiTemplateFile(this.app, this.plugin.settings.aiProjectTemplatePath)
            const item = await create(value, template)
            const goal = value.goalPath ? this.app.vault.getAbstractFileByPath(value.goalPath) : null
            void startCreatedProjectSession(this.plugin, item.file, {
              goal: goal instanceof TFile ? goal : null,
              template,
            }).then(() => this.renderWhenIndexed(item.path))
          }
        : undefined,
    }).openWithFocus()
  }

  /**
   * Reads the notes and draws the board again once Obsidian has indexed the
   * project note's new frontmatter: right after a save, the `ai_instructions`
   * and `goal` links are not in the metadata cache yet, so the card would
   * miss its instructions mark or show the goal it had.
   */
  private renderWhenIndexed(path: string, pending?: TFile): void {
    this.render()
    const cache = this.app.metadataCache
    let done = false
    const finish = () => {
      if (done) return
      done = true
      cache.offref(ref)
      if (timer !== undefined) window.clearTimeout(timer)
      this.reloadItemsPreservingState()
      this.render()
    }
    const ref = cache.on('changed', (changed) => {
      if (changed.path !== path) return
      if (pending) {
        const awaiting = this.pendingBrainstorms.get(pending)
        const status: unknown = cache.getFileCache(changed)?.frontmatter?.status
        if (awaiting && changed === pending && awaiting.revision === changed.stat?.mtime
          && (normalizeBoardStatus(status) ?? 'todo') === 'todo') return
        this.pendingBrainstorms.delete(pending)
      }
      finish()
    })
    this.registerEvent(ref)
    // A stale index cannot undo a successful write. Keep this listener
    // registered until the write is indexed or the view unloads.
    const timer = pending ? undefined : window.setTimeout(finish, 3000)
  }

  /** LEV-421: the goal field of the project dialog, while goals are on. */
  /** Links the project to the goal at `goalPath`; null removes the link. */
  /** The project's "Edit" dialog: its AI instructions (LEV-419) and goal (LEV-421). */
  private async handleEditProject(item: ProjectBoardItem): Promise<void> {
    const file = item.file ?? this.app.vault.getAbstractFileByPath(item.path)
    if (!(file instanceof TFile)) return
    await openProjectInstructionsEditor(this.plugin, file, {
      projectName: item.displayTitle,
      onSaved: () => {
        // The dialog may have renamed the project: read the notes again.
        this.reloadItemsPreservingState()
        this.renderWhenIndexed(file.path)
      },
    })
  }

  private async handleOpenProject(item: ProjectBoardItem): Promise<void> {
    try {
      const file = item.file ?? this.app.vault.getAbstractFileByPath(item.path)
      if (!(file instanceof TFile)) {
        throw new Error(`Project file not found: ${item.path}`)
      }
      await openProjectScreen(this.plugin, file.path)
    } catch (error) {
      console.error('[ProjectBoard] Failed to open the project:', error)
      new Notice(this.translate('projectBoard.errors.genericTitle', 'Unable to load projects'))
    }
  }

  private handleLoadMore(status: ProjectBoardStatus): void {
    this.expandedStatuses.add(status)
    this.render()
  }

  private reloadItemsPreservingState(): boolean {
    try {
      const loaded = this.boardService.loadProjectItems()
      let mutated = false

      this.items = loaded.map((item) => {
        const pending = this.pendingBrainstorms.get(item.file)
        if (pending && pending.revision === item.file.stat?.mtime && item.status === 'todo') {
          item = { ...item, status: pending.status, frontmatter: { ...item.frontmatter, status: pending.status } }
        } else if (pending) {
          this.pendingBrainstorms.delete(item.file)
        }
        const optimistic = this.optimisticItems.get(item.path)
        if (!optimistic) return item

        const statusMatches = item.status === optimistic.status
        const orderMatches = item.order === optimistic.order
        if (statusMatches && orderMatches) {
          this.optimisticItems.delete(item.path)
          return item
        }

        mutated = true
        const merged: ProjectBoardItem = {
          ...item,
          status: optimistic.status,
          order: optimistic.order,
          updated: optimistic.updated,
          completed: optimistic.completed,
          frontmatter: {
            ...item.frontmatter,
            status: optimistic.status,
            order: optimistic.order,
            updated: optimistic.updated,
            ...(optimistic.completed !== undefined ? { completed: optimistic.completed } : {}),
          },
        }

        if (optimistic.completed === undefined && merged.frontmatter && 'completed' in merged.frontmatter) {
          delete (merged.frontmatter).completed
        }

        return merged
      }).map(toCard)

      this.loadError = null
      return mutated
    } catch (error) {
      this.loadError = error instanceof Error ? error : new Error(String(error))
      return false
    }
  }

  /**
   * A press on a card's grip. Pointer Events rather than the HTML5 drag API,
   * which iPadOS and iOS never start for in-page content: the same drag works
   * with a mouse and a finger (as GoalTreePointerDrag, TaskListPointerDrag).
   */
  private beginCardDrag(event: PointerEvent, card: HTMLElement, path: string, byGrip: boolean): void {
    if (!event.isPrimary || event.button !== 0 || this.cardDrag) return
    if (byGrip) {
      event.preventDefault()
      event.stopPropagation()
      // A press on the grip never opens the project, dragged or not.
      this.swallowClickOn = card
    }
    const doc = card.ownerDocument
    const onMove = (e: PointerEvent): void => this.moveCardDrag(e)
    const onUp = (e: PointerEvent): void => this.finishCardDrag(e, true)
    const onCancel = (e: PointerEvent): void => this.finishCardDrag(e, false)
    doc.addEventListener('pointermove', onMove)
    doc.addEventListener('pointerup', onUp)
    doc.addEventListener('pointercancel', onCancel)
    this.cardDrag = {
      pointerId: event.pointerId,
      card,
      path,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      started: false,
      scrollFrame: null,
      stop: () => {
        doc.removeEventListener('pointermove', onMove)
        doc.removeEventListener('pointerup', onUp)
        doc.removeEventListener('pointercancel', onCancel)
      },
    }
  }

  private moveCardDrag(event: PointerEvent): void {
    const drag = this.cardDrag
    if (!drag || drag.pointerId !== event.pointerId) return
    if (!drag.started) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < CARD_DRAG_THRESHOLD_PX) return
      drag.started = true
      // Dragged, not clicked: the release must not open the project.
      this.swallowClickOn = drag.card
      this.dragPath = drag.path
      this.dragElement = drag.card
      drag.card.classList.add('project-board-card--dragging')
    }
    event.preventDefault()
    drag.lastX = event.clientX
    drag.lastY = event.clientY
    this.cardDropAt(drag, event.clientX, event.clientY)
    this.updateCardEdgeScroll(drag)
  }

  /**
   * The board follows the pointer near the edges of whatever scrolls around the
   * card: on a phone the columns stack, and the grip's `touch-action: none`
   * leaves no other way to reach a column below the screen in one drag.
   */
  private updateCardEdgeScroll(drag: NonNullable<ProjectBoardView['cardDrag']>): void {
    const edge = edgeScrollAt(drag.card, this.containerEl, drag.lastX, drag.lastY)
    if (!edge) {
      this.stopCardEdgeScroll(drag)
      return
    }
    if (drag.scrollFrame !== null) this.stopCardEdgeScroll(drag)
    const { scroller: target, dx, dy } = edge
    const win = target.ownerDocument.defaultView ?? window
    const step = (): void => {
      if (this.cardDrag !== drag) return
      target.scrollTop += dy
      target.scrollLeft += dx
      // Where the pointer is now: the card under it changes as the board moves.
      this.cardDropAt(drag, drag.lastX, drag.lastY)
      drag.scrollFrame = win.requestAnimationFrame(step)
    }
    drag.scrollFrame = win.requestAnimationFrame(step)
  }

  private stopCardEdgeScroll(drag: NonNullable<ProjectBoardView['cardDrag']>): void {
    if (drag.scrollFrame === null) return
    ;(drag.card.ownerDocument.defaultView ?? window).cancelAnimationFrame(drag.scrollFrame)
    drag.scrollFrame = null
  }

  /** Ends a drag without dropping: its listeners, edge scroll and hints go with it. */
  private cancelCardDrag(): void {
    const drag = this.cardDrag
    if (!drag) return
    drag.stop()
    this.stopCardEdgeScroll(drag)
    this.cardDrag = null
    drag.card.classList.remove('project-board-card--dragging')
    this.dragElement = null
    this.dragPath = null
    this.clearDropState()
  }

  /** Shows where the card would land: beside the card under the pointer, or in the column under it. */
  private cardDropAt(drag: { card: HTMLElement; path: string }, x: number, y: number): void {
    const hit = drag.card.ownerDocument.elementFromPoint(x, y)
    const list = hit?.closest('.project-board-column')?.querySelector<HTMLElement>('.project-board-column__cards') ?? null
    const status = list?.dataset.status as ProjectBoardStatus | undefined
    if (!list || !status) {
      this.clearDropState()
      return
    }
    const over = hit?.closest<HTMLElement>('.project-board-card') ?? null
    const overPath = over?.getAttribute('data-path') ?? null
    if (over && overPath && over !== drag.card) {
      const rect = over.getBoundingClientRect()
      this.setDropTarget(null)
      this.setCardDropIndicator(over, status, overPath, y - rect.top < rect.height / 2 ? 'before' : 'after')
      return
    }
    this.setCardDropIndicator(null)
    const { top, bottom } = list.getBoundingClientRect()
    // Outside the list, `y` would match a card scrolled out of sight there: go to that end first.
    if (y < top) list.scrollTop = 0
    else if (y > bottom) list.scrollTop = list.scrollHeight
    const hint = columnDropHint(list, y)
    // Back over its own card: leaving it where it was is no drop at all.
    if (hint.anchorCard === drag.card) {
      this.clearDropState()
      return
    }
    this.setDropTarget(list, { status, ...hint })
  }

  private finishCardDrag(event: PointerEvent, drop: boolean): void {
    const drag = this.cardDrag
    if (!drag || drag.pointerId !== event.pointerId) return
    drag.stop()
    this.stopCardEdgeScroll(drag)
    this.cardDrag = null
    const hint = drop && drag.started ? this.dropHint : null
    drag.card.classList.remove('project-board-card--dragging')
    this.dragElement = null
    this.dragPath = null
    this.clearDropState()
    // Cleared after the click this release fires, so only that click is swallowed.
    window.setTimeout(() => {
      if (this.swallowClickOn === drag.card) this.swallowClickOn = null
    }, 0)
    if (hint) void this.handleStatusChange(drag.path, hint.status, hint)
  }

  private setDropTarget(
    target: HTMLElement | null,
    hint?: {
      status: ProjectBoardStatus
      anchorPath: string | null
      anchorCard?: HTMLElement | null
      position: 'before' | 'after' | 'empty'
    },
  ): void {
    if (this.currentDropTarget && this.currentDropTarget !== target) {
      this.currentDropTarget.classList.remove(
        'project-board-column__cards--drop-target',
        'project-board-column__cards--drop-target-empty',
      )
    }

    if (!target) {
      if (this.currentDropTarget) {
        this.currentDropTarget.classList.remove(
          'project-board-column__cards--drop-target',
          'project-board-column__cards--drop-target-empty',
        )
      }
      this.currentDropTarget = null
      if (!this.dropIndicatorCard) {
        this.dropHint = null
      }
      return
    }

    this.currentDropTarget = target
    target.classList.add('project-board-column__cards--drop-target')
    target.classList.remove('project-board-column__cards--drop-target-empty')
    if (hint?.position === 'empty') {
      target.classList.add('project-board-column__cards--drop-target-empty')
    }
    if (hint) {
      if (hint.position !== 'empty' && hint.anchorCard && hint.anchorPath) {
        this.setCardDropIndicator(hint.anchorCard, hint.status, hint.anchorPath, hint.position)
      } else {
        this.setCardDropIndicator(null)
      }
      this.dropHint = {
        status: hint.status,
        anchorPath: hint.anchorPath,
        position: hint.position,
      }
      return
    }

    if (!this.dropIndicatorCard) {
      this.dropHint = null
    }
  }

  private setCardDropIndicator(
    card: HTMLElement | null,
    status?: ProjectBoardStatus,
    anchorPath?: string,
    position?: 'before' | 'after',
  ): void {
    if (this.dropIndicatorCard) markDrop(this.dropIndicatorCard, null)

    if (!card || !status || !anchorPath || !position) {
      this.dropIndicatorCard = null
      if (!this.currentDropTarget) {
        this.dropHint = null
      }
      return
    }

    this.dropIndicatorCard = card
    markDrop(card, position)
    this.dropHint = { status, anchorPath, position }
  }

  private applyLocalStatusUpdate(
    item: ProjectBoardItem,
    status: ProjectBoardStatus,
    order: number,
    options: { markCompleted: boolean; leavingDone: boolean },
  ): void {
    item.status = status
    item.order = order

    if (!item.frontmatter || typeof item.frontmatter !== 'object') {
      item.frontmatter = {}
    }

    item.frontmatter.status = status
    item.frontmatter.order = order

    const updatedIso = new Date().toISOString()
    item.updated = updatedIso
    if (item.frontmatter.updated) {
      delete item.frontmatter.updated
    }
    if (item.frontmatter.created) {
      delete item.frontmatter.created
    }

    if (options.markCompleted && status === 'done') {
      const completed = formatDateStamp()
      item.completed = completed
      item.frontmatter.completed = completed
    } else if (options.leavingDone) {
      item.completed = undefined
      if (item.frontmatter.completed) {
        delete item.frontmatter.completed
      }
    }

    this.optimisticItems.set(item.path, {
      status,
      order,
      updated: updatedIso,
      completed: item.completed,
    })
  }

  private calculateTargetOrder(
    status: ProjectBoardStatus,
    movingPath: string,
    hint?: { status: ProjectBoardStatus; anchorPath: string | null; position: 'before' | 'after' | 'empty' },
  ): number {
    const siblings = this.items
      .filter((entry) => entry.path !== movingPath && entry.status === status)
      .sort((a, b) => this.compareItems(a, b))

    const orderForIndex = (entry: ProjectBoardItem, idx: number): number => {
      if (typeof entry.order === 'number' && Number.isFinite(entry.order)) return entry.order
      return (idx + 1) * 1000
    }

    if (!hint || hint.status !== status) {
      if (siblings.length === 0) return 0
      const last = siblings[siblings.length - 1]
      return orderForIndex(last, siblings.length - 1) + 1000
    }

    if (hint.position === 'empty') {
      if (siblings.length === 0) return 0
      const last = siblings[siblings.length - 1]
      return orderForIndex(last, siblings.length - 1) + 1000
    }

    const anchorIndex = hint.anchorPath
      ? siblings.findIndex((entry) => entry.path === hint.anchorPath)
      : -1

    if (anchorIndex === -1) {
      if (siblings.length === 0) return 0
      const last = siblings[siblings.length - 1]
      return orderForIndex(last, siblings.length - 1) + 1000
    }

    const anchorOrder = orderForIndex(siblings[anchorIndex], anchorIndex)

    if (hint.position === 'before') {
      if (anchorIndex === 0) return anchorOrder - 1000
      const beforeOrder = orderForIndex(siblings[anchorIndex - 1], anchorIndex - 1)
      if (beforeOrder === anchorOrder) return anchorOrder - 1
      return beforeOrder + (anchorOrder - beforeOrder) / 2
    }

    if (anchorIndex === siblings.length - 1) {
      return anchorOrder + 1000
    }
    const afterOrder = orderForIndex(siblings[anchorIndex + 1], anchorIndex + 1)
    if (afterOrder === anchorOrder) return anchorOrder + 1
    return anchorOrder + (afterOrder - anchorOrder) / 2
  }

  private scheduleMetadataRefresh(path: string, status: ProjectBoardStatus): void {
    if (this.metadataSyncWaits.has(path)) return

    const attempts = this.metadataSyncAttempts.get(path) ?? 0
    if (attempts >= MAX_METADATA_SYNC_ATTEMPTS) return
    this.metadataSyncAttempts.set(path, attempts + 1)

    const promise = this.waitForMetadataSync(path, status)
    this.metadataSyncWaits.set(path, promise)

    promise
      .catch(() => {
        // Swallow errors; timeout fallback will handle reconciliation
      })
      .finally(() => {
        if (this.metadataSyncWaits.get(path) === promise) {
          this.metadataSyncWaits.delete(path)
        }
        this.reloadItemsPreservingState()
        this.render()
        if (this.optimisticItems.has(path)) {
          // Metadata still not updated; attempt again with slight delay
          window.setTimeout(() => {
            this.metadataSyncWaits.delete(path)
            this.scheduleMetadataRefresh(path, status)
          }, 150)
        } else {
          this.metadataSyncAttempts.delete(path)
        }
      })
  }

  private async waitForMetadataSync(
    path: string,
    status: ProjectBoardStatus,
    timeout = 2000,
  ): Promise<void> {
    const metadata = this.app.metadataCache

    const isSatisfied = (): boolean => {
      const cache = metadata.getCache(path)
      if (!cache?.frontmatter) return false
      const resolved = normalizeBoardStatus(
        (cache.frontmatter as Record<string, unknown>).status,
      )
      return resolved === status
    }

    if (isSatisfied()) return

    await new Promise<void>((resolve) => {
      let timer: number | null = null
      let timerWindow: Window | null = null
      let ref: EventRef | null = null

      const cleanup = () => {
        if (ref) {
          metadata.offref(ref)
          ref = null
        }
        if (timer !== null) {
          const timeout = timer
          const timeoutWindow = timerWindow ?? activeWindow
          timer = null
          timerWindow = null
          timeoutWindow.clearTimeout(timeout)
        }
        resolve()
      }

      const handler = (file: TFile) => {
        if (file.path !== path) return
        if (isSatisfied()) {
          cleanup()
        }
      }

      ref = metadata.on('changed', handler)
      timerWindow = activeWindow
      timer = timerWindow.setTimeout(() => {
        cleanup()
      }, timeout)
    })
  }

  private async handleStatusChange(
    path: string,
    status: ProjectBoardStatus,
    hint?: { status: ProjectBoardStatus; anchorPath: string | null; position: 'before' | 'after' | 'empty' },
  ): Promise<void> {
    const item = this.items.find((entry) => entry.path === path)
    if (!item) {
      this.dragPath = null
      return
    }

    const targetOrder = this.calculateTargetOrder(status, path, hint)
    const statusChanged = item.status !== status
    const currentOrder = typeof item.order === 'number' && Number.isFinite(item.order) ? item.order : null
    const orderChanged =
      typeof targetOrder === 'number'
        ? currentOrder === null || Math.abs(currentOrder - targetOrder) > 1e-6
        : currentOrder !== null
    if (!statusChanged && !orderChanged) {
      this.dragPath = null
      return
    }

    const markCompleted = status === 'done' && statusChanged
    const leavingDone = item.status === 'done' && status !== 'done'

    try {
      if (statusChanged) {
        await this.boardService.updateProjectStatus(path, status, {
          order: targetOrder,
          markCompleted: leavingDone ? false : markCompleted,
        })
      } else {
        // Reordering must not copy a stale column (or completion date) back
        // over a newer status written by a session or another editor.
        await this.app.fileManager.processFrontMatter(item.file, (fm: Record<string, unknown>) => {
          if (item.file.path !== path || this.app.vault.getAbstractFileByPath(path) !== item.file) {
            throw new Error('Project changed')
          }
          fm.order = targetOrder
          status = normalizeBoardStatus(fm.status) ?? 'todo'
        })
      }
      this.pendingBrainstorms.delete(item.file)
      this.applyLocalStatusUpdate(item, status, targetOrder, {
        markCompleted,
        leavingDone,
      })
      this.render()
      this.reloadItemsPreservingState()
      this.scheduleMetadataRefresh(path, status)
    } catch (error) {
      console.error('[ProjectBoard] Failed to move project', error)
      new Notice(this.translate('projectBoard.errors.moveFailed', 'Failed to move project'))
    } finally {
      this.dragPath = null
    }
  }
}

export default ProjectBoardView

/** Draws the drop mark beside `card`, or takes it away. At either end of the list, the list makes room for it. */
function markDrop(card: HTMLElement, position: 'before' | 'after' | null): void {
  card.classList.toggle('project-board-card--drop-before', position === 'before')
  card.classList.toggle('project-board-card--drop-after', position === 'after')
  const list = card.parentElement
  list?.classList.toggle('project-board-column__cards--drop-first', position === 'before' && !card.previousElementSibling)
  list?.classList.toggle('project-board-column__cards--drop-last', position === 'after' && !card.nextElementSibling)
}

/** Where in a column a card lands for a pointer at `y`: before the card it is over, after the last, or in an empty column. */
function columnDropHint(
  list: HTMLElement,
  y: number,
): { anchorPath: string | null; anchorCard: HTMLElement | null; position: 'before' | 'after' | 'empty' } {
  const cards = Array.from(list.querySelectorAll<HTMLElement>('.project-board-card'))
  if (cards.length === 0) return { anchorPath: null, anchorCard: null, position: 'empty' }
  for (const card of cards) {
    const rect = card.getBoundingClientRect()
    if (y < rect.top) return { anchorPath: card.getAttribute('data-path'), anchorCard: card, position: 'before' }
    if (y <= rect.bottom) {
      return { anchorPath: card.getAttribute('data-path'), anchorCard: card, position: y < rect.top + rect.height / 2 ? 'before' : 'after' }
    }
  }
  const last = cards[cards.length - 1]
  return { anchorPath: last.getAttribute('data-path'), anchorCard: last, position: 'after' }
}
