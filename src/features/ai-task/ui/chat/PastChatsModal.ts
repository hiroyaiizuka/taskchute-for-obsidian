import { FuzzySuggestModal, type App, type FuzzyMatch } from 'obsidian'
import { t } from '@/i18n'
import type { AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'

export interface PastChatChoice {
  item: AgentSessionListItem
  title: string
  when: string
}

/** The past chats with a Bot, newest first, to open one again. */
export class PastChatsModal extends FuzzySuggestModal<PastChatChoice> {
  constructor(
    app: App,
    private readonly choices: PastChatChoice[],
    private readonly onChoose: (item: AgentSessionListItem) => void,
  ) {
    super(app)
    this.setPlaceholder(t('aiChat.search', 'Search chats'))
    this.emptyStateText = choices.length === 0 ? t('aiChat.noPast', 'No past chats yet.') : t('aiChat.noMatch', 'No chats match.')
  }

  getItems(): PastChatChoice[] {
    return this.choices
  }

  getItemText({ title }: PastChatChoice): string {
    return title
  }

  renderSuggestion(match: FuzzyMatch<PastChatChoice>, el: HTMLElement): void {
    el.addClass('ai-chat__past-choice')
    super.renderSuggestion(match, el.createDiv())
    el.createDiv({ cls: 'ai-chat__past-when', text: match.item.when })
  }

  onChooseItem({ item }: PastChatChoice): void {
    this.onChoose(item)
  }
}
