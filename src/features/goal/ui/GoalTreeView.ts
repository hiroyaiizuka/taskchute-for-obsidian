import { ItemView, Menu, Notice, Platform, TFile, setIcon, type WorkspaceLeaf } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_GOAL_TREE, type TaskChutePluginLike } from '@/types'
import { getGoalFolderPath, isGoalFeatureEnabled } from '../GoalConfig'
import { GoalRepository } from '../GoalRepository'
import { readGoalTreeInputs } from '../GoalTreeData'
import { canDropGoal, planGoalMove, type GoalDropPosition } from '../GoalTreeMove'
import { buildGoalTree, formatDue, type GoalTreeNode } from '../GoalTreeModel'

type TreeEntry =
  | { kind: 'goal'; node: GoalTreeNode }
  | { kind: 'project'; project: GoalTreeNode['projects'][number] }
  | { kind: 'task'; task: GoalTreeNode['tasks'][number] }
import { openCreateGoal, openEditGoal } from '../registerGoalCommands'
import {
  brainstormUnavailableReason,
  offerProForBrainstorm,
  startGoalBrainstorm,
  type GoalSessionMode,
} from '../goalBrainstorm'
import { goalTemplateHeadings } from '../registerGoalCommands'
import { AiRunPaneController } from '@/features/ai-task/ui/AiRunPaneController'
import { createTerminalViewAdapter } from '@/features/ai-task/ui/TerminalViewAdapter'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { goalStatusLabel } from './GoalFormModal'
import { GoalTreePointerDrag } from './GoalTreePointerDrag'
import { renderTreeView, type TreeViewNode } from '@/ui/components/tree/TreeView'

/**
 * The goal tree (LEV-426): from the top-level goals down to today's tasks on
 * one screen. Opening a goal lists its child goals, its projects with their
 * status (the "portfolio" view) and its tasks. Every row opens its note.
 */
