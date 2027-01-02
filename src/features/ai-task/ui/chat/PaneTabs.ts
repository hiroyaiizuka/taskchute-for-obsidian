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
  open(id: string): void
  close(id: string): void
  /** The menu of what can be opened. */
  add(button: HTMLElement): void
  initialListClosed: boolean
  saveListClosed(closed: boolean): void
}

/** The row over the pane: the way to the list, what is open, and + for more. */
export class PaneTabs {
  private readonly listButton: HTMLElement
  private readonly tabsEl: HTMLElement
  private readonly toggleListButton: HTMLButtonElement
  private listClosed: boolean
  private drawn = ''

  constructor(
    private readonly parent: HTMLElement,
    private readonly host: PaneTabsHost,
  ) {
    const el = parent.createDiv({ cls: 'ai-chat__pane-tabs' })
    this.listButton = iconButton(el, 'list', t('aiChat.back', 'Back to the list'), () => host.showList())
    this.listButton.addClass('ai-chat__back')
    this.tabsEl = el.createDiv({ cls: 'ai-chat__open-tabs', attr: { role: 'tablist' } })
    iconButton(el, 'plus', t('aiChat.open', 'New chat or terminal'), (button) => host.add(button)).addClass('ai-chat__new')
    this.listClosed = host.initialListClosed
    this.toggleListButton = iconButton(el, 'panel-right', '', () => {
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

  private drawListToggle(): void {
    const hasChat = this.parent.hasClass('is-chat')
    const isOpen = !hasChat || !this.listClosed
    this.parent.toggleClass('is-list-closed', !isOpen)
    this.toggleListButton.disabled = !hasChat
    this.toggleListButton.setAttr('aria-label', isOpen ? t('bot.closeList', 'Close the list') : t('bot.openList', 'Open the list'))
    this.toggleListButton.setAttr('aria-expanded', String(isOpen))
  }

  /** `selected` is undefined while the list is on screen. */
  render(tabs: readonly PaneTab[], selected: string | undefined): void {
    this.listButton.toggleClass('is-active', selected === undefined)
    // Left alone while it stays the same, so that its buttons can be pressed.
    const state = JSON.stringify([tabs, selected])
    if (state === this.drawn) return
    this.drawn = state
    this.drawListToggle()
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
