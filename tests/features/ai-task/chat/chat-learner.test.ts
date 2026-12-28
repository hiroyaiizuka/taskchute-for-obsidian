import { ChatLearner } from '@/features/ai-task/chat/ChatLearner'
import type { ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import { fakeConversation, type FakeAcpClient } from './fakeAcpClient'

const THREAD: ChatThread = { id: 'one', host: 'claude', sessionId: 's', name: 'Draft', project: 'Projects/Course.md' }

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
}

async function setUp(over: Partial<ChatThread> = {}, options: Parameters<typeof fakeConversation>[0] = {}) {
  const { chat, clients } = fakeConversation(options)
  const learn = jest.fn<Promise<boolean>, [ChatThread, string]>(async () => true)
  const onLearned = jest.fn<void, [ChatThread, number]>()
  const learner = new ChatLearner(chat, () => ({ ...THREAD, ...over }), learn, onLearned)
  chat.onChange(() => learner.look())
  const say = (text: string): void => clients[0].events.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
  return { chat, clients, learn, onLearned, say }
}

describe('what is learned from', () => {
  test('a chat that is closed after its reply, once', async () => {
    const { chat, clients, learn, say } = await setUp()
    chat.start({ text: 'Draft it', attachments: [] })
    await settle()
    say('Done.')
    clients[0].finish()
    await settle()
    expect(learn).not.toHaveBeenCalled()

    chat.end()
    chat.end()

    expect(learn).toHaveBeenCalledTimes(1)
    expect(learn).toHaveBeenCalledWith(expect.objectContaining({ project: 'Projects/Course.md' }), 'User: Draft it\n\nAI: Done.')
  })

  test.each([
    ['closed while it answers', () => undefined],
    ['whose reply was stopped', (client: { cancelTurn(): void }) => client.cancelTurn()],
    ['whose agent failed', (client: { die(): void }) => client.die()],
  ] as const)('not a chat %s', async (_name, act) => {
    const { chat, clients, learn, say } = await setUp()
    chat.start({ text: 'Draft it', attachments: [] })
    await settle()
    say('Half of')
    act(clients[0])
    await settle()

    chat.end()

    expect(learn).not.toHaveBeenCalled()
  })

  test.each([['of no project', { project: undefined }], ['with a Bot', { bot: 'Bots/one' }]])('not a chat %s', async (_name, over) => {
    const { chat, clients, learn, say } = await setUp(over)
    chat.start({ text: 'Hello', attachments: [] })
    await settle()
    say('Hi.')
    clients[0].finish()
    await settle()

    chat.end()

    expect(learn).not.toHaveBeenCalled()
  })

  test('only what was said since a chat was opened again', async () => {
    const history = [
      { sessionUpdate: 'user_message_chunk' as const, content: { type: 'text' as const, text: 'Before' } },
      { sessionUpdate: 'agent_message_chunk' as const, content: { type: 'text' as const, text: 'Old reply' } },
    ]
    const looked = await setUp({}, { sessionId: 's', history })
    looked.chat.start()
    await settle()
    looked.chat.end()
    expect(looked.learn).not.toHaveBeenCalled()

    const { chat, clients, learn, onLearned, say } = await setUp({}, { sessionId: 's', history })
    chat.start()
    await settle()
    chat.send({ text: 'More', attachments: [] })
    await settle()
    say('New reply')
    clients[0].finish()
    await settle()
    chat.end()

    expect(learn).toHaveBeenCalledWith(expect.anything(), 'User: More\n\nAI: New reply')
    await settle()
    expect(onLearned).toHaveBeenCalledWith(expect.anything(), 2)
  })

  test('also what Obsidian was closed on before it could be learned', async () => {
    const history = ['First', 'Second'].flatMap((text) => [
      { sessionUpdate: 'user_message_chunk' as const, content: { type: 'text' as const, text } },
      { sessionUpdate: 'agent_message_chunk' as const, content: { type: 'text' as const, text: `${text} reply` } },
    ])
    const { chat, learn } = await setUp({ learned: 1 }, { sessionId: 's', history })
    chat.start()
    await settle()

    chat.end()

    expect(learn).toHaveBeenCalledWith(expect.anything(), 'User: Second\n\nAI: Second reply')
  })

  test('all of a chat whose agent was started again in between', async () => {
    const { chat, clients, learn, say } = await setUp({}, { sessionId: 's' })
    chat.start()
    await settle()
    chat.send({ text: 'One', attachments: [] })
    await settle()
    say('First reply')
    clients[0].finish()
    await settle()
    clients[0].die()
    await settle()
    chat.goOn('Go on')
    await settle()
    chat.end()

    expect(learn).toHaveBeenCalledWith(expect.anything(), 'User: One\n\nAI: First reply')
  })

  describe('a chat that was learned from before and is opened again', () => {
    const history = [
      { sessionUpdate: 'user_message_chunk' as const, content: { type: 'text' as const, text: 'Before' } },
      { sessionUpdate: 'agent_message_chunk' as const, content: { type: 'text' as const, text: 'Old reply' } },
    ]

    test('only the new part, when it was stopped while it opened and then gone on with (LEV-763)', async () => {
      let starts = 0
      const setUpClient = (client: FakeAcpClient): void => {
        starts += 1
        if (starts === 1) client.start = () => new Promise(() => undefined)
      }
      const { chat, clients, learn } = await setUp({ learned: 1 }, { sessionId: 's', history, setUp: setUpClient })
      chat.start()
      chat.send({ text: 'More', attachments: [] })
      await settle()
      chat.stopReply()
      expect(chat.phase.kind).toBe('interrupted')
      chat.goOn('Go on')
      await settle()
      clients[1].say('New reply')
      clients[1].finish()
      await settle()
      chat.end()

      expect(learn.mock.calls.map(([, talk]) => talk)).toEqual(['User: More\n\nAI: New reply'])
    })

    test('all of the new part, when its agent ended in the middle of a reply and it was gone on with', async () => {
      const { chat, clients, learn } = await setUp({ learned: 1 }, { sessionId: 's', history })
      chat.start()
      await settle()
      chat.send({ text: 'More', attachments: [] })
      await settle()
      clients[0].say('Half of')
      clients[0].die()
      await settle()
      chat.goOn('Go on')
      await settle()
      clients[1].say('The rest')
      clients[1].finish()
      await settle()
      chat.end()

      expect(learn.mock.calls.map(([, talk]) => talk)).toEqual(['User: More\n\nAI: Half of\n\nUser: Go on\n\nAI: The rest'])
    })
  })

  test('what could not be learned now is not marked as learned', async () => {
    const { chat, clients, learn, onLearned, say } = await setUp()
    learn.mockResolvedValue(false)
    chat.start({ text: 'Draft it', attachments: [] })
    await settle()
    say('Done.')
    clients[0].finish()
    await settle()
    chat.end()
    await settle()
    expect(learn).toHaveBeenCalled()
    expect(onLearned).not.toHaveBeenCalled()
  })
})
