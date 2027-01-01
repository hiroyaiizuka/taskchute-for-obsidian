import { createIconSpan } from '@/ui/icons'
import { t } from '@/i18n'
import { iconButton, textButton } from '@/features/ai-task/ui/chat/chatDom'
import { timeAgo } from '@/features/ai-task/ui/chat/ChatList'
import type { ChatView } from '@/features/ai-task/ui/chat/ChatView'

type Chat = Pick<ChatView, 'botChats' | 'botHistoryCount' | 'openBotChat' | 'closeBotChat' | 'pastBotChats' | 'choosePast'>
const expanded = new WeakSet<Chat>()

export function drawBotChats(row: HTMLElement, chat: Chat, folded: boolean, toggle: () => void): void {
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
  if (!folded) drawHistory(list, chat)
}

function drawHistory(list: HTMLElement, chat: Chat): void {
  const button = textButton(list, '', () => {
    if (expanded.has(chat)) expanded.delete(chat)
    else expanded.add(chat)
    draw()
  }, 'bot-view__all-chats')
  const label = (count: number) => {
    const open = expanded.has(chat)
    button.setAttribute('aria-expanded', String(open))
    button.setText(t('bot.homeChat.history', 'History ({count})', { count }) + (open ? ' ⌄' : ' ›'))
  }
  const draw = () => {
    list.querySelector('.bot-view__history')?.remove()
    label(chat.botHistoryCount())
    if (!expanded.has(chat)) return
    const history = list.createDiv({ cls: 'bot-view__history' })
    void chat.pastBotChats().then(rows => {
      if (!rows || !list.contains(history)) return
      label(rows.length)
      for (const { id, title, item } of rows.slice(0, 10)) {
        const open = textButton(history, '', () => chat.openBotChat(id), 'bot-view__history-chat')
        open.title = title
        open.createSpan({ cls: 'bot-view__name', text: title })
        open.createSpan({ cls: 'bot-view__time', text: timeAgo(item.updatedAt) })
      }
      if (rows.length > 10) textButton(history, t('aiChat.seeAllChats', 'See all'), () => void chat.choosePast(), 'bot-view__history-more')
    }).catch(() => history.setText(t('aiChat.unsent.readFailed')))
  }
  draw()
}
