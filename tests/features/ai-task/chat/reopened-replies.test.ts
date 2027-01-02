/** What a reopened chat shows of a reply that is kept here in one piece, and that its AI kept in several. */
import type { ChatItem, NewChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { reopenedItems } from '@/features/ai-task/chat/reopenedItems'

type Kind = 'you' | 'reply' | 'tool' | 'plan' | 'thought' | 'gap'
/** `you: …`, `tool: …`, `plan`, `thought`, `gap`; anything else is a reply. */
function chat(...lines: string[]): ChatItem[] {
  return lines.map((line, index) => {
    const [, kind = 'reply', text = line] = /^(you|tool|plan|thought|gap)(?:: ([^]*))?$/u.exec(line) ?? []
    const facts: Record<Kind, NewChatItem> = {
      you: { kind: 'user', text, attachments: [] },
      reply: { kind: 'reply', text },
      tool: { kind: 'tool', callId: text, title: text, toolKind: 'other', status: 'completed', content: [] },
      plan: { kind: 'plan', entries: [{ content: 'Step', status: 'pending', priority: 'medium' }] },
      thought: { kind: 'thought', text: 'Hm' },
      gap: { kind: 'notice', tone: 'error', text: 'gap' },
    }
    return { ...facts[kind as Kind], id: index + 1 }
  })
}
const shownAs = (items: readonly ChatItem[]) => items.map((item) => {
  if (item.kind === 'user') return `you: ${item.text}`
  if (item.kind === 'tool') return `tool: ${item.title}`
  if (item.kind === 'notice') return 'gap'
  return item.kind === 'reply' ? item.text : item.kind
})

interface Case {
  name: string
  kept: string[]
  record: string[]
  /** What the record shows, where this is not said. */
  shown?: string[]
}

const CASES: Case[] = [
  { name: 'a plan in the middle of it', kept: ['you: Go', 'One. Two.'], record: ['you: Go', 'One. ', 'plan', 'Two.'] },
  { name: 'a thought in the middle of it', kept: ['you: Go', 'One.Two.'], record: ['you: Go', 'One.', 'thought', 'Two.'] },
  { name: 'several plans in it', kept: ['you: Go', 'One.Two.Three.'], record: ['you: Go', 'One.', 'plan', 'Two.', 'plan', 'Three.'] },
  { name: 'a plan, then a tool', kept: ['you: Go', 'One.Two.', 'tool: ls', 'Three.'], record: ['you: Go', 'One.', 'plan', 'Two.', 'tool: ls', 'Three.'] },
  { name: 'only a tool in the middle', kept: ['you: Go', 'One.', 'tool: ls', 'Two.'], record: ['you: Go', 'One.', 'tool: ls', 'Two.'] },
  { name: 'a plan in each of two turns', kept: ['you: Go', 'One.Two.', 'you: On', 'Three.Four.'], record: ['you: Go', 'One.', 'plan', 'Two.', 'you: On', 'Three.', 'thought', 'Four.'] },
  { name: 'its first words said before as a reply of their own', kept: ['you: Go', 'OK.', 'tool: ls', 'OK.Done.'], record: ['you: Go', 'OK.', 'tool: ls', 'OK.', 'plan', 'Done.'] },
  { name: 'the same reply twice, one of them in pieces', kept: ['you: Go', 'OK.Done.', 'tool: ls', 'OK.Done.'], record: ['you: Go', 'OK.', 'plan', 'Done.', 'tool: ls', 'OK.Done.'] },
  { name: 'the same short words on both sides of the plan', kept: ['you: Go', 'OK.OK.'], record: ['you: Go', 'OK.', 'plan', 'OK.'] },
  { name: 'a reply that was too long to be kept whole', kept: ['you: Go', 'One.Tw…'], record: ['you: Go', 'One.', 'plan', 'Two.'] },
  { name: 'a reply of which only spaces were not kept', kept: ['you: Go', 'One.Two.…'], record: ['you: Go', 'One.', 'plan', 'Two.\n'] },
  { name: 'a reply that went on after it was kept', kept: ['you: Go', 'One.Tw'], record: ['you: Go', 'One.', 'plan', 'Two.'] },
  { name: 'a reply behind another, which the record has as one', kept: ['you: Go', 'One.', 'Two.Three.'], record: ['you: Go', 'One.Two.', 'plan', 'Three.'] },

  // What the AI does not have stays, each word of it once.
  { name: 'a reply cut off behind the plan', kept: ['you: Go', 'One. Two is', 'you: On', 'Yes.'], record: ['you: Go', 'One. ', 'plan', 'you: On', 'Yes.'], shown: ['you: Go', 'One. ', 'plan', 'Two is', 'you: On', 'Yes.'] },
  { name: 'a reply cut off behind the plan, at the end', kept: ['you: Go', 'One.Two is'], record: ['you: Go', 'One.', 'plan'], shown: ['you: Go', 'One.', 'plan', 'Two is'] },
  { name: 'a reply cut off behind the plan, whose first words were said before', kept: ['you: Go', 'OK.', 'tool: ls', 'OK.Two is'], record: ['you: Go', 'OK.', 'tool: ls', 'OK.', 'plan'], shown: ['you: Go', 'OK.', 'tool: ls', 'OK.', 'plan', 'Two is'] },
  { name: 'the same reply twice, of which the AI kept one', kept: ['you: Go', 'OK.Done.', 'you: Go', 'OK.Done.'], record: ['you: Go', 'OK.', 'plan', 'Done.'], shown: ['you: Go', 'OK.Done.', 'you: Go', 'OK.', 'plan', 'Done.'] },
  { name: 'the last words of it said once more, which the AI did not keep', kept: ['you: Go', 'One.OK.', 'tool: ls', 'OK.'], record: ['you: Go', 'One.', 'plan', 'OK.'], shown: ['you: Go', 'One.', 'plan', 'OK.', 'OK.'] },
  { name: 'another reply that only starts the same', kept: ['you: Go', 'One.Three.'], record: ['you: Go', 'One.', 'plan', 'Two.'], shown: ['you: Go', 'One.', 'plan', 'Two.', 'One.Three.'] },
  { name: 'words that the record has on both sides of a tool', kept: ['you: Go', 'One.Two.'], record: ['you: Go', 'One.', 'tool: ls', 'Two.'], shown: ['you: Go', 'One.', 'tool: ls', 'Two.', 'One.Two.'] },
  { name: 'words on both sides of a place that could not be read', kept: ['you: Go', 'One.Two.'], record: ['you: Go', 'One.', 'gap', 'Two.'], shown: ['you: Go', 'One.', 'gap', 'Two.', 'One.Two.'] },
  { name: 'nothing that could be read yet', kept: ['you: Go', 'One.Two.'], record: [], shown: ['you: Go', 'One.Two.'] },
  { name: 'only its message yet', kept: ['you: Go', 'One.Two.'], record: ['you: Go'], shown: ['you: Go', 'One.Two.'] },
]

test.each(CASES)('$name', ({ kept, record, shown = record }) => {
  const items = chat(...kept)
  const now = reopenedItems({ items, uncertain: items.length, unsent: items.length }, chat(...record))
  expect(shownAs(now)).toEqual(shown)
  expect(new Set(now.map(({ id }) => id)).size).toBe(now.length)
})

test('what was not sent stays below a reply in pieces', () => {
  const items = chat('you: Go', 'One.Two.', 'you: Not certain', 'you: Not sent')
  const now = reopenedItems({ items, uncertain: 2, unsent: 3 }, chat('you: Go', 'One.', 'plan', 'Two.'))
  expect(shownAs(now)).toEqual(['you: Go', 'One.', 'plan', 'Two.', 'you: Not certain', 'you: Not sent'])
})
