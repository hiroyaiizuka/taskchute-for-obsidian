import type { App } from 'obsidian'
import type { AiTaskHost } from '@/features/ai-task/types'
import { botDrafts } from './BotDrafts'
import { homeChatOf } from './BotHomeChat'

/** Of a pane: true when it shows the chats of this Bot, and has dealt with the chat. */
type Take = (botId: string, runId: string) => boolean
const panes = new Set<Take>()

export function onUnstarted(take: Take): () => void {
  panes.add(take)
  return () => panes.delete(take)
}

/** A schedule opened the chat and ended it again before its AI was given anything. What the person wrote in it is in the home chat from now on, whether that is on screen or not. */
export function bringHome(app: App, bot: { id: string; createdAt?: string }, runId: string, host: AiTaskHost): void {
  const drafts = botDrafts(app, bot)
  drafts.claim(runId)
  if ([...panes].some((take) => take(bot.id, runId))) return
  if (drafts.has(runId)) drafts.bring(runId, homeChatOf(app, bot, host))
}
