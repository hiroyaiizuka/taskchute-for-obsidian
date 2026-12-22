import type { TaskChutePluginLike } from '@/types'
import { VIEW_TYPE_BOT } from '@/types'
import { revealView } from '@/utils/showLeaf'

/** Opens the Bots in a tab, or goes to the one that shows them. */
export async function openBotScreen(plugin: Pick<TaskChutePluginLike, 'app'>): Promise<void> {
  await revealView(plugin.app.workspace, VIEW_TYPE_BOT)
}
