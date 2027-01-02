import { createIconSpan } from '@/ui/icons'
import { t } from '@/i18n'
import { iconButton, textButton } from '@/features/ai-task/ui/chat/chatDom'
import { timeAgo } from '@/features/ai-task/ui/chat/ChatList'
import type { ChatView } from '@/features/ai-task/ui/chat/ChatView'

type Chat = Pick<ChatView, 'botChats' | 'botHistoryCount' | 'openBotChat' | 'closeBotChat' | 'pastBotChats' | 'choosePast'>
const expanded = new WeakMap<Chat, { el: HTMLElement; signature?: string }>()

/** Keep a reader's place even when the Bot view rebuilds its whole left column. */
export function redrawBotList(el: HTMLElement, draw: () => void): void {
  const top = el.scrollTop
  const history = el.querySelector<HTMLElement>('.bot-view__history')
  const offset = history?.scrollTop
  const focused = el.querySelector<HTMLElement>('.bot-view__history :focus, .bot-view__all-chats:focus')
  draw()
  if (history && offset !== undefined) history.scrollTop = offset
  el.scrollTop = top
  if (focused) {
    const target = focused.hasClass('bot-view__all-chats') ? el.querySelector<HTMLElement>('.bot-view__all-chats') : focused
    if (target && el.contains(target)) target.focus({ preventScroll: true })
  }
}

export function drawBotChats(row: HTMLElement, chat: Chat, folded: boolean, toggle: () => void): void {
  const chats = chat.botChats()
  if (!chats.length) return
  row.addClass('has-chats')
  const label = folded ? t('common.expand', 'Expand') : t('common.collapse', 'Collapse')
  const button = iconButton(row, folded ? 'chevron-right' : 'chevron-down', label, toggle)
  button.setAttribute('aria-expanded', String(!folded))
  button.addClass('bot-view__fold')
  const list = row.parentElement!.createDiv({ cls: 'bot-view__chats' })
  for (const { id, title, at, selected, home, working, waiting } of chats) {
    if (folded && !home) continue
    const line = home ? list : list.createDiv({ cls: 'bot-view__chat-line' })
    const open = textButton(line, '', () => chat.openBotChat(id), 'bot-view__chat')
    if (home) {
      open.addClass('bot-view__home')
      createIconSpan(open, 'house')
    }
    open.title = title
    if (selected) {
      open.setAttribute('aria-current', 'true')
      if (!home) line.addClass('is-selected')
    }
    open.createSpan({ cls: 'bot-view__name', text: title })
    if (working) open.createSpan({ cls: 'bot-view__time is-working', text: t('bot.homeChat.working', 'Working') })
    else if (waiting) open.createSpan({ cls: 'bot-view__time is-waiting', text: t('bot.task.waiting', 'Needs permission') })
    else if (at) open.createSpan({ cls: 'bot-view__time', text: timeAgo(at) })
    if (!home) iconButton(line, 'x', t('aiChat.closeTab', 'Close'), () => void chat.closeBotChat(id)).addClass('bot-view__chat-close')
  }
  if (!folded) drawHistory(list, chat)
}

function drawHistory(list: HTMLElement, chat: Chat): void {
  const button = textButton(list, '', () => {
    if (expanded.has(chat)) expanded.delete(chat)
    else expanded.set(chat, { el: list.createDiv({ cls: 'bot-view__history' }) })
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
    const cached = expanded.get(chat)
    if (!cached) return
    const history = cached.el
    list.appendChild(history)
    void chat.pastBotChats().then(rows => {
      if (!rows || !list.contains(history)) return
      label(rows.length)
      const signature = JSON.stringify([rows.length, rows.slice(0, 10).map(({ id, title, item }) => [id, title, item.updatedAt])])
      if (cached.signature === signature) return
      cached.signature = signature
      const offset = history.scrollTop
      const focus = history.querySelector<HTMLElement>(':focus')?.dataset.chat
      history.empty()
      for (const { id, title, item } of rows.slice(0, 10)) {
        const open = textButton(history, '', () => chat.openBotChat(id), 'bot-view__history-chat')
        open.dataset.chat = id
        open.title = title
        open.createSpan({ cls: 'bot-view__name', text: title })
        open.createSpan({ cls: 'bot-view__time', text: timeAgo(item.updatedAt) })
      }
      if (rows.length > 10) textButton(history, t('aiChat.seeAllChats', 'See all'), () => void chat.choosePast(), 'bot-view__history-more')
      history.scrollTop = offset
      if (focus) Array.from(history.querySelectorAll('button')).find(row => row.dataset.chat === focus)?.focus({ preventScroll: true })
    }).catch(() => {
      if (list.contains(history) && !cached.signature) history.setText(t('aiChat.unsent.readFailed'))
    })
  }
  draw()
}
