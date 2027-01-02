import { Menu, type MenuItem } from 'obsidian'
import { t } from '@/i18n'
import { createIconSpan } from '@/ui/icons'
import { iconButton, textButton } from './chatDom'
import { openMenuAt } from './chatPicker'

export interface ChatTab {
  home?: boolean
  canRestart?: boolean
  id: string
  title: string
  state: 'waiting' | 'working' | 'interrupted' | 'idle' | 'none'
}

export interface ChatTabsHost {
  tabs(): readonly ChatTab[]
  active(): string
  open(id: string): void
  close(tab: ChatTab): void
  restart?(id: string): void
  add(button: HTMLElement): void
  /** What the screen around the chats keeps at the end of the row. */
  drawEnd?(el: HTMLElement): void
}

/** As narrow as a tab gets before the last ones go into the menu. */
const MIN_TAB = 120
const MAX_TAB = 180
/** Below this the name of the chat on screen takes the place of the tabs. */
const ONE_NAME = 340
/** ＋ and the menu with the remaining tabs. */
const BUTTONS = 72

/** The open chats with one Bot, as a row of tabs. */
export class ChatTabs {
  private readonly rowEl: HTMLElement
  private readonly resizing: ResizeObserver
  /** What the row was drawn from. */
  private drawn = ''

  constructor(
    parent: HTMLElement,
    private readonly host: ChatTabsHost,
  ) {
    const el = parent.createDiv({ cls: 'ai-chat__tabs' })
    this.rowEl = el.createDiv({ cls: 'ai-chat__tab-row' })
    host.drawEnd?.(el.createDiv({ cls: 'ai-chat__tabs-end' }))
    this.resizing = new ResizeObserver(() => this.render())
    this.resizing.observe(this.rowEl)
  }

  destroy(): void {
    this.resizing.disconnect()
  }

  render(): void {
    const { clientWidth } = this.rowEl
    if (clientWidth === 0) return
    const tabs = this.host.tabs()
    const active = this.host.active()
    const isNarrow = clientWidth < ONE_NAME
    const room = Math.max(1, Math.floor((clientWidth - BUTTONS) / (tabs[0]?.home ? 102 : MIN_TAB)))
    const compact = isNarrow || clientWidth < BUTTONS + 100 + Math.min(tabs.length, room) * 80
    const drawn = JSON.stringify([tabs, active, isNarrow, room, compact])
    if (drawn === this.drawn) return
    this.drawn = drawn
    const focused = this.rowEl.contains(this.rowEl.doc.activeElement) ? this.rowEl.doc.activeElement?.getAttribute('data-focus') : undefined
    this.rowEl.empty()
    if (isNarrow) this.drawOne(tabs, active)
    else this.drawTabs(tabs, active, room)
    const add = iconButton(this.rowEl, 'plus', t('aiChat.open', 'New chat or terminal'), (button) => this.host.add(button))
    add.addClass('ai-chat__new')
    this.focusable(add, 'new')
    // Keep the action inside the flexible row so switching tabs cannot shrink its measured width.
    if (this.host.restart && tabs.some(tab => tab.home && tab.canRestart && tab.id === active)) {
      const label = t('bot.homeChat.restart', 'Start fresh')
      const restart = () => this.host.restart?.(active)
      const button = compact ? iconButton(this.rowEl, 'square-pen', label, restart) : textButton(this.rowEl, label, restart)
      button.addClass('bot-view__restart')
      button.title = label
      button.setAttribute('aria-label', label)
      this.focusable(button, 'restart')
    }
    if (focused) Array.from(this.rowEl.querySelectorAll<HTMLElement>('[data-focus]')).find((el) => el.dataset['focus'] === focused)?.focus()
  }

