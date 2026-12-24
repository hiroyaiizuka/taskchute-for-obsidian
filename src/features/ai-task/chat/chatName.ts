import { preview } from '../sessions/jsonLines'
import type { ChatItem } from './ChatTranscript'

const NAME_LENGTH = 80

/** A task's name, or what the chat was started with; empty before that. */
export function chatName(taskName: string, items: readonly ChatItem[]): string {
  if (taskName) return taskName
  const first = items.find((item) => item.kind === 'user')
  return first?.kind === 'user' ? preview(first.text.trim().split('\n')[0], NAME_LENGTH) : ''
}
