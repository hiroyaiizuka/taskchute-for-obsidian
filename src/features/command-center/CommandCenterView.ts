import { ItemView, Platform, TFile, setIcon, type WorkspaceLeaf } from 'obsidian'
import { t } from '@/i18n'
import {
  VIEW_TYPE_COMMAND_CENTER,
  VIEW_TYPE_GOAL_TREE,
  VIEW_TYPE_TASKCHUTE,
  type TaskChutePluginLike,
} from '@/types'
import { viewIconId } from '@/ui/viewIcons'
import { createScreenMenuButton } from '@/ui/navigation/screenMenu'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { AiRunPaneController, type AiRunPaneManagerLike } from '@/features/ai-task/ui/AiRunPaneController'
import { createTerminalViewAdapter } from '@/features/ai-task/ui/TerminalViewAdapter'
import { isAiTaskFeatureAvailable } from '@/features/ai-task/availability'
import type { AiRunRecord } from '@/features/ai-task/types'
import { ProjectBoardService } from '@/services/projects'
import { ProjectInstructionsStore, aiRoomsRoot } from '@/features/project/instructions/ProjectInstructionsStore'
import { projectName } from '@/features/project/projectName'
import { isGoalFeatureEnabled } from '@/features/goal/GoalConfig'
import { ItemsInbox } from '@/features/bot/ItemsInbox'
import { itemsFolderPath } from '@/features/bot/aiPaths'
import { buildNavGroups, runDot, type NavGroup, type NavProjectInput } from './navModel'
import { switchScreen } from './screenSwitch'
import { renderScreenArrow } from './ui/CommandCenterButton'
import { startProjectAi, type ProjectRef } from './projectAi'
import { pickProjectForAi } from './ui/ProjectPickerModal'
import { commandCenterSlots, type CenterSlotContext } from './centerSlots'

export type CommandCenterSelection =
  | { kind: 'bot'; id: string }
  | { kind: 'project'; path: string }
  | { kind: 'ai'; runId: string }

type Manager = AiRunPaneManagerLike & {
  getRuns(): AiRunRecord[]
}

const SELECTION_KEY = 'taskchute-plus.command-center.selection'
const COLLAPSED_KEY = 'taskchute-plus.command-center.collapsed'

type StorageApp = {
  saveLocalStorage?: (key: string, data: unknown) => void
  loadLocalStorage?: (key: string) => unknown
}

/**
 * LEV-505: the command center — the middle screen between today's list
 * (below) and the tree (above). Left: Bots, then Projects with the AIs that
 * work for each (LEV-434). Middle: what is chosen — a bot's home (LEV-502),
 * a project's workspace (LEV-424), or an AI's terminal. The middle is a slot:
 * each kind draws itself through `centerSlots`, so the terminal can later be
 * swapped for a chat UI (LEV-508 Step B) without touching the frame.
 */
