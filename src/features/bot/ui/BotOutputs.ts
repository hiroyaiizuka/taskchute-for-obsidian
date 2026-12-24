import type { App } from 'obsidian'
import { t } from '@/i18n'
import { dayAndTime } from '@/features/ai-task/chat/chatWording'
import type { ChatProduct } from '@/features/ai-task/chat/chatProducts'
import type { SharedChat } from '@/features/ai-task/chat/SharedChatStore'
import { productKind, productRow } from '@/features/ai-task/ui/chat/productRow'

/** What a Bot made in its chats, the last written first. */
export class BotOutputs {
  private drawn = ''

  constructor(
    private readonly el: HTMLElement,
    private readonly app: App,
    private readonly chats: () => readonly SharedChat[],
  ) {}

  draw(room: string): void {
    const latest = new Map<string, { product: ChatProduct; at: number }>()
    const add = (key: string, product: ChatProduct, at: number): void => {
      if (at > (latest.get(key)?.at ?? 0)) latest.set(key, { product, at })
    }
    for (const chat of this.chats()) {
      if (chat.bot !== room) continue
      for (const { path, at } of chat.outputs) if (this.app.vault.getFileByPath(path)) add(path, { kind: 'file', path }, at)
      for (const { url, title, at } of chat.artifacts ?? []) add(url, { kind: 'artifact', url, title }, at)
    }
    const rows = [...latest.values()].sort((left, right) => right.at - left.at)
    const drawn = JSON.stringify(rows.map(({ product, at }) => [product, dayAndTime(at)]))
    if (drawn === this.drawn) return
    this.drawn = drawn
    this.el.empty()
    if (rows.length === 0) this.el.createDiv({ cls: 'bot-view__empty', text: t('projectScreen.emptyDone', 'Nothing yet.') })
    for (const { product, at } of rows) productRow(this.el, this.app, product, `${productKind(product)} · ${dayAndTime(at)}`)
  }
}
