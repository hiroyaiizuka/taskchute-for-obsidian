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

test('Claude keeps the MCP command recognizable even when a note occupies the first text block', async () => {
  const { chat, clients } = fakeConversation()
  chat.start()
  chat.send({ text: '/mcp:docs:find tea', attachments: [note] })
  await flush()
  expect(clients[0].prompts).toEqual([[
    { type: 'text', text: `<context ref="${uri}">\ntext of Notes/a.md\n</context>` },
    { type: 'text', text: '/docs:find (MCP) tea' },
  ]])
  clients[0].finish()
  await flush()
  chat.send({ text: '/mcp:docs:find tea', attachments: [image] })
  await flush()
  expect(clients[0].prompts[1].at(-1)).toEqual({ type: 'text', text: '/mcp:docs:find tea' })
})

test('the coordinator hands a Claude command to ACP once after the note, with no extra prompt', async () => {
  const { chat, clients } = fakeConversation({
    coordinatorCurrent: () => true,
    setUp: client => Object.assign(client, { currentSessionId: 'session-1' }),
    instructions: async () => 'Initial instructions',
  })
  chat.start()
  await flush()
  expect(chat.sendCoordinator({ ...command, attachments: [note] }, jest.fn())).toBe(true)
  await flush()
  expect(clients[0].prompts).toEqual([[
    { type: 'text', text: `<context ref="${uri}">\ntext of Notes/a.md\n</context>` }, block,
  ]])
})

describe.each(AI_TASK_HOSTS)('%s command and attachment order', host => {
  test.each([
    ['no attachments', []],
    ['note', [note]],
    ['image', [image]],
    ['note and image', [note, image]],
  ] as const)('%s with and without initial instructions', async (_, attachments) => {
    for (const rules of [undefined, 'Initial rules']) {
      const { chat, clients } = fakeConversation({ host, instructions: rules ? async () => rules : undefined })
      chat.start()
      chat.send({ ...command, attachments: [...attachments] })
      await flush()
      const attached = attachments.map(item => {
        if (item.kind === 'image') return { type: 'image', mimeType: item.mimeType, data: item.data }
        return host === 'claude'
          ? { type: 'text', text: `<context ref="${uri}">\ntext of Notes/a.md\n</context>` }
          : { type: 'resource', resource: { uri, text: 'text of Notes/a.md', mimeType: 'text/markdown' } }
      })
      expect(clients[0].prompts).toEqual([host === 'claude' ? [...attached, block] : [block, ...attached]])
      clients[0].finish()
      await flush()
    }
  })
})

test.each(['/tmp を見て', '/知らない 引数', '/unknown'])('after receiving commands, %s gets instructions on the first message', async text => {
  const { chat, clients } = fakeConversation({ instructions: async () => 'Initial rules' })
  chat.start()
  await flush()
  const [client] = clients
  client.events.onUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: '' }] })
  chat.send({ text, attachments: [] })
  await flush()
  expect(JSON.stringify(client.prompts[0])).toContain('Initial rules')
  client.finish()
  await flush()
  chat.send({ text: 'Next', attachments: [] })
  await flush()
  expect(client.prompts[1]).toEqual([{ type: 'text', text: 'Next' }])
})

test('a replacement empty list retires a command and the next regular message gets the instructions', async () => {
  const { chat, clients } = fakeConversation({ instructions: async () => 'Initial rules' })
  chat.start()
  await flush()
  const [client] = clients
  client.events.onUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: '' }] })
  chat.send(command)
  await flush()
  expect(client.prompts[0]).toEqual([block])
  client.finish()
  await flush()
  client.events.onUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [] })
  chat.send(command)
  await flush()
  expect(JSON.stringify(client.prompts[1])).toContain('Initial rules')
})

test('retrying a connection keeps a message queued during the interruption on hold', async () => {
  const { chat, clients } = fakeConversation({ sessionId: 'past' })
  chat.start()
  await flush()
  clients[0].die()
  chat.send(command)
  chat.retryConnection()
  await flush()
  expect(clients.flatMap(client => client.prompts)).toEqual([])
  expect(chat.phase.kind).toBe('idle')
  expect(chat.queue).toMatchObject([{ text: command.text, isHeld: true }])
})
