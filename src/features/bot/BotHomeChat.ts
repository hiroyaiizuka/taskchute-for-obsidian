import type { App } from 'obsidian'

const KEY = 'taskchute-plus.bot-home-chat.v1'
type Owner = { id: string; createdAt?: string }
type Home = { botId: string; createdAt?: string; id: string }

function read(app: App): Home[] {
  const value: unknown = app.loadLocalStorage(KEY)
  if (value == null) return []
  if (!Array.isArray(value) || !value.every((item: Home) =>
    item && typeof item.botId === 'string' && typeof item.id === 'string' && item.id &&
    (item.createdAt === undefined || typeof item.createdAt === 'string'))) throw Error('Invalid home chats')
  return value as Home[]
}

/** The run that started the thread, or its independent blank until the first launch. */
export class BotHomeChat {
  id: string

  constructor(private readonly app: App, private readonly bot: Owner, blank: string) {
    this.id = blank
    try {
      const saved = read(app).find(this.owns)
      if (saved) this.id = saved.id
      else this.write(undefined, blank)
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
    const next = { botId: this.bot.id, createdAt: this.bot.createdAt, id }
    this.app.saveLocalStorage(KEY, [...all.filter(home => !this.owns(home)), next])
    if (read(this.app).find(this.owns)?.id !== id) throw Error('Home chat not saved')
  }
}
