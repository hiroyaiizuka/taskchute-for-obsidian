import { answerOf } from '@/features/ai-task/chat/askOnce'
import { fakeConversation } from './fakeAcpClient'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

async function asked(...args: Parameters<typeof fakeConversation>) {
  const { chat, clients } = fakeConversation(...args)
  const stop = new AbortController()
  const answer = answerOf(chat, 'How is it going?', stop.signal)
  answer.catch(() => undefined)
  await flush()
  return { answer, client: clients[0], stop }
}

test('gives the last thing the agent said', async () => {
  const { answer, client } = await asked()
  expect(client.lastPrompt).toBe('How is it going?')
  client.say('Let me see.')
  client.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'Read', status: 'completed' })
  client.say('All is ')
  client.say('well.')
  client.finish()
  await expect(answer).resolves.toBe('All is well.')
})

test('says why there is no answer', async () => {
  const signedOut = await asked({ setUp: (client) => { client.auth = 'unauthenticated' } })
  await expect(signedOut.answer).rejects.toMatchObject({ problem: 'signIn' })

  const missing = await asked({
    setUp: (client) => { client.failStart = new Error('ENOENT') },
    checkSetup: async () => [{ id: 'cli', state: { kind: 'missing' } }],
  })
  await expect(missing.answer).rejects.toMatchObject({ problem: 'setup' })

  const gone = await asked()
  gone.client.die('out of memory')
  await expect(gone.answer).rejects.toMatchObject({ problem: 'failed' })

  const silent = await asked()
  silent.client.finish()
  await expect(silent.answer).rejects.toMatchObject({ problem: 'failed' })

  const left = await asked()
  left.stop.abort()
  await expect(left.answer).rejects.toMatchObject({ problem: 'stopped' })
})

test('does not ask an agent that cannot be kept from changing files', async () => {
  const { answer, client } = await asked({ isReplyOnly: true })
  await expect(answer).rejects.toMatchObject({ problem: 'failed' })
  expect(client.prompts).toEqual([])
})
