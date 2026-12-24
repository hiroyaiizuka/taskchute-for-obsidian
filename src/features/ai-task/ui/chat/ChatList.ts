import { SearchComponent, setIcon } from 'obsidian'
import { getCurrentLocale, t } from '@/i18n'
import type { AgentSessionHistory, AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'
import type { AiTaskHost } from '@/features/ai-task/types'
import { threadKey } from '@/features/ai-task/chat/ChatThreadStore'
import { agentLabel } from '@/features/ai-task/chat/chatWording'
import { createIconSpan } from '@/ui/icons'
import { renderAiAgentIcon } from '../agentIcons'
import { iconButton } from './chatDom'

/** A chat that has an agent now, or had one when Obsidian closed. */
export interface ActiveChat extends ChatPlace {
  runId: string
  host: AiTaskHost
  title: string
  snippet: string
  startedAt: number
  state: 'working' | 'waiting' | 'idle' | 'interrupted'
  /** The agent's own id, to leave the same chat out of the past ones. */
  sessionId?: string
}

/** Which project a chat belongs to, and whether the screen beside the list is about it. */
export interface ChatPlace {
  /** The project's note; undefined when it has none, or the note is gone. */
  project?: string
  onScreen: boolean
}

/** A chat of another device of the vault. */
export interface ElsewhereChat extends ChatPlace {
  id: string
  host: AiTaskHost
  title: string
  updatedAt: number
}

export type KnownChats = ReadonlyMap<string, ChatPlace & { name: string }>

export interface ChatListHost {
  active(): readonly ActiveChat[]
  history(): { history: AgentSessionHistory; folder: string } | undefined
  /** The past chats whose origin is known, by `threadKey`, with the name they were given. */
  known(): KnownChats
  /** The chats of the vault that this device does not have. */
  elsewhere(): readonly ElsewhereChat[]
  projectName(path: string): string
  /** What is open beside the list: a run's id, a session's or that of a chat of another device. */
  selected(): { runId?: string; sessionId?: string; elsewhereId?: string }
  openActive(runId: string): void
  openPast(item: AgentSessionListItem): void
  openElsewhere(id: string): void
  close(chat: ActiveChat): void
  /** A new chat about what the screen shows. */
  create(): void
  /** A new chat of this project, or of none. */
  createIn(project: string | undefined): void
  /** Asks which project a new chat is of. */
  chooseProject(button: HTMLElement): void
  folded: { has(project: string): boolean; toggle(project: string): void }
}

export type ChatListTab = 'screen' | 'all'

interface Group {
  /** A project's note, or '' for the rows of no heading or no project. */
  id: string
  el: HTMLElement
  waitingEl?: HTMLElement
  activeEl: HTMLElement
  pastEl: HTMLElement
  /** When something was last said in one of its past chats. */
  latest: number
}

const SEARCH_DELAY_MS = 250
const LOAD_MORE_DISTANCE = 120

/** The chats of the screen beside it, or all of them by project: those going on, then the past ones, newest first. */
export class ChatList {
  readonly el: HTMLElement
  private readonly search: SearchComponent
  private readonly archivedButton: HTMLElement
  private readonly tabButtons: Record<ChatListTab, HTMLButtonElement>
  private readonly badgeEl: HTMLElement
  private readonly headingEl: HTMLElement
  private readonly scrollEl: HTMLElement
  private readonly groupsEl: HTMLElement
  private readonly messageEl: HTMLElement
  private tab_: ChatListTab = 'screen'
  private archived = false
  private groups = new Map<string, Group>()
  private nextCursor: number | null = null
  private loading = false
  /** Which chats the groups were filled with; others are read when it changes. */
  private filledWith = ''
  /** Bumped by each new listing, so that a page of the one before is dropped. */
  private generation = 0
  private searchTimer: number | undefined

  constructor(
    parent: HTMLElement,
    private readonly host: ChatListHost,
  ) {
    this.el = parent.createDiv({ cls: 'ai-chat__list' })
    const header = this.el.createDiv({ cls: 'nav-header' })
    const buttons = header.createDiv({ cls: 'nav-buttons-container' })
    const button = (icon: string, label: string, onClick: () => void): HTMLElement => {
      const el = buttons.createDiv({ cls: 'clickable-icon nav-action-button', attr: { 'aria-label': label, role: 'button', tabindex: '0' } })
      setIcon(el, icon)
      onPress(el, onClick)
      return el
    }
    button('square-pen', t('aiChat.newChat', 'New chat'), () => this.host.create())
    button('refresh-cw', t('aiChat.refresh', 'Reload'), () => void this.refresh())
    this.archivedButton = button('archive', t('aiChat.archived', 'Archived'), () => {
      this.archived = !this.archived
      this.archivedButton.toggleClass('is-active', this.archived)
      this.archivedButton.setAttr('aria-pressed', String(this.archived))
      void this.reload()
    })
    this.archivedButton.setAttr('aria-pressed', 'false')
    const tabs = this.el.createDiv({ cls: 'ai-chat__list-tabs', attr: { role: 'group' } })
    const tab = (id: ChatListTab, text: string): HTMLButtonElement => {
      const el = tabs.createEl('button', { cls: 'ai-chat__list-tab', attr: { type: 'button' } })
      el.createSpan({ text })
      el.addEventListener('click', () => this.showTab(id))
      return el
    }
    this.tabButtons = { screen: tab('screen', t('aiChat.thisScreen', 'This screen')), all: tab('all', t('aiChat.all', 'All')) }
    this.badgeEl = this.tabButtons.all.createSpan({ cls: 'ai-chat__badge' })
    this.search = new SearchComponent(this.el.createDiv({ cls: 'ai-chat__list-search' }))
      .setPlaceholder(t('aiChat.search', 'Search chats'))
      .onChange(() => {
        window.clearTimeout(this.searchTimer)
        this.searchTimer = window.setTimeout(() => void this.reload(), SEARCH_DELAY_MS)
      })
    this.headingEl = this.el.createDiv({ cls: 'ai-chat__list-heading' })
    this.headingEl.createSpan({ text: t('aiChat.projects', 'Projects') })
    iconButton(this.headingEl, 'plus', t('aiChat.newChat', 'New chat'), (plus) => this.host.chooseProject(plus))
    this.scrollEl = this.el.createDiv({ cls: 'nav-files-container ai-chat__list-rows', attr: { role: 'list' } })
    this.groupsEl = this.scrollEl.createDiv()
    this.messageEl = this.scrollEl.createDiv({ cls: 'ai-chat__list-message' })
    this.scrollEl.addEventListener('scroll', () => {
      const { scrollTop, clientHeight, scrollHeight } = this.scrollEl
      if (scrollTop + clientHeight >= scrollHeight - LOAD_MORE_DISTANCE) void this.loadMore()
    })
    this.markTab()
  }

  destroy(): void {
    window.clearTimeout(this.searchTimer)
    this.generation += 1
  }

  get tab(): ChatListTab {
    return this.tab_
  }

  showTab(tab: ChatListTab): void {
    if (tab === this.tab_) return
    this.tab_ = tab
    this.markTab()
    this.clear()
    void this.reload()
  }

  /** Draws the chats that are going on, and which row is open. */
  render(): void {
    if (this.host.history() && this.filling() !== this.filledWith) {
      void this.reload()
      return
    }
    const active = this.host.active()
    const elsewhere = this.tab_ === 'screen' ? active.filter(({ state, onScreen }) => state === 'waiting' && !onScreen).length : 0
    this.badgeEl.setText(elsewhere > 0 ? String(elsewhere) : '')
    const query = this.query.toLowerCase()
    const shown = this.archived
      ? []
      : active.filter(
          ({ title, snippet, onScreen }) =>
            (this.tab_ === 'all' || onScreen) && (!query || `${title}\n${snippet}`.toLowerCase().includes(query)),
        )
    for (const chat of shown) this.group(this.groupOf(chat.project))
    const listed = new Set(active.flatMap(({ host, sessionId }) => (sessionId === undefined ? [] : threadKey(host, sessionId))))
    let rows = 0
    for (const group of this.groups.values()) {
      const own = shown.filter(({ project }) => this.groupOf(project) === group.id)
      group.activeEl.empty()
      for (const chat of own) this.activeRow(group.activeEl, chat)
      const past = this.markPast(group.pastEl, listed)
      rows += own.length + past
      group.el.toggleClass('is-hidden', own.length + past === 0)
      group.waitingEl?.toggleClass('is-waiting', own.some(({ state }) => state === 'waiting'))
    }
    this.arrange(shown)
    this.renderMessage(rows)
  }

  /** Reads the agents' own files again. */
  async refresh(): Promise<void> {
    const found = this.host.history()
    if (!found) {
      this.clear()
      this.messageEl.setText(t('aiChat.unavailable', 'AI is off, or this device cannot run it.'))
      return
    }
    if (this.groups.size === 0) this.messageEl.setText(t('aiChat.loading', 'Loading…'))
    await found.history.refresh()
    // Read ahead for the search, in the background.
    void found.history.prepareSearch(found.folder)
    await this.reload()
  }

  private get query(): string {
    return this.search.getValue().trim()
  }

  private markTab(): void {
    for (const id of ['screen', 'all'] as const) {
      this.tabButtons[id].toggleClass('is-active', id === this.tab_)
      this.tabButtons[id].setAttr('aria-pressed', String(id === this.tab_))
    }
    this.headingEl.toggleClass('is-hidden', this.tab_ !== 'all')
  }

  // --- the groups ---

  private groupOf(project: string | undefined): string {
    return this.tab_ === 'all' ? (project ?? '') : ''
  }

  /** The past chats each group is to show. */
  private wanted(known = this.host.known()): Map<string, Set<string>> {
    const wanted = new Map<string, Set<string>>()
    for (const [key, { project, onScreen }] of known) {
      if (this.tab_ === 'screen' && !onScreen) continue
      const id = this.groupOf(project)
      wanted.set(id, (wanted.get(id) ?? new Set()).add(key))
    }
    return wanted
  }

  private filling(): string {
    return JSON.stringify([
      [...this.wanted()].map(([id, keys]) => [id, id && this.host.projectName(id), [...keys]]),
      this.elsewhere().map(({ id, project, title, updatedAt }) => [id, project && this.host.projectName(project), title, updatedAt]),
    ])
  }

  /** The chats of other devices to list; only their names can be searched, and none is in this device's archive. */
  private elsewhere(): ElsewhereChat[] {
    if (this.archived) return []
    const query = this.query.toLowerCase()
    return this.host
      .elsewhere()
      .filter(({ onScreen, title }) => (this.tab_ === 'all' || onScreen) && title.toLowerCase().includes(query))
  }

  private clear(): void {
    this.groups.clear()
    this.groupsEl.empty()
    this.filledWith = ''
  }

  private group(id: string): Group {
    const known = this.groups.get(id)
    if (known) return known
    const el = this.groupsEl.createDiv({ cls: 'ai-chat__group', attr: { 'data-project': id } })
    const waitingEl = this.tab_ === 'all' ? this.groupHead(el, id) : undefined
    const rowsEl = el.createDiv({ cls: 'ai-chat__group-rows' })
    const group: Group = { id, el, waitingEl, activeEl: rowsEl.createDiv(), pastEl: rowsEl.createDiv(), latest: 0 }
    this.groups.set(id, group)
    return group
  }

  /** A search shows what it found. */
  private isFolded(id: string): boolean {
    return !this.query && this.host.folded.has(id)
  }

  /** A project's name, that folds its chats; returns the mark of one that waits, for while they are folded. */
  private groupHead(el: HTMLElement, id: string): HTMLElement {
    const head = el.createDiv({ cls: 'ai-chat__group-head tree-item-self is-clickable', attr: { role: 'button', tabindex: '0' } })
    const mark = (): void => {
      const folded = this.isFolded(id)
      el.toggleClass('is-folded', folded)
      head.setAttr('aria-expanded', String(!folded))
    }
    createIconSpan(head, 'chevron-down').addClass('ai-chat__group-chevron')
    if (id) createIconSpan(head, 'folder')
    head.createSpan({ cls: 'ai-chat__group-name', text: id ? this.host.projectName(id) : t('aiChat.noProject', 'No project') })
    const waitingEl = head.createSpan({ cls: 'ai-chat__group-waiting' })
    if (id) iconButton(head, 'plus', t('aiChat.newChat', 'New chat'), () => this.host.createIn(id))
    onPress(head, () => {
      if (this.query) return
      this.host.folded.toggle(id)
      mark()
    })
    mark()
    return waitingEl
  }

  /** The project something was last said in comes first; the chats of no project are last. */
  private arrange(shown: readonly ActiveChat[]): void {
    const latest = ({ id, latest }: Group): number =>
      id === '' ? -1 : Math.max(latest, ...shown.filter(({ project }) => project === id).map(({ startedAt }) => startedAt))
    const order = [...this.groups.values()].sort((left, right) => latest(right) - latest(left))
    // Left in place while the order stays, so that the focus does too.
    if (order.some(({ el }, index) => this.groupsEl.children[index] !== el)) this.groupsEl.append(...order.map(({ el }) => el))
  }

  private async reload(): Promise<void> {
    this.generation += 1
    const { generation } = this
    const found = this.host.history()
    if (!found) return
    this.loading = true
    // A first search may have to read whole conversations.
    if (this.query) this.messageEl.setText(t('aiChat.searching', 'Searching…'))
    this.filledWith = this.filling()
    const known = this.host.known()
    const wanted = this.wanted(known)
    const request = { folder: found.folder, query: this.query, archived: this.archived, names: namesOf(known) }
    try {
      const filled = await Promise.all(
        [...wanted].map(async ([id, only]) => {
          // Those of no project are read with the ones nothing is known of.
          if (this.tab_ === 'all' && id === '') return { id, items: [] }
          return { id, items: (await found.history.page({ ...request, only, limit: Infinity })).items }
        }),
      )
      if (generation !== this.generation) return
      const rest = this.tab_ === 'all' ? await found.history.page({ ...request, ...withoutProject(known, wanted) }) : { items: [], nextCursor: null }
      if (generation !== this.generation) return
      const { filledWith } = this
      this.clear()
      this.filledWith = filledWith
      this.nextCursor = rest.nextCursor
      const elsewhere = this.elsewhere()
      const own = [...filled, { id: '', items: rest.items }]
      const groups = new Set([...own.map(({ id }) => id), ...elsewhere.map(({ project }) => this.groupOf(project))])
      for (const id of groups) {
        const items = own.filter((group) => group.id === id).flatMap((group) => group.items)
        this.addPast(id, items, known, elsewhere.filter(({ project }) => this.groupOf(project) === id))
      }
    } finally {
      if (generation === this.generation) this.loading = false
    }
    this.render()
  }

  /** More of the chats of no project, which are the last ones. */
  private async loadMore(): Promise<void> {
    const found = this.host.history()
    if (!found || this.loading || this.nextCursor === null || this.isFolded('')) return
    const { generation } = this
    this.loading = true
    try {
      const known = this.host.known()
      const page = await found.history.page({
        folder: found.folder,
        query: this.query,
        archived: this.archived,
        names: namesOf(known),
        ...withoutProject(known, this.wanted(known)),
        cursor: this.nextCursor,
      })
      if (generation !== this.generation) return
      this.nextCursor = page.nextCursor
      this.addPast('', page.items, known)
    } finally {
      if (generation === this.generation) this.loading = false
    }
    this.render()
  }

  private addPast(id: string, items: readonly AgentSessionListItem[], known: KnownChats, elsewhere: readonly ElsewhereChat[] = []): void {
    const rows = [
      ...items.map((item) => ({ at: item.updatedAt, draw: (el: HTMLElement) => this.pastRow(el, item, known) })),
      ...elsewhere.map((chat) => ({ at: chat.updatedAt, draw: (el: HTMLElement) => this.elsewhereRow(el, chat) })),
    ].sort((left, right) => right.at - left.at)
    if (rows.length === 0) return
    const group = this.group(id)
    for (const { draw } of rows) draw(group.pastEl)
    group.latest = Math.max(group.latest, rows[0].at)
  }

  /** Hides the chats that go on, which have a row of their own; returns how many are left. */
  private markPast(pastEl: HTMLElement, listed: ReadonlySet<string>): number {
    const { sessionId, elsewhereId } = this.host.selected()
    let left = 0
    pastEl.querySelectorAll<HTMLElement>('[data-elsewhere]').forEach((row) => {
      left += 1
      row.querySelector('.nav-file-title')?.classList.toggle('is-active', row.dataset['elsewhere'] === elsewhereId)
    })
    pastEl.querySelectorAll<HTMLElement>('[data-session]').forEach((row) => {
      const hidden = listed.has(row.dataset['key'] ?? '')
      if (!hidden) left += 1
      row.toggleClass('is-hidden', hidden)
      row.querySelector('.nav-file-title')?.classList.toggle('is-active', row.dataset['session'] === sessionId)
    })
    return left
  }

  private renderMessage(rows: number): void {
    const text =
      rows > 0
        ? ''
        : this.loading
          ? this.messageEl.getText()
          : this.archived
            ? t('aiChat.emptyArchived', 'Nothing is archived.')
            : this.query
              ? t('aiChat.noMatch', 'No chats match.')
              : this.tab_ === 'screen'
                ? t('aiChat.emptyScreen', 'This screen has no chats yet.')
                : t('aiChat.empty', 'No chats have run in this vault yet.')
    this.messageEl.setText(text)
  }

  // --- the rows ---

  private activeRow(parent: HTMLElement, chat: ActiveChat): void {
    const row = this.row(parent, {
      ...chat,
      at: chat.startedAt,
      open: () => this.host.openActive(chat.runId),
      isOpen: this.host.selected().runId === chat.runId,
    })
    row.el.dataset['run'] = chat.runId
    if (chat.state === 'waiting') row.tagsEl.createSpan({ cls: 'ai-chat__waiting-tag', text: t('aiChat.waiting', 'Needs you') })
    else if (chat.state !== 'idle') row.titleEl.prepend(row.titleEl.createSpan({ cls: `ai-chat__state is-${chat.state}` }))
    iconButton(row.actionsEl, 'x', t('aiChat.close', 'Stop and close'), () => this.host.close(chat))
  }

  private pastRow(parent: HTMLElement, item: AgentSessionListItem, known: KnownChats): void {
    const key = threadKey(item.host, item.id)
    const row = this.row(parent, {
      host: item.host,
      title: known.get(key)?.name || item.title,
      // While searching, where the words are.
      snippet: item.matchText ?? item.lastText ?? item.firstText ?? '',
      at: item.updatedAt,
      open: () => this.host.openPast(item),
      isOpen: this.host.selected().sessionId === item.id,
    })
    row.el.dataset['session'] = item.id
    row.el.dataset['key'] = key
    const label = item.archived ? t('aiChat.restore', 'Take out of the archive') : t('aiChat.archive', 'Archive')
    iconButton(row.actionsEl, item.archived ? 'archive-restore' : 'archive', label, () => {
      const history = this.host.history()?.history
      if (item.archived) history?.restoreSession(item.host, item.id)
      else history?.archiveSession(item.host, item.id)
      row.el.remove()
      this.render()
    })
  }

  private elsewhereRow(parent: HTMLElement, chat: ElsewhereChat): void {
    const row = this.row(parent, {
      ...chat,
      snippet: '',
      at: chat.updatedAt,
      open: () => this.host.openElsewhere(chat.id),
      isOpen: this.host.selected().elsewhereId === chat.id,
    })
    row.el.dataset['elsewhere'] = chat.id
    row.metaEl.createSpan({ cls: 'ai-chat__elsewhere-tag', text: t('aiChat.elsewhere.tag', 'Another computer') })
  }

  private row(
    parent: HTMLElement,
    chat: { host: AiTaskHost; title: string; snippet: string; at: number; open: () => void; isOpen: boolean },
  ): { el: HTMLElement; titleEl: HTMLElement; tagsEl: HTMLElement; actionsEl: HTMLElement; metaEl: HTMLElement } {
    const inTree = this.tab_ === 'all'
    const el = parent.createDiv({ cls: 'tree-item nav-file ai-chat__row', attr: { role: 'listitem' } })
    const self = el.createDiv({
      cls: 'tree-item-self nav-file-title is-clickable ai-chat__row-self',
      attr: { tabindex: '0' },
    })
    self.toggleClass('is-active', chat.isOpen)
    self.addEventListener('click', chat.open)
    self.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && event.target === self) chat.open()
    })
    const head = self.createDiv({ cls: 'ai-chat__row-head' })
    const titleEl = head.createDiv({ cls: 'tree-item-inner nav-file-title-content', text: chat.title, attr: { title: chat.title } })
    const tagsEl = head.createDiv({ cls: 'ai-chat__row-tags' })
    const actionsEl = head.createDiv({ cls: 'ai-chat__row-actions' })
    // The tree has short rows, but a search shows what it found.
    if (chat.snippet && (!inTree || this.query)) self.createDiv({ cls: 'ai-chat__row-snippet', text: chat.snippet })
    const meta = self.createDiv({ cls: 'ai-chat__row-meta' })
    if (!inTree) renderAiAgentIcon(meta, chat.host, 14)
    meta.createSpan({ text: agentLabel(chat.host) })
    meta.createSpan({ text: timeAgo(chat.at) })
    return { el, titleEl, tagsEl, actionsEl, metaEl: meta }
  }
}

function namesOf(known: KnownChats): ReadonlyMap<string, string> {
  return new Map([...known].map(([key, { name }]) => [key, name]))
}

/** Those nothing is known of, and those known to have no project, wherever they ran. */
function withoutProject(known: KnownChats, wanted: ReadonlyMap<string, ReadonlySet<string>>): { also?: ReadonlySet<string>; except: ReadonlySet<string> } {
  const also = wanted.get('')
  return { also, except: new Set([...known.keys()].filter((key) => !also?.has(key))) }
}

/** A click, or Enter or Space, on something that is not a button itself. */
function onPress(el: HTMLElement, onClick: () => void): void {
  el.addEventListener('click', onClick)
  el.addEventListener('keydown', (event) => {
    if (event.target !== el || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    onClick()
  })
}

const UNITS: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
]

/** "3 hours ago", in the language of the screens. */
function timeAgo(at: number): string {
  const seconds = Math.round((at - Date.now()) / 1000)
  const format = new Intl.RelativeTimeFormat(getCurrentLocale(), { numeric: 'auto' })
  const [unit, size] = UNITS.find(([, length]) => Math.abs(seconds) >= length) ?? ['minute', 60]
  return format.format(Math.round(seconds / size), unit)
}
