/**
 * Stop and "Continue" while the AI still starts (LEV-763), in the orders that
 * can fall in one moment. The real ChatConversation and AcpClient; the agent's
 * process is made up, and answers a request when the test says so.
 */
import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import { fakeConversation } from './fakeAcpClient'

type Method = 'initialize' | 'session/new' | 'session/set_config_option' | 'session/prompt'

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const text = (value: string) => ({ text: value, attachments: [] })
const MODES = ['default', 'auto'].map((value) => ({ value, name: value }))
const RESULTS: Record<Method, unknown> = {
  initialize: { protocolVersion: 1, agentCapabilities: {} },
  'session/new': { sessionId: 'new', configOptions: [{ id: 'mode', category: 'mode', name: 'Mode', type: 'select', currentValue: 'default', options: MODES }] },
  'session/set_config_option': { configOptions: [{ id: 'mode', category: 'mode', name: 'Mode', type: 'select', currentValue: 'auto', options: MODES }] },
  'session/prompt': { stopReason: 'end_turn' },
}

class AgentProcess {
  isAlive = true
  readonly asked: Method[] = []
  /** The messages it got. */
  readonly got: string[] = []
  private readonly ids: number[] = []
  private write: (chunk: string) => void = () => undefined

  readonly handle: SpawnedProcessHandle = {
    onStdout: (listener) => {
      this.write = listener
    },
    onStderr: () => undefined,
    onExit: (listener) => {
      if (!this.isAlive) listener(null, 'SIGTERM')
    },
    kill: () => {
      this.isAlive = false
    },
    writeStdin: (line) => {
      const { id, method, params } = JSON.parse(line) as { id?: number; method: Method; params: { prompt?: { text: string }[] } }
      if (id === undefined) return
      this.ids.push(id)
      this.asked.push(method)
      if (params.prompt) this.got.push(params.prompt.map((block) => block.text).join('\n'))
    },
  }

  /** Answers what it was asked last; what follows from it comes in a later tick. */
  answer(): void {
    const at = this.asked.length - 1
    this.write(`${JSON.stringify({ jsonrpc: '2.0', id: this.ids[at], result: RESULTS[this.asked[at]] })}\n`)
  }

  async answerUntil(method: Method): Promise<void> {
    await flush()
    for (let step = 0; step < 4 && this.asked[this.asked.length - 1] !== method; step += 1) {
      this.answer()
      await flush()
    }
    expect(this.asked[this.asked.length - 1]).toBe(method)
  }
}

let agents: AgentProcess[]
let chat: ChatConversation

beforeEach(() => {
  agents = []
  chat = fakeConversation({
    settings: { mode: 'auto' },
    createClient: undefined,
    gateway: {
      spawnProcess: () => {
        const agent = new AgentProcess()
        agents.push(agent)
        return agent.handle
      },
    },
  }).chat
})

afterEach(() => chat.end())

const said = () => chat.items.map((item) => ('text' in item ? `${item.kind}: ${item.text}` : item.kind))
const waiting = () => chat.queue.map(({ text: words, isHeld }) => [words, isHeld ? 'held' : 'goes out'])
const alive = () => agents.filter(({ isAlive }) => isAlive).length

const MOMENTS: [string, () => Promise<void>][] = [
  ['before its process is there', async () => undefined],
  ['while it does not answer', flush],
  ['as its first answer arrives', async () => {
    await agents[0].answerUntil('initialize')
    agents[0].answer()
  }],
  ['while it opens the conversation', () => agents[0].answerUntil('session/new')],
  ['as the conversation is there', async () => {
    await agents[0].answerUntil('session/new')
    agents[0].answer()
  }],
  ['while the mode is being set', () => agents[0].answerUntil('session/set_config_option')],
  ['as the mode is set', async () => {
    await agents[0].answerUntil('session/set_config_option')
    agents[0].answer()
  }],
]

