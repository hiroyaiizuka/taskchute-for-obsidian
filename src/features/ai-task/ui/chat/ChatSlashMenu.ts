import type { AvailableCommand, SessionConfigOption } from '@agentclientprotocol/sdk'
import { t } from '@/i18n'
import { choicesOf } from '@/features/ai-task/chat/chatLaunchSettings'
import { agentText } from '@/features/ai-task/chat/chatWording'
import { ChatInputMenu, type ChatMenuRow, type ChatMenuSection } from './ChatInputMenu'

export interface ChatSlashMenuHost {
  commands(): readonly AvailableCommand[]
  options(): readonly SessionConfigOption[]
  /** Puts the text in the place of the "/…" that was typed. */
  insert(text: string): void
  setOption(id: string, value: string): void
}

/** The list over the input while a message starts with "/": the agent's commands, and its settings. */
export class ChatSlashMenu extends ChatInputMenu {
  private query: string | null = null
  /** The setting whose choices are listed. */
  private openOption: string | null = null

  constructor(
    parent: HTMLElement,
    private readonly host: ChatSlashMenuHost,
  ) {
    super(parent)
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
    super.close()
  }

  protected dismiss(): void {
    if (!this.back()) this.close()
  }

  protected back(): boolean {
    if (this.openOption === null) return false
    this.closeOption()
    return true
  }

  private closeOption(): void {
    this.openOption = null
    this.selected = 0
    this.render()
  }

  protected sections(): ChatMenuSection[] {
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
            pick: () => {
              if (value !== open.currentValue) this.host.setOption(open.id, value)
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
      .map<ChatMenuRow>(({ name, description }) => ({
        title: `/${name}`,
        note: description,
        pick: () => this.finish(`/${name} `),
      }))
    const settings = this.host
      .options()
      .filter((option) => choicesOf(option).length > 0 && `${option.name} ${agentText(option.name)}`.toLowerCase().includes(query))
      .map<ChatMenuRow>((option) => ({
        title: agentText(option.name),
        open: () => {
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
}
