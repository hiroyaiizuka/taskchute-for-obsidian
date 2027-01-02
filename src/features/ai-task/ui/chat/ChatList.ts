import { SearchComponent } from 'obsidian'
import { getCurrentLocale, t } from '@/i18n'
import { SESSION_PAGE_SIZE, type AgentSessionHistory, type AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'
import type { AiTaskHost } from '@/features/ai-task/types'
import { threadKey } from '@/features/ai-task/chat/ChatThreadStore'
import { agentLabel } from '@/features/ai-task/chat/chatWording'
import type { projectMenuActions } from '@/features/project/projectMenuActions'
import { createIconSpan } from '@/ui/icons'
import { iconButton } from './chatDom'
import { openMenuAt } from './chatPicker'

/** A chat that has an agent now, or had one when Obsidian closed. */
export interface ActiveChat extends ChatPlace {
  recover?: () => void
  select?: () => void
  runId: string
  host: AiTaskHost
  title: string
  snippet: string
  startedAt: number
  updatedAt?: number
  state: 'working' | 'waiting' | 'idle' | 'interrupted'
  /** The agent's own id, to leave the same chat out of the past ones. */
  sessionId?: string
}

export interface ChatPlace {
  /** The project's note; undefined when it has none, or the note is gone. */
  project?: string
  /** Likewise, the note of the goal it is about. */
  goal?: string
  isTask?: boolean
}

/** A chat of another device of the vault. */
export interface ElsewhereChat extends ChatPlace {
  id: string
  host: AiTaskHost
  title: string
  updatedAt: number
}

/** A hidden session stays known so it cannot return as unclassified agent history. */
export type KnownChats = ReadonlyMap<string, (ChatPlace & { name: string }) | undefined>

export interface ChatListHost {
  active(): readonly ActiveChat[]
  archiveChanged?(): void
  history(): { history: AgentSessionHistory; folder: string } | undefined
  /** The past chats whose origin is known, by `threadKey`, with the name they were given. */
  known(): KnownChats
  /** The chats of the vault that this device does not have. */
  elsewhere(): readonly ElsewhereChat[]
  projectName(path: string): string
  projectMenu?: ReturnType<typeof projectMenuActions>
  goalName(path: string): string
  /** What is open beside the list: a run's id, a session's or that of a chat of another device. */
  selected(): { tab?: symbol; runId?: string; sessionId?: string; elsewhereId?: string }
  openActive(runId: string): void
  openPast(item: AgentSessionListItem): void
  openElsewhere(id: string): void
  close(chat: ActiveChat): void
  /** A new chat of this project, or of none. */
  createIn(project: string | undefined): void
  /** Asks what to do with the goal, and starts a chat about it. */
  createForGoal(goal: string, button: HTMLElement): void
  /** Asks which project a new chat is of. */
  chooseProject(button: HTMLElement): void
  /** By the note of the goal or project. */
  folded: { has(path: string): boolean; toggle(path: string): void }
}

/** The headings of all chats, in this order: each chat is below the first one that fits. */
const SECTIONS = ['projects', 'goals', 'tasks', 'sessions'] as const
const SHOWN_ORDER: readonly Section[] = ['goals', 'projects', 'tasks', 'sessions']
const SECTION_ICONS: Record<Section, string> = { goals: 'target', projects: 'folder', tasks: 'square-check', sessions: 'message-circle' }
type Section = (typeof SECTIONS)[number]

interface KindSelection {
  chosen?: Section
  initial?: Section
  displayed?: Section
}

interface ListSection {
  el: HTMLElement
  heading: HTMLElement
  rowsEl: HTMLElement
  button: HTMLButtonElement
  mark: HTMLElement
  name: string
}

interface Group {
  /** The note of a goal or project, or a section without such. */
  id: string
  el: HTMLElement
  waitingEl?: HTMLElement
  updateProjectMenu?: () => void
  activeEl: HTMLElement
  /** The past chats, by how long ago something was said, the latest first. */
  past: readonly { el: HTMLElement; headingEl?: HTMLElement; maxAge: number }[]
  /** When something was last said in one of its past chats. */
  latest: number
}

const WEEK_MS = 7 * 24 * 3_600_000
const SEARCH_DELAY_MS = 250
const LOAD_MORE_DISTANCE = 120

export class ChatList {
  readonly el: HTMLElement
  private readonly search: SearchComponent
  private readonly searchEl: HTMLElement
  private readonly searchButton: HTMLElement
  private readonly archivedButton: HTMLElement
  private readonly scrollEl: HTMLElement
  private readonly sections: Record<Section, ListSection>
  private readonly kinds: HTMLElement
  private readonly visibility?: ResizeObserver
  private readonly liveKinds: KindSelection = {}
  private readonly archiveKinds: KindSelection = {}
  private lastOpen: ReturnType<ChatListHost['selected']> = {}
  private following?: 'waiting' | 'reveal' | 'search'
  private readonly revealedPaths = new Set<string>()
  private readonly searchWaiting: HTMLElement
  private readonly messageEl: HTMLElement
  private archived = false
  private groups = new Map<string, Group>()
  private nextCursor: number | null = null
  private refreshing = 0
  private historyReady = false
  private loading?: 'listing' | 'more'
  private listedQuery = ''
  /** Which chats the groups were filled with; others are read when it changes. */
  private filledWith = ''
  /** What the rows of the past chats say, to leave them in place while that stays. */
  private drawn = ''
  private sessionCount = 0
  /** Bumped by each new listing, so that a page of the one before is dropped. */
  private generation = 0
  private searchTimer: number | undefined
  private readonly unwatchPins?: () => void
  private readonly menuLifetime = new AbortController()
  private press?: { dispose(): void; pending?: 'render' | 'refresh' }

  constructor(
    parent: HTMLElement,
    private readonly host: ChatListHost,
  ) {
    this.el = parent.createDiv({ cls: 'ai-chat__list' })
    const nav = this.el.createDiv({ cls: 'ai-chat__list-nav' })
    const button = (icon: string, label: string, onClick: () => void): HTMLElement => {
      const el = nav.createEl('button', { cls: 'ai-chat__list-nav-button', attr: { type: 'button', 'aria-label': label, title: label } })
      createIconSpan(el, icon)
      el.createSpan({ text: label })
      el.addEventListener('click', onClick)
      return el
    }
    button('square-pen', t('aiChat.newChat', 'New chat'), () => this.host.createIn(undefined))
    this.searchButton = button('search', t('aiChat.searchButton', 'Search'), () => this.toggleSearch())
    this.searchButton.setAttr('aria-expanded', 'false')
    this.searchEl = nav.createDiv({ cls: 'ai-chat__list-search is-hidden' })
    this.search = new SearchComponent(this.searchEl)
      .setPlaceholder(t('aiChat.search', 'Search chats'))
      .onChange(() => {
        window.clearTimeout(this.searchTimer)
        this.searchTimer = window.setTimeout(() => void this.reload(), SEARCH_DELAY_MS)
      })
    this.searchEl.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      this.toggleSearch()
      this.searchButton.focus()
    })
    this.archivedButton = button('archive', t('aiChat.archive', 'Archive'), () => {
      this.archived = !this.archived
      this.archivedButton.toggleClass('is-active', this.archived)
      this.archivedButton.setAttr('aria-pressed', String(this.archived))
      this.clear()
      void this.reload()
    })
    this.archivedButton.setAttr('aria-pressed', 'false')
    this.searchWaiting = nav.createSpan({ cls: 'ai-chat__search-waiting is-hidden', text: '?', attr: { role: 'status' } })
    this.kinds = this.el.createDiv({ cls: 'ai-chat__kinds is-hidden', attr: { role: 'group', 'aria-label': t('aiChat.title', 'AI chats') } })
    this.scrollEl = this.el.createDiv({ cls: 'nav-files-container ai-chat__list-rows', attr: { role: 'list' } })
    const names: Record<Section, string> = {
      goals: t('aiChat.goals', 'Goals'),
      projects: t('aiChat.projects', 'Projects'),
      tasks: t('aiChat.tasks', 'Tasks'),
      sessions: t('aiChat.sessions', 'Sessions'),
    }
    const section = (id: Section): ListSection => {
      const name = names[id]
      const button = this.kinds.createEl('button', { text: name, attr: { type: 'button', 'data-kind': id } })
      const mark = button.createSpan({ cls: 'ai-chat__kind-mark', attr: { 'aria-hidden': 'true' } })
      createIconSpan(button, SECTION_ICONS[id], 'ai-chat__kind-icon').setAttr('aria-hidden', 'true')
      button.addEventListener('click', () => {
        this.stopFollowing()
        this.showSections(id)
      })
      const el = this.scrollEl.createDiv({ cls: 'ai-chat__section is-hidden', attr: { 'data-section': id } })
      const heading = el.createDiv({ cls: 'ai-chat__list-heading' })
      heading.createSpan({ text: name })
      if (id === 'projects') iconButton(heading, 'plus', t('projectBoard.newProject', 'Add project'), (plus) => this.host.chooseProject(plus))
      return { el, rowsEl: el.createDiv(), button, mark, heading, name }
    }
    const [goals, projects, tasks, sessions] = SHOWN_ORDER.map(section)
    this.sections = { goals, projects, tasks, sessions }
    this.messageEl = this.scrollEl.createDiv({ cls: 'ai-chat__list-message' })
    this.scrollEl.addEventListener('scroll', () => {
      if (!this.query) this.stopFollowing()
      void this.loadMore('scroll')
    })
    if (typeof ResizeObserver !== 'undefined') {
      this.visibility = new ResizeObserver(() => this.fitRows())
      this.visibility.observe(this.scrollEl)
    }
    this.unwatchPins = host.projectMenu?.watch(
      () => this.render(),
      path => this.groups.get(groupKey('projects', path))?.updateProjectMenu?.(),
    )
  }

  destroy(): void {
    this.press?.dispose()
    this.visibility?.disconnect()
    this.menuLifetime.abort()
    this.unwatchPins?.()
    window.clearTimeout(this.searchTimer)
    this.generation += 1
  }

  private toggleSearch(): void {
    const shows = this.searchEl.classList.contains('is-hidden')
    this.searchEl.toggleClass('is-hidden', !shows)
    this.searchButton.toggleClass('is-active', shows)
    this.searchButton.setAttr('aria-expanded', String(shows))
    if (shows) this.searchEl.querySelector('input')?.focus()
    else if (this.query) {
      window.clearTimeout(this.searchTimer)
      this.search.setValue('')
      void this.reload()
    }
  }

  /** Removing the pressed row before click loses the click, even when the new row looks identical. */
  private holdRow(row: HTMLElement, down: PointerEvent): void {
    if (down.button !== 0 || !down.isPrimary || this.menuLifetime.signal.aborted) return
    const pending = this.press?.pending
    this.press?.dispose()
    const win = row.win
    const listeners = new AbortController()
    const options = { capture: true, signal: listeners.signal }
    let timer: number | undefined
    const dispose = () => {
      listeners.abort()
      win.clearTimeout(timer)
      this.press = undefined
    }
    this.press = { dispose, pending }
    // The browser dispatches click after pointerup, sometimes on the common
    // ancestor of the title and ×. Crossing between them must do neither action.
    const button = row.querySelector('button')
    const onButton = (event: Event) => button && event.composedPath().includes(button)
    const startedOnButton = onButton(down)
    let cancelled = false
    const release = (cancel: boolean) => {
      cancelled ||= cancel
      if (timer !== undefined) return
      timer = win.setTimeout(() => {
        const update = this.press?.pending
        dispose()
        if (update === 'refresh') void this.refresh()
        else if (update === 'render') this.render()
      }, 0)
    }
    win.addEventListener('pointerup', event => {
      if (event.pointerId === down.pointerId) release(!event.composedPath().includes(row) || startedOnButton !== onButton(event))
    }, options)
    win.addEventListener('pointercancel', event => {
      if (event.pointerId === down.pointerId) release(true)
    }, options)
    win.addEventListener('pointerout', event => {
      if (event.pointerId === down.pointerId && !event.relatedTarget && timer === undefined) release(true)
    }, options)
    win.addEventListener('blur', () => release(true), { signal: listeners.signal })
    row.addEventListener('dragstart', () => release(true), options)
    row.addEventListener('click', event => {
      if (cancelled && event.detail) event.stopImmediatePropagation()
    }, options)
  }

  /** Draws the chats that are going on, and which row is open. */
  render(): void {
    if (this.press) {
      this.press.pending ??= 'render'
      return
    }
    if (this.host.history() && this.filling() !== this.filledWith) {
      void this.reload()
      return
    }
    const active = this.host.active()
    const query = this.query.toLowerCase()
    const shown = this.archived ? [] : active.filter(({ title, snippet }) => !query || `${title}\n${snippet}`.toLowerCase().includes(query))
    for (const chat of shown) this.group(this.groupOf(chat))
    const listed = new Set(active.flatMap(({ host, sessionId }) => (sessionId === undefined ? [] : threadKey(host, sessionId))))
    const focused = this.el.ownerDocument.activeElement
    const run = this.el.contains(focused) ? focused?.closest<HTMLElement>('[data-run]')?.dataset.run : undefined
    for (const group of this.groups.values()) {
      const own = shown.filter((chat) => this.groupOf(chat) === group.id)
      group.activeEl.empty()
      for (const chat of own) this.activeRow(group.activeEl, chat)
      let past = 0
      for (const { el, headingEl } of group.past) {
        const left = this.markPast(el, listed)
        past += left
        headingEl?.toggleClass('is-hidden', left === 0)
      }
      group.el.toggleClass('is-hidden', own.length + past === 0)
      group.waitingEl?.toggleClass('is-waiting', own.some(({ state }) => state === 'waiting'))
      group.updateProjectMenu?.()
    }
    this.arrange(shown)
    const waiting: string[] = []
    for (const id of SHOWN_ORDER) {
      const chats = active.filter(chat => this.sectionOf(chat) === id)
      this.markKind(this.sections[id], chats)
      if (chats.some(chat => chat.state === 'waiting')) waiting.push(this.sections[id].name)
    }
    this.searchWaiting.toggleClass('is-hidden', !query || !waiting.length)
    const label = [t('aiChat.waiting', 'Needs you'), ...waiting].join(' · ')
    this.searchWaiting.setAttr('aria-label', label)
    this.searchWaiting.setAttr('title', label)
    this.showSections(this.followSelection(active))
    if (run && focused && !focused.isConnected) {
      const row = Array.from(this.el.querySelectorAll<HTMLElement>('[data-run]')).find(el => el.dataset.run === run)
      row?.querySelector<HTMLElement>(focused.matches('button') ? 'button' : '.ai-chat__row-self')?.focus({ preventScroll: true })
    }
  }

  /** Reads the agents' own files again. */
  async refresh(): Promise<void> {
    if (this.press) {
      this.press.pending = 'refresh'
      return
    }
    const found = this.host.history()
    if (!found) {
      this.clear()
      this.messageEl.setText(t('aiChat.unavailable', 'AI is off, or this device cannot run it.'))
      return
    }
    if (!this.drawn && this.groups.size === 0) this.messageEl.setText(t('aiChat.loading', 'Loading…'))
    this.refreshing++
    try {
      await found.history.refresh()
      if (this.menuLifetime.signal.aborted) return
      void found.history.prepareSearch(found.folder)
      await this.reload()
    } finally {
      this.refreshing--
      this.historyReady = true
      if (!this.menuLifetime.signal.aborted) this.showSections()
    }
  }

  private get query(): string {
    return this.search.getValue().trim()
  }

  private sectionOf({ project, goal, isTask }: ChatPlace): Section {
    const fits: Record<Section, boolean> = { projects: project !== undefined, goals: goal !== undefined, tasks: isTask === true, sessions: true }
    return SECTIONS.find((section) => fits[section]) ?? 'sessions'
  }

  /** The key of the group a chat is in: its section, and its goal or project. */
  private groupOf(place: ChatPlace): string {
    const section = this.sectionOf(place)
    return groupKey(section, section === 'projects' ? place.project : section === 'goals' ? place.goal : undefined)
  }

  /** The past chats each group is to show. */
  private wanted(known: KnownChats): Map<string, Set<string>> {
    const wanted = new Map<string, Set<string>>()
    for (const [key, place] of known) {
      if (!place) continue
      const id = this.groupOf(place)
      wanted.set(id, (wanted.get(id) ?? new Set()).add(key))
    }
    return wanted
  }

  private nameOf(id: string): string {
    const { section, path } = parseKey(id)
    if (path === undefined) return ''
    return section === 'goals' ? this.host.goalName(path) : this.host.projectName(path)
  }

  private filling(): string {
    const known = this.host.known()
    return JSON.stringify([
      [...known].filter(([, place]) => !place).map(([key]) => key),
      [...this.wanted(known)].map(([id, keys]) => [id, this.nameOf(id), [...keys]]),
      this.elsewhere().map((chat) => [chat.id, this.groupOf(chat), this.nameOf(this.groupOf(chat)), chat.title, chat.updatedAt]),
    ])
  }

  /** The chats of other devices to list; only their names can be searched, and none is in this device's archive. */
  private elsewhere(): ElsewhereChat[] {
    if (this.archived) return []
    const query = this.query.toLowerCase()
    return this.host.elsewhere().filter(({ title }) => title.toLowerCase().includes(query))
  }

  private clear(): void {
    this.groups.clear()
    for (const { rowsEl } of Object.values(this.sections)) rowsEl.empty()
    this.filledWith = ''
    this.drawn = ''
    this.sessionCount = 0
  }

  private group(id: string): Group {
    const known = this.groups.get(id)
    if (known) return known
    const { section, path } = parseKey(id)
    const parent = this.sections[section].rowsEl
    const el = parent.createDiv({ cls: 'ai-chat__group', attr: path === undefined ? {} : { 'data-note': path } })
    const head = path === undefined ? undefined : this.groupHead(el, id, path)
    const rowsEl = el.createDiv({ cls: 'ai-chat__group-rows' })
    const heading = (text: string): HTMLElement => rowsEl.createDiv({ cls: 'ai-chat__age', text })
    let group: Group
    if (section === 'sessions') {
      const activeEl = rowsEl.createDiv()
      const past = [
        { headingEl: heading(t('aiChat.pastWeek', 'Past week')), el: rowsEl.createDiv(), maxAge: WEEK_MS },
        { headingEl: heading(t('aiChat.pastTwoWeeks', 'Past 2 weeks')), el: rowsEl.createDiv(), maxAge: 2 * WEEK_MS },
        { headingEl: heading(t('aiChat.older', 'Older')), el: rowsEl.createDiv(), maxAge: Infinity },
      ]
      group = { id, el, activeEl, past, latest: 0 }
    } else {
      group = { id, el, ...head, activeEl: rowsEl.createDiv(), past: [{ el: rowsEl.createDiv(), maxAge: Infinity }], latest: 0 }
    }
    this.groups.set(id, group)
    return group
  }

  private markFold(group: HTMLElement, path: string): void {
    const folded = !this.query && !this.revealedPaths.has(path) && this.host.folded.has(path)
    group.toggleClass('is-folded', folded)
    group.querySelector('.ai-chat__group-head')?.setAttribute('aria-expanded', String(!folded))
  }

  /** The name of a goal or project that folds its chats, and the actions beside it. */
  private groupHead(el: HTMLElement, id: string, path: string, previous?: HTMLElement): Pick<Group, 'waitingEl' | 'updateProjectMenu'> {
    const isGoal = parseKey(id).section === 'goals'
    const head = el.createDiv({ cls: 'ai-chat__group-head tree-item-self is-clickable', attr: { role: 'button', tabindex: '0' } })
    previous?.replaceWith(head)
    createIconSpan(head, 'chevron-down').addClass('ai-chat__group-chevron')
    head.createSpan({ cls: 'ai-chat__group-name', text: `${isGoal ? '🎯' : '📁'} ${this.nameOf(id)}` })
    const waitingEl = head.createSpan({ cls: 'ai-chat__group-waiting' })
    let updateProjectMenu: (() => void) | undefined
    if (!isGoal && this.host.projectMenu) {
      if (parseKey(id).section === 'projects') {
        this.host.projectMenu.bindMove(this.sections.projects.rowsEl, el, head, path,
          () => !this.query && !this.archived && !this.menuLifetime.signal.aborted)
      }
      const menu = this.host.projectMenu.forHeading(path, this.el, this.menuLifetime.signal)
      const more = iconButton(head, 'more-horizontal', t('bot.more', 'More'), (button) => {
        if (!this.el.contains(button)) return
        const actions = menu.open()
        if (actions) openMenuAt(actions, button)
      })
      more.setAttr('aria-haspopup', 'menu')
      updateProjectMenu = () => {
        const state = menu.state()
        if (state === 'available') {
          if (!more.parentElement) waitingEl.after(more)
          return
        }
        more.remove()
        if (state !== 'replaced') return
        const group = this.groups.get(id)
        if (group?.el !== el) return
        const next = this.groupHead(el, id, path, head)
        next.waitingEl?.toggleClass('is-waiting', waitingEl.classList.contains('is-waiting'))
        Object.assign(group, next)
      }
    }
    iconButton(head, 'plus', t('aiChat.newChat', 'New chat'), (plus) => {
      if (isGoal) this.host.createForGoal(path, plus)
      else this.host.createIn(path)
    })
    onPress(head, () => {
      if (this.query) return
      if (!this.revealedPaths.delete(path)) this.host.folded.toggle(path)
      this.markFold(el, path)
    })
    this.markFold(el, path)
    return { waitingEl, updateProjectMenu }
  }

  /** Project headings share the command center order. Other sections keep recency order. */
  private arrange(shown: readonly ActiveChat[]): void {
    const latest = ({ id, latest }: Group): number =>
      Math.max(latest, ...shown.filter((chat) => this.groupOf(chat) === id).map(({ startedAt }) => startedAt))
    const order = [...this.groups.values()].sort((left, right) => latest(right) - latest(left))
    for (const id of SECTIONS) {
      const { rowsEl } = this.sections[id]
      const own = order.filter((group) => parseKey(group.id).section === id)
      if (id === 'projects' && this.host.projectMenu) {
        const path = (group: Group) => group.el.dataset.note ?? ''
        const compare = this.host.projectMenu.order(own.map(path))
        own.sort((left, right) => compare(path(left), path(right)))
      }
      // Left in place while the order stays, so that the focus does too.
      if (own.some((group, index) => rowsEl.children[index] !== group.el)) rowsEl.append(...own.map((group) => group.el))
    }
  }

  private get selection(): KindSelection {
    return this.archived ? this.archiveKinds : this.liveKinds
  }

  private stopFollowing(): void {
    this.lastOpen = { ...this.host.selected() }
    this.following = undefined
  }

  private followSelection(active: readonly ActiveChat[]): Section | undefined {
    const open = { ...this.host.selected() }
    if (open.runId && !open.sessionId) open.sessionId = active.find(chat => chat.runId === open.runId)?.sessionId
    const previous = this.lastOpen
    this.lastOpen = open
    const same = (open.tab && open.tab === previous.tab)
      || (open.sessionId && open.sessionId === previous.sessionId)
      || (open.runId && open.runId === previous.runId)
      || (open.elsewhereId && open.elsewhereId === previous.elsewhereId)
    if (!same) this.following = open.runId || open.sessionId || open.elsewhereId ? 'waiting' : undefined
    if (this.following !== 'waiting') return

    const current = this.selection.displayed
    const target = current && this.selectedRow(current) ? current : SHOWN_ORDER.find(id => this.selectedRow(id))
    if (target) this.following = undefined
    return target
  }

  private selectedRow(id: Section): HTMLElement | null {
    return this.sections[id].rowsEl.querySelector<HTMLElement>('.ai-chat__row:not(.is-hidden) .ai-chat__row-self.is-active')
  }

  private showSections(requested?: Section): void {
    const searching = !!this.query || !!this.listedQuery
    this.kinds.toggleClass('is-hidden', searching)
    const populated = SHOWN_ORDER.filter(id => this.sections[id].rowsEl.querySelector('.ai-chat__group:not(.is-hidden)'))
    const sessions = populated.includes('sessions') || !!this.sections.sessions.mark.textContent
    const selection = this.selection
    const previous = selection.displayed
    if (requested) selection.chosen = requested
    if (!selection.chosen && !searching && this.historyReady && this.loading !== 'listing') selection.initial ??= populated[0]
    const first = populated[0] ?? 'goals'
    const preferred = selection.chosen ?? selection.initial ?? first
    const fallback = previous && populated.includes(previous) ? previous : first
    const current = preferred === 'sessions' && !sessions ? fallback : preferred
    if (!searching) selection.displayed = current
    for (const id of SHOWN_ORDER) {
      const section = this.sections[id]
      const hasRows = populated.includes(id)
      section.el.toggleClass('is-hidden', searching ? !hasRows : id !== current)
      const add = id === 'projects' && !this.archived
      section.heading.toggleClass('is-hidden', !searching && !add)
      section.heading.toggleClass('is-add-only', !searching && add)
      section.button.toggleClass('is-hidden', id === 'sessions' && !sessions)
      section.button.setAttr('aria-pressed', String(id === current))
    }
    if (!searching && previous && current !== previous) this.scrollEl.scrollTop = 0
    if (requested && (searching || current !== previous) && this.selectedRow(requested)) {
      this.following = searching && requested === 'sessions' ? 'search' : 'reveal'
    }
    this.renderMessage(populated.length, !searching && !populated.includes(current) ? this.sections[current].name : undefined)
    this.fitRows()
  }

  private fitRows(): void {
    if (this.query !== this.listedQuery) return
    const current = this.selection.displayed
    if ((this.following === 'reveal' || this.following === 'search') && !this.query && current) {
      const row = this.selectedRow(current)
      if (this.following === 'search' && !row) {
        if (current !== 'sessions' || this.nextCursor === null) this.following = undefined
        else void this.loadMore('search')
        return
      }
      const folded = row?.closest<HTMLElement>('.ai-chat__group.is-folded')
      if (folded?.dataset.note) {
        this.revealedPaths.add(folded.dataset.note)
        this.markFold(folded, folded.dataset.note)
      }
      if (row && this.scrollEl.clientHeight) {
        this.following = undefined
        row.scrollIntoView?.({ block: 'nearest' })
      }
    }
    void this.loadMore('layout')
  }

  private markKind({ name, mark, button }: ListSection, chats: readonly ActiveChat[]): void {
    const labels = [name]
    let marks = ''
    for (const [state, symbol] of [['waiting', '?'], ['interrupted', '!'], ['working', '…']] as const) {
      const count = chats.filter(chat => chat.state === state).length
      if (!count) continue
      marks += symbol
      labels.push(t('aiChat.stateCount', '{state}: {count}', { state: stateLabel(state), count }))
    }
    mark.setText(marks)
    const label = labels.join(' · ')
    button.setAttr('aria-label', label)
    button.setAttr('title', label)
  }

  private async reload(): Promise<void> {
    this.generation += 1
    const { generation } = this
    const found = this.host.history()
    if (!found) return
    const pending = this.loading === 'more' && this.listedQuery === this.query ? SESSION_PAGE_SIZE : 0
    const limit = Math.max(SESSION_PAGE_SIZE, this.sessionCount + pending)
    this.loading = 'listing'
    // A first search may have to read whole conversations.
    if (this.query) this.messageEl.setText(t('aiChat.searching', 'Searching…'))
    this.filledWith = this.filling()
    const known = this.host.known()
    const wanted = this.wanted(known)
    const request = { folder: found.folder, query: this.query, archived: this.archived, names: namesOf(known) }
    try {
      const filled = await Promise.all(
        [...wanted].map(async ([id, only]) => {
          // Those of no goal, project or task are read with the ones nothing is known of.
          if (id === SESSIONS) return { id, items: [] }
          return { id, items: (await found.history.page({ ...request, only, limit: Infinity })).items }
        }),
      )
      if (generation !== this.generation) return
      const rest = await found.history.page({ ...request, ...ofNothing(known, wanted), limit })
      if (generation !== this.generation) return
      // A history read started before pointerdown can also replace the active rows.
      if (this.press) {
        this.press.pending = 'refresh'
        return
      }
      this.listedQuery = request.query
      const groups = new Map(filled.map(({ id, items }) => [id, items]))
      groups.set(SESSIONS, rest.items)
      this.nextCursor = rest.nextCursor
      const { filledWith } = this
      const wording = this.wording(groups, known)
      if (wording !== this.drawn || this.sessionCount !== rest.items.length) {
        const { scrollTop } = this.scrollEl
        this.clear()
        this.filledWith = filledWith
        this.drawn = wording
        this.sessionCount = rest.items.length
        const elsewhere = this.elsewhere()
        for (const id of new Set([...groups.keys(), ...elsewhere.map((chat) => this.groupOf(chat))])) {
          this.addPast(id, groups.get(id) ?? [], known, elsewhere.filter((chat) => this.groupOf(chat) === id))
        }
        this.scrollEl.scrollTop = scrollTop
      }
    } finally {
      if (generation === this.generation) this.loading = undefined
    }
    this.render()
  }

  /** What the rows of the past chats say: a click that brings Obsidian back is not to lose its row. */
  private wording(groups: ReadonlyMap<string, readonly AgentSessionListItem[]>, known: KnownChats): string {
    return JSON.stringify([
      this.filledWith,
      this.query,
      this.archived,
      [...groups].map(([id, items]) => [
        id,
        items.map((item) => {
          const key = threadKey(item.host, item.id)
          return [key, known.get(key)?.name || item.title, snippetOf(item), timeAgo(item.updatedAt), ageOf(item.updatedAt)]
        }),
      ]),
    ])
  }

  /** More of the chats of no goal, project or task, which are the last ones. */
  private async loadMore(trigger: 'scroll' | 'layout' | 'search'): Promise<void> {
    if (this.loading || this.nextCursor === null || this.sections.sessions.el.classList.contains('is-hidden')) return
    const { clientHeight, scrollHeight, scrollTop } = this.scrollEl
    if (trigger === 'layout' && !clientHeight) return
    const distance = trigger === 'scroll' || scrollTop > 0 ? LOAD_MORE_DISTANCE : 0
    if (trigger !== 'search' && scrollTop + clientHeight < scrollHeight - distance) return
    const found = this.host.history()
    if (!found || this.query !== this.listedQuery) return
    const { generation, nextCursor } = this
    this.loading = 'more'
    try {
      const known = this.host.known()
      const page = await found.history.page({
        folder: found.folder,
        query: this.query,
        archived: this.archived,
        names: namesOf(known),
        ...ofNothing(known, this.wanted(known)),
        cursor: nextCursor,
      })
      if (generation !== this.generation) return
      this.nextCursor = page.nextCursor !== null && page.nextCursor > nextCursor ? page.nextCursor : null
      this.sessionCount += page.items.length
      this.addPast(SESSIONS, page.items, known)
    } finally {
      if (generation === this.generation) this.loading = undefined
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
    for (const { at, draw } of rows) {
      const age = Date.now() - at
      const part = group.past.find(({ maxAge }) => age < maxAge) ?? group.past[group.past.length - 1]
      draw(part.el)
    }
    group.latest = Math.max(group.latest, rows[0].at)
  }

  /** Hides the chats that go on, which have a row of their own; returns how many are left. */
  private markPast(pastEl: HTMLElement, listed: ReadonlySet<string>): number {
    const { sessionId, elsewhereId } = this.host.selected()
    let left = 0
    pastEl.querySelectorAll<HTMLElement>('[data-elsewhere]').forEach((row) => {
      left += 1
      markCurrent(row, row.dataset['elsewhere'] === elsewhereId)
    })
    pastEl.querySelectorAll<HTMLElement>('[data-session]').forEach((row) => {
      const hidden = listed.has(row.dataset['key'] ?? '')
      if (!hidden) left += 1
      row.toggleClass('is-hidden', hidden)
      markCurrent(row, !hidden && row.dataset['session'] === sessionId)
    })
    return left
  }

  private renderMessage(categories: number, emptyKind: string | undefined): void {
    if (!this.host.history()) this.messageEl.setText(t('aiChat.unavailable', 'AI is off, or this device cannot run it.'))
    else if (categories && !emptyKind) this.messageEl.setText('')
    else if (this.refreshing || this.loading) this.messageEl.setText(this.query ? t('aiChat.searching', 'Searching…') : t('aiChat.loading', 'Loading…'))
    else if (categories && emptyKind) this.messageEl.setText(t('aiChat.emptyScreen', '“{name}” has no chats yet.', { name: emptyKind }))
    else if (this.archived) this.messageEl.setText(t('aiChat.emptyArchived', 'Nothing is archived.'))
    else if (this.query) this.messageEl.setText(t('aiChat.noMatch', 'No chats match.'))
    else this.messageEl.setText(t('aiChat.empty', 'No chats have run in this vault yet.'))
  }

  // --- the rows ---

  private activeRow(parent: HTMLElement, chat: ActiveChat): void {
    const row = this.row(parent, {
      ...chat,
      at: chat.updatedAt ?? chat.startedAt,
      status: chat.state === 'idle' ? undefined : stateLabel(chat.state),
      open: () => {
        if (this.el.contains(row.el)) (chat.recover ?? chat.select ?? (() => this.host.openActive(chat.runId)))()
      },
      isOpen: this.host.selected().runId === chat.runId,
    })
    row.el.dataset['run'] = chat.runId
    row.el.addEventListener('pointerdown', event => this.holdRow(row.el, event))
    if (chat.state === 'waiting') {
      const text = t('aiChat.waiting', 'Needs you')
      row.tagsEl.createSpan({ cls: 'ai-chat__waiting-tag', text, attr: { title: text } })
    } else if (chat.state !== 'idle') row.titleEl.prepend(row.titleEl.createSpan({ cls: `ai-chat__state is-${chat.state}` }))
    if (chat.recover) return
    iconButton(row.actionsEl, 'x', t('aiChat.close', 'Stop and close'), () => this.host.close(chat))
  }

  private pastRow(parent: HTMLElement, item: AgentSessionListItem, known: KnownChats): void {
    const key = threadKey(item.host, item.id)
    const row = this.row(parent, {
      host: item.host,
      title: known.get(key)?.name || item.title,
      // While searching, where the words are.
      snippet: snippetOf(item),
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
      this.host.archiveChanged?.()
      row.el.remove()
      this.drawn = ''
      this.render()
    })
  }

  private elsewhereRow(parent: HTMLElement, chat: ElsewhereChat): void {
    const text = t('aiChat.elsewhere.tag', 'Another computer')
    const row = this.row(parent, {
      ...chat,
      status: text,
      snippet: '',
      at: chat.updatedAt,
      open: () => this.host.openElsewhere(chat.id),
      isOpen: this.host.selected().elsewhereId === chat.id,
    })
    row.el.dataset['elsewhere'] = chat.id
    row.tagsEl.createSpan({ cls: 'ai-chat__elsewhere-tag', text, attr: { title: text } })
  }

  private row(
    parent: HTMLElement,
    chat: { host: AiTaskHost; title: string; snippet: string; at: number; open: () => void; isOpen: boolean; status?: string },
  ): { el: HTMLElement; titleEl: HTMLElement; tagsEl: HTMLElement; actionsEl: HTMLElement } {
    const agent = agentLabel(chat.host)
    const time = chat.at ? timeAgo(chat.at) : ''
    const label = [chat.title, agent, time, chat.status].filter(Boolean).join(' · ')
    const el = parent.createDiv({ cls: 'tree-item nav-file ai-chat__row', attr: { role: 'listitem' } })
    const self = el.createDiv({
      cls: 'tree-item-self nav-file-title is-clickable ai-chat__row-self',
      attr: { role: 'group', tabindex: '0', 'aria-label': label, title: label },
    })
    markCurrent(el, chat.isOpen)
    onPress(self, () => {
      if (this.query && self.classList.contains('is-active')) this.following = 'waiting'
      chat.open()
    })
    const head = self.createDiv({ cls: 'ai-chat__row-head' })
    const titleEl = head.createDiv({ cls: 'tree-item-inner nav-file-title-content', text: chat.title })
    const tagsEl = head.createDiv({ cls: 'ai-chat__row-tags' })
    const meta = head.createDiv({ cls: 'ai-chat__row-meta' })
    meta.createSpan({ cls: 'ai-chat__row-agent', text: agent })
    if (time) meta.createSpan({ text: time })
    const actionsEl = head.createDiv({ cls: 'ai-chat__row-actions' })
    if (chat.snippet && this.query) self.createDiv({ cls: 'ai-chat__row-snippet', text: chat.snippet })
    return { el, titleEl, tagsEl, actionsEl }
  }
}

