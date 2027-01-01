import type { App } from 'obsidian'
import type { Bot, BotJob } from './botTypes'

const HANDLED_STORAGE_KEY = 'taskchute-plus.bot-handled.v1'

/** Up to which time each job was looked after on this computer. */
export class BotHandledTimes {
  constructor(private readonly app: Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>) {}

  /** Null for a job that is new, or was given other times since: it begins with its next one. */
  of(bot: Bot, job: BotJob): number | null {
    const handled = this.all()[`${bot.id}:${job.id}`]
    return handled && handled.times === timesOf(job) ? handled.at : null
  }

  set(bot: Bot, job: BotJob, at: Date): void {
    this.app.saveLocalStorage(HANDLED_STORAGE_KEY, {
      ...this.all(),
      [`${bot.id}:${job.id}`]: { at: at.getTime(), times: timesOf(job) },
    })
  }

  private all(): Record<string, { at: number; times: string } | undefined> {
    const saved: unknown = this.app.loadLocalStorage(HANDLED_STORAGE_KEY)
    return typeof saved === 'object' && saved !== null ? (saved as Record<string, { at: number; times: string }>) : {}
  }
}

function timesOf({ days, times }: BotJob): string {
  return `${days.join()} ${times.join()}`
}
