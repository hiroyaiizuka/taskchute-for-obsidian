import type { ChatDraft } from './ChatConversation'

/** A chat that a schedule opened and ended again before its agent was given anything. */
export interface UnstartedChat {
  runId: string
  /** What the user wrote in it meanwhile. */
  words?: ChatDraft
}

/** By the Bot's id, until a pane of that Bot takes them. */
const left = new Map<string, UnstartedChat[]>()
const listeners = new Set<() => void>()

export function leaveUnstarted(botId: string, chat: UnstartedChat): void {
  left.set(botId, [...(left.get(botId) ?? []), chat])
  for (const listener of [...listeners]) listener()
}

/** Each is given once. */
export function takeUnstarted(botId: string): UnstartedChat[] {
  const chats = left.get(botId) ?? []
  left.delete(botId)
  return chats
}

export function onUnstarted(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