export class GoalTreeView extends ItemView {
  /** Goals opened by the user, kept while the view lives. */
  private readonly expanded = new Set<string>()
  private initialized = false
  private refreshTimer = 0
  /** The tree as last drawn; drops are planned against it. */
  private tree: GoalTreeNode[] = []
  /** The tree's own area; refresh() redraws only this, never the terminal below. */
  private treeEl: HTMLElement | null = null
  /** "Refine goal" sessions open in a terminal under the tree (LEV-433). */
  private aiPaneEl: HTMLElement | null = null
  private aiPane: AiRunPaneController | null = null
  private readonly disposers = new Set<() => void>()
  private readonly drag = new GoalTreePointerDrag({
    canDrop: (source, target) => canDropGoal(this.tree, source, target),
    onDrop: (source, target, position) => {
      void this.moveGoal(source, target, position)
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
    return t('goals.tree.title', 'Goals')
  }

  getIcon(): string {
    return 'target'
  }

  async onOpen(): Promise<void> {
    this.containerEl.addClass('goal-tree-view')
    this.contentEl.empty()
    this.treeEl = this.contentEl.createDiv({ cls: 'goal-tree-view__tree' })
    this.aiPaneEl = this.contentEl.createDiv({ cls: 'ai-pane-container goal-tree-view__ai-pane' })
    const schedule = () => this.scheduleRefresh()
    this.registerEvent(this.app.metadataCache.on('changed', schedule))
    this.registerEvent(this.app.vault.on('rename', schedule))
    this.registerEvent(this.app.vault.on('delete', schedule))
    this.refresh()
    await Promise.resolve()
  }

  async onClose(): Promise<void> {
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

  /** Shows a session (startGoalBrainstorm) in the terminal under the tree. */
  showAgentRun(runId: string): void {
    this.mountAiPane()?.openRun(runId)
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

  /** "Advance" or "Brainstorm" one goal: the Pro dialog without a license, else the session. */
  private startGoalSession(path: string, mode: GoalSessionMode): void {
    if (offerProForBrainstorm(this.plugin)) return
    const file = this.app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) return
    void startGoalBrainstorm(this.plugin, file, goalTemplateHeadings(), mode)
  }

  /** Each row's 🤖: "Advance with AI" above "Brainstorm with AI". */
  private showAiMenu(button: HTMLElement, path: string): void {
    // Like the + menu: shown but not selectable where AI can't run, with why.
    // Read now, so a setting changed while the tree is open counts.
    const reason = brainstormUnavailableReason(this.plugin)
    const items: { mode: GoalSessionMode; label: string; icon: string }[] = [
      { mode: 'advance', label: t('goals.advance.menu', 'Advance with AI'), icon: 'play' },
      { mode: 'brainstorm', label: t('goals.brainstorm.menu', 'Brainstorm with AI'), icon: 'messages-square' },
    ]
    const menu = new Menu()
    for (const item of items) {
      menu.addItem((menuItem) =>
        menuItem
          .setTitle(reason ? `${item.label} — ${reason}` : item.label)
          .setIcon(item.icon)
          .setDisabled(reason !== null)
          .onClick(() => this.startGoalSession(path, item.mode)),
      )
    }
    const rect = button.getBoundingClientRect()
    menu.showAtPosition({ x: rect.right, y: rect.bottom + 4, left: true }, button.doc)
  }

  /** "Create goal ▾" and each row's +: by yourself, or by brainstorming with AI. */
  private showCreateMenu(button: HTMLElement, parentPath?: string): void {
    // A new child opens its parent, so it is seen right away.
    const onCreated = () => {
      if (parentPath) this.expanded.add(parentPath)
      this.scheduleRefresh()
    }
    const menu = new Menu()
    menu.addItem((item) =>
      item
        .setTitle(t('goals.tree.createSelf', 'Create it yourself'))
        .setIcon('pencil')
        .onClick(() => (parentPath ? this.createChildGoal(parentPath) : openCreateGoal(this.plugin, onCreated))),
    )
    const reason = brainstormUnavailableReason(this.plugin)
    menu.addItem((item) => {
      item
        .setTitle(
          reason
            ? `${t('goals.tree.createWithAi', 'Brainstorm it with AI')} — ${reason}`
            : t('goals.tree.createWithAi', 'Brainstorm it with AI'),
        )
        .setIcon('bot')
        .setDisabled(reason !== null)
        .onClick(() => openCreateGoal(this.plugin, onCreated, { parentPath, withAi: true }))
    })
    const rect = button.getBoundingClientRect()
    // Right edges lined up: the buttons sit at the right of their rows.
    menu.showAtPosition({ x: rect.right, y: rect.bottom + 4, left: true }, button.doc)
  }

  refresh(): void {
    const root = this.treeEl ?? this.contentEl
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
    const inputs = readGoalTreeInputs(this.app, this.plugin.pathManager, folder, new Date())
    const tree = buildGoalTree(inputs)
    this.drag.cancel()
    this.tree = tree
    if (!this.initialized) {
      // First look: the top-level goals are open.
      tree.forEach((node) => this.expanded.add(node.goal.path))
      this.initialized = true
    }
    root.empty()
    this.renderHeader(root, true)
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
      nodes: tree.map((node) => this.toTreeNode(node)),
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
        else if (entry.data.kind === 'project') this.renderProjectRow(row, entry.data.project)
        else this.renderTaskRow(row, entry.data.task)
      },
    })
  }

  private renderHeader(root: HTMLElement, canCreate: boolean): void {
    const header = root.createDiv({ cls: 'goal-tree-view__header' })
    header.createEl('h2', { cls: 'goal-tree-view__title', text: t('goals.tree.title', 'Goals') })
    if (!canCreate) return
    // "Create goal ▾": by yourself, or by brainstorming with AI (LEV-433).
    const button = header.createEl('button', {
      cls: 'mod-cta goal-tree-view__create',
      attr: { type: 'button', 'aria-haspopup': 'menu' },
    })
    button.createSpan({ text: t('goals.tree.create', 'Create goal') })
    setIcon(button.createSpan({ cls: 'goal-tree-view__create-caret' }), 'chevron-down')
    button.addEventListener('click', (event) => {
      event.preventDefault()
      this.showCreateMenu(button)
    })
  }

  /** A goal opens to its child goals, then its projects, then its tasks. */
  private toTreeNode(node: GoalTreeNode): TreeViewNode<TreeEntry> {
    return {
      id: node.goal.path,
      data: { kind: 'goal', node },
      children: [
        ...node.children.map((child) => this.toTreeNode(child)),
        ...node.projects.map((project) => ({
          id: `project:${project.path}`,
          data: { kind: 'project' as const, project },
          children: [],
        })),
        ...node.tasks.map((task) => ({ id: `task:${task.path}`, data: { kind: 'task' as const, task }, children: [] })),
      ],
    }
  }

