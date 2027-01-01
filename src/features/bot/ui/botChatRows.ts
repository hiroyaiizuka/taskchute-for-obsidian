import { createIconSpan } from '@/ui/icons'
import { t } from '@/i18n'
import { iconButton, textButton } from '@/features/ai-task/ui/chat/chatDom'
import { timeAgo } from '@/features/ai-task/ui/chat/ChatList'
import type { ChatView } from '@/features/ai-task/ui/chat/ChatView'

export function drawBotChats(row: HTMLElement, chat: Pick<ChatView, 'botChats' | 'botHistoryCount' | 'openBotChat' | 'closeBotChat' | 'choosePast'>, folded: boolean, toggle: () => void): void {
  const chats = chat.botChats()
  if (!chats.length) return
  row.addClass('has-chats')
  const label = folded ? t('common.expand', 'Expand') : t('common.collapse', 'Collapse')
  const button = iconButton(row, folded ? 'chevron-right' : 'chevron-down', label, toggle)
  button.setAttribute('aria-expanded', String(!folded))
  button.addClass('bot-view__fold')
  const list = row.parentElement!.createDiv({ cls: 'bot-view__chats' })
  for (const { id, title, at, selected, home, working } of chats) {
    if (folded && !home) continue
    const line = home ? list : list.createDiv({ cls: 'bot-view__chat-line' })
    const open = textButton(line, '', () => chat.openBotChat(id), 'bot-view__chat')
    if (home) {
      open.addClass('bot-view__home')
      createIconSpan(open, 'house')
    }
    open.title = title
    if (selected) open.setAttribute('aria-current', 'true')
    open.createSpan({ cls: 'bot-view__name', text: title })
    if (working) open.createSpan({ cls: 'bot-view__time is-working', text: t('bot.homeChat.working', 'Working') })
    else if (at) open.createSpan({ cls: 'bot-view__time', text: timeAgo(at) })
    if (!home) iconButton(line, 'x', t('aiChat.closeTab', 'Close'), () => void chat.closeBotChat(id)).addClass('bot-view__chat-close')
  }
  if (!folded) textButton(list, t('bot.homeChat.history', 'History ({count}) ›', { count: chat.botHistoryCount() }), () => void chat.choosePast(), 'bot-view__all-chats')
}
