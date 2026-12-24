import { BotNoteFollower } from '@/features/ai-task/chat/BotNoteFollower'
import { fakeConversation } from './fakeAcpClient'

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
}
const NOTE = '```taskchute-note\n{"AGENTS.md":{"add":["Ask first"]}}\n```'

function setUp(options: Parameters<typeof fakeConversation>[0] = {}) {
  const { chat, clients } = fakeConversation(options)
  const write = jest.fn<void, [string, string]>()
  const follower = new BotNoteFollower(chat, write)
  chat.onChange(() => follower.look())
  const say = (text: string): void => clients[0].events.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
  return { chat, clients, write, say }
}

test('a block is handed on once, when all of it is there', async () => {
  const { chat, clients, write, say } = setUp()
  chat.start({ text: 'Ask me first', attachments: [] })
  await settle()
  say(NOTE.slice(0, 40))
  expect(write).not.toHaveBeenCalled()
  say(NOTE.slice(40))
  say('\n\nNext question')
  clients[0].finish()
  await settle()

  expect(write).toHaveBeenCalledTimes(1)
  expect(write).toHaveBeenCalledWith(expect.stringContaining(':0:'), '{"AGENTS.md":{"add":["Ask first"]}}')
})

test('what the history says was handed on before', async () => {
  const history = [
    { sessionUpdate: 'user_message_chunk' as const, content: { type: 'text' as const, text: 'Ask me first' } },
    { sessionUpdate: 'agent_message_chunk' as const, content: { type: 'text' as const, text: NOTE } },
  ]
  const { chat, clients, write, say } = setUp({ sessionId: 's', history })
  chat.start()
  await settle()
  expect(chat.items).toHaveLength(2)
  expect(write).not.toHaveBeenCalled()

  void chat.send({ text: 'Again', attachments: [] })
  await settle()
  say(NOTE)
  clients[0].finish()
  await settle()
  expect(write).toHaveBeenCalledTimes(1)
  expect(write).toHaveBeenCalledWith(expect.stringContaining('s:1:'), expect.any(String))
})
