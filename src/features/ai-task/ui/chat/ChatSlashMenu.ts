import type { AvailableCommand, SessionConfigOption } from '@agentclientprotocol/sdk'
import { t } from '@/i18n'
import { createIconSpan } from '@/ui/icons'
import { choicesOf } from '@/features/ai-task/chat/chatLaunchSettings'
import { agentText } from '@/features/ai-task/chat/chatWording'

interface Row {
  title: string
  note?: string
  checked?: boolean
  /** Opens the choices of a setting. */
  opens?: boolean
  run(): void
}

interface Section {
  title: string
  rows: Row[]
}

export interface ChatSlashMenuHost {
  commands(): readonly AvailableCommand[]
  options(): readonly SessionConfigOption[]
  /** Puts the text in the place of the "/…" that was typed. */
  insert(text: string): void
  setOption(id: string, value: string): void
}

/** The list over the input while a message starts with "/": the agent's commands, and its settings. */
export class ChatSlashMenu {
  private readonly el: HTMLElement
  private query: string | null = null
  /** The setting whose choices are listed. */
  private openOption: string | null = null
  private rows: Array<{ row: Row; el: HTMLElement }> = []
  private selected = 0

  constructor(
    parent: HTMLElement,
    private readonly host: ChatSlashMenuHost,
  ) {
    this.el = parent.createDiv({ cls: 'ai-chat__slash is-hidden', attr: { role: 'listbox' } })
  }

  get isOpen(): boolean {
    return this.query !== null
  }

  /** `before` is the text up to the cursor. */
  update(before: string): void {
    const query = /^\/(\S*)$/u.exec(before)?.[1]
    if (query === undefined) {
      this.close()
      return
    }
    if (query !== this.query) {
      this.openOption = null
      this.selected = 0
    }
    this.query = query
    this.render()
  }

  close(): void {
    this.query = null
    this.openOption = null
    this.el.addClass('is-hidden')
  }

  /** The commands or settings changed. */
  refresh(): void {
    if (this.isOpen) this.render()
  }

  /** True when the key was for the menu. */
  handleKey(event: KeyboardEvent): boolean {
    if (!this.isOpen || event.isComposing) return false
    const count = this.rows.length
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        if (count > 0) this.select((this.selected + (event.key === 'ArrowDown' ? 1 : count - 1)) % count)
        return true
      case 'Enter':
      case 'Tab':
        if (event.shiftKey || count === 0) return false
        this.rows[this.selected].row.run()
        return true
      case 'Escape':
        if (this.openOption === null) this.close()
        else this.closeOption()
        return true
      case 'ArrowLeft':
        if (this.openOption === null) return false
        this.closeOption()
        return true
      default:
        return false
    }
  }

  private closeOption(): void {
    this.openOption = null
    this.selected = 0
    this.render()
  }

  private sections(): Section[] {
    const query = (this.query ?? '').toLowerCase()
    const open = this.host.options().find(({ id }) => id === this.openOption)
    if (open) {
      return [
        {
          title: agentText(open.name),
          rows: choicesOf(open).map(({ value, name, description }) => ({
            title: agentText(name),
            note: description ?? undefined,
            checked: value === open.currentValue,
            run: () => {
              this.host.setOption(open.id, value)
              this.finish('')
            },
          })),
        },
      ]
    }
    // Names that start with the text, then other names, then descriptions.
    const rank = ({ name, description }: AvailableCommand): number => {
      const at = name.toLowerCase().indexOf(query)
      if (at >= 0) return at === 0 ? 0 : 1
      return description.toLowerCase().includes(query) ? 2 : 3
    }
    const commands = this.host
      .commands()
      .filter((command) => rank(command) < 3)
      .sort((left, right) => rank(left) - rank(right))
      .map<Row>(({ name, description }) => ({
        title: `/${name}`,
        note: description,
        run: () => this.finish(`/${name} `),
      }))
    const settings = this.host
      .options()
      .filter((option) => choicesOf(option).length > 0 && `${option.name} ${agentText(option.name)}`.toLowerCase().includes(query))
      .map<Row>((option) => ({
        title: agentText(option.name),
        opens: true,
        run: () => {
          this.openOption = option.id
          this.selected = Math.max(0, choicesOf(option).findIndex(({ value }) => value === option.currentValue))
          this.render()
        },
      }))
    return [
      { title: t('aiChat.commands', 'Commands'), rows: commands },
      { title: t('aiChat.settings', 'Settings'), rows: settings },
    ].filter(({ rows }) => rows.length > 0)
  }

  private finish(text: string): void {
    this.close()
    this.host.insert(text)
  }

  private render(): void {
    this.el.empty()
    this.el.removeClass('is-hidden')
    this.rows = []
    const sections = this.sections()
    if (sections.length === 0) {
      this.el.createDiv({ cls: 'ai-chat__slash-heading', text: t('aiChat.noCommands', 'Nothing matches') })
      return
    }
    for (const { title, rows } of sections) {
      this.el.createDiv({ cls: 'ai-chat__slash-heading', text: title })
      for (const row of rows) {
        const index = this.rows.length
        const el = this.el.createDiv({ cls: 'ai-chat__slash-row', attr: { role: 'option' } })
        el.createSpan({ cls: 'ai-chat__slash-title', text: row.title })
        if (row.note) el.setAttr('aria-label', row.note)
        if (row.checked) createIconSpan(el, 'check')
        if (row.opens) createIconSpan(el, 'chevron-right')
        el.addEventListener('mousemove', () => this.select(index, false))
        // Before the input loses the focus, which closes the menu.
        el.addEventListener('mousedown', (event) => {
          event.preventDefault()
          row.run()
        })
        this.rows.push({ row, el })
      }
    }
    this.select(Math.min(this.selected, this.rows.length - 1))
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
