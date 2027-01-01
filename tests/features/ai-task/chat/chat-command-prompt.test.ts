import { AI_TASK_HOSTS } from '@/features/ai-task/types'
import { fakeConversation } from './fakeAcpClient'

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const image = { kind: 'image', name: 'x.png', mimeType: 'image/png', data: 'AA' } as const
const note = { kind: 'note', path: 'Notes/a.md', name: 'a' } as const
const uri = 'file:///vault/Notes/a.md'
const command = { text: '/review main', attachments: [] }
const block = { type: 'text', text: command.text }

test.each(AI_TASK_HOSTS)('%s receives exactly one command, with and without attachments, before instructions and mentions', async host => {
  const instructions = jest.fn(async () => 'Initial rules')
  const { chat, clients } = fakeConversation({ host, instructions })
  chat.start()
  chat.mention('New context')
  chat.send({ ...command, attachments: [note, image] })
  chat.send(command)
  await flush()
  const [client] = clients
  const picture = { type: 'image', mimeType: 'image/png', data: 'AA' }
  const resource = { type: 'resource', resource: { uri, text: 'text of Notes/a.md', mimeType: 'text/markdown' } }
  expect(client.prompts).toEqual([host === 'claude'
    ? [{ type: 'text', text: `<context ref="${uri}">\ntext of Notes/a.md\n</context>` }, picture, block]
    : [block, resource, picture]])
  expect(instructions).not.toHaveBeenCalled()
  client.finish()
  await flush()
  expect(client.prompts).toHaveLength(2)
  expect(client.prompts[1]).toEqual([block])
  client.finish()
  await flush()
  for (const text of ['/Users/me/project', 'Next']) {
    chat.send({ text, attachments: [] })
    await flush()
    client.finish()
    await flush()
  }
  expect(instructions).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(client.prompts[2])).toContain('Initial rules')
  expect(JSON.stringify(client.prompts[2])).toContain('New context')
  expect(client.prompts[3]).toEqual([{ type: 'text', text: 'Next' }])
})

test('Claude receives the command after links even without embedded context', async () => {
  const { chat, clients } = fakeConversation({ setUp: client => { client.promptCapabilities.embeddedContext = false } })
  chat.start()
  chat.send({ ...command, attachments: [note] })
  await flush()
  expect(clients[0].prompts).toEqual([[{ type: 'resource_link', uri, name: 'a.md', mimeType: 'text/markdown' }, block]])
})

test('checking after a stop or a lost connection holds every command until individually sent', async () => {
  const { chat, clients } = fakeConversation({ sessionId: 'old' })
  chat.start()
  chat.send(command)
  chat.send({ text: '/other', attachments: [image] })
  chat.stopReply()
  await flush()
  chat.retryConnection()
  chat.retryConnection()
  await flush()
  expect(clients.flatMap(client => client.prompts)).toEqual([])
  expect(chat.queue.map(row => row.text)).toEqual([command.text, '/other'])
  await chat.sendNow(chat.queue[0].id)
  await flush()
  expect(clients.flatMap(client => client.prompts)).toEqual([[block]])
  clients.at(-1)!.die()
  chat.retryConnection()
  await flush()
  expect(clients.flatMap(client => client.prompts)).toEqual([[block]])
  expect(chat.queue.find(row => row.text === command.text)?.deliveryWarning).toMatch(/duplicate/i)
  expect(chat.queue.find(row => row.text === '/other')?.attachments).toEqual([image])
})