async function sendFirst(agent: AgentProcess): Promise<void> {
  await agent.answerUntil('session/set_config_option')
  agent.answer()
  await flush()
  expect(chat.phase.kind).toBe('idle')
  expect(chat.canStop).toBe(false)
  chat.sendQueued()
  await flush()
  expect(agents.flatMap(({ got }) => got)).toEqual([])
  const first = chat.deliveries.find(row => row.text === 'first')!
  expect(first).toMatchObject({ text: 'first', attempt: 1, evidence: 'notDelivered', handed: false })
  const selected = chat.queue.find(draft => draft.text === 'first')!
  expect(selected.isHeld).toBe(true)
  await chat.sendNow(selected.id)
  await agent.answerUntil('session/prompt')
  expect(chat.deliveries.find(row => row.id === first.id)).toMatchObject({ attempt: 2, handed: true })
}

test.each(MOMENTS)('Stop %s ends the AI, and only choosing the first message sends it once', async (moment, until) => {
  chat.start(text('first'))
  if (moment !== 'before its process is there') await flush()
  await until()
  chat.send(text('second'))
  expect(chat.canStop).toBe(true)
  chat.stopReply()
  await flush()
  expect(chat.phase).toEqual({ kind: 'interrupted' })
  expect(chat.canStop).toBe(false)
  expect(alive()).toBe(0)
  expect(waiting()).toEqual([['first', 'held'], ['second', 'held']])

  chat.goOn('Go on')
  await flush()
  const next = agents[agents.length - 1]
  await sendFirst(next)
  next.answer()
  await flush()
  expect(chat.phase.kind).toBe('idle')
  expect(agents.map(({ got }) => got).flat()).toEqual(['first'])
  expect(said()).toEqual(['user: first'])
  expect(waiting()).toEqual([['second', 'held']])
  expect(alive()).toBe(1)
})

test('an answer of the AI that was stopped changes nothing for the one that starts', async () => {
  chat.start(text('first'))
  await flush()
  await agents[0].answerUntil('session/new')
  chat.stopReply()
  chat.goOn('Go on')
  agents[0].answer()
  await flush()
  agents[0].answer()
  await sendFirst(agents[1])
  expect(agents[0].asked).toEqual(['initialize', 'session/new'])
  expect(agents.map(({ got }) => got)).toEqual([[], ['first']])
  expect(alive()).toBe(1)
})

test('it can be stopped again and again', async () => {
  chat.start(text('first'))
  const [first] = chat.deliveries
  for (let time = 0; time < 3; time += 1) {
    await flush()
    expect(agents).toHaveLength(time + 1)
    expect(alive()).toBe(1)
    expect(chat.canStop).toBe(true)
    chat.stopReply()
    expect(chat.phase.kind).toBe('interrupted')
    expect(chat.canStop).toBe(false)
    expect(alive()).toBe(0)
    expect(waiting()).toEqual([['first', 'held']])
    expect(chat.deliveries).toMatchObject([
      { id: first.id, attempt: 1, text: 'first', handed: false, evidence: 'notDelivered', intent: 'stopped' },
    ])
    chat.stopReply()
    chat.goOn('Go on')
    agents[time].answer()
    await flush()
    expect(agents[time].asked).toEqual(['initialize'])
    expect(agents.flatMap(agent => agent.got)).toEqual([])
    expect(chat.deliveries).toMatchObject([{ id: first.id, attempt: 1, evidence: 'notDelivered' }])
  }
  expect(agents).toHaveLength(4)
  await sendFirst(agents[3])
  agents[3].answer()
  await flush()
  expect(chat.deliveries).toMatchObject([{ id: first.id, attempt: 2, evidence: 'received' }])
  expect(agents.map(({ got }) => got).flat()).toEqual(['first'])
  expect(alive()).toBe(1)
})

