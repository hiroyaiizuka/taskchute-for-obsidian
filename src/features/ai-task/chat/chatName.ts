import type { ChatItem } from './ChatTranscript'

/** A task's name, or what the chat was started with; empty before that. */
export function chatName(taskName: string, items: readonly ChatItem[]): string {
  if (taskName) return taskName
  const first = items.find((item) => item.kind === 'user')
  return first?.kind === 'user' ? first.text.trim().split('\n')[0] : ''
}
