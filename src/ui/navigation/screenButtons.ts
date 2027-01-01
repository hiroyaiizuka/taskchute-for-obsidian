import { t } from '@/i18n'
import { VIEW_TYPE_TASKCHUTE } from '@/types'
import { revealView } from '@/utils/showLeaf'
import { iconButton } from '@/features/ai-task/ui/chat/chatDom'
import { hasBots, type BotPlugin } from '@/features/bot/BotService'
import { openBotScreen } from '@/features/bot/openBotScreen'
import { drawBadge } from '@/features/bot/ui/botButton'
import { waitingCount } from '@/features/bot/ui/taskWatch'
import { isGoalFeatureEnabled } from '@/features/goal/GoalConfig'
import { openGoalTree } from '@/features/goal/registerGoalCommands'

type ScreenButtonsPlugin = Pick<BotPlugin, 'app' | 'settings' | 'licenseManager' | 'bots'>

export type MainScreen = 'today' | 'bots' | 'tree'

/**
 * The ways from today's list, the Bots and the tree to the other two, at the
 * top right of each. A screen that is turned off has none. `onRemove` gets
 * what ends the count of the questions that wait.
 */
export function createScreenButtons(
  parent: HTMLElement,
  plugin: ScreenButtonsPlugin,
  current: MainScreen,
  onRemove: (stop: () => void) => void,
): HTMLElement {
  const group = parent.createDiv({ cls: 'taskchute-screen-buttons' })
  const add = (screen: MainScreen, icon: string, label: string, open: () => Promise<unknown>): HTMLButtonElement | null => {
    if (screen === current) return null
    const button = iconButton(group, icon, label, () => {
      open().catch((error: unknown) => console.error(`[ScreenButtons] Failed to open ${screen}:`, error))
    })
    button.setAttr('data-screen', screen)
    return button
  }
  add('today', 'house', t('taskChuteView.navigation.today', 'Today'), () => revealView(plugin.app.workspace, VIEW_TYPE_TASKCHUTE))
  const { bots } = plugin
  if (bots && hasBots(plugin)) {
    const button = add('bots', 'tower-control', t('bot.screen', 'Command center'), () => openBotScreen(plugin))
    if (button) {
      const badge = button.createSpan({ cls: 'bot-badge' })
      const draw = (): void => drawBadge(badge, waitingCount(bots))
      draw()
      onRemove(bots.store.onChange(draw))
    }
  }
  if (isGoalFeatureEnabled(plugin.settings)) add('tree', 'network', t('taskChuteView.navigation.tree', 'Tree'), () => openGoalTree(plugin))
  return group
}
