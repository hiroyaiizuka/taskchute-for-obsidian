import { t } from '@/i18n'
import { createIconSpan } from '@/ui/icons'

export interface ChatMenuRow {
  title: string
  /** What the row is about, for its tooltip. */
  note?: string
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
    if (sections.length === 0) {
      this.el.createDiv({ cls: 'ai-chat__slash-heading', text: t('aiChat.noCommands', 'Nothing matches') })
      return
    }
    for (const { title, rows } of sections) {
      this.el.createDiv({ cls: 'ai-chat__slash-heading', text: title })
      for (const row of rows) this.addRow(row)
    }
    this.select(Math.min(this.selected, this.rows.length - 1))
  }

  private addRow(row: ChatMenuRow): void {
    const index = this.rows.length
    const el = this.el.createDiv({ cls: 'ai-chat__slash-row', attr: { role: 'option' } })
    if (row.icon) createIconSpan(el, row.icon)
    el.createSpan({ cls: 'ai-chat__slash-title', text: row.title })
    if (row.detail) el.createSpan({ cls: 'ai-chat__slash-detail', text: row.detail })
    if (row.note) el.setAttr('aria-label', row.note)
    if (row.checked) createIconSpan(el, 'check')
    const opener = row.open ? createIconSpan(el, 'chevron-right') : null
    el.addEventListener('mousemove', () => this.select(index, false))
    // Before the input loses the focus, which closes the menu.
    el.addEventListener('mousedown', (event) => {
      event.preventDefault()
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
    if (scroll) this.rows[index]?.el.scrollIntoView({ block: 'nearest' })
  }
}

function choose(row: ChatMenuRow): void {
  if (row.pick) row.pick()
  else row.open?.()
}
