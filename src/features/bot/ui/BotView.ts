import { ItemView, Menu, Notice, type TFile, type ViewStateResult, type WorkspaceLeaf } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_BOT } from '@/types'
import type { ChatView } from '@/features/ai-task/ui/chat/ChatView'
import { chatScreenChanged, type ChatScope } from '@/features/ai-task/chat/chatScreen'
import { iconButton, textButton } from '@/features/ai-task/ui/chat/chatDom'
import { openMenuAt } from '@/features/ai-task/ui/chat/chatPicker'
import { trashIsRecoverable } from '@/features/goal/ui/trashWording'
import { createTodayTask } from '@/features/project/addProjectTask'
import { openCreateProject } from '@/features/project/createProjectFromDialog'
import { projectDisplayName } from '@/features/project/instructions/openProjectInstructionsEditor'
import { listOpenProjects } from '@/features/project/openProjects'
import { ProjectView } from '@/features/project/ui/ProjectView'
import { createNameModal } from '@/ui/components/NameModal'
import { showUndoNotice } from '@/ui/components/undoNotice'
import { createIconSpan } from '@/ui/icons'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { createScreenMenuButton } from '@/ui/navigation/screenMenu'
import { viewIconId } from '@/ui/viewIcons'
import { safeNoteName } from '@/utils/safeNoteName'
import type { BotPlugin, BotService } from '../BotService'
import { BotNameTakenError } from '../BotStore'
import { TopGoals, findTarget, projectsOf } from '../botScope'
import { targetOf, type Bot, type BotItem, type BotSuggestion } from '../botTypes'
import { BotHome } from './BotHome'
import { BotMemo } from './BotMemo'
import { openCreateBot } from './CreateBotModal'
import { drawBadge } from './botButton'

const COLLAPSED_STORAGE_KEY = 'taskchute-plus.bot-list-closed.v1'
const NOTES_SETTLE_MS = 300
/** "Next today 16:00" goes by the clock. */
const CLOCK_MS = 60_000

/** From this width on, the chat and what the Bot does are side by side. */
const WIDE = 680

/** The chat is one of the tabs only where there is no room for it beside the others. */
type BotTab = 'chat' | 'home' | 'memo'

interface BotViewState {
  bot?: string
  project?: string
}