  private renderGoalRow(row: HTMLElement, node: GoalTreeNode): void {
    const { goal } = node
    // Desktop drags the row itself; a touch screen needs a grip, or the drag would take the scroll.
    let grip: HTMLElement | undefined
    if (Platform.isMobile) {
      grip = row.createSpan({
        cls: 'goal-tree__grip',
        attr: { 'aria-label': t('goals.tree.dragHandle', 'Drag to reorder, or onto a goal to move under it') },
      })
      setIcon(grip, 'grip-vertical')
    }
    this.drag.attach(row, goal.path, grip)
    this.renderLink(row, `🎯 ${goal.name}`, goal.path, 'goal-tree__name')
    row.createSpan({
      cls: `goal-tree__status is-${goal.status}`,
      text: goalStatusLabel(goal.status),
    })
    // Always there, empty without a date, so the states line up down the tree.
    const due = row.createSpan({ cls: 'goal-tree__due' })
    if (goal.due) {
      due.setText(t('goals.tree.due', 'Due {date}', { date: formatDue(goal.due, new Date()) }))
      due.setAttr('title', goal.due)
    }
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault()
      const menu = new Menu()
      menu.addItem((menuItem) =>
        menuItem
          .setTitle(t('goals.edit.menu', 'Edit goal'))
          .setIcon('pencil')
          .onClick(() => this.editGoal(goal.path)),
      )
      menu.addItem((menuItem) =>
        menuItem
          .setTitle(t('goals.tree.addChildMenu', 'Create a goal under this one'))
          .setIcon('plus')
          .onClick(() => this.createChildGoal(goal.path)),
      )
      menu.showAtMouseEvent(event)
    })
    // 🤖 on the row, not the right-click menu: working on a goal with AI is
    // seen, not hidden. It opens "Advance with AI" above "Brainstorm with AI".
    const ai = row.createEl('button', {
      cls: 'clickable-icon goal-tree__ai',
      attr: {
        type: 'button',
        'aria-label': t('goals.tree.aiButton', 'Work on "{name}" with AI', { name: goal.name }),
        'aria-haspopup': 'menu',
      },
    })
    setIcon(ai, 'bot')
    ai.addEventListener('click', (event) => {
      event.stopPropagation()
      this.showAiMenu(ai, goal.path)
    })
    const addChild = row.createEl('button', {
      cls: 'clickable-icon goal-tree__add-child',
      attr: {
        type: 'button',
        'aria-label': t('goals.tree.addChild', 'Create a goal under "{name}"', { name: goal.name }),
        'aria-haspopup': 'menu',
      },
    })
    setIcon(addChild, 'plus')
    addChild.addEventListener('click', (event) => {
      event.stopPropagation()
      this.showCreateMenu(addChild, goal.path)
    })
    const edit = row.createEl('button', {
      cls: 'clickable-icon goal-tree__edit',
      attr: {
        type: 'button',
        'aria-label': t('goals.edit.button', 'Edit parent, status and due date'),
      },
    })
    setIcon(edit, 'pencil')
    edit.addEventListener('click', (event) => {
      event.stopPropagation()
      this.editGoal(goal.path)
    })

  }

  private renderProjectRow(row: HTMLElement, project: GoalTreeNode['projects'][number]): void {
    this.renderLink(row, `📁 ${project.name}`, project.path, 'goal-tree__name')
    row.createSpan({ cls: 'goal-tree__status', text: projectStatusLabel(project.status) })
  }

  private renderTaskRow(row: HTMLElement, task: GoalTreeNode['tasks'][number]): void {
    this.renderLink(row, `📝 ${task.name}`, task.path, 'goal-tree__name')
    if (task.isToday) row.createSpan({ cls: 'goal-tree__today', text: t('goals.tree.today', 'Today') })
    if (task.goalSource === 'project') {
      row.createSpan({
        cls: 'goal-tree__inherited',
        text: t('goals.tree.viaProject', 'Via project'),
      })
    }
  }

  /** Saves a drop: the goal's new parent and its place among its new siblings. */
  private async moveGoal(sourcePath: string, targetPath: string, position: GoalDropPosition): Promise<void> {
    const folder = getGoalFolderPath(this.plugin.settings)
    const plan = planGoalMove(this.tree, sourcePath, targetPath, position)
    if (!folder || !plan) return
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

function projectStatusLabel(status: string): string {
  const normalized = status.trim().toLowerCase().replace(/[\s_]+/g, '-')
  if (normalized === 'done' || normalized === 'completed') return goalStatusLabel('done')
  if (normalized === 'in-progress') return goalStatusLabel('in-progress')
  return goalStatusLabel('todo')
}
