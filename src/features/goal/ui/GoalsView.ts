import { ItemView, Notice, TFile, type ViewStateResult, type WorkspaceLeaf } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_GOALS, type TaskChutePluginLike } from '@/types'
import { AiRunPaneController } from '@/features/ai-task/ui/AiRunPaneController'
import { createTerminalViewAdapter } from '@/features/ai-task/ui/TerminalViewAdapter'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { getGoalFolderPath, isGoalFeatureEnabled } from '../GoalConfig'
import { GoalNameTakenError, GoalRepository, type GoalNote } from '../GoalRepository'
import { buildGoalOutline } from '../GoalOutline'
import { readGoalSections, writeGoalSection, type GoalSectionKey } from '../GoalNoteSections'
import { goalTemplateHeadings, openCreateGoal, openGoalTree } from '../registerGoalCommands'
import { startGoalSession } from '../goalSession'
import { renderGoalDetail } from './GoalDetailPanel'

interface GoalsViewState {
  goal?: string
}

/**
 * The goal screen (LEV-504, ☰ → 🎯 Goals): the goals themselves, apart from
 * the tree of their projects and tasks. On the left every goal, nested; on
 * the right the chosen one's name, purpose, success line, due date, parent
 * and notes, saved to its note as they are changed. "Brainstorm with AI"
 * opens the session in a terminal under the screen.
 */
