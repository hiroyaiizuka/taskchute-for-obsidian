import { registerCenterSlots } from '@/features/command-center/centerSlots'
import { ManagerBot, MANAGER_BOT } from './ManagerBot'
import { renderBotHome } from './ui/BotHome'

type BotPlugin = ConstructorParameters<typeof ManagerBot>[0] & {
  registerInterval(id: number): number
}

/**
 * LEV-502: the manager bot. Its home is the command center's bot slot; on
 * the mothership it checks every minute what is due.
 */
export function registerManagerBot(plugin: BotPlugin): ManagerBot {
  const bot = new ManagerBot(plugin)
  registerCenterSlots({
    bot: (slot, ctx, botId) => {
      if (botId !== MANAGER_BOT) {
        slot.empty()
        return
      }
      return renderBotHome(slot, ctx, bot)
    },
  })
  plugin.registerInterval(window.setInterval(() => void bot.tick(), 60_000))
  window.setTimeout(() => void bot.tick(), 15_000)
  return bot
}
