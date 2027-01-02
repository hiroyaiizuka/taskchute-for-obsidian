import type { App } from 'obsidian'
import { AI_TASK_HOSTS, type AiTaskHost } from '@/features/ai-task/types'

const KEY = 'taskchute-plus.bot-home-chat.v1'
type Owner = { id: string; createdAt?: string }
type Home = { botId: string; createdAt?: string; id: string; defaultHost?: AiTaskHost }

function read(app: App): Home[] {
  const value: unknown = app.loadLocalStorage(KEY)
  if (value == null) return []
  if (!Array.isArray(value) || !value.every((item: Home) =>
    item && typeof item.botId === 'string' && typeof item.id === 'string' && item.id &&
    (item.createdAt === undefined || typeof item.createdAt === 'string'))) throw Error('Invalid home chats')
  return value as Home[]
}

/** The number of the home chat of a Bot that is on no screen. One that was never opened has it from now on. */
export function homeChatOf(app: App, bot: Owner, host: AiTaskHost): string {
  return new BotHomeChat(app, bot, `new:${host}:${window.crypto.randomUUID()}`, host).id
}

/** The run that started the thread, or its independent blank until the first launch. */
export class BotHomeChat {
  id: string

  constructor(private readonly app: App, private readonly bot: Owner, blank: string, public defaultHost: AiTaskHost) {
    this.id = blank
    try {
      const saved = read(app).find(this.owns)
      if (saved) this.id = saved.id
      else this.write(undefined, blank)
      if (saved?.defaultHost && AI_TASK_HOSTS.includes(saved.defaultHost)) this.defaultHost = saved.defaultHost
      else if (saved) this.replace(this.id, this.id)
    } catch {
      this.available = false
    }
  }

  available = true

  private readonly owns = (home: Home) => home.botId === this.bot.id && home.createdAt === this.bot.createdAt

  replace(before: string, id: string): boolean {
    if (this.id !== before) return false
    try {
      this.write(before, id)
      this.id = id
      return true
    } catch {
      return false
    }
  }

  private write(before: string | undefined, id: string): void {
    const all = read(this.app)
    if (all.find(this.owns)?.id !== before) throw Error('Home chat changed')
    const next = { botId: this.bot.id, createdAt: this.bot.createdAt, id, defaultHost: this.defaultHost }
    this.app.saveLocalStorage(KEY, [...all.filter(home => !this.owns(home)), next])
    if (read(this.app).find(this.owns)?.id !== id) throw Error('Home chat not saved')
  }
}
