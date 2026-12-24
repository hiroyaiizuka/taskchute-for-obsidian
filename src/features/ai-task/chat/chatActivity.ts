import type { ChatConversation } from './ChatConversation'

export type ChatActivity = 'working' | 'waiting' | 'idle'

/** What the screens and the run ledger say a chat that is not over is doing; `waiting` is for the person. */
export function chatActivity({ needsUser, phase }: Pick<ChatConversation, 'needsUser' | 'phase'>): ChatActivity {
  if (needsUser) return 'waiting'
  return phase.kind === 'working' || phase.kind === 'opening' ? 'working' : 'idle'
}
