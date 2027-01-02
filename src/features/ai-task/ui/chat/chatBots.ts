import type { AiTaskHost } from '@/features/ai-task/types'
import type { ReplyBlock } from '@/features/ai-task/chat/replyBlocks'

/** The Bots, as far as a chat with one of them shows. A Bot is named by its folder. */
export interface ChatBots {
  hasTerminalTabs?(botId: string): boolean
  /** Whether a schedule of the Bot opened the chat of this run, also before a restart. */
  isOfSchedule?(botId: string, chatRunId: string): boolean
  /** Whether the schedule that opened this chat failed as nobody was signed in, and its AI was not connected since. */
  needsSignIn?(chatRunId: string, host: AiTaskHost, isConnected: boolean): boolean
  onBotsChanged?(update: () => void): () => void
  /** The AI it talks with; undefined for the default one. */
  host(room: string): AiTaskHost | undefined
  /** Undefined when it is gone. */
  name(room: string): string | undefined
  /** Draws what it wrote for the pane into `el`. */
  drawBlock(el: HTMLElement, block: ReplyBlock, chat: BotChat): void
}

export interface BotChat {
  room: string
  /** The same each time this block of this chat is drawn. */
  blockId: string
  send(text: string): void
  /** Goes along with the next message, for the Bot only. */
  mention(text: string): void
}