function markCurrent(row: HTMLElement, current: boolean): void {
  const self = row.querySelector<HTMLElement>('.ai-chat__row-self')!
  self.classList.toggle('is-active', current)
  if (current) self.setAttribute('aria-current', 'true')
  else self.removeAttribute('aria-current')
}

function stateLabel(state: Exclude<ActiveChat['state'], 'idle'>): string {
  if (state === 'waiting') return t('aiChat.waiting', 'Needs you')
  if (state === 'interrupted') return t('taskChuteView.aiTask.status.interrupted', 'Interrupted')
  return t('threadPanel.working', 'Working')
}

function namesOf(known: KnownChats): ReadonlyMap<string, string> {
  return new Map([...known].map(([key, place]) => [key, place?.name ?? '']))
}

/** Those nothing is known of, and those known to be of no goal, project or task, wherever they ran. */
function ofNothing(known: KnownChats, wanted: ReadonlyMap<string, ReadonlySet<string>>): { also?: ReadonlySet<string>; except: ReadonlySet<string> } {
  const also = wanted.get(SESSIONS)
  return { also, except: new Set([...known.keys()].filter((key) => !also?.has(key))) }
}

function snippetOf({ matchText, lastText, firstText }: AgentSessionListItem): string {
  return matchText ?? lastText ?? firstText ?? ''
}

/** Which of the headings by age it is below. */
function ageOf(at: number): number {
  return Math.min(2, Math.floor((Date.now() - at) / WEEK_MS))
}

const SESSIONS = groupKey('sessions')

function groupKey(section: Section, path?: string): string {
  return path === undefined ? section : `${section}:${path}`
}

function parseKey(key: string): { section: Section; path?: string } {
  const section = SECTIONS.find((each) => key === each || key.startsWith(`${each}:`)) ?? 'sessions'
  return { section, ...(key !== section ? { path: key.slice(section.length + 1) } : {}) }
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
export function timeAgo(at: number): string {
  const seconds = Math.round((at - Date.now()) / 1000)
  const format = new Intl.RelativeTimeFormat(getCurrentLocale(), { numeric: 'auto' })
  const [unit, size] = UNITS.find(([, length]) => Math.abs(seconds) >= length) ?? ['minute', 60]
  return format.format(Math.round(seconds / size), unit)
}
