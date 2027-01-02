import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { ChatCommandStore } from '@/features/ai-task/chat/ChatCommandStore'
import { PastChats } from '@/features/ai-task/chat/PastChats'
import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import { claudeSessions } from '@/features/ai-task/sessions/claudeSessions'
import { cursorSessions } from '@/features/ai-task/sessions/cursorSessions'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import { jsonl, memorySessionFs } from '@tests/features/ai-task/sessions/memorySessionFs'
import { fakeConversation, type FakeAcpClient } from './fakeAcpClient'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const shown = (chat: ChatConversation) => chat.items.map((item) => ('text' in item ? `${item.kind}: ${item.text}` : item.kind))
const text = (value: string) => ({ text: value, attachments: [] })

const idOf = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`
const line = (type: 'user' | 'assistant', uuid: string, parentUuid: string | null, said: string) => ({
  type, uuid, parentUuid, message: { id: uuid, role: type, content: [{ type: 'text', text: said }] },
})
const talk = [line('user', 'a', null, 'asked'), line('assistant', 'b', 'a', 'answered')]
const pathOf = (host: string, n: number) =>
  host === 'claude' ? `/home/u/.claude/projects/-vault/${idOf(n)}.jsonl` : `/home/u/.cursor/chats/abc/${idOf(n)}/meta.json`

/** What the agent itself says of a conversation. */
const replay: SessionUpdate[] = [
  { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'asked' } },
  { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'replayed' } },
]

function device() {
  const files = Object.fromEntries(
    Array.from({ length: 25 }, (_, n) => [
      [pathOf('claude', n), { content: jsonl(...talk), mtimeMs: 1 }],
      [pathOf('cursor', n), { content: '{"schemaVersion":1}', mtimeMs: 1 }],
    ]).flat(),
  ) as Record<string, { content: string; mtimeMs: number }>
  const memory = memorySessionFs('/home/u', files)
  const sources = new Map([['claude', claudeSessions], ['cursor', cursorSessions]] as const)
  const history = new AgentSessionHistory(memory.fs, sources, new SessionArchiveStore({}))
  const pastChats = new PastChats(() => history)
  const started: FakeAcpClient[] = []
  const storage = new Map<string, unknown>()
  const commandStore = new ChatCommandStore({
    loadLocalStorage: key => storage.get(key),
    saveLocalStorage: (key, value) => storage.set(key, value),
  })
  const make = (host: 'claude' | 'cursor', n: number, more: Parameters<typeof fakeConversation>[0] = {}) =>
    fakeConversation({ host, commandStore, sessionId: idOf(n), history: replay, setUp: (client) => started.push(client), ...more }).chat
  return {
    ...memory,
    started,
    /** Opens a chat to read it. */
    async view(host: 'claude' | 'cursor', n = 0): Promise<ChatConversation> {
      const chat = make(host, n)
      pastChats.open(chat, await pastChats.read({ host, id: idOf(n), cwd: '/vault', path: pathOf(host, n) }))
      await flush()
      return chat
    },
    /** Goes on with a chat that is viewed, as the manager does. */
    async goOn(viewed: ChatConversation): Promise<ChatConversation> {
      const chat = make(viewed.host as 'claude' | 'cursor', 0, { shown: viewed.items, recheckShown: pastChats.recheckOf(viewed) })
      viewed.end()
      chat.start()
      chat.send(text('and now?'))
      expect(shown(chat)).toContain('user: and now?')
      await flush()
      return chat
    },
  }
}

describe('past chats', () => {
  test('show what was said without starting the agent, however many are looked at', async () => {
    const { view, started } = device()
    for (const n of [0, 1, 2, 3, 4]) {
      const chat = await view('claude', n)
      expect(shown(chat)).toEqual(['user: asked', 'reply: answered'])
      expect(chat.phase.kind).toBe('ended')
      expect(chat.sessionId).toBe(idOf(n))
      expect(chat.options).toEqual([])
    }
    expect(started).toHaveLength(0)
  })

  test('are replayed by the agent when the file holds something that is not known', async () => {
    const { view, started, append } = device()
    append(pathOf('claude', 0), jsonl({ type: 'user' }), 2)
    const chat = await view('claude')
    expect(started).toHaveLength(1)
    expect(chat.phase.kind).toBe('idle')
    expect(shown(chat)).toEqual(['user: asked', 'reply: replayed'])
  })

  test('are replayed only once by an agent whose files are not read, until the file changes', async () => {
    const { view, started, touch } = device()
    for (const chat of [await view('cursor'), await view('cursor')]) expect(shown(chat)).toEqual(['user: asked', 'reply: replayed'])
    expect(started).toHaveLength(1)
    touch(pathOf('cursor', 0), 2)
    expect((await view('cursor')).phase.kind).toBe('idle')
    expect(started).toHaveLength(2)
  })

  test('are not remembered when the file changed during the replay', async () => {
    const { view, started, touch } = device()
    const opening = view('cursor')
    touch(pathOf('cursor', 0), 2)
    await opening
    await view('cursor')
    expect(started).toHaveLength(2)
  })

  test('are forgotten when many others were looked at since', async () => {
    const { view, started } = device()
    for (let n = 0; n < 21; n += 1) await view('cursor', n)
    await view('cursor', 20)
    expect(started).toHaveLength(21)
    await view('cursor', 0)
    expect(started).toHaveLength(22)
  })
})

describe('going on with a past chat', () => {
  test('starts the agent once, and keeps what is on screen', async () => {
    const { view, goOn, started } = device()
    const chat = await goOn(await view('claude'))
    expect(started).toHaveLength(1)
    expect(started[0].prompts).toHaveLength(1)
    expect(started[0].lastPrompt).toBe('and now?')
    expect(shown(chat)).toEqual(['user: asked', 'reply: answered', 'user: and now?'])
  })

  test('shows first what was added to the file meanwhile', async () => {
    const { view, goOn, append } = device()
    const viewed = await view('claude')
    append(pathOf('claude', 0), jsonl(line('user', 'c', 'b', 'elsewhere'), line('assistant', 'd', 'c', 'done')), 2)
    expect(shown(await goOn(viewed))).toEqual(['user: asked', 'reply: answered', 'user: elsewhere', 'reply: done', 'user: and now?'])
  })

  test('starts the agent only then when a part cannot be shown, and shows all it says', async () => {
    const { view, goOn, started, append } = device()
    append(pathOf('claude', 0), jsonl({ type: 'assistant', uuid: 'c', parentUuid: 'b', message: { id: 'c', content: [{ type: 'later' }] } }), 2)
    const viewed = await view('claude')
    expect(shown(viewed)).toEqual(['user: asked', 'reply: answered', expect.stringContaining('could not be shown')])
    expect(started).toHaveLength(0)
    const chat = await goOn(viewed)
    expect(started).toHaveLength(1)
    expect(started[0].prompts).toHaveLength(1)
    expect(shown(chat)).toEqual(['user: asked', 'reply: replayed', 'user: and now?'])
  })

  test('shows what the agent says when the chat was rewound meanwhile', async () => {
    const { view, goOn, append } = device()
    const viewed = await view('claude')
    append(pathOf('claude', 0).replace('.jsonl', '/rewind.json'), '{}', 2)
    expect(shown(await goOn(viewed))).toEqual(['user: asked', 'reply: replayed', 'user: and now?'])
  })

  test.each([
    ['read from its file', 'claude', 1],
    ['replayed when it was opened', 'cursor', 1],
    ['remembered', 'cursor', 2],
  ] as const)('shows what the agent says when the file changed and cannot be read: %s', async (_name, host, times) => {
    const { view, goOn, append } = device()
    let viewed = await view(host)
    for (let n = 1; n < times; n += 1) viewed = await view(host)
    append(pathOf(host, 0), jsonl({ type: 'user' }), 2)
    const chat = await goOn(viewed)
    expect(shown(chat)).toEqual(['user: asked', 'reply: replayed', 'user: and now?'])
    // Said again by the agent, not left from before.
    expect(chat.items[1]).not.toBe(viewed.items[1])
  })
})

describe('the commands of an agent that has not started', () => {
  test('come only from the same session and agent', async () => {
    const { view, started } = device()
    const commands = [{ name: 'review', description: 'Review' }]
    await view('cursor', 1)
    started[0].events.onUpdate({ sessionUpdate: 'available_commands_update', availableCommands: commands })
    const chat = await view('cursor', 1)
    expect(started).toHaveLength(1)
    expect(chat.commands).toEqual(commands)
    expect((await view('cursor', 2)).commands).toEqual([])
    expect((await view('claude', 1)).commands).toEqual([])
  })
})
