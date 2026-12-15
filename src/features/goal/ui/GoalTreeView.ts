import { viewIconId } from '@/ui/viewIcons'
import { createScreenMenuButton } from '@/ui/navigation/screenMenu'
import { ItemView, Menu, Notice, TFile, setIcon, type WorkspaceLeaf } from 'obsidian'
import { RecipeService } from '@/features/recipe/services/RecipeService'
import { markProjectInProgress } from '@/features/project/markProjectInProgress'
import { t } from '@/i18n'
import { VIEW_TYPE_COMMAND_CENTER, VIEW_TYPE_GOAL_TREE, VIEW_TYPE_TASKCHUTE, type TaskChutePluginLike } from '@/types'
import { revealView } from '@/utils/showLeaf'
import { formatDate } from '@/utils/date'
import { getGoalFolderPath, isGoalFeatureEnabled } from '../GoalConfig'
import { readLinkedGoal } from '../EffectiveGoal'
import { capturePickedReferences } from '../pickedReferences'
import { GoalRepository } from '../GoalRepository'
import { readGoalTreeInputs } from '../GoalTreeData'
import { planTreeMove, projectTreeId, taskTreeId, type GoalDropPosition, type TreeMovePlan } from '../GoalTreeMove'
import { saveProjectGoal, saveTaskLinks, saveTreeArrangement } from '../GoalTreeArrange'
import {
  buildGoalTree,
  formatDue,
  type GoalTreeNode,
  type TreeProjectNode,
  type TreeTaskInput,
  type TreeTaskNode,
} from '../GoalTreeModel'

type TreeEntry =
  | { kind: 'goal'; node: GoalTreeNode & { hiddenCount?: number; itemCount?: number } }
  | { kind: 'project'; project: TreeProjectNode; goalPath: string }
  | { kind: 'task'; task: TreeTaskNode }
import { openCreateGoal, openEditGoal, openGoalScreen } from '../registerGoalCommands'
import {
  goalSessionUnavailableReason,
  offerProForGoalSession,
  startGoalSession,
  startProjectSession,
} from '../goalSession'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { getEnabledAiHosts } from '@/features/ai-task/config/enabledAgents'
import { isAiTaskFeatureAvailable } from '@/features/ai-task/availability'
import { readAiTaskConfig } from '@/features/ai-task/services/AiTaskFrontmatterReader'
import { aiPickerWithin, deferPickerRedraw, pickAiLaunch } from './AiLaunchPicker'
import { canUsePickedLaunch, checkPickedEffort, notifyPickChanged, notifyPickUnavailable } from '../pickedLaunchSupport'
import type { AiLaunchChoice } from '@/features/ai-task/config/aiLaunchChoice'
import { shouldOfferProUpgrade } from '@/features/license/ui/ProUpgradePrompt'
import { prepareTaskForAiStart, type TaskAiStartTarget } from '../taskAiStart'
import { AiRunPaneController } from '@/features/ai-task/ui/AiRunPaneController'
import { renderCommandCenterButton, renderScreenArrow } from '@/features/command-center/ui/CommandCenterButton'
import { switchScreen } from '@/features/command-center/screenSwitch'
import { createTerminalViewAdapter } from '@/features/ai-task/ui/TerminalViewAdapter'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { createNameModal } from '@/ui/components/NameModal'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import { currentProjectTaskNames, openProjectInstructionsEditor } from '@/features/project/instructions/openProjectInstructionsEditor'
import { goalStatusLabel } from './GoalFormModal'
import { confirmAndDeleteGoal, confirmAndTrash } from './deleteGoal'
import { TaskEditModal } from './TaskEditModal'
import { TASK_STATUS_KEY, applyTaskDate } from '../taskDate'
import { applyProjectLink } from '@/features/project/projectLink'
import { confirmAndDeleteProject } from '@/features/project/deleteProject'
import { GoalTreePointerDrag } from './GoalTreePointerDrag'
import { RememberedAiRuns } from './RememberedAiRuns'
import { createDragGrip } from './dragGrip'
import { filterGoalTree, narrowingDue, normalizeGoalTreeFilter, projectStateKey, type GoalTreeFilter, type TreeItemState } from '../GoalTreeFilter'
import { renderFilterControl } from './GoalTreeFilterBar'
import { renderTreeView, type TreeViewNode } from '@/ui/components/tree/TreeView'

/**
 * The goal tree (LEV-426): from the top-level goals down to today's tasks on
 * one screen. Opening a goal lists its child goals, its projects with their
 * status (the "portfolio" view) and its tasks. Every row opens its note.
 */
/** Device-local list of the sessions shown under the goal tree (oldest first). */
export const GOAL_TREE_RUNS_STORAGE_KEY = 'taskchute-plus.goal-tree-runs.v1'