  private drawTabs(tabs: readonly ChatTab[], active: string, room: number): void {
    const shown = tabs.slice(0, room)
    const current = tabs.find(({ id }) => id === active)
    // The one on screen is always in the row.
    if (current && !shown.includes(current)) shown[shown.length - 1] = current
    const list = this.rowEl.createDiv({ cls: 'ai-chat__tab-list', attr: { role: 'tablist' } })
    for (const tab of shown) this.drawTab(list, tab, tab.id === active)
    if (shown.length === tabs.length) return
    const more = iconButton(this.rowEl, 'chevron-down', t('aiChat.openChats', 'Open chats'), (button) => this.openMenu(tabs, active, button))
    this.focusable(more, 'more')
    if (tabs.some((tab) => tab.state === 'waiting' && !shown.includes(tab))) more.createSpan({ cls: 'ai-chat__state is-waiting' })
  }

  private drawTab(list: HTMLElement, tab: ChatTab, isActive: boolean): void {
    const el = list.createDiv({ cls: `ai-chat__tab${isActive ? ' is-active' : ''}`, attr: { 'data-chat': tab.id } })
    el.setCssStyles({ maxWidth: `${MAX_TAB}px` })
    const open = el.createEl('button', {
      cls: 'ai-chat__tab-open',
      attr: { type: 'button', role: 'tab', 'aria-selected': String(isActive), title: tab.title },
    })
    if (tab.home) {
      el.addClass('is-home')
      createIconSpan(open, 'house')
    }
    open.createSpan({ cls: `ai-chat__state is-${tab.state}` })
    open.createSpan({ cls: 'ai-chat__tab-name', text: tab.title })
    open.addEventListener('click', () => this.host.open(tab.id))
    this.focusable(open, `tab:${tab.id}`)
    if (tab.home) return
    // The middle button, as on Obsidian's own tabs.
    el.addEventListener('auxclick', (event) => {
      if (event.button === 1) this.host.close(tab)
    })
    iconButton(el, 'x', t('aiChat.closeTab', 'Close'), () => this.host.close(tab)).addClass('ai-chat__tab-close')
  }

  /** Where there is no room for tabs. */
  private drawOne(tabs: readonly ChatTab[], active: string): void {
    const current = tabs.find(({ id }) => id === active)
    const button = this.rowEl.createEl('button', {
      cls: 'clickable-icon ai-chat__tab-one',
      attr: { type: 'button', 'aria-haspopup': 'menu', 'aria-label': t('aiChat.openChats', 'Open chats') },
    })
    if (current?.home) createIconSpan(button, 'house')
    if (current) button.createSpan({ cls: `ai-chat__state is-${current.state}` })
    button.createSpan({ cls: 'ai-chat__tab-name', text: current?.title ?? '' })
    createIconSpan(button, 'chevron-down')
    if (tabs.some(({ id, state }) => id !== active && state === 'waiting')) button.createSpan({ cls: 'ai-chat__state is-waiting' })
    this.focusable(button, 'more')
    button.addEventListener('click', () => this.openMenu(tabs, active, button))
  }

  private openMenu(tabs: readonly ChatTab[], active: string, button: HTMLElement): void {
    const menu = new Menu()
    menu.setUseNativeMenu(false)
    for (const tab of tabs) {
      menu.addItem((item) => {
        item.setTitle(tab.title).setChecked(tab.id === active).onClick(() => this.host.open(tab.id))
        if (tab.home) item.setIcon('house')
        const { dom } = item as MenuItem & { dom?: HTMLElement }
        if (!dom) return
        dom.addClass('ai-chat__tab-item')
        dom.prepend(dom.createSpan({ cls: `ai-chat__state is-${tab.state}` }))
        if (tab.home) return
        iconButton(dom, 'x', t('aiChat.closeTab', 'Close'), () => {
          menu.hide()
          this.host.close(tab)
        })
      })
    }
    openMenuAt(menu, button)
  }

  private focusable(el: HTMLElement, name: string): void {
    el.dataset['focus'] = name
  }
}
