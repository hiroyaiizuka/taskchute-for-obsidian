import type { ChatConversation } from './ChatConversation'

/** By the Bot's id. The chats are gone from every list, and no pane may have been open to take the words. */
const left = new Map<string, Set<ChatConversation>>()

/** A chat with a Bot is ended for the user, with something in it that they wrote and its agent never got. */
export function leaveWordsIn(botId: string, conversation: ChatConversation): void {
  left.set(botId, (left.get(botId) ?? new Set()).add(conversation))
}

/** Those since the last time, for the pane that opens now. A chat gives its words once, so that those a pane took are not among them. */
export function takeChatsWithWords(botId: string): ChatConversation[] {
  const chats = [...(left.get(botId) ?? [])]
  left.delete(botId)
  return chats
}
