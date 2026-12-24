import { Menu, type MenuItem } from 'obsidian'
import { t } from '@/i18n'
import { createIconSpan } from '@/ui/icons'
import { iconButton } from './chatDom'
import { openMenuAt } from './chatPicker'

export interface ChatTab {
  /** Of the chat; empty for a new one that no AI was started for yet. */
  id: string
  title: string
  state: 'waiting' | 'working' | 'interrupted' | 'idle' | 'none'
}

export interface ChatTabsHost {
  tabs(): readonly ChatTab[]
  active(): string
  open(id: string): void
  close(tab: ChatTab): void
  create(): void
  history(): void
  /** What the screen around the chats keeps at the end of the row. */
  drawEnd?(el: HTMLElement): void
}

/** As narrow as a tab gets before the last ones go into the menu. */
const MIN_TAB = 120
const MAX_TAB = 180
/** Below this the name of the chat on screen takes the place of the tabs. */
const ONE_NAME = 340
/** ＋, the past chats and the menu with the rest. */
const BUTTONS = 104

/** The open chats with one Bot, as a row of tabs. */
export class ChatTabs {
  private readonly rowEl: HTMLElement
  private readonly endEl: HTMLElement
  private readonly resizing: ResizeObserver
  /** What the row was drawn from. */
  private drawn = ''

  constructor(
    parent: HTMLElement,
    private readonly host: ChatTabsHost,
  ) {
    const el = parent.createDiv({ cls: 'ai-chat__tabs' })
    this.rowEl = el.createDiv({ cls: 'ai-chat__tab-row' })
    this.endEl = el.createDiv({ cls: 'ai-chat__tabs-end' })
    host.drawEnd?.(this.endEl)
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
    const room = Math.max(1, Math.floor((clientWidth - BUTTONS) / MIN_TAB))
    const drawn = JSON.stringify([tabs, active, isNarrow, room])
    if (drawn === this.drawn) return
    this.drawn = drawn
    const focused = this.rowEl.contains(this.rowEl.doc.activeElement) ? this.rowEl.doc.activeElement?.getAttribute('data-focus') : undefined
    this.rowEl.empty()
    if (isNarrow) this.drawOne(tabs, active)
    else this.drawTabs(tabs, active, room)
    if (focused) Array.from(this.rowEl.querySelectorAll<HTMLElement>('[data-focus]')).find((el) => el.dataset['focus'] === focused)?.focus()
  }

  private drawTabs(tabs: readonly ChatTab[], active: string, room: number): void {
    const shown = tabs.slice(0, room)
    const current = tabs.find(({ id }) => id === active)
    // The one on screen is always in the row.
    if (current && !shown.includes(current)) shown[shown.length - 1] = current
    const list = this.rowEl.createDiv({ cls: 'ai-chat__tab-list', attr: { role: 'tablist' } })
    for (const tab of shown) this.drawTab(list, tab, tab.id === active)
    this.focusable(iconButton(this.rowEl, 'plus', t('aiChat.newChat', 'New chat'), () => this.host.create()), 'new')
    this.focusable(iconButton(this.rowEl, 'history', t('aiChat.past', 'Past chats'), () => this.host.history()), 'past')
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
    open.createSpan({ cls: `ai-chat__state is-${tab.state}` })
    open.createSpan({ cls: 'ai-chat__tab-name', text: tab.title })
    open.addEventListener('click', () => this.host.open(tab.id))
    // The middle button, as on Obsidian's own tabs.
    el.addEventListener('auxclick', (event) => {
      if (event.button === 1) this.host.close(tab)
    })
    this.focusable(open, `tab:${tab.id}`)
    iconButton(el, 'x', t('aiChat.closeTab', 'Close'), () => this.host.close(tab)).addClass('ai-chat__tab-close')
  }

  /** Where there is no room for tabs. */
  private drawOne(tabs: readonly ChatTab[], active: string): void {
    const current = tabs.find(({ id }) => id === active)
    const button = this.rowEl.createEl('button', {
      cls: 'clickable-icon ai-chat__tab-one',
      attr: { type: 'button', 'aria-haspopup': 'menu', 'aria-label': t('aiChat.openChats', 'Open chats') },
    })
    if (current) button.createSpan({ cls: `ai-chat__state is-${current.state}` })
    button.createSpan({ cls: 'ai-chat__tab-name', text: current?.title ?? '' })
    createIconSpan(button, 'chevron-down')
    if (tabs.some(({ id, state }) => id !== active && state === 'waiting')) button.createSpan({ cls: 'ai-chat__state is-waiting' })
    this.focusable(button, 'more')
    button.addEventListener('click', () => {
      this.openMenu(tabs, active, button, (menu) => {
        menu.addSeparator()
        menu.addItem((item) => item.setTitle(t('aiChat.newChat', 'New chat')).setIcon('plus').onClick(() => this.host.create()))
        menu.addItem((item) => item.setTitle(t('aiChat.past', 'Past chats')).setIcon('history').onClick(() => this.host.history()))
      })
    })
  }

  private openMenu(tabs: readonly ChatTab[], active: string, button: HTMLElement, addMore?: (menu: Menu) => void): void {
    const menu = new Menu()
    menu.setUseNativeMenu(false)
    for (const tab of tabs) {
      menu.addItem((item) => {
        item.setTitle(tab.title).setChecked(tab.id === active).onClick(() => this.host.open(tab.id))
        const { dom } = item as MenuItem & { dom?: HTMLElement }
        if (!dom) return
        dom.addClass('ai-chat__tab-item')
        dom.prepend(dom.createSpan({ cls: `ai-chat__state is-${tab.state}` }))
        iconButton(dom, 'x', t('aiChat.closeTab', 'Close'), () => {
          menu.hide()
          this.host.close(tab)
        })
      })
    }
    addMore?.(menu)
    openMenuAt(menu, button)
  }

  private focusable(el: HTMLElement, name: string): void {
    el.dataset['focus'] = name
  }
}