export class GoalsView extends ItemView {
  private selectedPath: string | null = null
  private refreshTimer = 0
  /** A redraw waits while a field is being typed in, and runs when it is left. */
  private refreshPending = false
  private renderToken = 0
  private bodyEl: HTMLElement | null = null
  private detailEl: HTMLElement | null = null
  private aiPaneEl: HTMLElement | null = null
  private aiPane: AiRunPaneController | null = null
  private readonly disposers = new Set<() => void>()

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: TaskChutePluginLike,
  ) {
    super(leaf)
  }

  getViewType(): string {
    return VIEW_TYPE_GOALS
  }

  getDisplayText(): string {
    return t('goals.screen.title', 'Goals')
  }

  getIcon(): string {
    return 'target'
  }

  getState(): Record<string, unknown> {
    return { ...super.getState(), goal: this.selectedPath ?? undefined }
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const goal = (state as GoalsViewState | null)?.goal
    if (typeof goal === 'string') this.select(goal)
    await super.setState(state, result)
  }

  /** Shows `path` on the right (the tree's "Goal details" comes here). */
  select(path: string): void {
    this.selectedPath = path
    this.refresh(true)
  }

  async onOpen(): Promise<void> {
    this.containerEl.addClass('goals-view')
    this.contentEl.empty()
    this.bodyEl = this.contentEl.createDiv({ cls: 'goals-view__main' })
    this.aiPaneEl = this.contentEl.createDiv({ cls: 'ai-pane-container goals-view__ai-pane' })
    const schedule = () => this.scheduleRefresh()
    this.registerEvent(this.app.metadataCache.on('changed', schedule))
    this.registerEvent(
      this.app.vault.on('rename', (file, oldPath) => {
        if (oldPath === this.selectedPath) this.selectedPath = file.path
        schedule()
      }),
    )
    this.registerEvent(this.app.vault.on('delete', schedule))
    this.registerDomEvent(this.contentEl, 'focusout', (event) => {
      const next = event.relatedTarget
      if (this.refreshPending && !(next !== null && this.detailEl?.contains(next as Node))) this.refresh()
    })
    this.refresh()
    await Promise.resolve()
  }

  async onClose(): Promise<void> {
    window.clearTimeout(this.refreshTimer)
    this.aiPane?.unmount()
    this.aiPane = null
    for (const dispose of [...this.disposers]) dispose()
    this.disposers.clear()
    this.containerEl.empty()
    await Promise.resolve()
  }

  /** Called when the goal setting changes (viewNotifications). */
  onGoalFeatureSettingsChanged(): void {
    this.scheduleRefresh()
  }

  /** Shows a session (startGoalSession) in the terminal under the screen. */
  showAgentRun(runId: string): void {
    this.mountAiPane()?.openRun(runId)
  }

  /** × on a finished session's tab without a dialog (LEV-459); false when this view does not show it. */
  closeFinishedAiRunTab(runId: string): boolean {
    return this.aiPane?.closeFinishedRun(runId) ?? false
  }

  /** AI turned off (or Pro gone): the pane's manager is disposed, so the pane goes too. */
  onAiTaskSettingsChanged(): void {
    if (!this.plugin.aiTaskManager && this.aiPane) {
      this.aiPane.unmount()
      this.aiPane = null
    }
  }

  private scheduleRefresh(): void {
    window.clearTimeout(this.refreshTimer)
    this.refreshTimer = window.setTimeout(() => this.refresh(), 250)
  }

  /** Redraws the screen; `force` even while a field is being typed in (another goal was chosen). */
  private refresh(force = false): void {
    const root = this.bodyEl
    if (!root) return
    const active = this.containerEl.doc.activeElement
    if (!force && active?.instanceOf(Node) && this.detailEl?.contains(active)) {
      this.refreshPending = true
      return
    }
    this.refreshPending = false
    const token = ++this.renderToken
    root.empty()
    this.detailEl = null
    const settings = this.plugin.settings
    const folder = getGoalFolderPath(settings)
    this.renderHeader(root, isGoalFeatureEnabled(settings) && folder !== null)
    if (!isGoalFeatureEnabled(settings) || !folder) {
      root.createDiv({
        cls: 'goals-view__message',
        text: !isGoalFeatureEnabled(settings)
          ? t('goals.tree.disabled', 'Turn on the goal feature in the settings to see your goals.')
          : t('goals.notices.folderUnset', 'Choose a folder for goal notes in the settings first.'),
      })
      return
    }
    const repository = new GoalRepository(this.app, folder)
    const goals = repository.list()
    if (goals.length === 0) {
      root.createDiv({ cls: 'goals-view__message', text: t('goals.tree.empty', 'No goals yet.') })
      return
    }
    const selected = goals.find((goal) => goal.file.path === this.selectedPath) ?? goals[0]
    this.selectedPath = selected.file.path
    const body = root.createDiv({ cls: 'goals-view__body' })
    this.renderList(body.createDiv({ cls: 'goals-view__list', attr: { role: 'listbox' } }), goals, selected)
    const detail = body.createDiv({ cls: 'goals-view__detail' })
    this.detailEl = detail
    void this.renderDetail(detail, repository, goals, selected, token)
  }

  private renderHeader(root: HTMLElement, canCreate: boolean): void {
    const header = root.createDiv({ cls: 'goals-view__header' })
    header.createEl('h2', { cls: 'goals-view__title', text: t('goals.screen.title', 'Goals') })
    if (!canCreate) return
    const actions = header.createDiv({ cls: 'goals-view__actions' })
    const create = actions.createEl('button', {
      cls: 'mod-cta goals-view__create',
      attr: { type: 'button' },
      text: t('goals.tree.create', 'Create goal'),
    })
    create.addEventListener('click', (event) => {
      event.preventDefault()
      openCreateGoal(this.plugin, (file) => this.select(file.path))
    })
  }

  private renderList(list: HTMLElement, goals: readonly GoalNote[], selected: GoalNote): void {
    for (const { goal, depth } of buildGoalOutline(goals)) {
      const isSelected = goal.file === selected.file
      const item = list.createDiv({
        cls: `goals-view__item${isSelected ? ' is-selected' : ''}`,
        attr: {
          role: 'option',
          tabindex: '0',
          'aria-selected': String(isSelected),
          'data-goal-path': goal.file.path,
        },
      })
      item.style.setProperty('--goals-view-depth', String(depth))
      item.createSpan({ cls: 'goals-view__item-name', text: `🎯 ${goal.name}` })
      const choose = () => {
        if (goal.file.path !== this.selectedPath) this.select(goal.file.path)
      }
      item.addEventListener('click', choose)
      item.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          choose()
        }
      })
    }
  }

  private async renderDetail(
    detail: HTMLElement,
    repository: GoalRepository,
    goals: readonly GoalNote[],
    goal: GoalNote,
    token: number,
  ): Promise<void> {
    let content: string
    try {
      content = await this.app.vault.cachedRead(goal.file)
    } catch (error) {
      console.error('[Goals] Could not read the goal note', error)
      content = ''
    }
    // Another goal was chosen (or the screen redrawn) while the note was read.
    if (token !== this.renderToken) return
    const file = goal.file
    renderGoalDetail(
      detail,
      { goal, sections: readGoalSections(content), parents: repository.selectableParents(file, goals) },
      {
        rename: (name) =>
          this.save(() => repository.rename(file, name), (error) =>
            error instanceof GoalNameTakenError
              ? t('goals.screen.nameTaken', 'A note named "{name}" already exists.', { name: error.goalName })
              : null,
          ),
        setParent: (path) => {
          const parent = path ? this.app.vault.getAbstractFileByPath(path) : null
          return this.save(() => repository.setParent(file, parent instanceof TFile ? parent : null))
        },
        setDue: (due) => this.save(() => repository.setDue(file, due)),
        setSection: (key, value) => this.save(() => this.writeSection(file, key, value)),
        brainstorm: () => void startGoalSession(this.plugin, file, 'brainstorm', { hostView: VIEW_TYPE_GOALS }),
        openNote: () => void this.app.workspace.getLeaf('tab').openFile(file),
        openInTree: () => void openGoalTree(this.plugin, file.path),
      },
    )
  }

  private async writeSection(file: TFile, key: GoalSectionKey, value: string): Promise<void> {
    const heading = goalTemplateHeadings()[key]
    await this.app.vault.process(file, (content) => writeGoalSection(content, key, value, heading))
  }

  /** Runs a save; on failure says so (with `describe`'s words when it has some) and rejects. */
  private async save(run: () => Promise<void>, describe?: (error: unknown) => string | null): Promise<void> {
    try {
      await run()
    } catch (error) {
      console.error('[Goals] Could not save the goal', error)
      new Notice(describe?.(error) ?? t('goals.notices.editFailed', 'Could not save the goal.'))
      throw error
    }
  }

  private mountAiPane(): AiRunPaneController | null {
    if (this.aiPane) return this.aiPane
    const manager = this.plugin.aiTaskManager
    if (!manager || !this.aiPaneEl) return null
    const app = this.app as unknown as {
      saveLocalStorage?: (key: string, data: unknown) => void
      loadLocalStorage?: (key: string) => unknown
    }
    this.aiPane = new AiRunPaneController({
      tv: (key, fallback, vars) => t(`taskChuteView.${key}`, fallback, vars),
      manager,
      createTerminalAdapter: () => createTerminalViewAdapter({ windowsPty: manager.getTerminalWindowsPty?.() }),
      registerManagedDisposer: (cleanup) => {
        this.disposers.add(cleanup)
        return () => {
          this.disposers.delete(cleanup)
        }
      },
      confirm: (options) => showConfirmModal(this.app, options),
      saveLocalStorage: (key, value) => app.saveLocalStorage?.(key, value),
      loadLocalStorage: (key) => app.loadLocalStorage?.(key) ?? null,
    })
    this.aiPane.mount(this.aiPaneEl)
    return this.aiPane
  }
}