/** The Bots (LEV-505): on the left the Bots and the projects, beside them the one chosen: of a Bot the chat with it, and what it does. */
export class BotView extends ItemView {
  private botId: string | null = null
  private projectPath: string | null = null
  private tab: BotTab = 'home'
  private isWide = true
  private query = ''
  private bodyEl!: HTMLElement
  private listEl!: HTMLElement
  private rowsEl!: HTMLElement
  private mainEl!: HTMLElement
  private home: BotHome | null = null
  private memo: BotMemo | null = null
  private project: ProjectView | null = null
  private chat: ChatView | null = null
  /** Under the name of the Bot: what is beside the chat, or in place of it. */
  private sideEl: HTMLElement | null = null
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
    private readonly createChat: (leaf: WorkspaceLeaf, room: string) => ChatView,
  ) {
    super(leaf)
  }

  getViewType(): string {
    return VIEW_TYPE_BOT
  }

  getDisplayText(): string {
    return t('bot.title', 'Bot')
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
    if (typeof project === 'string') this.projectPath = project
    await super.setState(state, result)
    this.draw()
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty()
    this.contentEl.addClass('bot-view')
    const heading = this.contentEl.createDiv({ cls: 'taskchute-screen-heading bot-view__header' })
    createScreenMenuButton(heading, this.plugin, 'bots')
    heading.createEl('h2', { cls: 'bot-view__title', text: t('bot.title', 'Bot') })
    this.bodyEl = this.contentEl.createDiv({ cls: 'bot-view__body' })
    this.listEl = this.bodyEl.createDiv({ cls: 'bot-view__list' })
    this.mainEl = this.bodyEl.createDiv({ cls: 'bot-view__main' })
    this.bodyEl.toggleClass('is-list-closed', this.app.loadLocalStorage(COLLAPSED_STORAGE_KEY) === true)
    const resizing = new ResizeObserver(() => {
      const { clientWidth } = this.mainEl
      // Zero while another tab is in front of this one.
      if (clientWidth === 0 || clientWidth >= WIDE === this.isWide) return
      this.isWide = !this.isWide
      const bot = this.projectPath === null ? this.shownBot() : undefined
      if (bot && this.sideEl) this.buildSide(bot)
    })
    resizing.observe(this.mainEl)
    this.register(() => resizing.disconnect())
    this.drawTop()
    this.rowsEl = this.listEl.createDiv({ cls: 'bot-view__rows' })

    this.unwatch = this.service.store.onChange(() => this.draw())
    const notesChanged = (): void => {
      window.clearTimeout(this.notesTimer)
      this.notesTimer = window.setTimeout(() => {
        this.goals = null
        this.draw()
      }, NOTES_SETTLE_MS)
    }
    this.registerEvent(this.app.metadataCache.on('changed', notesChanged))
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
    this.registerInterval(window.setInterval(() => this.draw(), CLOCK_MS))
    this.app.workspace.onLayoutReady(notesChanged)
    this.draw()
    await Promise.resolve()
  }

  async onClose(): Promise<void> {
    window.clearTimeout(this.notesTimer)
    this.unwatch?.()
    this.leaveMain()
    this.contentEl.empty()
    await Promise.resolve()
  }

  /** Every chat, or those of the project on screen. */
  chatScope(): ChatScope {
    const project = this.projectPath
    return project === null ? { has: () => true } : { project, has: (origin) => origin.project === project }
  }

  /** Goals were turned on or off (viewNotifications). */
  onGoalFeatureSettingsChanged(): void {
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
    this.chosen()
  }

  private showProject(path: string): void {
    this.projectPath = path
    this.chosen()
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
    const search = top.createDiv({ cls: 'search-input-container bot-view__search' })
    const label = t('bot.search', 'Search projects')
    const input = search.createEl('input', { attr: { type: 'search', placeholder: label, 'aria-label': label } })
    input.addEventListener('input', () => {
      this.query = input.value.trim().toLowerCase()
      this.drawList()
    })
    iconButton(top, 'panel-left', t('bot.closeList', 'Close the list'), () => this.setListClosed(true)).addClass('bot-view__close-list')
  }

  private setListClosed(closed: boolean): void {
    this.app.saveLocalStorage(COLLAPSED_STORAGE_KEY, closed || null)
    this.bodyEl.toggleClass('is-list-closed', closed)
  }

  private draw(): void {
    if (!this.service.store.loaded || !this.rowsEl) return
    this.drawList()
    this.drawMain()
  }

  private drawList(): void {
    const { store } = this.service
    const el = this.rowsEl
    const shown = this.projectPath === null ? this.shownBot()?.id : undefined
    el.empty()
    this.heading(el, t('bot.title', 'Bot'), t('bot.create.title', 'Create a bot'), () => this.createBot())
    for (const bot of store.bots.filter((candidate) => !candidate.archived)) this.botRow(el, bot, bot.id === shown)
    this.heading(el, t('taskChuteView.navigation.projects', 'Projects'), t('bot.create.createProject', 'Create a project'), () =>
      openCreateProject(this.plugin, (file) => this.showProject(file.path)),
    )
    for (const file of listOpenProjects(this.app, this.plugin.pathManager)) {
      const name = projectDisplayName(this.plugin, file)
      if (!name.toLowerCase().includes(this.query)) continue
      const row = this.row(el, `📁 ${name}`, file.path === this.projectPath, () => this.showProject(file.path))
      row.dataset.project = file.path
    }
    const archived = store.bots.filter((bot) => bot.archived)
    if (archived.length === 0) return
    el.createDiv({ cls: 'bot-view__heading' }).createSpan({ text: t('bot.archived', 'Archived') })
    for (const bot of archived) {
      const row = el.createDiv({ cls: 'bot-view__row is-archived', attr: { 'data-bot': bot.id } })
      createIconSpan(row, 'bot')
      row.createSpan({ cls: 'bot-view__name', text: bot.name })
      this.menuButton(row, () => this.archivedMenu(bot))
    }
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
    drawBadge(row.createSpan({ cls: 'bot-badge' }), this.service.store.waiting(bot.id))
    this.menuButton(row, () => this.botMenu(bot))
  }

  private menuButton(row: HTMLElement, menu: () => Menu): void {
    iconButton(row, 'more-horizontal', t('bot.more', 'More'), (button) => openMenuAt(menu(), button)).addClass('bot-view__more')
  }

  private botMenu(bot: Bot): Menu {
    const menu = new Menu()
    menu.addItem((item) => item.setTitle(t('bot.rename', 'Rename')).setIcon('pencil').onClick(() => this.renameBot(bot)))
    menu.addSeparator()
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
      create: async (name, projects) => {
        try {
          const isFirst = this.service.store.bots.length === 0
          const bot = await this.service.store.create(name, projects)
          // The first one works where it was made. After that, none chosen means it was turned off.
          if (isFirst && this.service.runner.host === 'none') await this.service.runner.runHere()
          this.tab = 'home'
          this.showBot(bot.id)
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
    if (confirmed) this.save(this.service.store.remove(bot))
  }

  private save(saving: Promise<unknown>): void {
    saving.catch((error: unknown) => this.failed(error))
  }

  private failed(error: unknown): void {
    console.error('[Bot] Could not save', error)
    new Notice(t('bot.saveFailed', 'Could not save it.'))
  }

  // --- the right side ---

  private drawMain(): void {
    const bot = this.shownBot()
    const shown = this.projectPath !== null ? `project:${this.projectPath}` : bot ? `bot:${bot.room}:${this.service.chats.canOpen}` : 'none'
    if (shown !== this.built) {
      this.leaveMain()
      this.built = shown
      if (this.projectPath !== null) this.buildProject(this.projectPath)
      else if (bot) this.buildBot(bot)
      else this.buildNone()
    }
    if (bot) this.home?.draw(bot)
    void this.memo?.update()
    const badge = this.mainEl.querySelector<HTMLElement>('.bot-view__open-list .bot-badge')
    if (badge) drawBadge(badge, this.service.store.waiting())
  }

  private leaveMain(): void {
    this.memo?.destroy()
    this.memo = null
    this.home = null
    this.sideEl = null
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
    this.mainEl.removeClasses(['is-project', 'is-bot'])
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

  private buildProject(path: string): void {
    this.openListButton(this.mainEl.createDiv({ cls: 'bot-view__bar' }))
    // The screen of the project, as in a tab of its own.
    const project = new ProjectView(this.leaf, this.plugin, {
      onDeleted: () => {
        this.projectPath = null
        this.chosen()
      },
    })
    this.project = project
    this.mainEl.addClass('is-project')
    this.mainEl.appendChild(project.containerEl)
    project.load()
    void project.onOpen().then(() => project.show(path))
  }

  private buildBot(bot: Bot): void {
    const head = this.mainEl.createDiv({ cls: 'bot-view__bot' })
    this.openListButton(head)
    head.createEl('h2', { cls: 'bot-view__bot-name', text: `🤖 ${bot.name}`, attr: { title: bot.name } })
    const columns = this.mainEl.createDiv({ cls: 'bot-view__columns' })
    if (this.service.chats.canOpen) {
      const chat = this.createChat(this.leaf, bot.room)
      this.chat = chat
      this.mainEl.addClass('is-bot')
      columns.appendChild(chat.containerEl)
      chat.load()
      void chat.onOpen()
    }
    this.sideEl = columns.createDiv({ cls: 'bot-view__side' })
    this.buildSide(bot)
  }

  /** The tabs, and the one chosen. The chat stays as it is. */
  private buildSide(bot: Bot): void {
    const side = this.sideEl
    if (!side) return
    this.memo?.destroy()
    this.memo = null
    this.home = null
    side.empty()
    const tabs: BotTab[] = this.chat && !this.isWide ? ['chat', 'home', 'memo'] : ['home', 'memo']
    const shown = tabs.includes(this.tab) ? this.tab : 'home'
    this.mainEl.toggleClass('is-wide', this.isWide && this.chat !== null)
    this.mainEl.toggleClass('is-chat', shown === 'chat')
    const tabsEl = side.createDiv({
      cls: 'ai-board-view-switch project-screen__tabs bot-view__tabs',
      attr: { role: 'group', 'aria-label': t('projectScreen.tabs.label', 'What to show') },
    })
    const names: Record<BotTab, string> = { chat: t('bot.tab.chat', 'Chat'), home: t('bot.tab.home', 'Home'), memo: t('bot.tab.memo', 'Notes') }
    for (const tab of tabs) {
      const isActive = tab === shown
      const button = tabsEl.createEl('button', {
        cls: `ai-board-view-switch__segment${isActive ? ' is-active' : ''}`,
        attr: { type: 'button', 'data-tab': tab, 'aria-pressed': String(isActive) },
        text: names[tab],
      })
      button.addEventListener('click', () => this.showTab(tab))
    }
    if (shown === 'chat') return
    const content = side.createDiv({ cls: `bot-view__content is-${shown}` })
    if (shown === 'memo') {
      this.memo = new BotMemo(content, bot, this.service.store, (path) => void this.openNote(path))
      return
    }
    this.home = new BotHome(content, {
      app: this.app,
      store: this.service.store,
      runner: this.service.runner,
      goals: (shownBot) => this.topGoals().of(projectsOf(this.plugin, shownBot)),
      goalOf: (about) => this.goalOf(about),
      makeTask: (shownBot, suggestion) => this.makeTask(shownBot, suggestion),
      talk: this.chat ? (shownBot, send) => this.talk(shownBot, send) : null,
    })
    this.home.draw(bot)
  }

  private showTab(tab: BotTab): void {
    this.tab = tab
    const bot = this.shownBot()
    if (bot) this.buildSide(bot)
    this.draw()
  }

  private talk(bot: Bot, send: string): void {
    if (!this.isWide) this.showTab('chat')
    this.chat?.openNew({ bot: bot.room, send })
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

  private async openNote(path: string): Promise<void> {
    const file = this.app.vault.getFileByPath(path)
    if (file) await this.app.workspace.getLeaf('tab').openFile(file)
  }
}
