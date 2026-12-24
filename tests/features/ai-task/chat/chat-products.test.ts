import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { productsByTurn } from '@/features/ai-task/chat/chatProducts'

const URL = 'https://claude.ai/artifact/J2jZzqxCzNJcgB48Gm8hja'
let id = 0

const call = (input: object, text: string, name = 'Artifact'): ChatItem =>
  ({
    kind: 'tool',
    id: (id += 1),
    title: name,
    name,
    status: 'completed',
    input,
    content: [{ type: 'content', content: { type: 'text', text } }],
  }) as unknown as ChatItem

const said = (): ChatItem => ({ kind: 'user', id: (id += 1), text: 'Go on' }) as unknown as ChatItem

const madeIn = (items: ChatItem[]): unknown[] => productsByTurn(items, () => null).map(({ products }) => products)

// What Claude Code 2.1.346 wrote.
const quickstart = (): ChatItem =>
  call(
    { action: 'quickstart', intent: 'other', design_systems: false },
    'Quickstart. This one result stands in for listing the Artifact types … publish with type_url: "https://claude.ai/artifact/GZLZthZ2sQjn7T16skfdeF" …',
  )

test('only the page that was published is a product, not those the tool tells of', () => {
  const items = [said(), quickstart(), call({ file_path: '/tmp/test.html', title: 'Prices' }, `Published /tmp/test.html at ${URL}`)]
  expect(madeIn(items)).toEqual([[{ kind: 'artifact', url: URL, title: 'Prices', times: 1 }]])
  expect(madeIn([said(), quickstart()])).toEqual([])
})

test('a page that is changed keeps its title; its file names one that never had any', () => {
  const change = (): ChatItem => call({ file_path: '/tmp/test.html', edits: [] }, `Published /tmp/test.html at ${URL} (Version 2, …)`)
  expect(madeIn([said(), call({ file_path: '/tmp/test.html', title: 'Prices' }, `Published /tmp/test.html at ${URL}`), said(), change()])).toEqual([
    [{ kind: 'artifact', url: URL, title: 'Prices', times: 1 }],
    [{ kind: 'artifact', url: URL, title: 'Prices', times: 2 }],
  ])
  expect(madeIn([said(), change()])).toEqual([[{ kind: 'artifact', url: URL, title: 'test', times: 1 }]])
})

test('a page published through a server, which answers in JSON', () => {
  const items = [said(), call({ title: 'Prices' }, `{"slug":"1ace","url":"${URL}"}`, 'mcp__claude-artifacts__publish_version')]
  expect(madeIn(items)).toEqual([[{ kind: 'artifact', url: URL, title: 'Prices', times: 1 }]])
})
