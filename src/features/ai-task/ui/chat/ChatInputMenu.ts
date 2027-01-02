import { t } from '@/i18n'
import { createIconSpan } from '@/ui/icons'

export interface ChatMenuRow {
  title: string
  /** What the row is about, for its tooltip. */
  note?: string
  description?: string
  hint?: string
  /** Where a file is, beside its name. */
  detail?: string
  icon?: string
  checked?: boolean
  /** Goes into the row: the choices of a setting, or what is in a folder. */
  open?(): void
  /** Without it, picking the row opens it. */
  pick?(): void
}

export interface ChatMenuSection {
  title: string
  message?: string
  keys?: string
  dismissible?: boolean
  action?: { label: string; run(): void }
  rows: ChatMenuRow[]
}

/** A list over the input that is chosen from with the keys, while the input keeps the focus. */
export abstract class ChatInputMenu {
  protected selected = 0
  private readonly el: HTMLElement
  private rows: Array<{ row: ChatMenuRow; el: HTMLElement }> = []

  constructor(parent: HTMLElement) {
    this.el = parent.createDiv({ cls: 'ai-chat__slash is-hidden', attr: { role: 'listbox' } })
  }

  abstract get isOpen(): boolean

  protected abstract sections(): ChatMenuSection[]

  /** Escape. */
  protected abstract dismiss(): void

  /** The arrow to the left; false when it is the input's. */
  protected back(): boolean {
    return false
  }

  close(): void {
    this.el.addClass('is-hidden')
  }

  /** What is listed changed. */
  refresh(): void {
    if (this.isOpen) this.render()
  }

  /** True when the key was for the menu. */
  handleKey(event: KeyboardEvent): boolean {
    if (!this.isOpen || event.isComposing) return false
    const count = this.rows.length
    const row = this.rows[this.selected]?.row
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        if (count > 0) this.select((this.selected + (event.key === 'ArrowDown' ? 1 : count - 1)) % count)
        return true
      case 'Enter':
      case 'Tab':
        if (event.shiftKey || !row) return false
        if (event.key === 'Tab' && row.open) row.open()
        else choose(row)
        return true
      case 'Escape':
        this.dismiss()
        return true
      case 'ArrowLeft':
        return this.back()
      default:
        return false
    }
  }

  protected render(sections = this.sections()): void {
    this.el.empty()
    this.el.removeClass('is-hidden')
    this.rows = []
    this.el.toggleClass('has-slash-list', !!(sections[0]?.keys || sections[0]?.action))
    if (sections.length === 0) {
      this.el.createDiv({ cls: 'ai-chat__slash-heading', text: t('aiChat.noCommands', 'Nothing matches') })
      return
    }
    const { keys, action } = sections[0]
    const list = keys || action ? this.el.createDiv({ cls: 'ai-chat__slash-list' }) : this.el
    for (const { title, rows, message, dismissible } of sections) {
      const heading = list.createDiv({ cls: 'ai-chat__slash-heading', text: title })
      if (dismissible) {
        heading.addClass('has-slash-close')
        const close = heading.createEl('button', {
          cls: 'clickable-icon ai-chat__slash-close', text: '×', attr: { type: 'button', 'aria-label': t('common.close', 'Close') },
        })
        close.addEventListener('mousedown', event => event.preventDefault())
        close.addEventListener('click', () => this.dismiss())
      }
      if (message) list.createDiv({ cls: 'ai-chat__slash-message', text: message })
      for (const row of rows) this.addRow(list, row)
    }
    if (action) {
      const button = this.el.createEl('button', { cls: 'mod-cta ai-chat__slash-check', text: action.label, attr: { type: 'button' } })
      button.addEventListener('mousedown', event => event.preventDefault())
      button.addEventListener('click', () => {
        if (this.isOpen && this.el.contains(button)) action.run()
      })
    }
    if (!this.rows.length) return
    if (keys) this.el.createDiv({ cls: 'ai-chat__slash-message ai-chat__slash-keys', text: keys })
    this.select(Math.min(this.selected, this.rows.length - 1))
  }

  private addRow(list: HTMLElement, row: ChatMenuRow): void {
    const index = this.rows.length
    const el = list.createDiv({ cls: 'ai-chat__slash-row', attr: { role: 'option' } })
    if (row.icon) createIconSpan(el, row.icon)
    el.createSpan({ cls: 'ai-chat__slash-title', text: row.title })
    if (row.description !== undefined) {
      el.addClass('ai-chat__command')
      if (row.hint) el.createSpan({ cls: 'ai-chat__command-hint', text: row.hint })
      if (row.description) el.createSpan({ cls: 'ai-chat__command-description', text: row.description })
    }
    if (row.detail) el.createSpan({ cls: 'ai-chat__slash-detail', text: row.detail })
    if (row.note) el.setAttr('aria-label', row.note)
    if (row.checked) createIconSpan(el, 'check')
    const opener = row.open ? createIconSpan(el, 'chevron-right') : null
    el.addEventListener('mousemove', () => this.select(index, false))
    // Before the input loses the focus, which closes the menu.
    el.addEventListener('mousedown', (event) => {
      event.preventDefault()
      if (!this.isOpen || !this.el.contains(el)) return
      if (row.open && opener?.contains(event.target as Node)) row.open()
      else choose(row)
    })
    this.rows.push({ row, el })
  }

  private select(index: number, scroll = true): void {
    this.selected = index
    this.rows.forEach(({ el }, at) => {
      el.toggleClass('is-selected', at === index)
      el.setAttr('aria-selected', String(at === index))
    })
    if (!scroll) return
    const row = this.rows[index]?.el
    // The heading over the first row too. The rows or the whole menu scroll.
    if (index === 0 && row?.parentElement) this.el.scrollTop = row.parentElement.scrollTop = 0
    else row?.scrollIntoView({ block: 'nearest' })
  }
}

function choose(row: ChatMenuRow): void {
  if (row.pick) row.pick()
  else row.open?.()
}
