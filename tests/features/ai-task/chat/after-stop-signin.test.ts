/** Which messages go out around a sign-in that is asked for, cancelled or finished. */
import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import { fakeConversation, type FakeAcpClient } from './fakeAcpClient'

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}
const text = (value: string) => ({ text: value, attachments: [] })
const got = (clients: FakeAcpClient[]): string[] =>
  clients.flatMap(({ prompts }) => prompts.map(([block]) => (block.type === 'text' ? block.text : '')))
const waiting = (chat: ChatConversation): [string, string][] =>
  chat.queue.map((draft) => [draft.text, draft.deliveryWarning ? 'unconfirmed' : draft.isHeld ? 'held' : 'later'])
const METHODS = [{ id: 'browser', name: 'In the browser' }] as never[]

/** Answers whatever is asked, until nothing goes out by itself any more. */
async function settle(clients: FakeAcpClient[]): Promise<void> {
  await flush()
  for (let turn = 0; turn < 5; turn += 1) {
    clients[clients.length - 1].finish()
    await flush()
  }
}

/** A chat that asks to sign in, with "one" that it was started for and "two" behind it. */
async function asked(when: 'opening' | 'a message') {
  let isSignedIn = false
  const made = fakeConversation({
    setUp: (client) => {
      client.signInMethods = METHODS
      if (when === 'opening' && !isSignedIn) client.auth = 'unauthenticated'
      client.signIn = async () => {
        isSignedIn = true
        client.auth = 'authenticated'
      }
    },
  })
  made.chat.start(text('one'))
  await flush()
  if (when === 'a message') {
    const refusal = new AcpAuthRequiredError('', METHODS)
    Object.assign(refusal, { refused: true })
    made.clients[0].fail(refusal)
    await flush()
  }
  made.chat.send(text('two'))
  expect(made.chat.phase.kind).toBe('signIn')
  return made
}

const signIn = async (chat: ChatConversation): Promise<void> => {
  if (chat.phase.kind !== 'signIn') throw new Error(`No sign-in, but ${chat.phase.kind}`)
  await chat.signIn(chat.phase.methods[0])
  await flush()
}

describe.each(['opening', 'a message'] as const)('5: the AI asks to sign in for %s', (when) => {
  const before = when === 'a message' ? ['one'] : []

  test('a sign-in that is finished without being cancelled sends what waits, each once, in its order', async () => {
    const { chat, clients } = await asked(when)
    await signIn(chat)
    await settle(clients)
    expect(got(clients)).toEqual([...before, 'one', 'two'])
    expect(chat.queue).toEqual([])
  })

  test.each([1, 2])('a sign-in that was cancelled %s time(s), and then finished, sends only what is chosen', async (times) => {
    const { chat, clients } = await asked(when)
    for (let time = 0; time < times; time += 1) {
      const { phase } = chat
      if (phase.kind !== 'signIn') throw new Error('No sign-in')
      const real = clients[clients.length - 1].signIn
      let finish!: () => void
      clients[clients.length - 1].signIn = () => new Promise<void>((_resolve, reject) => (finish = () => reject(new Error('cancelled'))))
      const going = chat.signIn(phase.methods[0])
      await flush()
      chat.cancelSignIn()
      finish?.()
      await going
      await flush()
      clients[clients.length - 1].signIn = real
    }
    expect(waiting(chat)).toEqual([['one', 'held'], ['two', 'held']])
    await signIn(chat)
    await settle(clients)
    expect(got(clients)).toEqual(before)
    expect(waiting(chat)).toEqual([['one', 'held'], ['two', 'held']])
    chat.sendQueued()
    await settle(clients)
    expect(got(clients)).toEqual(before)

    await chat.sendNow(chat.queue[1].id)
    await settle(clients)
    expect(got(clients)).toEqual([...before, 'two'])
    expect(waiting(chat)).toEqual([['one', 'held']])
    await chat.sendNow(chat.queue[0].id)
    await settle(clients)
    expect(got(clients)).toEqual([...before, 'two', 'one'])
    expect(chat.queue).toEqual([])
  })

  const cancel = (chat: ChatConversation): void => {
    chat.cancelSignIn()
    expect(waiting(chat).filter(([, state]) => state !== 'held')).toEqual([])
  }

  test('what is written after the cancel goes out once signed in, in its order, and what waited before it does not', async () => {
    const { chat, clients } = await asked(when)
    cancel(chat)
    chat.send(text('new 1'))
    chat.send(text('new 2'))
    expect(waiting(chat)).toEqual([['one', 'held'], ['two', 'held'], ['new 1', 'later'], ['new 2', 'later']])
    await signIn(chat)
    expect(got(clients)).toEqual([...before, 'new 1'])
    await settle(clients)
    expect(got(clients)).toEqual([...before, 'new 1', 'new 2'])
    expect(waiting(chat)).toEqual([['one', 'held'], ['two', 'held']])
    await chat.sendNow(chat.queue[0].id)
    await settle(clients)
    expect(got(clients)).toEqual([...before, 'new 1', 'new 2', 'one'])
    expect(waiting(chat)).toEqual([['two', 'held']])
  })

  test('a second cancel keeps back everything that waits by then', async () => {
    const { chat, clients } = await asked(when)
    cancel(chat)
    chat.send(text('new 1'))
    cancel(chat)
    chat.send(text('new 2'))
    await signIn(chat)
    await settle(clients)
    expect(got(clients)).toEqual([...before, 'new 2'])
    expect(waiting(chat)).toEqual([['one', 'held'], ['two', 'held'], ['new 1', 'held']])
    await chat.sendNow(chat.queue[2].id)
    await settle(clients)
    expect(got(clients)).toEqual([...before, 'new 2', 'new 1'])
    expect(waiting(chat)).toEqual([['one', 'held'], ['two', 'held']])
  })
})
