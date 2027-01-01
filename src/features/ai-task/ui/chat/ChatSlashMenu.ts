import type { AvailableCommand, SessionConfigOption } from '@agentclientprotocol/sdk'
import type { ChatCommandList } from '@/features/ai-task/chat/ChatCommandStore'
import { t, type TranslationKey } from '@/i18n'
import { choicesOf } from '@/features/ai-task/chat/chatLaunchSettings'
import { agentText } from '@/features/ai-task/chat/chatWording'
import { ChatInputMenu, type ChatMenuRow, type ChatMenuSection } from './ChatInputMenu'

export interface ChatSlashMenuHost {
  commands(): readonly AvailableCommand[] | ChatCommandList
  agent?(): string
  options(): readonly SessionConfigOption[]
  /** Puts the text in the place of the "/…" that was typed. */
  insert(text: string): void
  setOption(id: string, value: string): void
}

/** The list over the input while a message starts with "/": the agent's commands, and its settings. */
export class ChatSlashMenu extends ChatInputMenu {
  private query: string | null = null
  private dismissedQuery: string | null = null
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
    const query = /^[/／]([^\s/／@＠]*)$/u.exec(before)?.[1]?.normalize('NFKC')
    if (query === this.dismissedQuery) return
    this.dismissedQuery = null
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
    if (this.back()) return
    this.dismissedQuery = this.query
    this.close()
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
    const list = this.host.commands()
    const available = 'source' in list ? list.commands : list
    const commands = available
      .filter((command) => rank(command) < 3)
      .sort((left, right) => rank(left) - rank(right))
      .map<ChatMenuRow>(({ name, description, input }) => ({
        title: `/${name}`,
        description,
        hint: input?.hint,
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
    const sections: ChatMenuSection[] = []
    if (commands.length || !query || !settings.length) {
      const agent = this.host.agent?.()
      const title = agent ? t('aiChat.agentCommands' as TranslationKey, '{agent} commands', { agent }) : t('aiChat.commands', 'Commands')
      const { message, action } = commandStatus('source' in list ? list : undefined, available.length, commands.length)
      const keys = commands.length ? t('aiChat.commandKeys' as TranslationKey, '↑ ↓ Select　Enter Complete　Esc Close') : undefined
      sections.push({ title, rows: commands, message, keys, action, dismissible: true })
    }
    if (settings.length) sections.push({ title: t('aiChat.settings', 'Settings'), rows: settings })
    return sections
  }

  private finish(text: string): void {
    this.close()
    this.host.insert(text)
  }
}

function commandStatus(list: ChatCommandList | undefined, available: number, matching: number): Pick<ChatMenuSection, 'message' | 'action'> {
  const messages: string[] = []
  let action: ChatMenuSection['action']
  if (list?.source === 'saved') {
    messages.push(t('aiChat.savedCommands' as TranslationKey, 'Previous commands. They may change when connected.'))
  }
  const connection = list && list.source !== 'live' ? list.connection : undefined
  switch (connection?.kind) {
    case 'disconnected':
      if (!available) messages.push(t('aiChat.checkCommands' as TranslationKey, 'No commands received yet. Connect to see suggestions. No message will be sent.'))
      action = { label: t('aiChat.connectToCheck' as TranslationKey, 'Connect to check'), run: connection.connect }
      break
    case 'connecting':
      messages.push(t('aiChat.commandsConnecting' as TranslationKey, 'Connecting to the AI…'))
      break
    case 'signIn':
      messages.push(t('aiChat.commandsSignIn' as TranslationKey, 'Waiting for sign-in.'))
      break
    case 'failed':
      messages.push(t('aiChat.commandsFailed' as TranslationKey, 'Could not connect to the AI.'))
      action = { label: t('aiChat.commandsRetry' as TranslationKey, 'Try again'), run: connection.connect }
      break
    case 'connected':
      messages.push(t('aiChat.commandsNotReceived' as TranslationKey, 'Connected. No command list received yet.'))
      break
    default:
      if (!available) messages.push(list?.source === 'live'
        ? t('aiChat.emptyCommands' as TranslationKey, 'No commands from this AI.')
        : t('aiChat.waitingCommands' as TranslationKey, 'No commands received yet. Suggestions will appear if the AI sends them when the chat starts.'))
  }
  if (available && !matching) messages.push(t('aiChat.noCommands', 'Nothing matches'))
  return { message: messages.join(' '), action }
}
