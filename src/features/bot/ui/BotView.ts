import { ItemView, Menu, Notice, setIcon, type TFile, type ViewStateResult, type WorkspaceLeaf } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_BOT } from '@/types'
import { isAiTaskFeatureAvailable, isAiTaskLicensed } from '@/features/ai-task/availability'
import { mountProjectThreadPanel } from '@/features/coordinator/projectThreadPanel'
import type { ChatView, OnlyBot, FixedThread } from '@/features/ai-task/ui/chat/ChatView'
import { chatScreenChanged, type ChatScope } from '@/features/ai-task/chat/chatScreen'
import { iconButton, textButton } from '@/features/ai-task/ui/chat/chatDom'
import { openMenuAt } from '@/features/ai-task/ui/chat/chatPicker'
import { trashIsRecoverable } from '@/features/goal/ui/trashWording'
import { createTodayTask } from '@/features/project/addProjectTask'
import { openCreateProject } from '@/features/project/createProjectFromDialog'
import { confirmAndDeleteProject } from '@/features/project/deleteProject'
import { projectDisplayName } from '@/features/project/instructions/openProjectInstructionsEditor'
import {
  listOpenProjects,
  syncPinnedProjectsOnDelete,
} from '@/features/project/openProjects'
import {
  bindProjectMove, hiddenProjects, onProjectPinsChanged, orderedProjects, projectMenu, setProjectHidden,
} from '@/features/project/projectMenuActions'
import { projectOrder } from '@/features/project/projectOrder'
import { ProjectView, type ProjectShowOptions } from '@/features/project/ui/ProjectView'
import { createNameModal } from '@/ui/components/NameModal'
import { createResizeHandle } from '@/ui/components/resizeHandle'
import { showUndoNotice } from '@/ui/components/undoNotice'
import { createIconSpan } from '@/ui/icons'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { createScreenButtons } from '@/ui/navigation/screenButtons'
import { createScreenMenuButton } from '@/ui/navigation/screenMenu'
import { viewIconId } from '@/ui/viewIcons'
import { safeNoteName } from '@/utils/safeNoteName'
import { replyOnlyHost, replyOnlyHosts } from '@/features/ai-task/acp/replyOnlyHost'
import { agentLabel } from '@/features/ai-task/chat/chatWording'
import type { AiTaskHost } from '@/features/ai-task/types'
import { chatsToShow } from '@/features/ai-task/chat/chatsToShow'
import { OpenChatTabs } from '@/features/ai-task/chat/openChatTabs'
import type { BotPlugin, BotService } from '../BotService'
import { BotNameTakenError } from '../BotStore'
import { TopGoals, findTarget, projectsOf } from '../botScope'
import { targetOf, type Bot, type BotItem, type BotSuggestion } from '../botTypes'
import { getAiQuotas } from '@/features/ai-task/quota/AiQuotas'
import { drawBotChats, redrawBotList } from './botChatRows'
import { BotHome } from './BotHome'
import { BotMemo } from './BotMemo'
import { BotOutputs } from './BotOutputs'
import { openCreateBot } from './CreateBotModal'
import { drawBadge } from './botButton'

const COLLAPSED_STORAGE_KEY = 'taskchute-plus.bot-list-closed.v1'
const NOTES_SETTLE_MS = 300
/** "Next today 16:00" goes by the clock. */
const CLOCK_MS = 60_000

/** From this width on, the chat and what the Bot does are side by side; below it, that is a drawer over the chat. */
const WIDE = 680
const SIDE_CLOSED_STORAGE_KEY = 'taskchute-plus.bot-side-closed.v1'
/** The same of a project. */
const THREADS_CLOSED_STORAGE_KEY = 'taskchute-plus.project-threads-closed.v1'
const WIDTHS_STORAGE_KEY = 'taskchute-plus.bot-widths.v1'
const WIDTHS = {
  list: { min: 160, max: 420, usual: 245 },
  side: { min: 280, max: 720, usual: 400 },
  /** The right side of a project. */
  threads: { min: 280, max: 720, usual: 350 },
}
/** What the columns beside a border leave to the middle. */
const MIN_CHAT = 320

const TABS = ['home', 'memo', 'outputs'] as const
type BotTab = (typeof TABS)[number]
type Column = keyof typeof WIDTHS

interface BotViewState {
  bot?: string
  project?: string
}

type PrepareProjectConversation = (
  selection: { path: string; file: TFile; signal: AbortSignal },
) => Promise<{ containerEl: HTMLElement; dispose(): void }>

