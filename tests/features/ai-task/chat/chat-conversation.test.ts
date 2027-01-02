import type { SessionConfigOption } from '@agentclientprotocol/sdk'
import { getLanguage } from 'obsidian'
import { AcpAuthRequiredError, AcpClient, AcpExitError } from '@/features/ai-task/acp/AcpClient'
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import type { AcpSetupItem } from '@/features/ai-task/acp/acpSetup'
import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import { chatNoticeText } from '@/features/ai-task/chat/chatWording'
import type { AiStreamEvent } from '@/features/ai-task/types'
import { initializeLocaleManager } from '@/i18n'
import { fakeConversation, READY, type FakeAcpClient } from './fakeAcpClient'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const text = (value: string) => ({ text: value, attachments: [] })
const unconfirmed = expect.stringMatching(/^notice: Delivery unconfirmed.*duplicate/i)
/** What is on screen, one line for each item. */
const shown = (chat: ChatConversation) =>
  chat.items.map((item) => ('text' in item ? `${item.kind}: ${item.text}` : item.kind === 'tool' ? `tool: ${item.title} ${item.status}` : item.kind))

async function started(...args: Parameters<typeof fakeConversation>) {
  const made = fakeConversation(...args)
  made.chat.start(text('first'))
  await flush()
  return made
}

const withModes = (client: FakeAcpClient) => {
  client.configOptions = [
    { id: 'mode', category: 'mode', name: 'Mode', type: 'select', currentValue: 'auto', options: [{ value: 'default', name: 'Manual' }, { value: 'auto', name: 'Auto' }] },
  ]
}