test('in a new chat, Continue leaves both messages waiting for individual selection', async () => {
  chat.start()
  await flush()
  expect(chat.canStop).toBe(false)
  chat.stopReply()
  expect(chat.phase.kind).toBe('opening')

  chat.send(text('first'))
  chat.send(text('second'))
  expect(chat.canStop).toBe(true)
  chat.stopReply()
  expect(waiting()).toEqual([['first', 'held'], ['second', 'held']])
  chat.goOn('Go on')
  await flush()
  await sendFirst(agents[1])
  agents[1].answer()
  await flush()
  expect(agents[1].got).toEqual(['first'])
  expect(said()).toEqual(['user: first'])
  expect(waiting()).toEqual([['second', 'held']])

  chat.sendQueued()
  await flush()
  expect(agents[1].got).toEqual(['first'])
  const second = chat.queue.find(draft => draft.text === 'second')!
  await chat.sendNow(second.id)
  await flush()
  expect(agents[1].got).toEqual(['first', 'second'])
})

test('one that ends before its AI got a message has no conversation to go on with', async () => {
  chat.start(text('first'))
  await flush()
  await agents[0].answerUntil('session/set_config_option')
  expect(chat.sessionId).toBe('new')
  chat.end()
  expect(chat.sessionId).toBeUndefined()
})

test('one that ends after its AI got a message can be gone on with', async () => {
  chat.start(text('first'))
  await flush()
  await agents[0].answerUntil('session/prompt')
  chat.end()
  expect(chat.sessionId).toBe('new')
})

test.each([['tells its history', true], ['does not tell it', false]])(
  'a chat that is opened again, by an AI that %s: what was stopped and then sent is shown once, before its reply', async (_name, tells) => {
    const part = (sessionUpdate: 'user_message_chunk' | 'agent_message_chunk', words: string) =>
      ({ sessionUpdate, content: { type: 'text' as const, text: words } })
    let starts = 0
    const { chat: past, clients } = fakeConversation({
      sessionId: 's',
      history: tells ? [part('user_message_chunk', 'Before'), part('agent_message_chunk', 'Old reply')] : [],
      setUp: (client) => {
        starts += 1
        if (starts === 1) client.start = () => new Promise(() => undefined)
      },
    })
    const shown = () => past.items.flatMap((item) => (item.kind === 'user' || item.kind === 'reply' ? [item.text] : []))
    past.start()
    past.send(text('More'))
    await flush()
    past.stopReply()
    past.goOn('Go on')
    await flush()
    expect(past.queue.map((waiting) => waiting.text)).toEqual(['More'])

    await past.sendNow(past.queue[0].id)
    await flush()
    clients[1].events.onUpdate(part('agent_message_chunk', 'New reply'))
    clients[1].finish()
    await flush()

    expect(past.queue).toEqual([])
    expect(shown()).toEqual([...(tells ? ['Before', 'Old reply'] : []), 'More', 'New reply'])
  })

test('what may have arrived is in the history that is told: sent again, it is not shown twice', async () => {
  const part = (sessionUpdate: 'user_message_chunk' | 'agent_message_chunk', words: string) =>
    ({ sessionUpdate, content: { type: 'text' as const, text: words } })
  const { chat: past, clients } = fakeConversation({
    sessionId: 's', history: [part('user_message_chunk', 'More')], setUp: (client) => Object.assign(client, { currentSessionId: 's' }),
  })
  past.start()
  await flush()
  past.send(text('More'))
  await flush()
  clients[0].die()
  await flush()
  past.goOn('Go on')
  await flush()
  clients[1].finish()
  await flush()
  const lines = () => past.items.filter((item) => item.kind === 'user').map((item) => item.text)
  const before = lines()
  const unsure = past.deliveries.find((row) => row.text === 'More')!
  await past.prepareResend(unsure, past, () => true)!.confirmDuplicate!()
  await flush()
  expect(lines()).toEqual(before)
  expect(before).toContain('More')
})
