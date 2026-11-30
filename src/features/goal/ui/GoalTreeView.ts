import { ItemView, Menu, TFile, setIcon, type WorkspaceLeaf } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_GOAL_TREE, type TaskChutePluginLike } from '@/types'
import { getGoalFolderPath, isGoalFeatureEnabled } from '../GoalConfig'
import { readGoalTreeInputs } from '../GoalTreeData'
import { buildGoalTree, formatSeconds, type GoalTreeNode } from '../GoalTreeModel'
import { openCreateGoal, openEditGoal } from '../registerGoalCommands'
import { goalStatusLabel } from './GoalFormModal'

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
  private renderToken = 0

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
    const schedule = () => this.scheduleRefresh()
    this.registerEvent(this.app.metadataCache.on('changed', schedule))
    this.registerEvent(this.app.vault.on('rename', schedule))
    this.registerEvent(this.app.vault.on('delete', schedule))
    await this.refresh()
  }

  async onClose(): Promise<void> {
    window.clearTimeout(this.refreshTimer)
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
      void this.refresh()
    }, 250)
  }

  async refresh(): Promise<void> {
    const token = ++this.renderToken
    const root = this.contentEl
    const settings = this.plugin.settings
    const folder = getGoalFolderPath(settings)
    if (!isGoalFeatureEnabled(settings) || !folder) {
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
    const inputs = await readGoalTreeInputs(this.app, this.plugin.pathManager, folder, new Date())
    if (token !== this.renderToken) return
    const tree = buildGoalTree(inputs)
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
    root.createDiv({
      cls: 'goal-tree-view__period',
      text: t('goals.tree.period', 'Time spent: this month'),
    })
    const list = root.createDiv({ cls: 'goal-tree', attr: { role: 'tree' } })
    tree.forEach((node) => this.renderGoal(list, node, 0))
  }

  private renderHeader(root: HTMLElement, canCreate: boolean): void {
    const header = root.createDiv({ cls: 'goal-tree-view__header' })
    header.createEl('h2', { cls: 'goal-tree-view__title', text: t('goals.tree.title', 'Goals') })
    if (!canCreate) return
    const button = header.createEl('button', {
      cls: 'mod-cta goal-tree-view__create',
      text: t('goals.tree.create', 'Create goal'),
      attr: { type: 'button' },
    })
    button.addEventListener('click', () => {
      openCreateGoal(this.plugin, () => this.scheduleRefresh())
    })
  }

  private renderGoal(parent: HTMLElement, node: GoalTreeNode, depth: number): void {
    const { goal } = node
    const hasBody = node.children.length + node.projects.length + node.tasks.length > 0
    const open = hasBody && this.expanded.has(goal.path)
    const item = parent.createDiv({
      cls: 'goal-tree__item',
      attr: { role: 'treeitem', 'aria-expanded': hasBody ? String(open) : null, 'data-goal-path': goal.path },
    })
    const row = item.createDiv({ cls: 'goal-tree__row goal-tree__row--goal' })
    row.style.setProperty('--goal-tree-depth', String(depth))
    const toggle = row.createEl('button', {
      cls: 'clickable-icon goal-tree__toggle',
      text: hasBody ? (open ? '▾' : '▸') : '',
      attr: {
        type: 'button',
        'aria-label': open ? t('goals.tree.collapse', 'Collapse') : t('goals.tree.expand', 'Expand'),
      },
    })
    toggle.disabled = !hasBody
    toggle.addEventListener('click', () => {
      if (open) this.expanded.delete(goal.path)
      else this.expanded.add(goal.path)
      void this.refresh()
    })
    this.renderLink(row, `🎯 ${goal.name}`, goal.path, 'goal-tree__name')
    row.createSpan({
      cls: `goal-tree__status is-${goal.status}`,
      text: goalStatusLabel(goal.status),
    })
    if (goal.due) {
      row.createSpan({ cls: 'goal-tree__due', text: t('goals.tree.due', 'Due {date}', { date: goal.due }) })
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
    const stats = row.createSpan({ cls: 'goal-tree__stats' })
    stats.createSpan({
      text: `📁 ${node.totals.projects}`,
      attr: { title: t('goals.tree.projectCount', 'Projects') },
    })
    stats.createSpan({
      text: `📝 ${node.totals.tasks}`,
      attr: { title: t('goals.tree.taskCount', 'Tasks') },
    })
    stats.createSpan({
      text: `⏱ ${formatSeconds(node.totals.seconds)}`,
      attr: { title: t('goals.tree.timeSpent', 'Time spent this month') },
    })

    const addChild = row.createEl('button', {
      cls: 'clickable-icon goal-tree__add-child',
      attr: {
        type: 'button',
        'aria-label': t('goals.tree.addChild', 'Create a goal under "{name}"', { name: goal.name }),
      },
    })
    setIcon(addChild, 'plus')
    addChild.addEventListener('click', (event) => {
      event.stopPropagation()
      this.createChildGoal(goal.path)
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

    if (!open) return
    const body = item.createDiv({ cls: 'goal-tree__body', attr: { role: 'group' } })
    node.children.forEach((child) => this.renderGoal(body, child, depth + 1))
    for (const project of node.projects) {
      const projectRow = body.createDiv({ cls: 'goal-tree__row goal-tree__row--project' })
      projectRow.style.setProperty('--goal-tree-depth', String(depth + 1))
      projectRow.createSpan({ cls: 'goal-tree__spacer' })
      this.renderLink(projectRow, `📁 ${project.name}`, project.path, 'goal-tree__name')
      projectRow.createSpan({ cls: 'goal-tree__status', text: projectStatusLabel(project.status) })
    }
    for (const task of node.tasks) {
      const taskRow = body.createDiv({ cls: 'goal-tree__row goal-tree__row--task' })
      taskRow.style.setProperty('--goal-tree-depth', String(depth + 1))
      taskRow.createSpan({ cls: 'goal-tree__spacer' })
      this.renderLink(taskRow, `📝 ${task.name}`, task.path, 'goal-tree__name')
      if (task.isToday) taskRow.createSpan({ cls: 'goal-tree__today', text: t('goals.tree.today', 'Today') })
      if (task.goalSource === 'project') {
        taskRow.createSpan({
          cls: 'goal-tree__inherited',
          text: t('goals.tree.viaProject', 'Via project'),
        })
      }
    }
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