describe('ChatConversation', () => {
  test('says what is left of the plan once it is open and when that changes, unless there is nothing in it', async () => {
    const onQuota = jest.fn()
    const status = (usedPercent: number) => ({ pools: [{ poolId: 'plan', state: 'available', meters: [{ meterId: 'weekly', usedPercent }] }] })
    const { clients } = await started({ onQuota, setUp: (client) => (client.quota = status(10)) })
    expect(onQuota.mock.calls).toEqual([[status(10)]])
    clients[0].events.onQuota?.(status(20))
    expect(onQuota).toHaveBeenLastCalledWith(status(20))

    onQuota.mockClear()
    await started({ onQuota, setUp: (client) => (client.quota = { pools: [] }) })
    expect(onQuota).not.toHaveBeenCalled()
  })

  test('shows the message at once, sends it when the agent is up, and logs what was said', async () => {
    const events: AiStreamEvent[] = []
    const { chat, clients } = fakeConversation({ onEvent: (event) => events.push(event) })
    chat.start(text('first'))
    expect(shown(chat)).toEqual(['user: first'])
    expect(chat.phase.kind).toBe('opening')
    await flush()
    expect(chat.phase.kind).toBe('working')
    expect(clients[0].lastPrompt).toBe('first')

    clients[0].say('Hel')
    clients[0].say('lo')
    clients[0].finish()
    await flush()
    expect(chat.phase.kind).toBe('idle')
    expect(shown(chat)).toEqual(['user: first', 'reply: Hello'])
    expect(events).toEqual([
      { kind: 'user-text', text: 'first' },
      { kind: 'init', sessionId: 'session-1' },
      { kind: 'assistant-text', text: 'Hello' },
      { kind: 'result', subtype: 'end_turn', isError: false },
    ])
  })

  test('messages written while the agent works wait their turn, and can be taken back', async () => {
    const { chat, clients } = await started()
    chat.send(text('second'))
    chat.send(text('third'))
    expect(chat.queue.map((draft) => draft.text)).toEqual(['second', 'third'])
    expect(chat.unqueue(chat.queue[0].id)?.text).toBe('second')
    clients[0].finish()
    await flush()
    expect(clients[0].lastPrompt).toBe('third')
    expect(chat.queue).toEqual([])
  })

  test('a waiting message goes to the agent while it works, once the user says so', async () => {
    const { chat, clients } = await started({ setUp: (client) => (client.steering = async () => true) })
    clients[0].say('Looking')
    chat.send(text('second'))
    chat.send(text('third'))
    await chat.sendNow(chat.queue[0].id)
    clients[0].say('Both, then.')
    expect(clients[0].steered).toEqual([[{ type: 'text', text: 'second' }]])
    expect(clients[0].cancelled).toBe(0)
    expect(shown(chat)).toEqual(['user: first', 'reply: Looking', 'user: second', 'reply: Both, then.'])
    expect(chat.queue.map((draft) => draft.text)).toEqual(['third'])

    chat.stopReply()
    await flush()
    expect(chat.queue.find(draft => draft.text === 'second')?.deliveryWarning).toMatch(/duplicate/i)
    chat.sendQueued()
    await flush()
    expect(clients[0].prompts).toEqual([[{ type: 'text', text: 'first' }]])
    expect(chat.queue.map(draft => draft.text)).toEqual(['first', 'second', 'third'])
  })

  describe('the agent says in one piece, or in several, that it has the message, and goes on', () => {
    const line = (message: object): string => `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`
    /** The real client, over an agent whose output comes as the test writes it. */
    const talk = async (): Promise<{ chat: ChatConversation; write(...lines: string[]): Promise<void>; idOf(method: string): number }> => {
      let write: (chunk: string) => void = () => undefined
      const asked = new Map<string, number>()
      const results: Record<string, object> = {
        initialize: { protocolVersion: 1, agentInfo: { name: 'agent', version: '1' }, agentCapabilities: {}, _meta: { steering: { supported: true } } },
        'session/new': { sessionId: 's' },
      }
      const process = {
        writeStdin: (sent: string) => {
          const { id, method } = JSON.parse(sent) as { id?: number; method: string }
          if (id !== undefined) asked.set(method, id)
          if (results[method]) void Promise.resolve().then(() => write(line({ id, result: results[method] })))
        },
        onStdout: (listener: (chunk: string) => void) => void (write = listener),
        onStderr: () => undefined,
        onExit: () => undefined,
        kill: () => undefined,
      }
      const { chat } = fakeConversation({
        createClient: (options) => new AcpClient({ ...options, cwd: '/vault', clientVersion: '1', gateway: { spawnProcess: () => process } }),
      })
      chat.start(text('first'))
      await flush()
      return {
        chat,
        write: async (...lines) => {
          for (const each of lines) {
            write(each)
            await flush()
          }
        },
        idOf: (method) => asked.get(method) ?? -1,
      }
    }
    const says = (words: string): string =>
      line({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: words } } } })

    test.each(['one piece', 'several'])('%s: the reply before it and the one after it are two', async (how) => {
      const { chat, write, idOf } = await talk()
      await write(says('Looking'))
      chat.send(text('second'))
      const sending = chat.sendNow(chat.queue[0].id)
      await flush()
      const lines = [line({ id: idOf('_session/steering'), result: { outcome: 'injected' } }), says('Both,'), says(' then.')]
      await write(...(how === 'one piece' ? [lines.join('')] : lines))
      await sending
      expect(shown(chat)).toEqual(['user: first', 'reply: Looking', 'user: second', 'reply: Both, then.'])
      expect(chat.queue).toEqual([])
    })

    test('one piece, but the turn was over: it is the next message', async () => {
      const { chat, write, idOf } = await talk()
      await write(says('Looking'))
      chat.send(text('second'))
      const sending = chat.sendNow(chat.queue[0].id)
      await flush()
      await write(line({ id: idOf('_session/steering'), result: { outcome: 'promptRequired' } }) + line({ id: idOf('session/prompt'), result: { stopReason: 'end_turn' } }))
      await sending
      expect(shown(chat)).toEqual(['user: first', 'reply: Looking', 'user: second'])
      expect(chat.phase.kind).toBe('working')
    })
  })

  test('a message accepted across a stop keeps its warning and is not attached to the next one', async () => {
    const { chat, clients } = await started({
      setUp: (client) => (client.steering = async () => {
        chat.stopReply()
        await flush()
        return true
      }),
    })
    chat.send(text('second'))
    await chat.sendNow(chat.queue[0].id)
    chat.send(text('third'))
    await flush()
    expect(clients[0].steered).toEqual([[{ type: 'text', text: 'second' }]])
    expect(clients[0].prompts).toEqual([[{ type: 'text', text: 'first' }], [{ type: 'text', text: 'third' }]])
    expect(chat.queue.find(draft => draft.text === 'second')?.deliveryWarning).toMatch(/duplicate/i)
  })

  test('a message that comes too late for the turn is sent after it, and one that fails waits', async () => {
    const { chat, clients } = await started()
    const [client] = clients
    chat.send(text('second'))
    // An agent that cannot, and a command, which runs only by itself.
    expect(chat.canSendNow(chat.queue[0])).toBe(false)
    client.steering = async () => {
      client.finish()
      await flush()
      return false
    }
    client.events.onUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact', description: '' }] })
    expect(chat.canSendNow(text('/compact'))).toBe(false)
    await chat.sendNow(chat.queue[0].id)
    await flush()
    expect(client.prompts).toHaveLength(2)
    expect(client.lastPrompt).toBe('second')
    expect(shown(chat)).toEqual(['user: first', 'user: second'])

    client.steering = async () => Promise.reject(new Error('No pictures'))
    chat.send(text('third'))
    await chat.sendNow(chat.queue[0].id)
    expect(chat.queue.map((draft) => draft.text)).toEqual(['third'])
    expect(shown(chat).slice(-1)).toEqual(['notice: No pictures'])
  })

  test('a stopped reply leaves the waiting messages for the user to send', async () => {
    const { chat, clients } = await started()
    chat.send(text('second'))
    chat.stopReply()
    await flush()
    expect(chat.phase.kind).toBe('idle')
    expect(shown(chat)).toEqual(['user: first', unconfirmed, 'notice: stopped'])
    expect(clients[0].prompts).toHaveLength(1)
    chat.sendQueued()
    await flush()
    expect(clients[0].prompts).toHaveLength(1)
    const second = chat.queue.find(draft => draft.text === 'second')!
    await chat.sendNow(second.id)
    await flush()
    expect(clients[0].lastPrompt).toBe('second')
    expect(clients[0].prompts).toHaveLength(2)
    expect(chat.queue).toMatchObject([{ text: 'first', deliveryWarning: expect.stringMatching(/duplicate/i) }])
  })

  test('what the agent never got is told once when the chat is over, with what goes along', async () => {
    const { chat } = await started()
    const image = { kind: 'image', name: 'x.png', mimeType: 'image/png', data: 'AA' } as const
    const note = { kind: 'note', path: 'Notes/a.md', name: 'a' } as const
    chat.send({ text: 'second', attachments: [image] })
    chat.send({ text: 'third', attachments: [note] })
    chat.end()
    expect(chat.takeUndelivered()).toEqual({ text: 'second\nthird', attachments: [image, note] })
    expect(chat.takeUndelivered()).toBeUndefined()
    expect(chat.queue).toEqual([])
  })

  test('the first message of a task resumed off screen is removable when stopped during opening', async () => {
    const { chat, clients } = fakeConversation({ sessionId: 'past' })
    chat.start(undefined, true)
    chat.send(text('first'))
    chat.stopReply()
    expect(chat.queue.map((draft) => draft.text)).toEqual(['first'])
    expect(chat.unqueue(chat.queue[0].id)?.text).toBe('first')
    chat.goOn('Continue')
    await flush()
    expect(clients.flatMap(({ prompts }) => prompts.map(([block]) => block.type))).toEqual([])
    expect(shown(chat)).not.toContain('user: first')
  })

  test.each(['queue first', 'draft first'])('the first draft and the waiting messages are handed over once, %s', (order) => {
    const { chat } = fakeConversation({ sessionId: 'past' })
    const next = fakeConversation({ sessionId: 'past' }).chat
    chat.start()
    chat.send(text('first'))
    chat.send(text('second'))
    chat.send(text('third'))
    chat.end()
    if (order === 'queue first') next.takeQueue(chat)
    expect(chat.takeUndelivered(true)).toEqual(text('first'))
    next.takeQueue(chat)
    expect(chat.takeUndelivered()).toBeUndefined()
    expect(next.queue.map(({ text, isHeld }) => [text, isHeld])).toEqual([['second', true], ['third', true]])
    expect(next.takeUndelivered(true)).toBeUndefined()
  })

  test('a message that waited for a stopped reply is not sent when the reply was over at that moment', async () => {
    const { chat, clients } = await started()
    chat.send(text('second'))
    clients[0].cancelTurn = () => clients[0].finish('end_turn')
    chat.stopReply()
    await flush()
    expect(clients[0].prompts).toHaveLength(1)
    expect(chat.queue).toMatchObject([
      { text: 'first', isHeld: true, deliveryWarning: expect.stringMatching(/duplicate/i) }, { text: 'second', isHeld: true },
    ])
  })

  test('what is written while the agent still stops is sent, and what waited before is not', async () => {
    const { chat, clients } = await started()
    chat.send(text('second'))
    clients[0].cancelTurn = () => undefined
    chat.stopReply()
    chat.send(text('third'))
    clients[0].finish('cancelled')
    await flush()
    expect(clients[0].lastPrompt).toBe('third')
    expect(chat.queue.map((draft) => draft.text)).toEqual(['first', 'second'])
  })

  test.each([['still stops', false], ['has stopped', true]])('two messages that are written when the agent %s are sent once, in their order', async (_when, hasStopped) => {
    const { chat, clients } = await started()
    chat.send(text('second'))
    clients[0].cancelTurn = () => undefined
    chat.stopReply()
    const stop = async () => { clients[0].finish('cancelled'); await flush() }
    if (hasStopped) await stop()
    chat.send(text('third'))
    chat.send(text('fourth'))
    if (hasStopped) await flush()
    else await stop()
    const got = () => clients[0].prompts.map(([block]) => block.type === 'text' && block.text)
    expect(got()).toEqual(['first', 'third'])
    clients[0].finish()
    await flush()
    clients[0].finish()
    await flush()
    expect(got()).toEqual(['first', 'third', 'fourth'])
    expect(chat.queue).toMatchObject([
      { text: 'first', isHeld: true, deliveryWarning: expect.stringMatching(/duplicate/i) }, { text: 'second', isHeld: true },
    ])
    expect(chat.deliveries.filter(({ text: words }) => words !== 'first').map(({ text: words, intent, attempt }) => [words, intent, attempt])).toEqual(
      [['second', 'stopped', 1], ['third', 'active', 1], ['fourth', 'active', 1]],
    )
  })

  test('messages wait for the user when the agent stops its reply by itself', async () => {
    const { chat, clients } = await started()
    chat.send(text('second'))
    clients[0].finish('cancelled')
    await flush()
    expect(clients[0].prompts).toHaveLength(1)
    expect(chat.queue).toMatchObject([
      { text: 'first', isHeld: true, deliveryWarning: expect.stringMatching(/duplicate/i) },
      { text: 'second', isHeld: true },
    ])
    chat.sendQueued()
    await flush()
    expect(clients[0].prompts).toHaveLength(1)
  })

  test.each(['the reply', 'the run'])('a message that the agent did not take before %s was stopped waits for the user', async (what) => {
    const { chat, clients } = await started()
    let answer!: (taken: boolean) => void
    clients[0].steering = () => new Promise((resolve) => (answer = resolve))
    chat.send(text('second'))
    const asked = chat.sendNow(chat.queue[0].id)
    await flush()
    if (what === 'the reply') chat.stopReply()
    else chat.end()
    await flush()
    answer(false)
    await asked
    await flush()
    expect(clients[0].prompts).toHaveLength(1)
    expect(chat.queue.map((draft) => draft.text)).toEqual(what === 'the reply' ? ['first', 'second'] : ['second'])
    expect(chat.queue.find(draft => draft.text === 'second')).toMatchObject({ isHeld: true })
    if (what === 'the reply') expect(chat.queue[0].deliveryWarning).toMatch(/duplicate/i)
  })

  test('of the messages left by a stop, only the one that the user sends goes to the agent while it works', async () => {
    const { chat, clients } = await started()
    chat.send(text('second'))
    const waiting = new Set(chat.queue.map(draft => draft.id))
    const messages = new Set(chat.deliveries.map(row => row.id))
    chat.send(text('third'))
    const selected = chat.queue.find(draft => !waiting.has(draft.id))!
    const original = chat.deliveries.find(row => !messages.has(row.id))!
    expect(selected.text).toBe('third')
    chat.stopReply()
    await flush()
    chat.send(text('fourth'))
    clients[0].steering = async () => false
    expect(chat.queue.find(draft => draft.id === selected.id)?.text).toBe('third')
    await chat.sendNow(selected.id)
    expect(clients[0].steered).toEqual([[{ type: 'text', text: 'third' }]])
    clients[0].finish()
    await flush()
    expect(clients[0].lastPrompt).toBe('third')
    clients[0].finish()
    await flush()
    expect(clients[0].prompts.map(blocks => blocks[0])).toEqual(
      ['first', 'fourth', 'third'].map(value => ({ type: 'text', text: value })),
    )
    expect(chat.deliveries.find(row => row.id === original.id)).toMatchObject({ text: 'third', handed: true })
    expect(chat.queue.map((draft) => draft.text)).toEqual(['first', 'second'])
  })

  test('notes and images go along as the agent takes them', async () => {
    const { chat, clients } = await started()
    clients[0].finish()
    await flush()
    clients[0].promptCapabilities = { image: false, embeddedContext: false }
    chat.send({
      text: '',
      attachments: [
        { kind: 'note', path: 'Notes/a b.md', name: 'a b' },
        { kind: 'image', name: 'x.png', mimeType: 'image/png', data: 'AA' },
      ],
    })
    await flush()
    expect(clients[0].prompts[1]).toEqual([
      { type: 'resource_link', name: 'a b.md', uri: 'file:///vault/Notes/a b.md', mimeType: 'text/markdown' },
    ])
    expect(shown(chat)).toContain('notice: noImages')
  })

  test('of a file that is no note, and of a folder, the agent only gets the place', async () => {
    const { chat, clients } = await started()
    clients[0].finish()
    await flush()
    clients[0].promptCapabilities = { image: false, embeddedContext: true }
    chat.send({
      text: '',
      attachments: [
        { kind: 'note', path: 'Data/july.csv', name: 'july.csv' },
        { kind: 'note', path: 'Data.md', name: 'Data.md', folder: true },
      ],
    })
    await flush()
    expect(clients[0].prompts[1]).toMatchObject([
      { type: 'resource_link', uri: 'file:///vault/Data/july.csv' },
      { type: 'resource_link', uri: 'file:///vault/Data.md' },
    ])
  })

  test('a question waits for its answer; one the agent withdrew is over', async () => {
    const { chat, clients } = await started()
    const ask = (signal = new AbortController().signal) =>
      clients[0].events.onPermission(
        { sessionId: 's', toolCall: { toolCallId: 't', title: 'Write' }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }] },
        signal,
      )
    const answered = ask()
    expect(chat.needsUser).toBe(true)
    const question = chat.items[chat.items.length - 1]
    chat.answer(question.id, 'yes')
    await expect(answered).resolves.toEqual({ outcome: 'selected', optionId: 'yes' })
    expect(chat.needsUser).toBe(false)

    const withdrawn = new AbortController()
    const second = ask(withdrawn.signal)
    withdrawn.abort()
    await expect(second).resolves.toEqual({ outcome: 'cancelled' })
    expect(chat.items[chat.items.length - 1]).toMatchObject({ kind: 'permission', answer: null })
  })

  test('an agent that ended in the middle of a reply is started again and asked to go on', async () => {
    const { chat, clients } = await started({ history: [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Half' } }] })
    clients[0].say('Half')
    clients[0].die()
    await flush()
    expect(chat.phase).toEqual({ kind: 'interrupted', message: 'out of memory' })
    expect(chat.needsUser).toBe(true)

    chat.goOn('Go on')
    await flush()
    expect(clients[1].sessions).toEqual(['session-1'])
    expect(clients[1].lastPrompt).toBe('Go on')
    // What the agent says again of the conversation is on screen already.
    expect(shown(chat)).toEqual(['user: first', 'reply: Half', unconfirmed, 'user: Go on'])
    expect(clients[1].prompts).toEqual([[{ type: 'text', text: 'Go on' }]])
    expect(chat.deliveries).toMatchObject([{ text: 'first', evidence: 'unknown' }])
  })

  test('a past conversation shows what the agent says of it', async () => {
    const { chat, clients } = fakeConversation({
      sessionId: 'old',
      history: [
        { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'asked' } },
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answered' } },
      ],
    })
    chat.start(text('and now?'))
    await flush()
    expect(shown(chat)).toEqual(['user: asked', 'reply: answered', 'user: and now?'])
    expect(clients[0].lastPrompt).toBe('and now?')
  })

  test('a message sent while the agent starts is on screen at once, and goes first', async () => {
    const { chat, clients } = fakeConversation({
      sessionId: 'old',
      shown: [{ kind: 'user', id: 1, text: 'asked', attachments: [] }, { kind: 'reply', id: 2, text: 'answered' }],
    })
    chat.start()
    chat.send(text('and now?'))
    chat.send(text('and then?'))
    expect(chat.phase.kind).toBe('opening')
    expect(shown(chat)).toEqual(['user: asked', 'reply: answered', 'user: and now?'])
    expect(chat.queue.map((draft) => draft.text)).toEqual(['and then?'])
    await flush()
    expect(clients).toHaveLength(1)
    expect(clients[0].prompts).toHaveLength(1)
    expect(clients[0].lastPrompt).toBe('and now?')
    clients[0].finish()
    await flush()
    expect(clients[0].lastPrompt).toBe('and then?')
    expect(shown(chat)).toEqual(['user: asked', 'reply: answered', 'user: and now?', 'user: and then?'])
  })

  test('a message sent before the agent replays the conversation comes after it, and is logged once', async () => {
    const events: AiStreamEvent[] = []
    const { chat, clients } = fakeConversation({
      sessionId: 'old',
      history: [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answered' } }],
      onEvent: (event) => events.push(event),
    })
    chat.start()
    chat.send(text('and now?'))
    expect(shown(chat)).toEqual(['user: and now?'])
    await flush()
    expect(shown(chat)).toEqual(['reply: answered', 'user: and now?'])
    expect(clients[0].lastPrompt).toBe('and now?')
    expect(events.filter(({ kind }) => kind === 'user-text')).toHaveLength(1)
  })

  test('a command goes out alone before the list arrives without borrowing another chat’s commands', async () => {
    const commands = [{ name: 'review', description: 'Review' }]
    const { clients: [other] } = await started()
    other.events.onUpdate({ sessionUpdate: 'available_commands_update', availableCommands: commands })

    const { chat, clients } = fakeConversation({ instructions: async () => 'Rules' })
    chat.start()
    expect(chat.commands).toEqual([])
    chat.send(text('/review'))
    await flush()
    expect(clients[0].prompts).toEqual([[{ type: 'text', text: '/review' }]])
    clients[0].finish()
    await flush()
    chat.send(text('and now?'))
    await flush()
    expect(JSON.stringify(clients[0].prompts[1])).toContain('Rules')
  })

  test('a message sent in the middle of the replay waits for its end', async () => {
    const { chat, clients } = fakeConversation({
      sessionId: 'old',
      setUp: (client) => {
        client.resumeSession = async () => {
          client.say('ans')
          chat.send(text('and now?'))
          client.say('wered')
          return { replayed: true }
        }
      },
    })
    chat.start()
    await flush()
    expect(shown(chat)).toEqual(['reply: answered', 'user: and now?'])
    expect(clients[0].lastPrompt).toBe('and now?')
  })

  test('an agent that refuses the conversation leaves on screen what was there and what was sent, which goes out once it does not', async () => {
    let refuses = true
    const { chat, clients } = fakeConversation({
      sessionId: 'old',
      shown: [{ kind: 'user', id: 1, text: 'asked', attachments: [] }, { kind: 'reply', id: 2, text: 'answered' }],
      recheckShown: async () => null,
      history: [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'said again' } }],
      setUp: (client) => { if (refuses) client.failSession = new AcpRequestError(-32000, 'no such session') },
    })
    chat.start()
    chat.send(text('and now?'))
    chat.send(text('and then?'))
    await flush()
    expect(chat.phase.kind).toBe('interrupted')
    expect(shown(chat)).toEqual(['user: asked', 'reply: answered', 'user: and now?', 'notice: no such session'])
    expect(chat.queue.map((draft) => draft.text)).toEqual(['and then?'])

    refuses = false
    const before = chat.items.map(({ id }) => id)
    chat.goOn('Go on')
    await flush()
    expect(shown(chat)).toEqual(['reply: said again', 'user: and now?'])
    // They are drawn as new ones, after one another.
    expect(chat.items.filter(({ id }) => before.includes(id))).toEqual([])
    clients[1].finish()
    await flush()
    expect(clients.flatMap(({ prompts }) => prompts).map(([block]) => block)).toEqual([{ type: 'text', text: 'and now?' }, { type: 'text', text: 'and then?' }])
  })

  test('an agent that cannot show the past conversation says so', async () => {
    const { chat } = fakeConversation({ sessionId: 'old', setUp: (client) => { client.replayed = false } })
    chat.start()
    await flush()
    expect(shown(chat)).toEqual(['notice: notReplayed'])
    expect(chat.phase.kind).toBe('idle')
  })

  test('what is missing is shown, and the message goes out once it is there', async () => {
    let found: AcpSetupItem[] = [{ id: 'cli', state: { kind: 'missing' } }]
    let installed = false
    const { chat, clients } = await started({
      checkSetup: async () => found,
      setUp: (client) => { if (!installed) client.failStart = new AcpExitError('not found', null) },
    })
    expect(chat.phase).toEqual({ kind: 'setup', items: found, checking: false })

    found = READY
    installed = true
    await chat.recheckSetup()
    await flush()
    expect(chat.phase.kind).toBe('working')
    expect(clients[1].lastPrompt).toBe('first')
    expect(shown(chat)).toEqual(['user: first'])
  })

  test('an agent that will not start though nothing is missing says why, once', async () => {
    const { chat, clients } = await started({ setUp: (client) => { client.failStart = new AcpExitError('bad build', 1) } })
    expect(chat.phase).toEqual({ kind: 'interrupted', message: 'bad build' })
    expect(clients).toHaveLength(1)
  })

  test('asks for the sign-in and sends the message after it', async () => {
    const method = { id: 'browser', name: 'Sign in' }
    let auth: 'authenticated' | 'unauthenticated' = 'unauthenticated'
    const { chat, clients } = await started({
      setUp: (client) => {
        client.auth = auth
        client.signInMethods = [method]
      },
    })
    expect(chat.phase).toEqual({ kind: 'signIn', methods: [method], state: 'choosing' })
    await chat.signIn(method)
    // Still signed out for the agent that is started anew.
    expect(chat.phase).toMatchObject({ kind: 'signIn', problem: { kind: 'stillSignedOut' } })

    auth = 'authenticated'
    await chat.recheckSignIn()
    await flush()
    expect(clients[clients.length - 1].lastPrompt).toBe('first')
  })

  test('a reply that only says nobody is signed in becomes the sign-in card', async () => {
    const { chat, clients } = await started()
    clients[0].auth = 'unauthenticated'
    clients[0].say('Invalid API key · Please run /login')
    clients[0].finish()
    await flush()
    expect(chat.phase.kind).toBe('signIn')
    expect(shown(chat)).toEqual(['user: first'])
  })

  test('an answer that mentions being signed out stays, unless the agent or its CLI says so', async () => {
    const long = await started()
    long.clients[0].auth = 'unauthenticated'
    long.clients[0].say(`Your script prints "not logged in" because ${'x'.repeat(200)}`)
    long.clients[0].finish()
    await flush()
    expect(long.chat.phase.kind).toBe('idle')

    for (const [kind, phase] of [['ok', 'idle'], ['signedOut', 'signIn']] as const) {
      const { chat, clients } = await started({ checkSetup: async () => [{ id: 'signIn', state: { kind } }] })
      clients[0].auth = 'unknown'
      clients[0].say('It says: not logged in')
      clients[0].finish()
      await flush()
      expect(chat.phase.kind).toBe(phase)
    }
  })

  test('gives permissions by itself when the user chose to skip them', async () => {
    const { chat, clients } = await started({ allowsEverything: true })
    const answer = clients[0].events.onPermission(
      { sessionId: 's', toolCall: { toolCallId: 't', title: 'Write' }, options: [{ optionId: 'no', name: 'No', kind: 'reject_once' }, { optionId: 'yes', name: 'Yes', kind: 'allow_once' }] },
      new AbortController().signal,
    )
    await expect(answer).resolves.toEqual({ outcome: 'selected', optionId: 'yes' })
    expect(chat.items[chat.items.length - 1]).toMatchObject({ kind: 'permission', answer: 'yes' })
  })

  test('one that may only answer is refused what it asks, whatever the user chose', async () => {
    const { clients } = await started({ isReplyOnly: true, allowsEverything: true, setUp: withModes })
    const ask = (kinds: ('allow_once' | 'reject_once')[]) =>
      clients[0].events.onPermission(
        { sessionId: 's', toolCall: { toolCallId: 't', title: 'Write' }, options: kinds.map((kind) => ({ optionId: kind, name: kind, kind })) },
        new AbortController().signal,
      )
    await expect(ask(['allow_once', 'reject_once'])).resolves.toEqual({ outcome: 'selected', optionId: 'reject_once' })
    await expect(ask(['allow_once'])).resolves.toEqual({ outcome: 'cancelled' })
  })

  test('an empty chat whose agent ended is opened anew', async () => {
    const { chat, clients } = fakeConversation()
    chat.start()
    await flush()
    clients[0].die()
    chat.goOn('Go on')
    await flush()
    expect(clients[1].sessions).toEqual(['new'])
    expect(chat.phase.kind).toBe('idle')
  })

  test('a sign-in that ran out during a turn keeps the message', async () => {
    const { chat, clients } = await started()
    clients[0].fail(new AcpAuthRequiredError('expired', []))
    await flush()
    expect(chat.phase.kind).toBe('signIn')
    await chat.recheckSignIn()
    await flush()
    expect(clients[1].lastPrompt).toBe('first')
  })

  test('a message that was refused for the sign-in is not one the agent has', async () => {
    const { chat, clients } = await started()
    clients[0].finish()
    await flush()
    chat.send(text('second'))
    await flush()
    clients[0].fail(new AcpAuthRequiredError('expired', []))
    await flush()
    chat.end()
    expect(chat.takeUndelivered()?.text).toBe('second')
  })

  test.each(['its note', 'the instructions'])('a message is not one the agent has while %s is read', async (what) => {
    const note = { kind: 'note', path: 'a.md', name: 'a' } as const
    const reads: (() => void)[] = []
    const read = (which: string) => (): Promise<string> => (which === what ? new Promise((resolve) => reads.push(() => resolve(which))) : Promise.resolve(which))
    const open = async () => {
      const made = fakeConversation({ readNote: read('its note'), instructions: read('the instructions') })
      made.chat.start()
      await flush()
      made.chat.send({ text: 'first', attachments: [note] })
      await flush()
      return made
    }

    const ended = await open()
    ended.chat.end()
    reads.splice(0).forEach((done) => done())
    await flush()
    expect(ended.chat.takeUndelivered()).toEqual({ text: 'first', attachments: [note] })
    expect(ended.clients[0].prompts).toHaveLength(0)

    const { chat, clients } = await open()
    clients[0].die()
    reads.splice(0).forEach((done) => done())
    await flush()
    chat.goOn('Go on')
    await flush()
    reads.splice(0).forEach((done) => done())
    await flush()
    expect(shown(chat)).toEqual(['user: first'])
    expect(clients.map(({ prompts }) => prompts.length)).toEqual([0, 1])
    expect(JSON.stringify(clients[1].prompts)).toMatch(/first.*its note.*the instructions/u)
  })

  test('an error of one turn is shown and the conversation goes on', async () => {
    const { chat, clients } = await started()
    clients[0].fail(new AcpRequestError(-32603, 'Overloaded'))
    await flush()
    expect(shown(chat)).toEqual(['user: first', 'notice: Overloaded'])
    expect(chat.phase.kind).toBe('idle')
  })

  test('an error that no answer of the agent brought leaves it unsure whether the message arrived', async () => {
    const { chat, clients } = await started()
    clients[0].fail(new Error('Invalid response to session/prompt'))
    await flush()
    expect(chat.queue).toMatchObject([{ text: 'first', isHeld: true, deliveryWarning: expect.stringMatching(/duplicate/i) }])
  })

  test('an error of a turn says nothing of a message that was put into it', async () => {
    const { chat, clients: [client] } = await started()
    client.steering = async () => true
    chat.send(text('second'))
    await chat.sendNow(chat.queue[0].id)
    expect(chat.queue).toEqual([])
    client.fail(new AcpRequestError(-32603, 'Overloaded'))
    await flush()
    expect(chat.queue).toMatchObject([{ text: 'second', isHeld: true, deliveryWarning: expect.stringMatching(/duplicate/i) }])
    chat.sendQueued()
    await flush()
    expect(client.prompts).toHaveLength(1)
  })

  test('an error that comes after the reply was stopped leaves the message unsure', async () => {
    const { chat, clients: [client] } = await started()
    client.cancelTurn = () => undefined
    chat.stopReply()
    client.fail(new AcpRequestError(-32603, 'Overloaded'))
    await flush()
    expect(chat.queue).toMatchObject([{ text: 'first', isHeld: true, deliveryWarning: expect.stringMatching(/duplicate/i) }])
  })

  test('an error of the second time says nothing of the first', async () => {
    const { chat, clients: [client] } = await started({ setUp: (each) => Object.assign(each, { currentSessionId: 'session-1' }) })
    client.fail(new Error('Invalid response to session/prompt'))
    await flush()
    await chat.prepareResend(chat.deliveries[0], chat, () => true)!.confirmDuplicate!()
    await flush()
    expect(client.prompts).toHaveLength(2)
    client.fail(new AcpRequestError(-32603, 'Overloaded'))
    await flush()
    expect(chat.deliveries).toMatchObject([{ text: 'first', evidence: 'unknown', attempt: 2 }])
    expect(chat.queue).toMatchObject([{ text: 'first', isHeld: true, deliveryWarning: expect.stringMatching(/duplicate/i) }])
  })

  test('a message that was put into a reply is unsure after an error that no answer of the agent brought', async () => {
    const { chat, clients: [client] } = await started()
    client.steering = async () => Promise.reject(new Error('Broken'))
    chat.send(text('second'))
    await chat.sendNow(chat.queue[0].id)
    expect(chat.queue).toMatchObject([{ text: 'second', isHeld: true, deliveryWarning: expect.stringMatching(/duplicate/i) }])
  })

  test.each([
    ['it needs a sign-in, and says so by its code', new AcpAuthRequiredError('expired', []), false],
    ['it only seems to need a sign-in', new AcpAuthRequiredError('Please log in', [], false), true],
  ])('a message that was put into a reply is unsure unless its AI refused it: %s', async (_what, error, isUnsure) => {
    const { chat, clients: [client] } = await started()
    client.steering = async () => Promise.reject(error)
    chat.send(text('second'))
    await chat.sendNow(chat.queue[0].id)
    client.finish()
    await flush()
    expect(client.prompts).toHaveLength(1)
    expect(chat.queue.map((draft) => [draft.text, draft.isHeld, !!draft.deliveryWarning])).toEqual([['second', true, isUnsure]])
  })

  test.each([['', false], [', but after a stop: it is unsure', true]])('an error for a message that is put into a reply: it waits for the user%s', async (_what, stops) => {
    const { chat, clients: [client] } = await started()
    let answer!: (error: Error) => void
    client.steering = () => new Promise((_resolve, reject) => (answer = reject))
    chat.send(text('second'))
    const asked = chat.sendNow(chat.queue[0].id)
    await flush()
    if (stops) client.cancelTurn = () => undefined
    if (stops) chat.stopReply()
    answer(new AcpRequestError(-32603, 'Internal error'))
    await asked
    client.finish(stops ? 'cancelled' : 'end_turn')
    await flush()
    expect(client.prompts).toHaveLength(1)
    const second = chat.queue.filter((draft) => draft.text === 'second')
    expect(second).toHaveLength(1)
    expect([second[0].isHeld, !!second[0].deliveryWarning]).toEqual([true, stops])
    if (stops) return
    await chat.sendNow(second[0].id)
    await chat.sendNow(second[0].id)
    await flush()
    expect(client.lastPrompt).toBe('second')
    expect([client.prompts.length, chat.queue]).toEqual([2, []])
  })

  test('sets the model, the effort and the mode, and says which it could not', async () => {
    const select = (id: string, category: string, values: string[]) =>
      ({ type: 'select', id, name: id, category, currentValue: values[0], options: values.map((value) => ({ value, name: value })) }) as SessionConfigOption
    const { chat, clients } = await started({
      settings: { model: 'opus', thought_level: 'high', mode: 'plan' },
      setUp: (client) => {
        client.configOptions = [select('m', 'model', ['sonnet', 'opus[1m]']), select('t', 'thought_level', ['low', 'high'])]
      },
    })
    expect(chat.options.map((option) => option.type === 'select' && option.currentValue)).toEqual(['opus[1m]', 'high'])
    // It does not say which permission it is in: that may be a wider one than the chosen one.
    expect(shown(chat)).toContain('notice: Not sent yet: it could not be confirmed that permissions are plan. To go on like this, press "Send now".')
    expect([clients[0].prompts, chat.queue]).toMatchObject([[], [{ text: 'first', isHeld: true }]])
  })

  test.each([
    ['en', 'The permissions you chose are not available. Check the current permissions below the message box.'],
    ['ja', '選んだ権限は使えませんでした。今の権限は、入力欄の下の表示で確かめてください。'],
  ])('a refused permission never claims that the agent asks each time (%s)', async (locale, wording) => {
    const { chat, clients } = await started({
      settings: { mode: 'default' },
      setUp: (client) => {
        client.configOptions = [{
          id: 'mode', category: 'mode', name: 'Mode', type: 'select', currentValue: 'bypassPermissions',
          options: [{ value: 'default', name: 'Manual' }, { value: 'bypassPermissions', name: 'Bypass Permissions' }],
        }]
        client.setConfigOption = () => Promise.reject(new AcpRequestError(-32602, 'Not allowed'))
      },
    })
    expect(chat.options[0]).toMatchObject({ currentValue: 'bypassPermissions' })
    expect([clients[0].prompts, chat.queue]).toMatchObject([[], [{ text: 'first', isHeld: true }]])
    expect(shown(chat)).toContain('notice: Not sent yet: permissions started as Bypass Permissions, not Manual. To go on like this, press "Send now".')
    jest.mocked(getLanguage).mockReturnValueOnce(locale)
    initializeLocaleManager()
    try {
      expect(chatNoticeText('claude', { missing: 'mode' })).toBe(wording)
    } finally {
      initializeLocaleManager()
    }
  })

  test('asks for a model that is not listed, and says when it is refused', async () => {
    const model = { type: 'select', id: 'm', name: 'm', category: 'model', currentValue: 'opus', options: [{ value: 'opus', name: 'opus' }] } as SessionConfigOption
    const settings = { model: 'claude-opus-4-6' }
    const taken = await started({ settings, setUp: (client) => { client.configOptions = [model] } })
    expect(taken.clients[0].configOptions[0]).toMatchObject({ currentValue: 'claude-opus-4-6' })
    expect(shown(taken.chat)).toEqual(['user: first'])

    const refused = await started({
      settings,
      setUp: (client) => {
        client.configOptions = [model]
        client.setConfigOption = () => Promise.reject(new AcpRequestError(-32602, 'No such model'))
      },
    })
    expect(shown(refused.chat)).toEqual(['user: first', 'notice: missing model'])
  })

  test('an ended conversation has no process and takes no message', async () => {
    const { chat, clients } = await started()
    chat.end()
    chat.send(text('late'))
    expect(clients[0].stopped).toBe(true)
    expect(chat.queue).toEqual([])
    expect(chat.phase.kind).toBe('ended')
    clients[0].say('after')
    expect(shown(chat)).toEqual(['user: first'])
  })

  test('ended while the agent is still starting: nothing is left running, and what it was started with is not taken for the words of the user', async () => {
    const { chat, clients } = fakeConversation()
    chat.start(text('first'))
    chat.end()
    await flush()
    expect(chat.takeUndelivered()).toBeUndefined()
    expect(clients.filter((client) => !client.stopped)).toEqual([])
    expect(chat.phase.kind).toBe('ended')
  })
})

