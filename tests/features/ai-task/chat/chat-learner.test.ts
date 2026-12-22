import { ChatLearner } from '@/features/ai-task/chat/ChatLearner'
import type { ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import { fakeConversation } from './fakeAcpClient'

const THREAD: ChatThread = { id: 'one', host: 'claude', sessionId: 's', name: 'Draft', project: 'Projects/Course.md' }

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
}

async function setUp(over: Partial<ChatThread> = {}, options: Parameters<typeof fakeConversation>[0] = {}) {
  const { chat, clients } = fakeConversation(options)
  const learn = jest.fn<void, [ChatThread, string]>()
  const learner = new ChatLearner(chat, () => ({ ...THREAD, ...over }), learn)
  chat.onChange(() => learner.look())
  const say = (text: string): void => clients[0].events.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
  return { chat, clients, learn, say }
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

    const { chat, clients, learn, say } = await setUp({}, { sessionId: 's', history })
    chat.start()
    await settle()
    chat.send({ text: 'More', attachments: [] })
    await settle()
    say('New reply')
    clients[0].finish()
    await settle()
    chat.end()

    expect(learn).toHaveBeenCalledWith(expect.anything(), 'User: More\n\nAI: New reply')
  })
})