export class CommandCenterView extends ItemView {
  private navEl: HTMLElement | null = null
  private centerEl: HTMLElement | null = null
  private crumbEl: HTMLElement | null = null
  private slotEl: HTMLElement | null = null
  private aiEl: HTMLElement | null = null
  private aiPane: AiRunPaneController | null = null
  private selection: CommandCenterSelection | null = null
  private collapsed = new Set<string>()
  private readonly disposers = new Set<() => void>()
  private refreshTimer = 0
  private unsubscribeManager: (() => void) | null = null
  private closed = true

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: TaskChutePluginLike & { aiTaskManager?: unknown },
  ) {
    super(leaf)
  }

  getViewType(): string {
    return VIEW_TYPE_COMMAND_CENTER
  }

  getDisplayText(): string {
    return t('commandCenter.title', 'Command center')
  }

  getIcon(): string {
    return viewIconId('command')
  }

  async onOpen(): Promise<void> {
    this.closed = false
    this.containerEl.addClass('tc-command-center')
    this.contentEl.empty()
    const storage = this.app as unknown as StorageApp
    const stored = storage.loadLocalStorage?.(COLLAPSED_KEY)
    if (Array.isArray(stored)) this.collapsed = new Set(stored.filter((v): v is string => typeof v === 'string'))
    this.selection = readSelection(storage.loadLocalStorage?.(SELECTION_KEY))

    this.renderHeader()
    const body = this.contentEl.createDiv({ cls: 'tc-cc__body' })
    this.navEl = body.createEl('nav', { cls: 'tc-cc__nav', attr: { 'aria-label': t('commandCenter.title', 'Command center') } })
    this.centerEl = body.createDiv({ cls: 'tc-cc__center' })
    this.crumbEl = this.centerEl.createDiv({ cls: 'tc-cc__crumb' })
    this.slotEl = this.centerEl.createDiv({ cls: 'tc-cc__slot' })
    this.aiEl = this.centerEl.createDiv({ cls: 'ai-pane-container tc-cc__ai' })

    const schedule = () => this.scheduleRefresh()
    this.registerEvent(this.app.metadataCache.on('changed', schedule))
    this.registerEvent(this.app.vault.on('delete', schedule))
    this.registerEvent(this.app.vault.on('rename', schedule))
    this.watchManager()
    this.app.workspace.onLayoutReady(() => this.refresh())
    this.refresh()
    await Promise.resolve()
  }

  async onClose(): Promise<void> {
    this.closed = true
    window.clearTimeout(this.refreshTimer)
    this.unsubscribeManager?.()
    this.unsubscribeManager = null
    this.aiPane?.unmount()
    this.aiPane = null
    for (const dispose of [...this.disposers]) dispose()
    this.disposers.clear()
    this.contentEl.empty()
    await Promise.resolve()
  }

  /** AI turned on or off (or Pro changed) while the screen is open. */
  onAiTaskSettingsChanged(): void {
    if (!this.manager() && this.aiPane) {
      this.aiPane.unmount()
      this.aiPane = null
    }
    this.watchManager()
    this.refresh()
  }

  /** Shows a run in the middle (used by flows that start an AI from elsewhere). */
  showAgentRun(runId: string): void {
    this.select({ kind: 'ai', runId })
  }

  /** × on a finished session's tab without a dialog; false when this view does not show it. */
  closeFinishedAiRunTab(runId: string): boolean {
    return this.aiPane?.closeFinishedRun(runId) ?? false
  }

  select(selection: CommandCenterSelection): void {
    this.selection = selection
    ;(this.app as unknown as StorageApp).saveLocalStorage?.(SELECTION_KEY, selection)
    this.refresh()
  }

  // -------------------------------------------------------------- header

  private renderHeader(): void {
    const header = this.contentEl.createDiv({ cls: 'tc-cc__header' })
    const heading = header.createDiv({ cls: 'taskchute-screen-heading' })
    createScreenMenuButton(heading, this.plugin, null)
    heading.createEl('h2', { cls: 'tc-cc__title', text: t('commandCenter.title', 'Command center') })
    const actions = header.createDiv({ cls: 'tc-cc__actions' })
    renderScreenArrow(actions, 'down', () => void switchScreen(this.app, this.leaf, VIEW_TYPE_TASKCHUTE))
    if (isGoalFeatureEnabled(this.plugin.settings)) {
      renderScreenArrow(actions, 'up', () => void switchScreen(this.app, this.leaf, VIEW_TYPE_GOAL_TREE))
    }
    if (Platform.isDesktop) {
      const add = actions.createEl('button', {
        cls: 'tc-screen-button tc-cc__new-ai',
        attr: { type: 'button', title: t('commandCenter.newAi', 'Start AI'), 'aria-label': t('commandCenter.newAi', 'Start AI'), 'data-testid': 'tc-cc-new-ai' },
      })
      setIcon(add, 'plus')
      add.addEventListener('click', (event) => {
        event.preventDefault()
        void this.startAiWithPicker()
      })
    }
  }

  // -------------------------------------------------------------- data

  private manager(): Manager | null {
    const manager = this.plugin.aiTaskManager as Partial<Manager> | undefined
    return manager && typeof manager.getRuns === 'function' && isAiTaskFeatureAvailable(this.plugin)
      ? (manager as Manager)
      : null
  }

  private watchManager(): void {
    this.unsubscribeManager?.()
    this.unsubscribeManager = null
    const manager = this.manager()
    if (!manager) return
    // A run reports every output chunk; only a new run, status or name changes the list.
    const seen = new Map<string, string>()
    this.unsubscribeManager = manager.onChange((record) => {
      const key = `${record.status}|${record.taskName}|${record.terminalLabel ?? ''}|${record.viewClosed ? 1 : 0}`
      if (seen.get(record.id) === key) return
      seen.set(record.id, key)
      this.scheduleRefresh()
    })
  }

  projects(): NavProjectInput[] {
    let items
    try {
      items = new ProjectBoardService(this.plugin).loadProjectItems()
    } catch {
      return []
    }
    const store = new ProjectInstructionsStore(this.app, aiRoomsRoot(this.plugin.pathManager))
    const prefix = this.plugin.settings.projectTitlePrefix ?? ''
    return items.map((item) => ({
      path: item.path,
      name: projectName(item.file.basename, item.frontmatter, prefix),
      hasInstructions: store.hasInstructions(item.file),
      status: item.status,
      order: item.order,
    }))
  }

  private groups(): NavGroup[] {
    return buildNavGroups(this.projects(), this.manager()?.getRuns() ?? [])
  }

  private scheduleRefresh(): void {
    if (this.closed) return
    window.clearTimeout(this.refreshTimer)
    this.refreshTimer = window.setTimeout(() => this.refresh(), 150)
  }

  // -------------------------------------------------------------- drawing

  refresh(): void {
    if (this.closed || !this.navEl) return
    const groups = this.groups()
    this.renderNav(groups)
    this.renderCenter(groups)
  }

  private renderNav(groups: NavGroup[]): void {
    const nav = this.navEl
    if (!nav) return
    const scroll = nav.scrollTop
    nav.empty()

    // Bots (LEV-502). The inbox's open items for the manager show on its row.
    nav.createDiv({ cls: 'tc-cc__section', text: t('commandCenter.bots', 'Bots') })
    const inbox = new ItemsInbox(this.app, () => itemsFolderPath(this.plugin.pathManager))
    const waiting = inbox.list().filter((item) => item.status === 'needs_you' && (item.bot ?? 'manager') === 'manager').length
    const bot = this.navItem(nav, '🤖', t('bot.manager.name', 'Manager'), { kind: 'bot', id: 'manager' }, 'tc-cc__item--bot')
    if (waiting > 0) bot.createSpan({ cls: 'tc-badge', text: String(waiting) })

    // Projects → AIs (LEV-434).
    nav.createDiv({ cls: 'tc-cc__section', text: t('commandCenter.projects', 'Projects') })
    if (groups.length === 0) {
      nav.createDiv({ cls: 'tc-cc__hint', text: t('commandCenter.noProjectsFolder', 'Set the projects folder in the settings to see projects here.') })
    }
    for (const group of groups) this.renderGroup(nav, group)
    nav.scrollTop = scroll
  }

  private renderGroup(nav: HTMLElement, group: NavGroup): void {
    const key = group.project?.path ?? '(none)'
    const isCollapsed = this.collapsed.has(key)
    const wrap = nav.createDiv({ cls: 'tc-cc__group', attr: { 'data-project': key } })
    const row = group.project
      ? this.navItem(wrap, '📁', group.project.name, { kind: 'project', path: group.project.path }, 'tc-cc__item--project')
      : wrap.createDiv({ cls: 'tc-cc__item tc-cc__item--project tc-cc__item--none' })
    if (!group.project) {
      row.createSpan({ cls: 'tc-cc__emoji', text: '📁' })
      row.createSpan({ cls: 'tc-cc__label', text: t('commandCenter.noProject', 'No project') })
    }
    // The chevron folds the AIs away; it is the first thing in the row.
    if (group.runs.length > 0) {
      const chevron = createDiv({
        cls: 'tc-cc__chevron clickable-icon',
        attr: { role: 'button', 'aria-label': isCollapsed ? t('commandCenter.expand', 'Expand') : t('commandCenter.collapse', 'Collapse') },
      })
      setIcon(chevron, isCollapsed ? 'chevron-right' : 'chevron-down')
      row.prepend(chevron)
      chevron.addEventListener('click', (event) => {
        event.stopPropagation()
        if (this.collapsed.has(key)) this.collapsed.delete(key)
        else this.collapsed.add(key)
        ;(this.app as unknown as StorageApp).saveLocalStorage?.(COLLAPSED_KEY, [...this.collapsed])
        this.refresh()
      })
    } else {
      row.prepend(createDiv({ cls: 'tc-cc__chevron is-empty' }))
    }
    if (group.project?.hasInstructions) {
      row.createSpan({ cls: 'tc-cc__mark', text: t('commandCenter.instructionsMark', 'Instructions') })
    }
    if (group.project && Platform.isDesktop && this.manager()) {
      const project = group.project
      const plus = row.createSpan({
        cls: 'tc-cc__plus clickable-icon',
        attr: { role: 'button', 'aria-label': t('commandCenter.startInProject', 'Start AI in this project'), title: t('commandCenter.startInProject', 'Start AI in this project'), 'data-testid': 'tc-cc-project-plus' },
      })
      setIcon(plus, 'plus')
      plus.addEventListener('click', (event) => {
        event.stopPropagation()
        void this.startAiIn({ path: project.path, name: project.name })
      })
    }
    if (isCollapsed) return
    for (const run of group.runs) {
      const item = this.navItem(wrap, '', run.host === 'shell' ? run.terminalLabel?.trim() || run.taskName : run.taskName, { kind: 'ai', runId: run.id }, 'tc-cc__item--ai')
      item.setAttribute('data-run-id', run.id)
      const dot = createSpan({ cls: `tc-cc__dot is-${runDot(run.status)}` })
      item.prepend(dot)
    }
  }

  private navItem(
    parent: HTMLElement,
    emoji: string,
    label: string,
    target: CommandCenterSelection,
    cls: string,
  ): HTMLElement {
    const item = parent.createDiv({ cls: `tc-cc__item ${cls}`, attr: { role: 'button', tabindex: '0' } })
    if (sameSelection(this.selection, target)) item.addClass('is-selected')
    if (emoji) item.createSpan({ cls: 'tc-cc__emoji', text: emoji })
    item.createSpan({ cls: 'tc-cc__label', text: label })
    const go = () => this.select(target)
    item.addEventListener('click', go)
    item.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        go()
      }
    })
    return item
  }

  private renderCenter(groups: NavGroup[]): void {
    const slot = this.slotEl
    const crumb = this.crumbEl
    const aiEl = this.aiEl
    if (!slot || !crumb || !aiEl) return
    const selection = this.validSelection(groups)
    const showsAi = selection?.kind === 'ai'
    this.centerEl?.toggleClass('shows-ai', showsAi)
    crumb.empty()

    if (selection?.kind === 'ai') {
      const run = this.manager()?.getRun(selection.runId)
      if (run) this.renderAiCrumb(crumb, run)
      slot.empty()
      const pane = this.mountAiPane()
      pane?.openRun(selection.runId)
      return
    }

    const ctx: CenterSlotContext = {
      plugin: this.plugin,
      app: this.app,
      view: this,
      startAiIn: (project) => this.startAiIn(project),
      openRun: (runId) => this.select({ kind: 'ai', runId }),
      runsFor: (projectPath) =>
        groups.find((g) => g.project?.path === projectPath)?.runs ?? [],
      registerDisposer: (dispose) => this.disposers.add(dispose),
    }
    if (selection?.kind === 'project') {
      const file = this.app.vault.getAbstractFileByPath(selection.path)
      const project = groups.find((g) => g.project?.path === selection.path)?.project
      if (file instanceof TFile && project) {
        void commandCenterSlots.project(slot, ctx, { file, project })
        return
      }
    }
    if (selection?.kind === 'bot') {
      void commandCenterSlots.bot(slot, ctx, selection.id)
      return
    }
    slot.empty()
    slot.createDiv({ cls: 'tc-cc__empty', text: t('commandCenter.empty', 'Choose a bot, a project or an AI on the left.') })
  }

  /** "Project › AI", and whether the instructions (and the memory) went with the first message. */
  private renderAiCrumb(crumb: HTMLElement, run: AiRunRecord): void {
    const path = crumb.createDiv({ cls: 'tc-cc__crumb-path', attr: { 'data-testid': 'tc-cc-crumb' } })
    path.createSpan({ text: `📁 ${run.projectName ?? t('commandCenter.noProject', 'No project')}` })
    path.createSpan({ cls: 'tc-cc__crumb-sep', text: '›' })
    path.createSpan({ text: run.host === 'shell' ? run.terminalLabel?.trim() || run.taskName : run.taskName })
    if (run.promptInstructionsNote) {
      crumb.createSpan({ cls: 'tc-cc__given', text: `✓ ${t('commandCenter.instructionsSent', 'Instructions given')}` })
    }
    if (run.promptMemoryNote) {
      crumb.createSpan({ cls: 'tc-cc__given', text: `✓ ${t('commandCenter.memorySent', 'Memory given')}` })
    }
  }

  /** A selection whose target is gone falls back to the manager bot. */
  private validSelection(groups: NavGroup[]): CommandCenterSelection | null {
    const s = this.selection
    if (!s) return { kind: 'bot', id: 'manager' }
    if (s.kind === 'ai' && !this.manager()?.getRun(s.runId)) return { kind: 'bot', id: 'manager' }
    if (s.kind === 'project' && !groups.some((g) => g.project?.path === s.path)) return { kind: 'bot', id: 'manager' }
    return s
  }

  private mountAiPane(): AiRunPaneController | null {
    if (this.aiPane) return this.aiPane
    const manager = this.manager()
    if (!manager || !this.aiEl) return null
    const app = this.app as unknown as StorageApp
    const full = manager as Manager & { getTerminalWindowsPty?: () => unknown }
    this.aiPane = new AiRunPaneController({
      tv: (key, fallback, vars) => t(`taskChuteView.${key}`, fallback, vars),
      manager,
      createTerminalAdapter: () =>
        createTerminalViewAdapter({ windowsPty: full.getTerminalWindowsPty?.() as never }),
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
    this.aiPane.mount(this.aiEl)
    return this.aiPane
  }

  // -------------------------------------------------------------- starting AIs

  private async startAiIn(project: ProjectRef): Promise<void> {
    const record = await startProjectAi(this.plugin, project, commandCenterSlots.memoryReader?.(this.plugin))
    if (record) this.select({ kind: 'ai', runId: record.id })
  }

  /** LEV-434 (C): the + at the top right asks which project first. */
  private async startAiWithPicker(): Promise<void> {
    const choice = await pickProjectForAi(this.plugin, this.projects())
    if (!choice) return
    await this.startAiIn(choice)
  }
}

function sameSelection(a: CommandCenterSelection | null, b: CommandCenterSelection): boolean {
  if (!a || a.kind !== b.kind) return false
  if (a.kind === 'bot' && b.kind === 'bot') return a.id === b.id
  if (a.kind === 'project' && b.kind === 'project') return a.path === b.path
  if (a.kind === 'ai' && b.kind === 'ai') return a.runId === b.runId
  return false
}

function readSelection(raw: unknown): CommandCenterSelection | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.kind === 'bot' && typeof r.id === 'string') return { kind: 'bot', id: r.id }
  if (r.kind === 'project' && typeof r.path === 'string') return { kind: 'project', path: r.path }
  if (r.kind === 'ai' && typeof r.runId === 'string') return { kind: 'ai', runId: r.runId }
  return null
}
