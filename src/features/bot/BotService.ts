import { isAiTaskLicensed, isAiTaskSettingEnabled } from '@/features/ai-task/availability'
import type { TaskChutePluginLike } from '@/types'
import { BotStore } from './BotStore'

export type BotPlugin = TaskChutePluginLike & {
  licenseManager?: { isActive: () => boolean }
  bots?: BotService
}

/** How many times a day a Bot works. */
export const RUNS_PER_DAY = 10

/** The Bots of this vault (LEV-502): their notes. */
export class BotService {
  readonly store: BotStore

  constructor(plugin: Pick<BotPlugin, 'app' | 'pathManager'>) {
    this.store = new BotStore(plugin.app, plugin.pathManager)
  }

  /** Returns how to stop. */
  start(): () => void {
    const unwatch = this.store.watch()
    void this.store.reload().catch((error: unknown) => console.error('[Bot] Could not read the notes', error))
    return unwatch
  }
}

/** Whether the Bots are offered: AI is on, with a license. Also on phones, where they are only looked at. */
export function hasBots(plugin: Pick<BotPlugin, 'settings' | 'licenseManager' | 'bots'>): boolean {
  return plugin.bots !== undefined && isAiTaskSettingEnabled(plugin) && isAiTaskLicensed(plugin)
}
