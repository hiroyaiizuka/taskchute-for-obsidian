import { BOT_WORDS_STORAGE_KEY } from '@/features/bot/BotWords'
import type { BotWord, KnownBot } from '@/features/bot/botWord'

/**
 * The messages on this device that are not over, are of none of these Bots, and that nothing on screen leads to: their
 * chat is in no list of chats and among no runs, or they are half written, which only the screen of their Bot shows.
 */
export function nobodysWords(load: (key: string) => unknown, bots: readonly Pick<KnownBot, 'id' | 'createdAt'>[]): BotWord[] {
  const { words = [] } = (load(BOT_WORDS_STORAGE_KEY) ?? {}) as { words?: BotWord[] }
  const { threads = [] } = (load('taskchute-plus.ai-chat-threads') ?? {}) as { threads?: { id: string }[] }
  const { runs = [] } = (load('taskchute-plus.ai-run-session-state.v1') ?? {}) as { runs?: { record: { id: string } }[] }
  const open = new Set([...threads.map(({ id }) => id), ...runs.map(({ record }) => record.id)])
  return words.filter(({ bot, chat, state }) => state.kind !== 'done' && (state.kind === 'draft' || !open.has(chat.id)) &&
    !('id' in bot && bots.some(({ id, createdAt }) => id === bot.id && createdAt === bot.createdAt)))
}