describe('individual holds', () => {
  test('the resumed session sends only the chosen copy of the same multiline draft', async () => {
    const { chat } = await started({ sessionId: 'past' })
    const draft = (data: string) => ({ text: 'two\nlines', attachments: [{ kind: 'image' as const, name: 'a.png', mimeType: 'image/png', data }] })
    chat.send(draft('AA'))
    chat.send(draft('BB'))
    const selected = chat.deliveries.at(-1)!
    chat.end()
    const next = fakeConversation({ sessionId: 'past' })
    next.chat.takeQueue(chat)
    next.chat.start()
    await flush()
    next.chat.sendQueued()
    await flush()
    expect(next.clients[0].prompts).toEqual([])
    const chosen = next.chat.queue.find(row => row.attachments[0]?.kind === 'image' && row.attachments[0].data === 'BB')!
    await next.chat.sendNow(chosen.id)
    await next.chat.sendNow(chosen.id)
    await flush()
    expect(next.clients[0].prompts).toEqual([[{ type: 'text', text: 'two\nlines' }, { type: 'image', mimeType: 'image/png', data: 'BB' }]])
    expect(next.chat.deliveries.find(row => row.id === selected.id)).toMatchObject({ attempt: 2, handed: true })
    expect(next.chat.queue).toMatchObject([{ attachments: [{ data: 'AA' }], isHeld: true }])
    expect(chat.deliveries).not.toContainEqual(selected)
    next.chat.end()
  })

  test('the transferred warning requires fresh duplicate consent for the same session', async () => {
    const { chat } = await started({ sessionId: 'past' })
    chat.stopReply()
    await flush()
    chat.end()
    const next = fakeConversation({ sessionId: 'past', setUp: client => Object.assign(client, { currentSessionId: 'past' }) })
    next.chat.start()
    await flush()
    const [original] = chat.deliveries
    const previous = chat.prepareResend(original, next.chat, () => true)!
    next.chat.takeQueue(chat)
    await previous.confirmDuplicate!()
    const [held] = next.chat.queue
    expect(held.deliveryWarning).toMatch(/duplicate/i)
    await next.chat.sendNow(held.id)
    next.chat.sendQueued()
    await flush()
    expect(next.clients[0].prompts).toEqual([])
    const [row] = next.chat.deliveries
    expect(row).toMatchObject({ id: original.id, evidence: 'unknown' })
    const choice = next.chat.prepareResend(row, next.chat, () => true)!
    expect(choice.warning).toMatch(/duplicate/i)
    await choice.confirmDuplicate!()
    await choice.confirmDuplicate!()
    await flush()
    expect(next.clients[0].prompts).toEqual([[{ type: 'text', text: 'first' }]])
    next.chat.end()
  })

  test.each([false, true])('promptRequired after a turn change respects a later stop (%s)', async (stop) => {
    const { chat, clients: [client] } = await started()
    let refuse!: (accepted: boolean) => void
    client.steering = () => new Promise(resolve => { refuse = resolve })
    chat.send(text('B'))
    chat.send(text('C'))
    const id = chat.queue[0].id
    const pending = chat.sendNow(id)
    await flush()
    expect(client.steered).toEqual([[{ type: 'text', text: 'B' }]])
    client.finish()
    await flush()
    expect(client.lastPrompt).toBe('C')
    if (stop) chat.stopReply()
    await flush()
    refuse(false)
    await pending
    const row = chat.queue.find(item => item.id === id)!
    expect(row.deliveryWarning).toBeUndefined()
    expect(chat.deliveries.find(item => item.text === 'B')?.evidence).toBe(stop ? 'notDelivered' : 'queued')
    if (!stop) client.finish()
    else chat.sendQueued()
    await flush()
    expect(client.prompts.map(([block]) => block)).toEqual((stop ? ['first', 'C'] : ['first', 'C', 'B']).map(value => ({ type: 'text', text: value })))
    chat.end()
  })

  test('what is written after a stop starts with the next client, in its order, and what was stopped does not', async () => {
    const { chat, clients } = fakeConversation()
    chat.start(text('old'))
    chat.stopReply()
    chat.send(text('after the stop'))
    chat.goOn('Continue')
    chat.send(text('after Continue'))
    await flush()
    clients[clients.length - 1].finish()
    await flush()
    expect(clients.flatMap(client => client.prompts)).toEqual([[{ type: 'text', text: 'after the stop' }], [{ type: 'text', text: 'after Continue' }]])
    expect(chat.queue.map(row => row.text)).toEqual(['old'])
    chat.end()
  })

  test('stopping a task keeps the original and its warning separate from identical user text', async () => {
    const { chat } = fakeConversation({ env: { TCO_RUN_ID: 'run' } })
    chat.start(text('Report'), true)
    await flush()
    chat.send(text('Report'))
    chat.stopReply()
    await flush()
    expect(chat.deliveries).toMatchObject([{ text: 'Report', evidence: 'unknown' }, { text: 'Report', evidence: 'notDelivered' }])
    expect(chat.deliveries.map(row => chat.isTaskPrompt(row.message))).toEqual([true, false])
    expect(shown(chat)).toContainEqual(unconfirmed)
    expect(chat.queue).toMatchObject([{ text: 'Report', stopped: true }])
    expect(chat.undelivered).toEqual(text('Report'))
    chat.end()
  })
})
describe('transferred delivery ownership', () => {
  const resume = (options: Parameters<typeof fakeConversation>[0] = {}) => fakeConversation({
    sessionId: 'past', setUp: client => Object.assign(client, { currentSessionId: 'past' }), ...options,
  })

  test('the original chat follows only the chosen multiline copy across two moves', async () => {
    const { chat } = await started({ sessionId: 'past' })
    chat.send(text('same\nline'))
    chat.send(text('same\nline'))
    chat.end()
    const [, first, selected] = chat.deliveries
    const middle = resume()
    middle.chat.start()
    await flush()
    middle.chat.takeQueue(chat)
    const old = middle.chat.deliveries.find(row => row.id === selected.id)!
    const previous = middle.chat.prepareResend(old, middle.chat, () => true)!
    middle.chat.end()
    const next = resume()
    next.chat.takeQueue(middle.chat)
    next.chat.start()
    await flush()
    await previous.send!()
    expect(middle.clients[0].prompts).toEqual([])
    const row = next.chat.deliveries.find(r => r.id === selected.id)!
    expect(next.chat.transferredFrom(row)).toBe(chat)
    expect(next.chat.transferredFrom({ ...row })).toBeUndefined()
    expect(next.chat.transferredFrom(old)).toBeUndefined()
    expect(middle.chat.transferredFrom(old)).toBeUndefined()
    const choice = next.chat.prepareResend(row, next.chat, () => next.chat.transferredFrom(row) === chat)!
    expect(choice.confirmDuplicate).toBeUndefined()
    await Promise.all([choice.send!(), choice.send!()])
    expect(next.clients[0].prompts).toEqual([[{ type: 'text', text: 'same\nline' }]])
    expect(next.chat.deliveries.find(r => r.id === first.id)).toMatchObject({ attempt: 1, handed: false })
    expect(next.chat.deliveries.find(r => r.id === selected.id)).toMatchObject({ attempt: 2, handed: true })
    expect(next.chat.transferredFrom(row)).toBeUndefined()
    expect(next.chat.queue).toHaveLength(1)
    next.chat.end()
  })

  test.each(['unknown', 'notDelivered'])('revocation during onUsed leaves the original %s row intact', async evidence => {
    const { chat } = await started({ sessionId: 'past' })
    chat.send(text('more'))
    chat.stopReply()
    await flush()
    chat.end()
    let allowed = true
    const next = resume({ onUsed: () => { allowed = false } })
    next.chat.start()
    await flush()
    next.chat.takeQueue(chat)
    const row = next.chat.deliveries.find(r => r.evidence === evidence)!
    const choice = next.chat.prepareResend(row, next.chat, () => allowed)!
    const send = evidence === 'unknown' ? choice.confirmDuplicate! : choice.send!
    await send()
    allowed = true
    await send()
    expect(next.clients[0].prompts).toEqual([])
    expect(next.chat.deliveries.find(r => r.id === row.id)).toBe(row)
    expect(next.chat.queue.map(d => d.text)).toEqual(['first', 'more'])
    if (evidence === 'unknown') {
      expect(choice.send).toBeUndefined()
      expect(choice.warning).toMatch(/duplicate/i)
      const again = next.chat.prepareResend(row, next.chat, () => true)!
      await again.confirmDuplicate!()
      await again.confirmDuplicate!()
      expect(next.clients[0].prompts).toEqual([[{ type: 'text', text: 'first' }]])
      expect(next.chat.queue.map(d => d.text)).toEqual(['more'])
    }
    next.chat.end()
  })

  test.each([{ cwd: '/different' }, { sessionId: 'other' }, { host: 'codex' as const }])(
    'a mismatch never transfers a delivery (%j)', async options => {
      const { chat } = await started({ sessionId: 'past' })
      chat.send(text('waits'))
      chat.end()
      const row = chat.deliveries[1]
      const next = resume(options)
      next.chat.takeQueue(chat)
      expect(next.chat.transferredFrom(row)).toBeUndefined()
      expect(next.chat.deliveries).toEqual([])
      expect(chat.deliveries[1]).toBe(row)
    })
})

test('a failed task handoff spends its full-access confirmation before another attempt', async () => {
  const setUp = (client: FakeAcpClient) => {
    client.configOptions = [{
      id: 'mode', category: 'mode', name: 'Mode', type: 'select', currentValue: 'default',
      options: [{ value: 'default', name: 'Manual' }, { value: 'bypassPermissions', name: 'Full access' }],
    }]
  }
  const preview = fakeConversation({ setUp })
  const task = fakeConversation({ setUp })
  preview.chat.start()
  task.chat.start()
  await flush()
  await preview.chat.setOption('mode', 'bypassPermissions', 'picker')
  const request = jest.spyOn(task.clients[0], 'setConfigOption').mockRejectedValueOnce(new AcpRequestError(-32602, 'Refused'))
  expect(await task.chat.matchCheckedSettings(preview.chat)).toBe('mode')
  expect(request).toHaveBeenCalledTimes(1)
  expect(preview.chat['modeForTask']).toBeUndefined()
  const again = await task.chat.matchCheckedSettings(preview.chat)
  expect(request).toHaveBeenCalledTimes(1)
  expect(again).not.toBe('matched')
})