export class GoalTreeView extends ItemView {
  /** Set while the view is closed. */
  private closed = false
  private readonly rememberedRuns = new RememberedAiRuns(() => this.app, GOAL_TREE_RUNS_STORAGE_KEY, () => this.plugin.aiTaskManager)
  /** Goals opened by the user, kept while the view lives. */
  private readonly expanded = new Set<string>()
  private initialized = false
  private refreshTimer = 0
  /** The goal revealGoal marked, until when: a redraw in that time marks it again. */
  private revealed: { path: string; until: number } | null = null
  /** Each task's state, read from the logs after the tree is drawn (null until then). */
  private taskStates: Map<string, TaskState> | null = null
  private taskStatesLoad = 0
  private lastTasks: readonly TreeTaskInput[] = []
  private logService: ExecutionLogService | null = null
  /** The tree as last drawn; drops are planned against it. */
  private tree: GoalTreeNode[] = []
  /** The tree's own area; refresh() redraws only this, never the terminal below. */
  private treeEl: HTMLElement | null = null
  /** The goal tree's AI sessions open in a terminal under the tree. */
  private aiPaneEl: HTMLElement | null = null
  private aiPane: AiRunPaneController | null = null
  private readonly disposers = new Set<() => void>()
  /** A drop is being saved; the next one waits for the tree drawn from it, or it would plan against the old one. */
  private arranging = false
  /** A drop's writes are still running; unlike `arranging`, a redraw part way does not clear it. */
  private saving = false
  /** Whether the filter panel is open (LEV-495). */
  private filterOpen = false
  private readonly drag = new GoalTreePointerDrag({
    canDrop: (source, target, position) => !this.arranging && !this.saving && planTreeMove(this.tree, source, target, position) !== null,
    onDrop: (source, target, position) => {
      void this.moveTreeItem(source, target, position)
    },
  })

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: TaskChutePluginLike,
  ) {
    super(leaf)
  }

  getViewType(): string {
    return VIEW_TYPE_GOAL_TREE
  }

  getDisplayText(): string {
    return t('goals.tree.title', 'Tree')
  }

  getIcon(): string {
    return viewIconId('tree')
  }

  async onOpen(): Promise<void> {
    this.closed = false
    this.containerEl.addClass('goal-tree-view')
    this.contentEl.empty()
    this.treeEl = this.contentEl.createDiv({ cls: 'goal-tree-view__tree' })
    this.aiPaneEl = this.contentEl.createDiv({ cls: 'ai-pane-container goal-tree-view__ai-pane' })
    const schedule = () => this.scheduleRefresh()
    this.registerEvent(this.app.metadataCache.on('changed', schedule))
    this.registerEvent(this.app.vault.on('rename', schedule))
    this.registerEvent(this.app.vault.on('delete', schedule))
    // A task's state changes when it is started or stopped, which edits no note:
    // read the states again when an AI run changes or the tree comes back into view.
    const reloadStates = () => void this.loadTaskStates(this.lastTasks)
    // A run reports many changes (output, saves); only a new status can change a task's state.
    const runStatuses = new Map<string, string>()
    const unsubscribe = this.plugin.aiTaskManager?.onChange((record) => {
      if (runStatuses.get(record.id) === record.status) return
      runStatuses.set(record.id, record.status)
      reloadStates()
    })
    if (unsubscribe) this.disposers.add(unsubscribe)
    this.registerEvent(
      this.app.workspace.on('active-leaf-change', (leaf) => {
        if (leaf === this.leaf) reloadStates()
      }),
    )
    // The filter panel closes on a click elsewhere, or Escape.
    this.registerDomEvent(this.containerEl.doc, 'click', () => this.closeFilterPanel())
    this.registerDomEvent(this.containerEl.doc, 'keydown', (event) => {
      if (event.key === 'Escape') this.closeFilterPanel()
    })
    this.refresh()
    // After a restart the manager has brought the sessions back, but the pane
    // under the tree is only made when one is shown: show them again here.
    this.app.workspace.onLayoutReady(() => this.restoreAiPane())
    await Promise.resolve()
  }

  async onClose(): Promise<void> {
    // A layout-ready callback still waiting must not mount a pane into a closed view.
    this.closed = true
    aiPickerWithin(this.contentEl)?.(false)
    this.drag.cancel()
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

  private scheduleRefresh(): void {
    window.clearTimeout(this.refreshTimer)
    this.refreshTimer = window.setTimeout(() => {
      this.refresh()
    }, 250)
  }

  /**
   * Opens the tree down to the goal at `path` and shows its row (the goal
   * screen's "Break it down in the tree", LEV-507): the goals above it and the
   * goal itself are opened, and the row is scrolled into view and marked.
   */
  revealGoal(path: string): void {
    aiPickerWithin(this.contentEl)?.(false)
    // A change may still be waiting out its debounce: read the tree as it is now.
    window.clearTimeout(this.refreshTimer)
    this.refresh()
    const chain = goalChain(this.tree, path)
    if (chain.length === 0) return
    for (const node of chain) this.expanded.add(node.goal.path)
    this.revealed = { path, until: Date.now() + REVEAL_MS }
    this.refresh()
    const row = this.contentEl.querySelector<HTMLElement>(
      `.goal-tree__item[data-goal-path="${CSS.escape(path)}"] > .goal-tree__row`,
    )
    if (!row) return
    row.scrollIntoView({ block: 'center' })
    window.setTimeout(() => {
      this.revealed = null
      this.contentEl.querySelectorAll('.goal-tree__row.is-revealed').forEach((el) => el.removeClass('is-revealed'))
    }, REVEAL_MS)
  }

  /** Shows a session (startGoalSession) in the terminal under the tree. */
  showAgentRun(runId: string): void {
    this.rememberRun(runId)
    this.mountAiPane()?.openRun(runId)
  }

  /** × on a finished session's tab without a dialog (LEV-459); false when this view does not show it. */
  closeFinishedAiRunTab(runId: string): boolean {
    return this.aiPane?.closeFinishedRun(runId) ?? false
  }

  /**
   * AI turned on, or Pro confirmed, after the view opened: the sessions it had
   * come back now (the manager did not exist when it opened).
   */
  onAiTaskSettingsChanged(): void {
    // AI turned off (or Pro gone): the pane's manager is disposed, so the pane goes
    // too, and the sessions it showed are kept to come back when AI is on again.
    if (!this.plugin.aiTaskManager && this.aiPane) {
      this.aiPane.unmount()
      this.aiPane = null
    }
    this.restoreAiPane()
  }

  private rememberRun(runId: string): void {
    this.rememberedRuns.remember(runId)
  }

  /** The sessions this tree showed come back under it (RememberedAiRuns). */
  private restoreAiPane(): void {
    const manager = this.plugin.aiTaskManager
    if (this.closed || !manager || this.aiPane) return
    const settings = this.plugin.settings
    if (!isGoalFeatureEnabled(settings) || !getGoalFolderPath(settings)) return
    const shown = this.rememberedRuns.toShow()
    if (shown) this.mountAiPane()?.openRun(shown)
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
      // Sessions the pane opens itself (history, +, split) come back after a restart too.
      onRunShown: (runId) => this.rememberRun(runId),
    })
    this.aiPane.mount(this.aiPaneEl)
    return this.aiPane
  }

  /** "Advance" or "Brainstorm" one goal (startGoalSession checks Pro and AI). */
  private runGoalSession(file: TFile, choice: AiLaunchChoice): void {
    void startGoalSession(this.plugin, file, choice.mode, { choice })
  }

  /** Other rows can stay on screen while an open picker defers a tree refresh. */
  private aiAction(
    target: 'goal' | 'project' | 'task', path: string, run: (choice: AiLaunchChoice, file: TFile) => void,
  ): (button: HTMLElement) => void {
    const file = this.app.vault.getAbstractFileByPath(path)
    const version = file instanceof TFile ? file.stat?.mtime : undefined
    const folder = getGoalFolderPath(this.plugin.settings)
    return button => {
      if (this.closed || !button.isConnected) return
      const current = () => !this.closed && button.isConnected && file instanceof TFile && file.path === path && file.stat?.mtime === version
        && this.app.vault.getAbstractFileByPath(path) === file && isGoalFeatureEnabled(this.plugin.settings)
        && folder === getGoalFolderPath(this.plugin.settings)
      if (!(file instanceof TFile) || !current()) {
        aiPickerWithin(this.contentEl)?.(false)
        notifyPickChanged()
        this.refresh()
        return
      }
      this.showAiMenu(button, target, file, current, run)
    }
  }

  private showAiMenu(
    button: HTMLElement, target: 'goal' | 'project' | 'task', file: TFile, current: () => boolean,
    run: (choice: AiLaunchChoice, file: TFile) => void,
  ): void {
    const reason = goalSessionUnavailableReason(this.plugin)
    if (!reason && !shouldOfferProUpgrade(this.plugin)) {
      const recipes = target === 'task' ? new RecipeService(this.plugin) : undefined
      const referencesCurrent = capturePickedReferences(this.app, this.plugin.settings, target, file,
        () => this.plugin.settings.recipeFeatureEnabled === true ? recipes?.getRecipeFolderPath() : undefined)
      const note = target === 'task' ? readAiTaskConfig(this.app.metadataCache.getFileCache(file)?.frontmatter) : null
      void pickAiLaunch(button, this.plugin, target, false, { taskHost: note?.host, current }).then(choice => {
        if (!choice || !current()) return
        if (!referencesCurrent()) {
          notifyPickChanged()
          this.scheduleRefresh()
          return
        }
        run({ ...choice, referencesCurrent }, file)
      })
      return
    }
    // Keep the existing disabled explanations and upgrade prompt.
    const menu = new Menu()
    for (const [label, icon] of [
      [t('goals.advance.menu', 'Advance with AI'), 'play'],
      [t('goals.brainstorm.menu', 'Brainstorm with AI'), 'messages-square'],
    ]) {
      menu.addItem(item => item.setTitle(reason ? `${label} — ${reason}` : label)
        .setIcon(icon).setDisabled(reason !== null).onClick(() => { offerProForGoalSession(this.plugin) }))
    }
    const rect = button.getBoundingClientRect()
    menu.showAtPosition({ x: rect.right, y: rect.bottom + 4, left: true }, button.doc)
  }

  /** "Advance" or "Brainstorm" on a project: what the AI proposes shows up under it once kept. */
  private runProjectSession(project: TreeProjectNode, goalPath: string, choice: AiLaunchChoice, file: TFile): void {
    const folder = getGoalFolderPath(this.plugin.settings)
    const goal = folder && readLinkedGoal(this.app, file.path, this.app.metadataCache.getFileCache(file)?.frontmatter, folder)
    if (!goal || goal.path !== goalPath || this.app.vault.getAbstractFileByPath(goalPath) !== goal) {
      notifyPickChanged()
      this.scheduleRefresh()
      return
    }
    this.expanded.add(projectTreeId(project.path))
    void startProjectSession(this.plugin, file, {
      mode: choice.mode,
      choice,
      goal,
      // Every task of the project, subtasks shown under another task included.
      existingTasks: currentProjectTaskNames(this.plugin, project.path),
    }).then((runId) => {
      if (runId) void this.markInProgress(project.path, project.status)
    })
  }

  /**
   * "Advance" or "Brainstorm" on a task: starts it as an AI task today, in
   * the TaskChute view. A human task becomes an AI task first, without asking.
   */
  private async startTaskSession(task: TreeTaskInput, choice: AiLaunchChoice, file: TFile): Promise<void> {
    if (offerProForGoalSession(this.plugin)) return
    if (file.path !== task.path || this.app.vault.getAbstractFileByPath(task.path) !== file) return
    const version = file.stat?.mtime
    if (!task.isAi && (await this.runningTaskPaths()).has(task.path)) {
      new Notice(t('taskChuteView.changeType.runningNotice', 'Stop the task before changing its type.'))
      return
    }
    const failed = () =>
      new Notice(t('goals.tree.taskStartFailed', 'Could not start the task. Open TaskChute and start it there.'))
    const leaf = await revealView(this.app.workspace, VIEW_TYPE_TASKCHUTE)
    const view = leaf.view as unknown as {
      startPickedAiTask?: (file: TFile, path: string, taskId: string, choice: AiLaunchChoice) => Promise<void>
      reloadTasksAndRestore?: (options?: { runBoundaryCheck?: boolean }) => Promise<void>
    }
    if (typeof view.startPickedAiTask !== 'function') {
      notifyPickUnavailable()
      return
    }
    const manager = this.plugin.aiTaskManager
    if (!canUsePickedLaunch(manager)) return
    // The note as it was picked, then as each write here leaves it. Any other revision ends this start.
    let readyVersion = version
    const available = () => file.stat?.mtime === readyVersion && choice.referencesCurrent?.() !== false
      && manager === this.plugin.aiTaskManager && isAiTaskFeatureAvailable(this.plugin)
      && getEnabledAiHosts(this.plugin.settings).includes(choice.host) && checkPickedEffort(choice, manager)
    if (file.path !== task.path || this.app.vault.getAbstractFileByPath(task.path) !== file) return
    if (file.stat?.mtime !== version || choice.referencesCurrent?.() === false) {
      notifyPickChanged()
      return
    }
    if (task.taskId && extractTaskIdFromFrontmatter(this.app.metadataCache.getFileCache(file)?.frontmatter) !== task.taskId) return
    let target: TaskAiStartTarget | null
    try {
      target = await prepareTaskForAiStart(this.plugin, file, task.name, undefined, available, () => {
        readyVersion = file.stat?.mtime
      })
    } catch (error) {
      console.error('[GoalTree] Could not make the task an AI task', error)
      failed()
      return
    }
    if (!target) {
      if (file.stat?.mtime !== readyVersion || choice.referencesCurrent?.() === false) notifyPickChanged()
      else failed()
      return
    }
    // The list still holds the note as it was; a stale row would be started as a second copy.
    if (target.changed) await view.reloadTasksAndRestore?.({ runBoundaryCheck: true })
    if (file.stat?.mtime !== readyVersion || choice.referencesCurrent?.() === false) {
      notifyPickChanged()
      return
    }
    if (!available() || file.path !== task.path || this.app.vault.getAbstractFileByPath(task.path) !== file) return
    try {
      await view.startPickedAiTask(file, task.path, target.taskId, choice)
    } catch (error) {
      console.error('[GoalTree] Could not start the selected AI', error)
      failed()
      return
    }
    // The start reports its own failures; the project moves on only if the task runs.
    const started = (this.plugin.aiTaskManager?.getRuns() ?? []).some(
      (run) => run.taskPath === task.path && (run.status === 'starting' || run.status === 'running'),
    )
    if (!started && choice.referencesCurrent?.() === false) notifyPickChanged()
    const project = started && task.projectPath ? findProject(this.tree, task.projectPath) : null
    if (project) await this.markInProgress(project.path, project.status)
  }

  /** A project that was not started becomes "in progress" once AI works on it. */
  private async markInProgress(path: string, status: string): Promise<void> {
    await markProjectInProgress(this.app, path, status)
  }

  /** A task's ⋯ → "Edit": its day and its state. */
  private editTask(task: TreeTaskInput): void {
    const file = this.app.vault.getAbstractFileByPath(task.path)
    if (!(file instanceof TFile)) return
    const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter
    const target = typeof frontmatter?.['target_date'] === 'string' ? frontmatter['target_date'] : null
    // The state written on the note first: the one read from the records may not have loaded yet.
    const initialStatus = this.statusSetByHand(task.path) ?? this.taskStates?.get(task.path) ?? 'todo'
    new TaskEditModal({
      app: this.app,
      taskName: task.name,
      initial: {
        date: task.isToday ? { kind: 'today' } : target ? { kind: 'date', date: target } : { kind: 'none' },
        status: initialStatus,
      },
      onSubmit: async ({ date, status }) => {
        const today = formatDate(new Date())
        try {
          await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
            applyTaskDate(fm, date, file.stat.ctime, today)
            // Set by hand: kept on the note, and shown in place of what the records say.
            if (status !== initialStatus) fm[TASK_STATUS_KEY] = status
          })
        } catch (error) {
          console.error('[GoalTree] Could not save the task', error)
          new Notice(t('goals.taskEdit.failed', 'Could not save the task.'))
          throw error
        }
        this.scheduleRefresh()
        void this.loadTaskStates(this.lastTasks)
      },
    }).open()
  }

  /** "☀": puts the task on today's list (its date becomes today), or takes it off again. */
  private async toggleToday(task: TreeTaskInput): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(task.path)
    if (!(file instanceof TFile)) return
    const today = formatDate(new Date())
    try {
      await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) =>
        applyTaskDate(frontmatter, task.isToday ? { kind: 'none' } : { kind: 'today' }, file.stat.ctime, today),
      )
      // "Candidates for today" hides the row it went to today's list from: say where it went.
      if (!task.isToday && narrowingDue(this.filter()) === 'not-today') {
        new Notice(
          task.isAi
            ? t('goals.filter.movedToTodayAi', 'Put "{name}" on today as an AI task.', { name: task.name })
            : t('goals.filter.movedToToday', 'Put "{name}" on today.', { name: task.name }),
          2500,
        )
      }
    } catch (error) {
      console.warn('[GoalTree] Could not change the task date', error)
      new Notice(t('goals.tree.todayFailed', 'Could not change the task\'s day.'))
    }
    this.scheduleRefresh()
  }

  refresh(): void {
    if (this.closed) return
    const root = this.treeEl ?? this.contentEl
    if (deferPickerRedraw(root, () => {
      if (!root.isConnected || this.closed) return
      if (root.contains(root.ownerDocument.activeElement)) this.refresh()
      else this.scheduleRefresh()
    })) return
    const focused = root.ownerDocument.activeElement
    const focusId = focused?.classList.contains('goal-tree__ai') && root.contains(focused)
      ? focused.closest<HTMLElement>('[data-tree-id]')?.dataset.treeId : undefined
    const settings = this.plugin.settings
    const folder = getGoalFolderPath(settings)
    if (!isGoalFeatureEnabled(settings) || !folder) {
      // No terminal under a message that says there are no goals here; the
      // session itself keeps running and stays in the AI list.
      this.aiPane?.unmount()
      this.aiPane = null
      root.empty()
      this.renderHeader(root, false)
      root.createDiv({
        cls: 'goal-tree-view__message',
        text: !isGoalFeatureEnabled(settings)
          ? t('goals.tree.disabled', 'Turn on the goal feature in the settings to see your goals.')
          : t('goals.notices.folderUnset', 'Choose a folder for goal notes in the settings first.'),
      })
      return
    }
    const inputs = readGoalTreeInputs(this.app, this.plugin.pathManager, folder, new Date(), this.plugin.settings.projectTitlePrefix ?? '')
    this.lastTasks = inputs.tasks
    void this.loadTaskStates(inputs.tasks)
    const tree = buildGoalTree(inputs)
    this.drag.cancel()
    this.tree = tree
    this.arranging = false
    if (!this.initialized) {
      // First look: the top-level goals are open.
      tree.forEach((node) => this.expanded.add(node.goal.path))
      this.initialized = true
    }
    root.empty()
    const filter = this.filter()
    // Drops are still planned against the whole tree (this.tree): a hidden row keeps its place.
    const filtered = filterGoalTree(tree, filter, (path) => this.taskStateFor(path))
    this.renderHeader(root, true, tree.length === 0 ? undefined : filtered.hiddenCount)
    if (tree.length === 0) {
      const empty = root.createDiv({ cls: 'goal-tree-view__message' })
      empty.createDiv({ text: t('goals.tree.empty', 'No goals yet.') })
      empty.createDiv({
        cls: 'goal-tree-view__hint',
        text: t(
          'goals.tree.emptyHint',
          'Create a goal with the button above. Give it a parent goal to nest it, and link projects and tasks to it from their menus.',
        ),
      })
      return
    }
    renderTreeView<TreeEntry>(root, {
      nodes: filtered.nodes.map((node) => this.toTreeNode(node)),
      className: 'goal-tree',
      isExpanded: (id) => this.expanded.has(id),
      onToggle: (id) => {
        if (this.expanded.has(id)) this.expanded.delete(id)
        else this.expanded.add(id)
        this.refresh()
      },
      toggleClass: 'goal-tree__toggle',
      itemClass: (entry) => (entry.data.kind === 'goal' ? 'goal-tree__item' : ''),
      itemAttrs: (entry): Record<string, string> =>
        entry.data.kind === 'goal' ? { 'data-goal-path': entry.data.node.goal.path } : {},
      rowClass: (entry) => `goal-tree__row goal-tree__row--${entry.data.kind}`,
      renderRow: (row, entry) => {
        if (entry.data.kind === 'goal') this.renderGoalRow(row, entry.data.node)
        else if (entry.data.kind === 'project') this.renderProjectRow(row, entry.data.project, entry.data.goalPath)
        else this.renderTaskRow(row, entry.data.task)
      },
    })
    if (focusId) {
      const item = Array.from(root.querySelectorAll<HTMLElement>('[data-tree-id]')).find(el => el.dataset.treeId === focusId)
      item?.querySelector<HTMLElement>('.goal-tree__ai')?.focus({ preventScroll: true })
    }
  }

  /** The heading, then at the top right the filter (when there is a tree; `hiddenCount` is what it hides) and "Create goal". */
  private renderHeader(root: HTMLElement, canCreate: boolean, hiddenCount?: number): void {
    const header = root.createDiv({ cls: 'goal-tree-view__header' })
    const heading = header.createDiv({ cls: 'taskchute-screen-heading' })
    createScreenMenuButton(heading, this.plugin, 'tree')
    heading.createEl('h2', { cls: 'goal-tree-view__title', text: t('goals.tree.title', 'Tree') })
    if (!canCreate) return
    const actions = header.createDiv({ cls: 'goal-tree-view__actions' })
    if (hiddenCount !== undefined) {
      renderFilterControl(actions, {
        filter: this.filter(),
        hiddenCount,
        open: this.filterOpen,
        onChange: (next) => this.setFilter(next),
        onOpen: (open) => {
          this.filterOpen = open
          this.refresh()
        },
      })
    }
    // LEV-505: [司令塔 (n)] and ↓ (to today), between the filter and "Create goal".
    const screens = actions.createDiv({ cls: 'tc-screen-nav' })
    renderCommandCenterButton(screens, {
      app: this.app,
      paths: this.plugin.pathManager,
      registerEvent: (ref) => this.registerEvent(ref),
      onClick: () => void switchScreen(this.app, this.leaf, VIEW_TYPE_COMMAND_CENTER),
    })
    renderScreenArrow(screens, 'down', () => void switchScreen(this.app, this.leaf, VIEW_TYPE_TASKCHUTE))
    const button = actions.createEl('button', {
      cls: 'mod-cta goal-tree-view__create',
      attr: { type: 'button' },
      text: t('goals.tree.create', 'Create goal'),
    })
    button.addEventListener('click', (event) => {
      event.preventDefault()
      openCreateGoal(this.plugin, () => this.scheduleRefresh())
    })
  }

  /** The filter in the settings (LEV-495), "Current" until one is chosen. */
  private filter(): GoalTreeFilter {
    return normalizeGoalTreeFilter(this.plugin.settings.goalTreeFilter)
  }

  /** Saves the filter in the settings (every device opens with it) and draws the tree with it. */
  private setFilter(filter: GoalTreeFilter): void {
    this.plugin.settings.goalTreeFilter = filter
    this.refresh()
    this.plugin.saveSettings().catch((error) => {
      console.warn('[GoalTree] Could not save the filter', error)
    })
  }

  private closeFilterPanel(): void {
    if (!this.filterOpen) return
    this.filterOpen = false
    this.refresh()
  }

  /** A task's state for the filter: read from the records, or the one set by hand until they load. */
  private taskStateFor(path: string): TreeItemState {
    return this.taskStates?.get(path) ?? this.statusSetByHand(path) ?? 'todo'
  }

  /** A goal opens to its child goals, then its projects, then its tasks. */
  private toTreeNode(node: GoalTreeNode & { hiddenCount?: number; itemCount?: number }): TreeViewNode<TreeEntry> {
    return {
      id: node.goal.path,
      data: { kind: 'goal', node },
      children: [
        ...node.children.map((child) => this.toTreeNode(child)),
        ...node.projects.map((project) => ({
          id: projectTreeId(project.path),
          data: { kind: 'project' as const, project, goalPath: node.goal.path },
          children: project.tasks.map((task) => taskNode(task)),
        })),
        ...node.tasks.map((task) => taskNode(task)),
      ],
    }
  }

  /** A row moves by the grip at its left, with a mouse or a finger (GoalTreePointerDrag). */
  private attachDrag(row: HTMLElement, id: string, label: string): void {
    this.drag.attach(row, id, createDragGrip(row, label))
  }

  private renderGoalRow(row: HTMLElement, node: GoalTreeNode & { hiddenCount?: number; itemCount?: number }): void {
    const { goal } = node
    if (this.revealed?.path === goal.path && Date.now() < this.revealed.until) row.addClass('is-revealed')
    this.attachDrag(row, goal.path, t('goals.tree.dragHandle', 'Drag to reorder, or onto a goal to move under it'))
    this.renderLink(row, `🎯 ${goal.name}`, goal.path, 'goal-tree__name')
    // Always there, empty without a date, so the buttons line up down the tree.
    const due = row.createSpan({ cls: 'goal-tree__due' })
    if (goal.due) {
      due.setText(t('goals.tree.due', 'Due {date}', { date: formatDue(goal.due, new Date()) }))
      due.setAttr('title', goal.due)
    }
    // "AI ▾", "+" and "⋯", one job each. Right-click gives the same as ⋯; the
    // name opens the note.
    this.renderRowActions(row, {
      name: goal.name,
      onAi: this.aiAction('goal', goal.path, (choice, file) => this.runGoalSession(file, choice)),
      middle: (actions) =>
        this.renderIconButton(actions, {
          cls: 'goal-tree__add-child',
          icon: 'plus',
          label: t('goals.tree.addChild', 'Create a goal under "{name}"', { name: goal.name }),
          onClick: () => this.createChildGoal(goal.path),
        }),
      menu: () => this.goalMenu(goal.path),
    })
  }

  /** "⋯" and right-click: the goal screen, edit, delete (the name opens the note). */
  private goalMenu(path: string): Menu {
    const menu = new Menu()
    menu.addItem((item) =>
      item
        .setTitle(t('goals.tree.openGoalScreen', 'Goal details'))
        .setIcon('target')
        .onClick(() => void openGoalScreen(this.plugin, path)),
    )
    menu.addItem((item) =>
      item
        .setTitle(t('goals.tree.edit', 'Edit'))
        .setIcon('pencil')
        .onClick(() => this.editGoal(path)),
    )
    menu.addItem((item) =>
      item
        .setTitle(t('goals.tree.delete', 'Delete'))
        .setIcon('trash-2')
        .setWarning(true)
        .onClick(() => void this.deleteGoal(path)),
    )
    return menu
  }

  /** Deletes a goal after asking (confirmAndDeleteGoal). */
  private async deleteGoal(path: string): Promise<void> {
    const folder = getGoalFolderPath(this.plugin.settings)
    if (!folder) return
    await confirmAndDeleteGoal(this.app, { folder, tree: this.tree, path })
    this.scheduleRefresh()
  }

  private renderProjectRow(row: HTMLElement, project: TreeProjectNode, goalPath: string): void {
    this.attachDrag(row, projectTreeId(project.path), t('goals.tree.dragProject', 'Drag to reorder, or onto a goal to move under it'))
    this.renderLink(row, `📁 ${project.name}`, project.path, 'goal-tree__name')
    // Closed, a project shows how many tasks it has; opened, it lists them.
    if (project.tasks.length > 0 && !this.expanded.has(projectTreeId(project.path))) {
      row.createSpan({
        cls: 'goal-tree__count',
        text: t('goals.tree.taskCount', 'Tasks {count}', { count: String(project.tasks.length) }),
      })
    }
    row.createSpan({
      cls: `goal-tree__status is-${projectStateKey(project.status)}`,
      text: goalStatusLabel(projectStateKey(project.status)),
    })
    this.renderRowActions(row, {
      name: project.name,
      onAi: this.aiAction('project', project.path, (choice, file) => this.runProjectSession(project, goalPath, choice, file)),
      middle: (actions) =>
        this.renderIconButton(actions, {
          cls: 'goal-tree__add-task',
          icon: 'plus',
          label: t('goals.tree.addTask', 'Add a task to "{name}"', { name: project.name }),
          onClick: () => this.addProjectTask(project),
        }),
      menu: () => this.projectMenu(project),
    })
  }

  /** A project's "⋯" and right-click: edit (name, AI instructions, goal), delete. */
  private projectMenu(project: TreeProjectNode): Menu {
    const menu = new Menu()
    menu.addItem((item) =>
      item
        .setTitle(t('goals.tree.edit', 'Edit'))
        .setIcon('pencil')
        .onClick(() => {
          const file = this.app.vault.getAbstractFileByPath(project.path)
          if (file instanceof TFile) {
            void openProjectInstructionsEditor(this.plugin, file, { onSaved: () => this.scheduleRefresh() })
          }
        }),
    )
    menu.addItem((item) =>
      item
        .setTitle(t('goals.tree.delete', 'Delete'))
        .setIcon('trash-2')
        .setWarning(true)
        .onClick(() => void this.deleteProject(project)),
    )
    return menu
  }

  /** A project's "+": names a new task, made for today and linked to the project. */
  private addProjectTask(project: TreeProjectNode): void {
    const modal = createNameModal({
      app: this.app,
      title: t('goals.tree.addTaskTitle', 'Add a task to "{name}"', { name: project.name }),
      label: t('taskChuteView.addTask.nameLabel', 'Task name:'),
      placeholder: t('taskChuteView.addTask.namePlaceholder', 'Enter task name'),
      submitText: t('taskChuteView.buttons.save', 'Save'),
      cancelText: t('common.cancel', 'Cancel'),
      closeLabel: t('common.close', 'Close'),
    })
    modal.form.addEventListener('submit', (event) => {
      event.preventDefault()
      const name = modal.input.value.trim()
      if (!name) {
        modal.input.focus()
        return
      }
      modal.close()
      void this.createProjectTask(project, name)
    })
  }

  private async createProjectTask(project: TreeProjectNode, name: string): Promise<void> {
    const projectFile = this.app.vault.getAbstractFileByPath(project.path)
    if (!(projectFile instanceof TFile)) return
    try {
      const file = await new TaskCreationService(this.plugin).createTaskFile(name, formatDate(new Date()))
      await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) =>
        applyProjectLink(frontmatter, projectFile.basename),
      )
      this.expanded.add(projectTreeId(project.path))
    } catch (error) {
      console.error('[GoalTree] Could not add the task', error)
      new Notice(t('goals.tree.addTaskFailed', 'Could not add the task.'))
    }
    this.scheduleRefresh()
  }

  private async deleteProject(project: TreeProjectNode): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(project.path)
    if (!(file instanceof TFile)) return
    await confirmAndDeleteProject(this.app, this.plugin.pathManager, file, project.name)
    this.scheduleRefresh()
  }

  private renderTaskRow(row: HTMLElement, task: TreeTaskInput): void {
    this.attachDrag(
      row,
      taskTreeId(task.path),
      t('goals.tree.dragTask', 'Drag to reorder, onto a task to make it a subtask, or onto a goal or project to move it there'),
    )
    const title = row.createSpan({ cls: 'goal-tree__title' })
    this.renderLink(title, `📝 ${task.name}`, task.path, 'goal-tree__name')
    if (task.isToday) title.createSpan({ cls: 'goal-tree__today', text: t('goals.tree.todayMark', '☀ Today') })
    if (task.goalSource === 'project' && !task.projectPath) {
      row.createSpan({
        cls: 'goal-tree__inherited',
        text: t('goals.tree.viaProject', 'Via project'),
      })
    }
    // Like a project: not started, in progress (running now), done (it has run).
    const state = task.isRoutine ? null : this.taskStates?.get(task.path)
    if (state) {
      row.createSpan({ cls: `goal-tree__status is-${state}`, text: goalStatusLabel(state) })
    }
    this.renderRowActions(row, {
      name: task.name,
      onAi: this.aiAction('task', task.path, (choice, file) => void this.startTaskSession(task, choice, file)),
      // "☀" where goals and projects have "+": one press puts the task on today's list.
      middle: (actions) => {
        if (task.isRoutine) {
          actions.createSpan({ cls: 'goal-tree__slot', attr: { 'aria-hidden': 'true' } })
          return
        }
        const label = task.isToday
          ? t('goals.tree.todayRemove', 'Take off today')
          : t('goals.tree.todayAdd', 'Put on today')
        const sun = this.renderIconButton(actions, {
          cls: `goal-tree__today-button${task.isToday ? ' is-today' : ''}`,
          icon: 'sun',
          label,
          onClick: () => void this.toggleToday(task),
        })
        sun.setAttr('aria-pressed', String(task.isToday))
        sun.setAttr('title', label)
      },
      menu: () => this.taskMenu(task),
    })
  }

  /** A task's "⋯" and right-click: today, edit (its day and state), delete. */
  private taskMenu(task: TreeTaskInput): Menu {
    const menu = new Menu()
    if (!task.isRoutine) {
      menu.addItem((item) =>
        item
          .setTitle(
            task.isToday
              ? t('goals.tree.todayMenuRemove', 'Take off today')
              : t('goals.tree.todayMenuAdd', '☀ Put on today'),
          )
          .setIcon('sun')
          .onClick(() => void this.toggleToday(task)),
      )
    }
    menu.addItem((item) =>
      item
        .setTitle(t('goals.tree.edit', 'Edit'))
        .setIcon('pencil')
        .onClick(() => {
          // A routine's day and state come from its rule and records, which the dialog cannot show: open its note.
          if (task.isRoutine) {
            const file = this.app.vault.getAbstractFileByPath(task.path)
            if (file instanceof TFile) void this.app.workspace.getLeaf('tab').openFile(file)
            return
          }
          this.editTask(task)
        }),
    )
    menu.addItem((item) =>
      item
        .setTitle(t('goals.tree.delete', 'Delete'))
        .setIcon('trash-2')
        .setWarning(true)
        .onClick(() => void this.deleteTask(task)),
    )
    return menu
  }

  /** Deletes a task after asking: its note goes to the trash; its records stay. */
  private async deleteTask(task: TreeTaskInput): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(task.path)
    if (!(file instanceof TFile)) return
    if ((await this.runningTaskPaths()).has(task.path)) {
      new Notice(t('goals.deleteTask.running', 'This task is running. Stop it in TaskChute before deleting it.'))
      return
    }
    await this.confirmAndTrash({
      file,
      name: task.name,
      effects:
        this.taskStates?.get(task.path) === 'done'
          ? [t('goals.deleteTask.history', 'Its past execution records stay.')]
          : [],
      done: t('goals.deleteTask.done', 'Deleted the task "{name}".', { name: task.name }),
      failed: t('goals.deleteTask.failed', 'Could not delete the task.'),
    })
  }

  /** Tasks running now: a TaskChute timer of any day (one can run past midnight), or an AI run. */
  private async runningTaskPaths(): Promise<Set<string>> {
    const paths = new Set<string>()
    try {
      for (const record of await new RunningTasksService(this.plugin).loadAll()) {
        if (record.taskPath) paths.add(record.taskPath)
      }
    } catch (error) {
      console.warn('[GoalTree] Could not read the running tasks', error)
    }
    for (const run of this.plugin.aiTaskManager?.getRuns() ?? []) {
      if (run.status === 'running' && run.taskPath) paths.add(run.taskPath)
    }
    return paths
  }

  /** The state set in the task's "Edit" dialog, when there is one. */
  private statusSetByHand(path: string): TaskState | null {
    const file = this.app.vault.getAbstractFileByPath(path)
    const value: unknown = file instanceof TFile ? this.app.metadataCache.getFileCache(file)?.frontmatter?.[TASK_STATUS_KEY] : null
    return value === 'todo' || value === 'in-progress' || value === 'done' ? value : null
  }

  /** Reads each task's state, and draws the tree again when it changed. */
  private async loadTaskStates(tasks: readonly TreeTaskInput[]): Promise<void> {
    const load = ++this.taskStatesLoad
    if (tasks.length === 0) return
    this.logService ??= new ExecutionLogService(this.plugin)
    let executed: Set<string>
    try {
      executed = await this.logService.executedTaskPaths()
    } catch (error) {
      console.warn('[GoalTree] Could not read the task logs', error)
      return
    }
    const running = await this.runningTaskPaths()
    if (load !== this.taskStatesLoad) return
    const states = new Map<string, TaskState>()
    for (const task of tasks) {
      states.set(
        task.path,
        this.statusSetByHand(task.path) ??
          (running.has(task.path) ? 'in-progress' : executed.has(task.path) ? 'done' : 'todo'),
      )
    }
    const previous = this.taskStates
    const same =
      previous !== null &&
      previous.size === states.size &&
      [...states].every(([path, state]) => previous.get(path) === state)
    if (same) return
    this.taskStates = states
    this.refresh()
  }

  /**
   * A row's buttons: "AI ▾", one button of the row's own ("+" or "☀"), and
   * "⋯". Right-click opens the same menu as "⋯".
   */
  private renderRowActions(
    row: HTMLElement,
    options: {
      name: string
      onAi: (button: HTMLElement) => void
      middle: (actions: HTMLElement) => void
      menu: () => Menu
    },
  ): void {
    const actions = row.createDiv({ cls: 'goal-tree__actions' })
    const ai = actions.createEl('button', {
      cls: 'goal-tree__ai',
      attr: {
        type: 'button',
        'aria-label': t('goals.tree.aiButton', 'Work on "{name}" with AI', { name: options.name }),
        'aria-haspopup': goalSessionUnavailableReason(this.plugin) || shouldOfferProUpgrade(this.plugin) ? 'menu' : 'dialog',
      },
    })
    setIcon(ai.createSpan({ cls: 'goal-tree__ai-icon' }), 'bot')
    ai.createSpan({ text: t('goals.tree.aiShort', 'AI') })
    setIcon(ai.createSpan({ cls: 'goal-tree__caret' }), 'chevron-down')
    ai.addEventListener('click', (event) => {
      event.stopPropagation()
      options.onAi(ai)
    })
    options.middle(actions)
    const more = this.renderIconButton(actions, {
      cls: 'goal-tree__more',
      icon: 'more-horizontal',
      label: t('goals.tree.moreButton', 'More for "{name}"', { name: options.name }),
      onClick: () => {
        const rect = more.getBoundingClientRect()
        options.menu().showAtPosition({ x: rect.right, y: rect.bottom + 4, left: true }, more.doc)
      },
    })
    more.setAttr('aria-haspopup', 'menu')
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault()
      options.menu().showAtMouseEvent(event)
    })
  }

  private renderIconButton(
    parent: HTMLElement,
    options: { cls: string; icon: string; label: string; onClick: () => void },
  ): HTMLButtonElement {
    const button = parent.createEl('button', {
      cls: `clickable-icon ${options.cls}`,
      attr: { type: 'button', 'aria-label': options.label },
    })
    setIcon(button, options.icon)
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      options.onClick()
    })
    return button
  }

  private async confirmAndTrash(options: Parameters<typeof confirmAndTrash>[1]): Promise<void> {
    await confirmAndTrash(this.app, options)
    this.scheduleRefresh()
  }

  /** Saves a drop (planTreeMove): a goal's parent and place, a project's goal and place, or a task's place. */
  private async moveTreeItem(sourceId: string, targetId: string, position: GoalDropPosition): Promise<void> {
    if (this.arranging || this.saving) return
    const plan = planTreeMove(this.tree, sourceId, targetId, position)
    if (!plan) return
    this.arranging = true
    this.saving = true
    try {
      await this.saveTreeMove(sourceId, plan)
    } finally {
      this.saving = false
    }
  }

  private async saveTreeMove(sourceId: string, plan: TreeMovePlan): Promise<void> {
    if (plan.kind === 'goal') {
      await this.moveGoal(sourceId, plan)
      return
    }
    try {
      const movedPath = sourceId.slice(sourceId.indexOf(':') + 1)
      if (plan.kind === 'project') {
        if (plan.fromGoalPath) {
          await saveProjectGoal(this.app, { projectPath: movedPath, goalPath: plan.goalPath, taskPaths: plan.relinkTaskPaths })
          this.expanded.add(plan.goalPath)
        }
        await saveTreeArrangement(this.app, { movedPath, siblingPaths: plan.siblingPaths })
      } else {
        const { relink, ...arrangement } = plan
        if (relink) {
          await saveTaskLinks(this.app, relink)
          this.expanded.add(relink.projectPath !== null ? projectTreeId(relink.projectPath) : relink.goalPath)
        }
        await saveTreeArrangement(this.app, { movedPath, ...arrangement })
        if (plan.parentTaskPath) this.expanded.add(taskTreeId(plan.parentTaskPath))
      }
    } catch (error) {
      console.warn('[GoalTree] Could not move the row', error)
      new Notice(t('goals.tree.reorderFailed', 'Could not move it.'))
    }
    this.scheduleRefresh()
  }

  private async moveGoal(sourcePath: string, plan: { parentPath: string | null; siblingPaths: string[] }): Promise<void> {
    const folder = getGoalFolderPath(this.plugin.settings)
    if (!folder) return
    const fileAt = (path: string) => {
      const file = this.app.vault.getAbstractFileByPath(path)
      return file instanceof TFile ? file : null
    }
    const goal = fileAt(sourcePath)
    const parent = plan.parentPath ? fileAt(plan.parentPath) : null
    const siblings = plan.siblingPaths.map(fileAt).filter((file): file is TFile => file !== null)
    if (!goal || (plan.parentPath && !parent)) return
    try {
      await new GoalRepository(this.app, folder).move(goal, parent, siblings)
      if (plan.parentPath) this.expanded.add(plan.parentPath)
    } catch (error) {
      console.warn('[GoalTree] Could not move the goal', error)
      new Notice(t('goals.tree.moveFailed', 'Could not move the goal.'))
    }
    this.scheduleRefresh()
  }

  /** "Create goal" with this goal as the parent; the parent opens to show the new one. */
  private createChildGoal(parentPath: string): void {
    openCreateGoal(
      this.plugin,
      () => {
        this.expanded.add(parentPath)
        this.scheduleRefresh()
      },
      { parentPath },
    )
  }

  /** Opens the goal's "Edit" dialog; the tree redraws once it is saved. */
  private editGoal(path: string): void {
    const file = this.app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) return
    openEditGoal(this.plugin, file, () => this.scheduleRefresh())
  }

  private renderLink(row: HTMLElement, text: string, path: string, cls: string): void {
    const link = row.createEl('a', { cls, text, href: '#' })
    link.addEventListener('click', (event) => {
      event.preventDefault()
      const file = this.app.vault.getAbstractFileByPath(path)
      if (file instanceof TFile) void this.app.workspace.getLeaf('tab').openFile(file)
    })
  }
}

function taskNode(task: TreeTaskNode): TreeViewNode<TreeEntry> {
  return { id: taskTreeId(task.path), data: { kind: 'task', task }, children: task.subtasks.map(taskNode) }
}

function findProject(nodes: readonly GoalTreeNode[], path: string): TreeProjectNode | null {
  for (const node of nodes) {
    const found = node.projects.find((project) => project.path === path) ?? findProject(node.children, path)
    if (found) return found
  }
  return null
}

/** How long revealGoal marks the goal's row. */
const REVEAL_MS = 1600

/** The goals from the top down to the one at `path` (itself last), or [] when it is not in the tree. */
function goalChain(nodes: readonly GoalTreeNode[], path: string): GoalTreeNode[] {
  for (const node of nodes) {
    if (node.goal.path === path) return [node]
    const below = goalChain(node.children, path)
    if (below.length > 0) return [node, ...below]
  }
  return []
}


type TaskState = 'todo' | 'in-progress' | 'done'
