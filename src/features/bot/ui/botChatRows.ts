import { t } from '@/i18n'
import { iconButton, textButton } from '@/features/ai-task/ui/chat/chatDom'
import { timeAgo } from '@/features/ai-task/ui/chat/ChatList'
import type { ChatView } from '@/features/ai-task/ui/chat/ChatView'

export function drawBotChats(row: HTMLElement, chat: Pick<ChatView, 'botChats' | 'openBotChat' | 'choosePast'>, folded: boolean, toggle: () => void): void {
  const chats = chat.botChats()
  if (!chats.length) return
  row.addClass('has-chats')
  const label = folded ? t('common.expand', 'Expand') : t('common.collapse', 'Collapse')
  const button = iconButton(row, folded ? 'chevron-right' : 'chevron-down', label, toggle)
  button.setAttribute('aria-expanded', String(!folded))
  button.addClass('bot-view__fold')
  if (folded) return
  const list = row.parentElement!.createDiv({ cls: 'bot-view__chats' })
  for (const { id, title, at, selected } of chats.slice(0, 5)) {
    const open = textButton(list, '', () => chat.openBotChat(id), 'bot-view__chat')
    open.title = title
    if (selected) open.setAttribute('aria-current', 'true')
    open.createSpan({ cls: 'bot-view__name', text: title })
    if (at) open.createSpan({ cls: 'bot-view__time', text: timeAgo(at) })
  }
  if (chats.length > 5) textButton(list, t('aiChat.seeAllChats', 'See all'), () => void chat.choosePast(), 'bot-view__all-chats')
}
