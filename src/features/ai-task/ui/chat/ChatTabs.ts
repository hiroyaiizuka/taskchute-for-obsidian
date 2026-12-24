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

export interface ChatTabsHost {
  showList(): void
  open(id: string): void
  close(id: string): void
  /** The menu of what can be opened. */
  add(button: HTMLElement): void
}

/** The row over the pane: the way to the list, what is open, and + for more. */
export class ChatTabs {
  private readonly listButton: HTMLElement
  private readonly tabsEl: HTMLElement
  private drawn = ''

  constructor(
    parent: HTMLElement,
    private readonly host: ChatTabsHost,
  ) {
    const el = parent.createDiv({ cls: 'ai-chat__tabs' })
    this.listButton = iconButton(el, 'list', t('aiChat.back', 'Back to the list'), () => host.showList())
    this.listButton.addClass('ai-chat__back')
    this.tabsEl = el.createDiv({ cls: 'ai-chat__open-tabs', attr: { role: 'tablist' } })
    iconButton(el, 'plus', t('aiChat.open', 'New chat or terminal'), (button) => host.add(button)).addClass('ai-chat__new')
  }

  /** `selected` is undefined while the list is on screen. */
  render(tabs: readonly PaneTab[], selected: string | undefined): void {
    this.listButton.toggleClass('is-active', selected === undefined)
    // Left alone while it stays the same, so that its buttons can be pressed.
    const state = JSON.stringify([tabs, selected])
    if (state === this.drawn) return
    this.drawn = state
    this.tabsEl.empty()
    for (const tab of tabs) this.drawTab(tab, tab.id === selected)
    this.tabsEl.querySelector('.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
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
    iconButton(el, 'x', t('aiChat.closeTab', 'Close the tab'), () => this.host.close(id)).addClass('ai-chat__open-tab-close')
  }
}
