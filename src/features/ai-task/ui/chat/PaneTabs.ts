import { t } from '@/i18n'
import { applyIcon } from '@/ui/icons'
import { iconButton } from './chatDom'

/** A chat or a terminal that is open over the pane. */
export interface PaneTab {
  id: string
  title: string
  tooltip: string
  /** Of a chat; a terminal has an icon instead. */
  state?: 'waiting' | 'working' | 'idle' | 'none'
  /** Of a terminal. */
  isStopping?: boolean
}

export interface PaneTabsHost {
  showList(): void
  /** To what was on screen before the list; undefined when that is no longer there. */
  wayBack(): (() => void) | undefined
  open(id: string): void
  close(id: string): void
  /** The menu of what can be opened. */
  add(button: HTMLElement): void
  initialListClosed: boolean
  saveListClosed(closed: boolean): void
}

/** The row over the pane: what is open, + for more, and the button of the list, which stays where it is while the list is shown. */
export class PaneTabs {
  private readonly tabsEl: HTMLElement
  private readonly toggleListButton: HTMLButtonElement
  private listClosed: boolean
  private drawn = ''

  constructor(
    private readonly parent: HTMLElement,
    private readonly host: PaneTabsHost,
  ) {
    const el = parent.createDiv({ cls: 'ai-chat__pane-tabs' })
    this.tabsEl = el.createDiv({ cls: 'ai-chat__open-tabs', attr: { role: 'tablist' } })
    iconButton(el, 'plus', t('aiChat.open', 'New chat or terminal'), (button) => host.add(button)).addClass('ai-chat__new')
    this.listClosed = host.initialListClosed
    this.toggleListButton = iconButton(el, 'panel-right', '', () => {
      if (!parent.hasClass('is-wide')) {
        if (parent.hasClass('is-chat')) host.showList()
        else host.wayBack()?.()
        return
      }
      this.listClosed = !this.listClosed
      this.drawListToggle()
      host.saveListClosed(this.listClosed)
    })
    this.toggleListButton.addClass('ai-chat__toggle-list')
    const resizing = new ResizeObserver(() => {
      if (el.parentElement !== parent) resizing.disconnect()
      else if (el.isConnected) this.revealAfterResize()
    })
    resizing.observe(el)
  }

  /** Side by side it closes the list; where there is room for one of them, it leads from the one to the other. */
  drawListToggle(): void {
    const hasChat = this.parent.hasClass('is-chat')
    const isWide = this.parent.hasClass('is-wide')
    const isClosed = hasChat && this.listClosed
    const isOpen = isWide ? !isClosed : !hasChat
    this.parent.toggleClass('is-list-closed', isClosed)
    this.toggleListButton.disabled = !hasChat && (isWide || !this.host.wayBack())
    const label = isWide
      ? isOpen ? t('bot.closeList', 'Close the list') : t('bot.openList', 'Open the list')
      : isOpen ? t('aiChat.backToChat', 'Back to the chat') : t('aiChat.showList', 'Show the list')
    this.toggleListButton.setAttr('aria-label', label)
    this.toggleListButton.setAttr('aria-expanded', String(isOpen))
  }

  /** `selected` is undefined while the list is on screen. */
  render(tabs: readonly PaneTab[], selected: string | undefined): void {
    this.drawListToggle()
    // Left alone while it stays the same, so that its buttons can be pressed.
    const state = JSON.stringify([tabs, selected])
    if (state === this.drawn) return
    this.drawn = state
    this.tabsEl.empty()
    for (const tab of tabs) this.drawTab(tab, tab.id === selected)
    this.tabsEl.querySelector('.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  private revealAfterResize(): void {
    const tab = this.tabsEl.querySelector('.is-active')?.getBoundingClientRect()
    if (!tab) return
    const strip = this.tabsEl.getBoundingClientRect()
    if (tab.left < strip.left) this.tabsEl.scrollLeft += tab.left - strip.left
    else if (tab.right > strip.right) this.tabsEl.scrollLeft += tab.right - strip.right
  }

  private drawTab({ id, title, tooltip, state, isStopping }: PaneTab, selected: boolean): void {
    const el = this.tabsEl.createDiv({ cls: 'ai-chat__open-tab', attr: { 'data-tab': id } })
    el.toggleClass('is-active', selected)
    const button = el.createEl('button', {
      cls: 'clickable-icon ai-chat__open-tab-button',
      attr: { type: 'button', role: 'tab', 'aria-selected': String(selected), 'aria-label': tooltip },
    })
    if (isStopping) applyIcon(button.createSpan({ cls: 'ai-chat__open-tab-icon ai-chat__tool-status is-in_progress' }), 'loader')
    else if (state === undefined) applyIcon(button.createSpan({ cls: 'ai-chat__open-tab-icon' }), 'square-terminal')
    else button.createSpan({ cls: `ai-chat__state is-${state}` })
    button.createSpan({ cls: selected ? 'ai-chat__open-tab-name ai-chat__name' : 'ai-chat__open-tab-name', text: title })
    button.addEventListener('click', () => this.host.open(id))
    iconButton(el, 'x', t('aiChat.closeTab', 'Close'), () => this.host.close(id)).addClass('ai-chat__open-tab-close')
  }
}
