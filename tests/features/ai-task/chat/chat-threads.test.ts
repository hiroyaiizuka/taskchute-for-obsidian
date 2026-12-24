import { ChatThreadStore, type ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import { chatName } from '@/features/ai-task/chat/chatName'
import { ChatTranscript } from '@/features/ai-task/chat/ChatTranscript'
import { unseen } from '@/features/ai-task/chat/unseen'
import { sessionSummary } from '@/features/ai-task/sessions/sessionSummary'
import { joinMessages } from '@/features/ai-task/sessions/sessionText'
import { fakeConversation } from './fakeAcpClient'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('what a chat was started from', () => {
  const thread = (over: Partial<ChatThread> = {}): ChatThread => ({ id: 'run', host: 'claude', sessionId: 's', name: 'Outline', startedAt: 1, ...over })
  function storage() {
    const kept = new Map<string, unknown>()
    return {
      loadLocalStorage: (key: string) => kept.get(key),
      saveLocalStorage: (key: string, value: unknown) => void kept.set(key, JSON.parse(JSON.stringify(value))),
    }
  }

  test('stays as it was when the chat goes on, also after a restart', () => {
    const device = storage()
    const store = new ChatThreadStore(device)
    store.keep(thread({ project: 'Projects/Course.md' }))
    store.keep(thread({ project: 'Projects/Other.md' }))
    expect(new ChatThreadStore(device).find('claude', 's')?.project).toBe('Projects/Course.md')
    expect(store.find('codex', 's')).toBeUndefined()
    expect(store.find('claude', undefined)).toBeUndefined()
  })

  test('follows its notes when they, or their folder, are renamed', () => {
    const device = storage()
    const store = new ChatThreadStore(device)
    store.keep(thread({ project: 'Projects/Course.md', task: 'Tasks/Outline.md' }))
    store.rename('Projects/Course.md', 'Projects/Lessons.md')
    store.rename('Tasks', 'Work/Tasks')
    expect(new ChatThreadStore(device).find('claude', 's')).toMatchObject({ project: 'Projects/Lessons.md', task: 'Work/Tasks/Outline.md' })
  })

  test('what was handed over follows its notes too, also when only the instructions were kept', () => {
    const device = storage()
    const store = new ChatThreadStore(device)
    store.keep(thread({ passed: [{ kind: 'goal', path: 'Goals/Ship.md' }, { kind: 'memory', path: 'Rooms/Course/MEMORY.md' }] }))
    store.rename('Rooms/Course', 'Rooms/Lessons')
    expect(new ChatThreadStore(device).find('claude', 's')?.passed).toEqual([
      { kind: 'goal', path: 'Goals/Ship.md' },
      { kind: 'memory', path: 'Rooms/Lessons/MEMORY.md' },
    ])
    const before = new ChatThreadStore({ loadLocalStorage: () => ({ threads: [{ ...thread(), instructions: 'Rooms/AGENTS.md' }] }) })
    expect(before.list()).toEqual([thread({ passed: [{ kind: 'instructions', path: 'Rooms/AGENTS.md' }] })])
  })

  test('one gone on with is kept without a start', () => {
    const device = storage()
    new ChatThreadStore(device).keep(thread({ startedAt: undefined }))
    expect(new ChatThreadStore(device).find('claude', 's')).toEqual({ id: 'run', host: 'claude', sessionId: 's', name: 'Outline' })
  })

  test('a long first line is a short name', () => {
    expect(chatName('', [{ kind: 'user', id: 1, text: 'x'.repeat(5000), attachments: [] }])).toHaveLength(81)
  })

  test('what cannot be read is left out', () => {
    const store = new ChatThreadStore({ loadLocalStorage: () => ({ threads: [null, { id: 'x' }, thread()] }) })
    expect(store.list()).toEqual([thread()])
  })
})

describe('the instructions of a project', () => {
  test('go along with the first message only, after what the user wrote', async () => {
    const { chat, clients } = fakeConversation({ instructions: () => Promise.resolve('Answer in Japanese.') })
    chat.start()
    await flush()
    chat.send({ text: 'Hello', attachments: [] })
    await flush()
    expect(clients[0].prompts[0]).toEqual([
      { type: 'text', text: 'Hello' },
      { type: 'text', text: unseen('Answer in Japanese.') },
    ])
    clients[0].finish()
    await flush()
    chat.send({ text: 'Again', attachments: [] })
    await flush()
    expect(clients[0].prompts[1]).toEqual([{ type: 'text', text: 'Again' }])
  })

  test('wait for the message after a command, which runs only by itself', async () => {
    const { chat, clients } = fakeConversation({ instructions: () => Promise.resolve('Rules') })
    chat.start()
    await flush()
    clients[0].events.onUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: '' }] })
    for (const text of ['/review now', '/tmp is a folder']) {
      chat.send({ text, attachments: [] })
      await flush()
      clients[0].finish()
      await flush()
    }
    expect(clients[0].prompts).toEqual([
      [{ type: 'text', text: '/review now' }],
      [{ type: 'text', text: '/tmp is a folder' }, { type: 'text', text: unseen('Rules') }],
    ])
  })

  test('are the ones there when the message is sent', async () => {
    const project: { rules?: string } = {}
    const { chat, clients } = fakeConversation({ instructions: () => Promise.resolve(project.rules) })
    chat.start()
    await flush()
    project.rules = 'Written since'
    chat.send({ text: 'Hello', attachments: [] })
    await flush()
    expect(clients[0].prompts[0]).toContainEqual({ type: 'text', text: unseen('Written since') })
  })

  test('are not shown when the chat is read again, sent back whole or in pieces', () => {
    const say = (...texts: string[]) => {
      const transcript = new ChatTranscript()
      for (const text of texts) transcript.apply({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } })
      return transcript.items
    }
    expect(say('Hello', unseen('Rules'))).toMatchObject([{ kind: 'user', text: 'Hello' }])
    expect(say(`Hello${unseen('Rules')}`)).toMatchObject([{ kind: 'user', text: 'Hello' }])
  })

  test('are neither listed nor searched as something the user said', () => {
    const said = `Hello${unseen('Rules')}`
    expect(joinMessages([said, 'Hi'])).toBe('Hello\nHi')
    const file = { host: 'claude' as const, id: 's', path: '/s.jsonl', size: 1, mtimeMs: 1 }
    expect(sessionSummary(file, { cwd: '/vault', firstText: said, lastText: said.slice(0, 40) })).toMatchObject({ title: 'Hello', firstText: 'Hello', lastText: 'Hello' })
  })
})
