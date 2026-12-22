import { SearchComponent, setIcon } from 'obsidian'
import { getCurrentLocale, t } from '@/i18n'
import type { AgentSessionHistory, AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'
import type { AiTaskHost } from '@/features/ai-task/types'
import { chatAgentName } from '@/features/ai-task/chat/chatWording'
import { renderAiAgentIcon } from '../agentIcons'
import { iconButton } from './chatDom'

/** A chat that has an agent now, or was cut off with Obsidian. */
export interface ActiveChat {
  runId: string
  host: AiTaskHost
  title: string
  snippet: string
  startedAt: number
  state: 'working' | 'waiting' | 'idle' | 'interrupted'
  /** The agent's own id, to leave the same chat out of the past ones. */
  sessionId?: string
}

export interface ChatListHost {
  active(): readonly ActiveChat[]
  history(): { history: AgentSessionHistory; folder: string } | undefined
  /** What is open beside the list: a run's id or a session's. */
  selected(): { runId?: string; sessionId?: string }
  openActive(runId: string): void
  openPast(item: AgentSessionListItem): void
  close(chat: ActiveChat): void
  create(): void
}

const SEARCH_DELAY_MS = 250
const LOAD_MORE_DISTANCE = 120

/** The chats of this vault: those going on, then the past ones of every agent, newest first. */
export class ChatList {
  readonly el: HTMLElement
  private readonly search: SearchComponent
  private readonly archivedButton: HTMLElement
  private readonly scrollEl: HTMLElement
  private readonly activeEl: HTMLElement
  private readonly pastEl: HTMLElement
  private readonly messageEl: HTMLElement
  private archived = false
  private nextCursor: number | null = null
  private loading = false
  private pastCount = 0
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
      el.addEventListener('click', onClick)
      el.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        onClick()
      })
      return el
    }
    button('square-pen', t('aiChat.newChat', 'New chat'), () => this.host.create())
    button('refresh-cw', t('aiChat.refresh', 'Reload'), () => void this.refresh())
    this.archivedButton = button('archive', t('aiChat.archived', 'Archived'), () => {
      this.archived = !this.archived
      this.archivedButton.toggleClass('is-active', this.archived)
      this.archivedButton.setAttr('aria-pressed', String(this.archived))
      this.render()
      void this.reload()
    })
    this.archivedButton.setAttr('aria-pressed', 'false')
    this.search = new SearchComponent(header.createDiv({ cls: 'ai-chat__list-search' }))
      .setPlaceholder(t('aiChat.search', 'Search chats'))
      .onChange(() => {
        window.clearTimeout(this.searchTimer)
        this.searchTimer = window.setTimeout(() => {
          this.render()
          void this.reload()
        }, SEARCH_DELAY_MS)
      })
    this.scrollEl = this.el.createDiv({ cls: 'nav-files-container ai-chat__list-rows', attr: { role: 'list' } })
    this.activeEl = this.scrollEl.createDiv()
    this.pastEl = this.scrollEl.createDiv()
    this.messageEl = this.scrollEl.createDiv({ cls: 'ai-chat__list-message' })
    this.scrollEl.addEventListener('scroll', () => {
      const { scrollTop, clientHeight, scrollHeight } = this.scrollEl
      if (scrollTop + clientHeight >= scrollHeight - LOAD_MORE_DISTANCE) void this.loadMore()
    })
  }

  destroy(): void {
    window.clearTimeout(this.searchTimer)
    this.generation += 1
  }

  /** Draws the chats that are going on, and which row is open. */
  render(): void {
    this.activeEl.empty()
    const query = this.query.toLowerCase()
    const shown = this.archived
      ? []
      : this.host.active().filter(({ title, snippet }) => !query || `${title}\n${snippet}`.toLowerCase().includes(query))
    for (const chat of shown) this.activeRow(chat)
    const { sessionId } = this.host.selected()
    const active = new Set(this.host.active().flatMap((chat) => chat.sessionId ?? []))
    this.pastEl.querySelectorAll<HTMLElement>('[data-session]').forEach((row) => {
      const id = row.dataset['session'] ?? ''
      row.toggleClass('is-hidden', active.has(id))
      row.querySelector('.nav-file-title')?.classList.toggle('is-active', id === sessionId)
    })
    this.renderMessage(shown.length)
  }

  /** Reads the agents' own files again. */
  async refresh(): Promise<void> {
    const found = this.host.history()
    if (!found) {
      this.messageEl.setText(t('aiChat.unavailable', 'AI is off, or this device cannot run it.'))
      return
    }
    if (this.pastCount === 0) this.messageEl.setText(t('aiChat.loading', 'Loading…'))
    await found.history.refresh()
    // Read ahead for the search, in the background.
    void found.history.prepareSearch(found.folder)
    await this.reload()
  }

  private get query(): string {
    return this.search.getValue().trim()
  }

  private async reload(): Promise<void> {
    this.generation += 1
    this.nextCursor = 0
    this.loading = false
    // A first search may have to read whole conversations.
    if (this.query) this.messageEl.setText(t('aiChat.searching', 'Searching…'))
    await this.loadMore(true)
  }

  private async loadMore(first = false): Promise<void> {
    const found = this.host.history()
    if (!found || this.loading || this.nextCursor === null) return
    const { generation } = this
    this.loading = true
    try {
      const page = await found.history.page({
        folder: found.folder,
        query: this.query,
        archived: this.archived,
        cursor: this.nextCursor,
      })
      if (generation !== this.generation) return
      if (first) {
        this.pastEl.empty()
        this.pastCount = 0
      }
      this.nextCursor = page.nextCursor
      for (const item of page.items) this.pastRow(item)
      this.pastCount += page.items.length
      this.render()
    } finally {
      if (generation === this.generation) this.loading = false
    }
  }

  private renderMessage(activeCount: number): void {
    const past = this.pastEl.querySelectorAll('[data-session]:not(.is-hidden)').length
    const text =
      activeCount + past > 0
        ? ''
        : this.archived
          ? t('aiChat.emptyArchived', 'Nothing is archived.')
          : this.query
            ? t('aiChat.noMatch', 'No chats match.')
            : t('aiChat.empty', 'No chats have run in this vault yet.')
    this.messageEl.setText(text)
  }

  private activeRow(chat: ActiveChat): void {
    const row = this.row(this.activeEl, {
      ...chat,
      at: chat.startedAt,
      open: () => this.host.openActive(chat.runId),
      isOpen: this.host.selected().runId === chat.runId,
    })
    row.el.dataset['run'] = chat.runId
    row.titleEl.prepend(row.titleEl.createSpan({ cls: `ai-chat__state is-${chat.state}` }))
    iconButton(row.actionsEl, 'x', t('aiChat.close', 'Stop and close'), () => this.host.close(chat))
  }

  private pastRow(item: AgentSessionListItem): void {
    const row = this.row(this.pastEl, {
      host: item.host,
      title: item.title,
      // While searching, where the words are.
      snippet: item.matchText ?? item.lastText ?? item.firstText ?? '',
      at: item.updatedAt,
      open: () => this.host.openPast(item),
      isOpen: this.host.selected().sessionId === item.id,
    })
    row.el.dataset['session'] = item.id
    const label = item.archived ? t('aiChat.restore', 'Take out of the archive') : t('aiChat.archive', 'Archive')
    iconButton(row.actionsEl, item.archived ? 'archive-restore' : 'archive', label, () => {
      const history = this.host.history()?.history
      if (item.archived) history?.restoreSession(item.host, item.id)
      else history?.archiveSession(item.host, item.id)
      row.el.remove()
      this.render()
    })
  }

  private row(
    parent: HTMLElement,
    chat: { host: AiTaskHost; title: string; snippet: string; at: number; open: () => void; isOpen: boolean },
  ): { el: HTMLElement; titleEl: HTMLElement; actionsEl: HTMLElement } {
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
    const actionsEl = head.createDiv({ cls: 'ai-chat__row-actions' })
    if (chat.snippet) self.createDiv({ cls: 'ai-chat__row-snippet', text: chat.snippet })
    const meta = self.createDiv({ cls: 'ai-chat__row-meta' })
    renderAiAgentIcon(meta, chat.host, 14)
    meta.createSpan({ text: chatAgentName(chat.host) })
    meta.createSpan({ text: timeAgo(chat.at) })
    return { el, titleEl, actionsEl }
  }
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