/** The Bots (LEV-505): on the left the Bots and the projects, beside them the one chosen: of a Bot the chat with it, and what it does. */
export class BotView extends ItemView {
  private botId: string | null = null
  private projectPath: string | null = null
  private projectRow: TFile | null = null
  private conversation: AbortController | null = null
  private tab: BotTab = 'home'
  private isWide = true
  private query = ''
  private bodyEl!: HTMLElement
  private listEl!: HTMLElement
  private rowsEl!: HTMLElement
  private mainEl!: HTMLElement
  private home: BotHome | null = null
  private memo: BotMemo | null = null
  private outputs: BotOutputs | null = null
  private project: ProjectView | null = null
  private projectOpenReady: Promise<void> = Promise.resolve()
  private pendingProjectOptions: ProjectShowOptions | undefined = undefined
  private chat: ChatView | null = null
  private readonly folded = new Set<string>()
  private showsHidden = false
  /** What is beside the chat, or in a drawer over it. */
  private sideEl: HTMLElement | null = null
  private sideButton: HTMLElement | null = null
  private isDrawerOpen = false
  /** What the right side was built for. */
  private built = ''
  private goals: TopGoals | null = null
  private notesTimer = 0
  private unwatch: (() => void) | null = null

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: BotPlugin,
    private readonly service: BotService,
    /** The chat with the Bot of a folder, as a part of this screen. */
    private readonly createChat: (leaf: WorkspaceLeaf, bot: OnlyBot) => ChatView,
    private readonly prepareProjectConversation?: PrepareProjectConversation,
    private readonly createThread?: (leaf: WorkspaceLeaf, thread: FixedThread) => ChatView,
  ) {
    super(leaf)
  }

  getViewType(): string {
    return VIEW_TYPE_BOT
  }

  getDisplayText(): string {
    return t('bot.screen', 'Command center')
  }

  getIcon(): string {
    return viewIconId('bots')
  }

  getState(): Record<string, unknown> {
    return { ...super.getState(), bot: this.botId ?? undefined, project: this.projectPath ?? undefined }
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const { bot, project } = (state ?? {}) as BotViewState
    if (typeof bot === 'string') this.botId = bot
    if (typeof project === 'string' && project !== this.projectPath) {
      this.projectPath = project
      this.projectRow = null
    }
    await super.setState(state, result)
    this.draw()
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty()
    this.contentEl.addClass('bot-view')
    const heading = this.contentEl.createDiv({ cls: 'taskchute-screen-heading bot-view__header' })
    createScreenMenuButton(heading, this.plugin, null)
    heading.createEl('h2', { cls: 'bot-view__title', text: t('bot.screen', 'Command center') })
    this.drawScreenButtons(heading)
    this.bodyEl = this.contentEl.createDiv({ cls: 'bot-view__body' })
    this.listEl = this.bodyEl.createDiv({ cls: 'bot-view__list' })
    this.resizeHandle(this.bodyEl, 'list')
    this.mainEl = this.bodyEl.createDiv({ cls: 'bot-view__main' })
    for (const column of ['list', 'side', 'threads'] as const) this.setWidth(column, this.savedWidths()[column])
    this.bodyEl.toggleClass('is-list-closed', this.app.loadLocalStorage(COLLAPSED_STORAGE_KEY) === true)
    const resizing = new ResizeObserver(() => {
      const { clientWidth } = this.mainEl
      // Zero while another tab is in front of this one.
      if (clientWidth === 0 || clientWidth >= WIDE === this.isWide) return
      this.isWide = !this.isWide
      this.isDrawerOpen = false
      this.showSide()
    })
    resizing.observe(this.mainEl)
    this.register(() => resizing.disconnect())
    this.drawTop()
    this.rowsEl = this.listEl.createDiv({ cls: 'bot-view__rows' })

    const unwatchStore = this.service.store.onChange(() => this.draw())
    const unwatchPins = onProjectPinsChanged(this.app, () => this.drawList())
    this.unwatch = () => {
      unwatchStore()
      unwatchPins()
    }
    const notesChanged = (): void => {
      window.clearTimeout(this.notesTimer)
      this.notesTimer = window.setTimeout(() => {
        this.goals = null
        this.draw()
      }, NOTES_SETTLE_MS)
    }
    this.registerEvent(this.app.metadataCache.on('changed', notesChanged))
    this.registerEvent(this.app.vault.on('create', notesChanged))
    this.registerEvent(this.app.vault.on('delete', notesChanged))
    this.registerEvent(
      this.app.vault.on('rename', (file, oldPath) => {
        if (this.projectPath === oldPath || this.projectPath?.startsWith(`${oldPath}/`)) {
          this.projectPath = file.path + this.projectPath.slice(oldPath.length)
          this.app.workspace.requestSaveLayout()
        }
        notesChanged()
      }),
    )
    this.register(this.plugin.sharedChats?.onChange(() => this.draw()) ?? (() => undefined))
    this.register(getAiQuotas(this.app).onChange(() => this.draw()))
    this.registerInterval(window.setInterval(() => this.draw(), CLOCK_MS))
    this.app.workspace.onLayoutReady(notesChanged)
    this.draw()
    await Promise.resolve()
  }

  async onClose(): Promise<void> {
    window.clearTimeout(this.notesTimer)
    this.unwatch?.()
    this.projectRow = null
    this.leaveMain()
    this.contentEl.empty()
    await Promise.resolve()
  }

  /** Every chat, or those of the project on screen. */
  chatScope(): ChatScope {
    const project = this.projectPath
    if (project === null) return { has: () => true }
    const file = this.app.vault.getFileByPath(project)
    return { title: `📁 ${file ? projectDisplayName(this.plugin, file) : ''}`, project, has: (origin) => origin.project === project }
  }

  /** The ways to the other screens; the tree comes and goes with goals. */
  private drawScreenButtons(heading: HTMLElement): void {
    heading.querySelector('.taskchute-screen-buttons')?.remove()
    createScreenButtons(heading, this.plugin, 'bots', () => undefined)
  }

  /** Goals were turned on or off (viewNotifications). */
  onGoalFeatureSettingsChanged(): void {
    const heading = this.contentEl.querySelector<HTMLElement>('.bot-view__header')
    if (heading) this.drawScreenButtons(heading)
    this.goals = null
    this.draw()
    this.project?.onGoalFeatureSettingsChanged()
  }

  /** AI was turned on or off. */
  onAiTaskSettingsChanged(): void {
    this.draw()
    this.chat?.onAiTaskSettingsChanged()
    this.project?.onAiTaskSettingsChanged()
  }

  private showBot(id: string): void {
    this.botId = id
    this.projectPath = null
    this.projectRow = null
    this.pendingProjectOptions = undefined
    this.chosen()
  }

  showProject(target: string | TFile, options?: ProjectShowOptions): void {
    if (options && !this.service.store.loaded) {
      new Notice(t('taskChuteView.notices.projectOpenFailed', 'Failed to open project file'))
      return
    }
    const path = typeof target === 'string' ? target : target.path
    const row = this.prepareProjectConversation && typeof target !== 'string' && !options ? target : null
    if (row || options) {
      const file = this.app.vault.getFileByPath(path)
      if (!file || (typeof target !== 'string' && target !== file) ||
          !listOpenProjects(this.app, this.plugin.pathManager).includes(file)) return
    }
    if (row && this.projectRow && row !== this.projectRow) this.built = ''
    this.projectRow = row
    const current = this.projectPath === path ? this.project : null
    this.projectPath = path
    if (!current) this.pendingProjectOptions = options
    this.chosen()
    if (current && options) this.showWhenReady(current, path, options)
  }

  private showWhenReady(project: ProjectView, path: string, options?: ProjectShowOptions): void {
    const file = this.app.vault.getFileByPath(path)
    void this.projectOpenReady.then(async () => {
      if (this.project !== project) return
      if ((options || this.projectRow) && (!file || file.path !== path || !this.isOpenProject(file))) {
        this.projectPath = null
        this.chosen()
        return
      }
      await project.show(path, options?.tab === 'rules-memory' && !isAiTaskLicensed(this.plugin) ? { tab: 'tasks' } : options)
    }).catch((error: unknown) => {
      if (this.project !== project) return
      console.error('[Project] Could not show project', error)
      new Notice(t('taskChuteView.notices.projectOpenFailed', 'Failed to open project file'))
    })
  }

  private chosen(): void {
    this.app.workspace.requestSaveLayout()
    chatScreenChanged(this.app)
    this.draw()
  }

  private shownBot(): Bot | undefined {
    const { store } = this.service
    const live = store.bots.filter((bot) => !bot.archived)
    return live.find((bot) => bot.id === this.botId) ?? live[0]
  }

  // --- the list ---

  private drawTop(): void {
    const top = this.listEl.createDiv({ cls: 'bot-view__top' })
    iconButton(top, 'panel-left', t('bot.closeList', 'Close the list'), () => this.setListClosed(true)).addClass('bot-view__close-list')
    const search = top.createDiv({ cls: 'search-input-container bot-view__search' })
    const label = t('bot.search', 'Search projects')
    const input = search.createEl('input', { attr: { type: 'search', placeholder: label, 'aria-label': label } })
    input.addEventListener('input', () => {
      this.query = input.value.trim().toLowerCase()
      this.drawList()
    })
  }

  private setListClosed(closed: boolean): void {
    this.app.saveLocalStorage(COLLAPSED_STORAGE_KEY, closed || null)
    this.bodyEl.toggleClass('is-list-closed', closed)
    this.bodyEl.querySelector<HTMLElement>(closed ? '.bot-view__open-list' : '.bot-view__close-list')?.focus()
  }

  private draw(): void {
    if (!this.service.store.loaded || !this.rowsEl || !this.contentEl.contains(this.rowsEl)) return
    if (this.projectRow && !this.isOpenProject(this.projectRow)) {
      this.projectRow = null
      this.projectPath = null
    }
    this.drawMain()
    this.drawList()
  }

  private drawList(): void {
    redrawBotList(this.rowsEl, () => this.drawRows())
  }

  private drawRows(): void {
    const { store } = this.service
    const el = this.rowsEl
    const shown = this.projectPath === null ? this.shownBot()?.id : undefined
    el.empty()
    this.heading(el, t('bot.title', 'Bot'), t('bot.create.title', 'Create a bot'), () => this.createBot())
    for (const bot of store.bots.filter((candidate) => !candidate.archived)) this.botRow(el, bot, bot.id === shown)
    this.heading(el, t('taskChuteView.navigation.projects', 'Projects'), t('bot.create.createProject', 'Create a project'), () =>
      openCreateProject(this.plugin, (file) => this.showProject(file.path)),
    )
    const { files, pins } = orderedProjects(this.plugin)
    const found = files.filter((file) => projectDisplayName(this.plugin, file).toLowerCase().includes(this.query))
    const hidden = hiddenProjects(this.plugin)
    for (const file of found) if (!hidden.has(file.path)) this.projectRowOf(file, pins.has(file.path), false)
    const archived = store.bots.filter((bot) => bot.archived)
    if (archived.length > 0) el.createDiv({ cls: 'bot-view__heading' }).createSpan({ text: t('bot.archived', 'Archived') })
    for (const bot of archived) {
      const row = el.createDiv({ cls: 'bot-view__row is-archived', attr: { 'data-bot': bot.id } })
      createIconSpan(row, 'bot')
      row.createSpan({ cls: 'bot-view__name', text: bot.name })
      this.menuButton(row, () => this.archivedMenu(bot))
    }
    this.drawHiddenProjects(found.filter((file) => hidden.has(file.path)), pins)
  }

  private projectRowOf(file: TFile, pinned: boolean, hidden: boolean): void {
    const el = this.rowsEl
    const name = projectDisplayName(this.plugin, file)
    const row = this.row(el, `📁 ${name}`, file.path === this.projectPath, () => this.showProject(file))
    row.dataset.project = file.path
    if (!hidden) {
      bindProjectMove(this.plugin, el, row, row.querySelector<HTMLElement>('.bot-view__open')!, file.path, () => !this.query)
    }
    if (pinned) {
      row.dataset.pinned = 'true'
      const pinMark = row.createSpan({
        cls: 'tc-project-pin-mark',
        attr: { 'aria-label': t('projectScreen.materials.pinned', 'Pinned'), title: t('projectScreen.materials.pinned', 'Pinned') },
      })
      setIcon(pinMark, 'pin')
    }
    this.menuButton(row, () => this.projectMenu(file, name, row, hidden))
  }

  /** Folded at the end of the list. A search looks in here as well. */
  private drawHiddenProjects(files: TFile[], pins: Set<string>): void {
    if (files.length === 0) return
    const isOpen = this.showsHidden || this.query !== ''
    const text = t('bot.hiddenProjects', 'Hidden projects ({count})', { count: files.length })
    const heading = this.rowsEl.createDiv({ cls: 'bot-view__heading' })
    const toggle = textButton(heading, text, () => {
      if (this.query) return
      this.showsHidden = !this.showsHidden
      this.drawList()
      this.rowsEl.querySelector<HTMLElement>('.bot-view__hidden-projects')?.focus()
    }, 'bot-view__hidden-projects')
    toggle.setAttribute('aria-expanded', String(isOpen))
    createIconSpan(toggle, isOpen ? 'chevron-down' : 'chevron-right')
    if (isOpen) for (const file of files) this.projectRowOf(file, pins.has(file.path), true)
  }

  /** Off the list, or back where it was. The note, its tasks and its chats stay as they are. */
  private async hideProject(file: TFile, name: string, current: () => boolean): Promise<void> {
    const confirmed = await showConfirmModal(this.app, {
      title: t('projectScreen.menu.hideTitle', 'Hide "{name}" from the list?', { name }),
      message: t('projectScreen.menu.hideAbout', 'The note and its tasks stay as they are.'),
      confirmText: t('projectScreen.menu.hideConfirm', 'Hide'),
      cancelText: t('common.cancel', 'Cancel'),
    })
    if (!confirmed || !current()) {
      this.focusProject(file.path)
      return
    }
    const rows = Array.from(this.rowsEl.querySelectorAll<HTMLElement>('[data-order-path]'))
    const index = rows.findIndex((row) => row.dataset.project === file.path)
    const beside = (rows[index + 1] ?? rows[index - 1])?.dataset.project
    setProjectHidden(this.plugin, file.path, true)
    if (beside) this.focusProject(beside)
    else this.rowsEl.querySelector<HTMLElement>('.bot-view__hidden-projects')?.focus()
  }

  private focusProject(path: string): void {
    const rows = Array.from(this.rowsEl.querySelectorAll<HTMLElement>('[data-project]'))
    rows.find((row) => row.dataset.project === path)?.querySelector<HTMLElement>('.bot-view__open')?.focus()
  }

  private heading(parent: HTMLElement, text: string, add: string, onAdd: () => void): void {
    const heading = parent.createDiv({ cls: 'bot-view__heading' })
    heading.createSpan({ text })
    iconButton(heading, 'plus', add, onAdd)
  }

  private row(parent: HTMLElement, name: string, isShown: boolean, open: () => void): HTMLElement {
    const row = parent.createDiv({ cls: `bot-view__row${isShown ? ' is-shown' : ''}` })
    const button = row.createEl('button', {
      cls: 'bot-view__open',
      attr: { type: 'button', title: name, ...(isShown ? { 'aria-current': 'page' } : {}) },
    })
    button.createSpan({ cls: 'bot-view__name', text: name })
    button.addEventListener('click', open)
    return row
  }

  private botRow(parent: HTMLElement, bot: Bot, isShown: boolean): void {
    const row = this.row(parent, `🤖 ${bot.name}`, isShown, () => this.showBot(bot.id))
    row.dataset.bot = bot.id
    drawBadge(row.createSpan({ cls: 'bot-badge' }), this.service.runner.waitingCount(bot.id))
    this.menuButton(row, () => this.botMenu(bot))
    const chat = this.chat
    if (isShown && chat?.botChats) drawBotChats(row, chat, this.folded.has(bot.id), () => {
      if (!this.folded.delete(bot.id)) this.folded.add(bot.id)
      this.drawList()
    })
  }

  private menuButton(row: HTMLElement, menu: () => Menu): void {
    iconButton(row, 'more-horizontal', t('bot.more', 'More'), (button) => openMenuAt(menu(), button)).addClass('bot-view__more')
  }

  private projectMenu(file: TFile, name: string, row: HTMLElement, hidden: boolean): Menu {
    const path = row.dataset.project ?? file.path
    const rows = this.rowsEl
    const doc = rows.ownerDocument
    const active = () => this.plugin.aiTaskLifecycleActive !== false && this.rowsEl === rows &&
      rows.isConnected && rows.ownerDocument === doc && file.path === path
    const details = this.conversationHosts() ? t('projectScreen.menu.projectDetails') : undefined
    const menu = projectMenu(this.plugin, file, (options) => this.showProject(path, options), active, details)
    if (hidden || !projectOrder(this.app).isReplaced(path)) {
      menu.addItem((item) =>
        item
          .setTitle(hidden ? t('projectScreen.menu.unhide', 'Back to the list') : t('projectScreen.menu.hide', 'Hide from the list'))
          .setIcon(hidden ? 'eye' : 'eye-off')
          .onClick(() => {
            const current = () => active() && this.app.vault.getFileByPath(path) === file
            if (!current()) return
            if (!hidden) {
              void this.hideProject(file, name, current)
              return
            }
            setProjectHidden(this.plugin, path, false)
            this.focusProject(path)
          }),
      )
    }
    menu.addSeparator()
    menu.addItem((item) =>
      item
        .setTitle(t('bot.delete', 'Delete'))
        .setIcon('trash-2')
        .setWarning(true)
        .onClick(() => {
          if (!active() || this.app.vault.getFileByPath(path) !== file ||
              !listOpenProjects(this.app, this.plugin.pathManager).includes(file)) return
          void confirmAndDeleteProject(this.app, this.plugin.pathManager, file, name).then((deleted) => {
            if (!deleted) return
            syncPinnedProjectsOnDelete(this.plugin, file.path)
            if (this.projectPath === file.path) {
              this.projectPath = null
              this.chosen()
            } else {
              this.drawList()
            }
          })
        }),
    )
    return menu
  }

  private botMenu(bot: Bot): Menu {
    const menu = new Menu()
    menu.addItem((item) => item.setTitle(t('bot.rename', 'Rename')).setIcon('pencil').onClick(() => this.renameBot(bot)))
    menu.addSeparator()
    const hosts = this.hosts()
    if (hosts.length > 1) {
      const used = hosts.find((host) => host === bot.host) ?? hosts[0]
      menu.addItem((item) => item.setTitle(t('bot.ai', 'AI to use')).setIsLabel(true))
      for (const host of hosts) {
        menu.addItem((item) =>
          item
            .setTitle(agentLabel(host))
            .setChecked(host === used)
            .onClick(() => this.save(this.service.store.setHost(bot, host))),
        )
      }
      menu.addSeparator()
    }
    menu.addItem((item) => item.setTitle(t('bot.archive', 'Archive')).setIcon('archive').onClick(() => void this.archiveBot(bot)))
    this.addDelete(menu, bot)
    return menu
  }

  private archivedMenu(bot: Bot): Menu {
    const menu = new Menu()
    menu.addItem((item) =>
      item
        .setTitle(t('bot.unarchive', 'Back to the list'))
        .setIcon('archive-restore')
        .onClick(() => this.save(this.service.store.setArchived(bot, false))),
    )
    this.addDelete(menu, bot)
    return menu
  }

  private addDelete(menu: Menu, bot: Bot): void {
    menu.addItem((item) =>
      item
        .setTitle(t('bot.delete', 'Delete'))
        .setIcon('trash-2')
        .setWarning(true)
        .onClick(() => void this.deleteBot(bot)),
    )
  }

  // --- what is done to a Bot ---

  private createBot(): void {
    openCreateBot({
      app: this.app,
      projects: () =>
        listOpenProjects(this.app, this.plugin.pathManager).map((file) => ({ path: file.path, name: projectDisplayName(this.plugin, file) })),
      createProject: (onCreated) => openCreateProject(this.plugin, (file) => onCreated(file.path)),
      hosts: this.hosts(),
      create: async ({ name, about, host, projects }) => {
        try {
          const isFirst = this.service.store.bots.length === 0
          const bot = await this.service.store.create(name, projects, { about, host })
          // The first one works where it was made. After that, none chosen means it was turned off.
          if (isFirst && this.service.runner.host === 'none') await this.service.runner.runHere()
          this.showBot(bot.id)
          // Where what is settled in the chat can be seen.
          this.showTab('memo')
          this.chat?.openNew({ bot: bot.room, send: t('bot.create.firstWords', 'Let’s settle your role') })
          return true
        } catch (error) {
          return this.nameTaken(error)
        }
      },
      freeName: () => {
        const names = new Set(this.service.store.bots.map((bot) => bot.name))
        let number = 1
        while (names.has(`Bot ${number}`)) number += 1
        return `Bot ${number}`
      },
    })
  }

  /** The AI a Bot can work with, the usual one first. */
  private hosts(): AiTaskHost[] {
    const { settings } = this.plugin
    const usual = replyOnlyHost(settings)
    return replyOnlyHosts(settings).sort((left, right) => Number(right === usual) - Number(left === usual))
  }

  /** Says that the name is taken, and returns false; any other error goes on. */
  private nameTaken(error: unknown): false {
    if (!(error instanceof BotNameTakenError)) throw error
    new Notice(t('bot.nameTaken', 'There is a bot with this name already.'))
    return false
  }

  private renameBot(bot: Bot): void {
    const modal = createNameModal({
      app: this.app,
      title: t('bot.rename', 'Rename'),
      label: t('bot.create.name', 'Name'),
      placeholder: bot.name,
      submitText: t('taskChuteView.buttons.save', 'Save'),
      cancelText: t('common.cancel', 'Cancel'),
      closeLabel: t('common.close', 'Close'),
    })
    modal.input.value = bot.name
    modal.input.select()
    modal.form.addEventListener('submit', (event) => {
      event.preventDefault()
      const name = safeNoteName(modal.input.value)
      if (!name) return
      this.save(
        this.service.store
          .rename(bot, name)
          .then(() => modal.close())
          .catch((error: unknown) => void this.nameTaken(error)),
      )
    })
  }

  private async archiveBot(bot: Bot): Promise<void> {
    try {
      await this.service.store.setArchived(bot, true)
      showUndoNotice(t('bot.archivedNotice', 'Archived "{name}"', { name: bot.name }), () =>
        this.save(this.service.store.setArchived(bot, false)),
      )
    } catch (error) {
      this.failed(error)
    }
  }

  private async deleteBot(bot: Bot): Promise<void> {
    const confirmed = await showConfirmModal(this.app, {
      title: t('bot.deleteTitle', 'Delete the bot'),
      message: t('bot.deleteConfirm', 'Delete "{name}"?', { name: bot.name }),
      description: trashIsRecoverable(this.app)
        ? t(
            'bot.deleteAbout',
            'Its memory and records go to the trash. Its open questions are canceled and its schedule is gone. Tasks made from it stay.',
          )
        : t(
            'bot.deleteForGood',
            'Its memory and records are deleted permanently, as set in Obsidian. Its open questions are canceled and its schedule is gone. Tasks made from it stay.',
          ),
      confirmText: t('bot.delete', 'Delete'),
      cancelText: t('common.cancel', 'Cancel'),
      destructive: true,
    })
    if (confirmed) this.save(this.service.store.remove(bot).then(() => void new OpenChatTabs(this.app, bot.id).forgetUnsaid()))
  }

  private save(saving: Promise<unknown>): void {
    saving.catch((error: unknown) => this.failed(error))
  }

  private failed(error: unknown): void {
    console.error('[Bot] Could not save', error)
    new Notice(t('bot.saveFailed', 'Could not save it.'))
  }

  // --- the right side ---

  private isOpenProject(file: TFile): boolean {
    return file.path === this.projectPath && this.app.vault.getFileByPath(file.path) === file
  }

  private conversationHosts(): string {
    if (!this.prepareProjectConversation || !this.service.chats.canOpen || !isAiTaskFeatureAvailable(this.plugin) ||
        this.plugin.aiTaskLifecycleActive === false) return ''
    return replyOnlyHosts(this.plugin.settings).join(',')
  }

  private drawMain(): void {
    const bot = this.shownBot()
    const hosts = this.projectRow ? this.conversationHosts() : ''
    const shown = this.projectPath !== null
      ? `project:${hosts}:${this.projectPath}`
      : bot ? `bot:${bot.id}:${bot.createdAt}:${bot.room}:${this.service.chats.canOpen}` : 'none'
    if (shown !== this.built) {
      const listFocused = this.mainEl.querySelector('.bot-view__open-list:focus')
      this.leaveMain()
      this.built = shown
      if (this.projectPath !== null) this.buildProject(this.projectPath, hosts)
      else if (bot) this.buildBot(bot)
      else this.buildNone()
      if (listFocused) this.mainEl.querySelector<HTMLElement>('.bot-view__open-list')?.focus()
    }
    if (bot) {
      this.home?.draw(bot)
      this.outputs?.draw(bot.room)
    }
    void this.memo?.update()
    const badge = this.mainEl.querySelector<HTMLElement>('.bot-view__open-list .bot-badge')
    if (badge) drawBadge(badge, this.service.runner.waitingCount())
    this.drawWaiting()
  }

  private leaveMain(): void {
    this.conversation?.abort()
    this.conversation = null
    this.memo?.destroy()
    this.memo = null
    this.home = null
    this.outputs = null
    this.sideEl = null
    this.sideButton = null
    this.isDrawerOpen = false
    const { project, chat } = this
    this.chat = null
    if (chat) {
      void chat.onClose()
      chat.unload()
    }
    this.project = null
    if (project) {
      void project.onClose()
      project.unload()
    }
    this.built = ''
    this.mainEl.removeClasses(['is-project', 'is-bot', 'has-threads'])
    this.mainEl.empty()
  }

  /** Brings the list back while it is closed. */
  private openListButton(parent: HTMLElement): void {
    const button = iconButton(parent, 'panel-left', t('bot.openList', 'Open the list'), () => this.setListClosed(false))
    button.addClass('bot-view__open-list')
    button.createSpan({ cls: 'bot-badge' })
  }

  private buildNone(): void {
    this.openListButton(this.mainEl.createDiv({ cls: 'bot-view__bar' }))
    const none = this.mainEl.createDiv({ cls: 'bot-view__none' })
    none.createDiv({ cls: 'bot-view__none-icon', text: '🤖' })
    none.createDiv({ cls: 'bot-view__none-title', text: t('bot.empty', 'Create your first bot') })
    textButton(none, t('bot.create.title', 'Create a bot'), () => this.createBot(), 'mod-cta')
  }

  private buildProject(path: string, hosts: string): void {
    const options = this.pendingProjectOptions
    this.pendingProjectOptions = undefined
    const bar = this.mainEl.createDiv({ cls: 'bot-view__bar' })
    this.openListButton(bar)
    if (hosts && this.projectRow && this.prepareProjectConversation) {
      const controller = new AbortController()
      this.conversation = controller
      void this.openConversation(this.prepareProjectConversation, this.projectRow, hosts, controller.signal, bar)
      return
    }
    // The screen of the project, as in a tab of its own.
    const project = new ProjectView(this.leaf, this.plugin, {
      onDeleted: () => {
        if (this.project !== project) return
        this.projectPath = null
        this.chosen()
      },
    })
    this.project = project
    this.mainEl.addClass('is-project')
    this.mainEl.appendChild(project.containerEl)
    project.load()
    this.projectOpenReady = project.onOpen()
    this.showWhenReady(project, path, options)
  }

  private async openConversation(
    prepare: PrepareProjectConversation, file: TFile, hosts: string, signal: AbortSignal, bar: HTMLElement,
  ): Promise<void> {
    const { path } = file
    const current = () => !signal.aborted && this.projectRow === file && path === file.path &&
      this.isOpenProject(file) && hosts === this.conversationHosts()
    try {
      const view = await prepare({ path, file, signal })
      if (!current()) {
        view.dispose()
        if (!signal.aborted) this.draw()
        return
      }
      signal.addEventListener('abort', () => view.dispose(), { once: true })
      const hasThreads = typeof this.plugin.aiTaskManager?.onChange === 'function'
      const columns = hasThreads ? this.mainEl.createDiv('bot-view__columns') : this.mainEl
      columns.appendChild(view.containerEl)
      // In the row with the name. Moved, the button would lose the focus.
      const row = view.containerEl.querySelector<HTMLElement>('.project-conversation__header')
      const focused = bar.querySelector<HTMLElement>('.bot-view__open-list:focus')
      row?.prepend(bar)
      focused?.focus()
      if (!hasThreads) return
      this.mainEl.addClass('has-threads')
      columns.createDiv('bot-view__shade').addEventListener('click', () => this.toggleSide())
      this.resizeHandle(columns, 'threads')
      const side = columns.createDiv('bot-view__side')
      this.sideEl = side
      side.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !this.isDrawerOpen) return
        event.stopPropagation()
        this.toggleSide()
      })
      this.closeSideButton(side)
      this.openSideButton(row ?? bar)
      this.showSide()
      const create = this.createThread
      signal.addEventListener('abort', mountProjectThreadPanel(side, this.plugin, path,
        create && (thread => create(this.leaf, thread))), { once: true })
    } catch (error) {
      if (signal.aborted) return
      if (current()) {
        this.projectRow = null
        console.error('[Project] Could not open conversation', error)
        new Notice(t('taskChuteView.notices.projectOpenFailed', 'Failed to open project file'))
      }
      this.draw()
    }
  }

  private buildBot(bot: Bot): void {
    const bar = this.mainEl.createDiv({ cls: 'bot-view__bar' })
    this.openListButton(bar)
    const columns = this.mainEl.createDiv({ cls: 'bot-view__columns' })
    if (this.service.chats.canOpen) {
      const chat = this.createChat(this.leaf, {
        id: bot.id,
        room: bot.room,
        createdAt: bot.createdAt,
        chatsChanged: () => { if (this.chat === chat) this.drawList() },
        currentBot: () => this.service.store.bot(bot.id),
        drawEnd: (end) => {
          end.parentElement?.prepend(bar)
          this.drawSideButton(end)
        },
      })
      this.chat = chat
      this.mainEl.addClass('is-bot')
      columns.appendChild(chat.containerEl)
      columns.createDiv({ cls: 'bot-view__shade' }).addEventListener('click', () => this.toggleSide())
      this.resizeHandle(columns, 'side')
      chat.load()
      void chat.onOpen()
    }
    this.sideEl = columns.createDiv({ cls: 'bot-view__side' })
    this.sideEl.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !this.isDrawerOpen) return
      event.stopPropagation()
      this.toggleSide()
    })
    this.showSide()
    this.buildSide(bot)
  }

  // --- the columns ---

  /** At the end of the row of chats: brings the column on the right back, and counts what waits there. */
  private drawSideButton(el: HTMLElement): void {
    const button = this.openSideButton(el)
    // Before the icon, which stays where it is.
    button.prepend(button.createSpan({ cls: 'bot-badge' }))
  }

  /** In the corner while the column on the right is closed. */
  private openSideButton(parent: HTMLElement): HTMLElement {
    this.sideButton = iconButton(parent, 'panel-right', t('bot.openSide', 'Open the right column'), () => this.toggleSide())
    this.sideButton.addClass('bot-view__open-side')
    return this.sideButton
  }

  /** In the same corner while it is open. */
  private closeSideButton(parent: HTMLElement): void {
    iconButton(parent, 'panel-right', t('bot.closeSide', 'Close the right column'), () => this.toggleSide()).addClass('bot-view__close-side')
  }

  private get sideClosedKey(): string {
    return this.conversation ? THREADS_CLOSED_STORAGE_KEY : SIDE_CLOSED_STORAGE_KEY
  }

  private get isSideOpen(): boolean {
    if (!this.conversation && !this.chat) return true
    return this.isWide ? this.app.loadLocalStorage(this.sideClosedKey) !== true : this.isDrawerOpen
  }

  private toggleSide(): void {
    if (this.isWide) this.app.saveLocalStorage(this.sideClosedKey, this.isSideOpen || null)
    else this.isDrawerOpen = !this.isDrawerOpen
    this.showSide(true)
  }

  /** One of the two buttons of the column is on screen; the focus goes from one to the other. */
  private showSide(takesFocus = this.mainEl.querySelector(':is(.bot-view__open-side, .bot-view__close-side):focus') !== null): void {
    const isOpen = this.isSideOpen
    this.mainEl.toggleClass('is-wide', this.isWide)
    this.mainEl.toggleClass('is-side-open', isOpen)
    this.sideButton?.setAttr('aria-expanded', String(isOpen))
    if (takesFocus) (isOpen ? this.sideEl?.querySelector<HTMLElement>('.bot-view__close-side') : this.sideButton)?.focus()
    this.drawWaiting()
  }

  /** What waits for the user is still seen while the column is closed. */
  private drawWaiting(): void {
    const badge = this.sideButton?.querySelector<HTMLElement>('.bot-badge')
    const bot = this.shownBot()
    if (badge && bot) drawBadge(badge, this.isSideOpen ? 0 : this.service.runner.waitingCount(bot.id))
  }

  private resizeHandle(parent: HTMLElement, column: Column): void {
    const elOf = (): HTMLElement | null => (column === 'list' ? this.listEl : this.sideEl)
    createResizeHandle(parent, {
      label: t('bot.resize', 'Change the width'),
      isBefore: column !== 'list',
      width: () => elOf()?.offsetWidth ?? 0,
      onResize: (width) => {
        // The middle keeps its room.
        const middle = column === 'list' ? this.mainEl
          : column === 'side' ? this.chat?.containerEl : parent.querySelector<HTMLElement>('.project-conversation')
        const most = (elOf()?.offsetWidth ?? 0) + (middle?.offsetWidth ?? 0) - MIN_CHAT
        this.setWidth(column, Math.min(width, Math.max(most, WIDTHS[column].min)))
      },
      onEnd: () => this.app.saveLocalStorage(WIDTHS_STORAGE_KEY, { ...this.savedWidths(), [column]: elOf()?.offsetWidth }),
    })
  }

  private setWidth(column: Column, width: number): void {
    const { min, max } = WIDTHS[column]
    this.contentEl.style.setProperty(`--bot-${column}-width`, `${Math.min(max, Math.max(min, Math.round(width)))}px`)
  }

  private savedWidths(): Record<Column, number> {
    const saved = (this.app.loadLocalStorage(WIDTHS_STORAGE_KEY) ?? {}) as Partial<Record<Column, unknown>>
    const widthOf = (column: Column): number => (typeof saved[column] === 'number' ? saved[column] : WIDTHS[column].usual)
    return { list: widthOf('list'), side: widthOf('side'), threads: widthOf('threads') }
  }

  /** The tabs, and the one chosen. The chat stays as it is. */
  private buildSide(bot: Bot): void {
    const side = this.sideEl
    if (!side) return
    this.memo?.destroy()
    this.memo = null
    this.home = null
    this.outputs = null
    side.empty()
    const top = side.createDiv({ cls: 'bot-view__side-top' })
    const tabsEl = top.createDiv({
      cls: 'bot-view__tabs',
      attr: { role: 'group', 'aria-label': t('projectScreen.tabs.label', 'What to show') },
    })
    const names: Record<BotTab, string> = { home: t('bot.tab.home', 'Home'), memo: t('bot.tab.memo', 'Notes'), outputs: t('aiChat.outputs', 'Outputs') }
    for (const tab of TABS) {
      const isActive = tab === this.tab
      const button = tabsEl.createEl('button', {
        cls: 'bot-view__tab',
        attr: { type: 'button', 'data-tab': tab, 'aria-pressed': String(isActive) },
        text: names[tab],
      })
      button.addEventListener('click', () => this.showTab(tab))
    }
    this.closeSideButton(top)
    const shown = this.tab
    const content = side.createDiv({ cls: `bot-view__content is-${shown}` })
    if (shown === 'memo') {
      this.memo = new BotMemo(content, bot, this.service.store, (path) => void this.openNote(path))
      return
    }
    if (shown === 'outputs') {
      this.outputs = new BotOutputs(content, this.app, () => chatsToShow(this.plugin))
      this.outputs.draw(bot.room)
      return
    }
    this.home = new BotHome(content, {
      app: this.app,
      store: this.service.store,
      runner: this.service.runner,
      goals: (shownBot) => this.topGoals().of(projectsOf(this.plugin, shownBot)),
      goalOf: (about) => this.goalOf(about),
      makeTask: (shownBot, suggestion) => this.makeTask(shownBot, suggestion),
      openNote: (path) => void this.openNote(path),
      openChat: (chatRunId) => this.openChat(chatRunId),
    })
    this.home.draw(bot)
  }

  private showTab(tab: BotTab): void {
    this.tab = tab
    const bot = this.shownBot()
    if (bot) this.buildSide(bot)
    this.draw()
  }

  private topGoals(): TopGoals {
    this.goals ??= new TopGoals(this.plugin)
    return this.goals
  }

  private goalOf(about: BotItem | BotSuggestion): string | null {
    const target = 'dedupeKey' in about ? targetOf(about) : about.project
    const file = target ? findTarget(this.plugin, target) : null
    return file ? this.topGoals().ofNote(file) : null
  }

  /** Today's list gets the task, in the project the suggestion is for. */
  private async makeTask(bot: Bot, suggestion: BotSuggestion): Promise<void> {
    const project: TFile | null = suggestion.project ? findTarget(this.plugin, suggestion.project) : null
    const { store } = this.service
    // Closed first: what fails after this is offered again, and never makes a second task.
    await store.setSuggestion(bot, suggestion.suggestionId, 'accepted')
    try {
      await createTodayTask(this.plugin, suggestion.title, project)
    } catch (error) {
      await store.setSuggestion(bot, suggestion.suggestionId, 'open')
      throw error
    }
    new Notice(t('bot.taskMade', 'Added "{title}" to today', { title: suggestion.title }))
  }

  /** In the middle; what tells of it goes out of the way where it is over the chat. */
  private openChat(chatRunId: string): void {
    if (!this.chat?.openBotRun(chatRunId)) {
      new Notice(t('bot.task.noChat', 'This chat cannot be opened here. It was deleted, or it is on another computer.'))
      return
    }
    if (!this.isWide && this.isDrawerOpen) this.toggleSide()
  }

  private async openNote(path: string): Promise<void> {
    const file = this.app.vault.getFileByPath(path)
    if (file) await this.app.workspace.getLeaf('tab').openFile(file)
  }
}
