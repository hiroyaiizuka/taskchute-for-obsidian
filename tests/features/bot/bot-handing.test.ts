/**
 * The last step before the AI has a message to a Bot: this device says first that it is given, and nothing is given
 * without that. And what is in memory of the messages outlives the plugin, which an update loads again.
 */
import type { App } from 'obsidian'
import { botDrafts, botWords, stopBotDrafts } from '@/features/bot/BotDrafts'
import { BOT_WORDS_STORAGE_KEY } from '@/features/bot/BotWords'
import { AgentProcess, World, type Leave, type Pane } from '@tests/features/ai-task/chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeObsidian')>('@tests/features/ai-task/chatTabs/fakeObsidian')
    .fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeFitAddon }))

beforeEach(() => jest.useFakeTimers())
afterEach(() => {
  jest.restoreAllMocks()
  jest.useRealTimers()
})

describe('on its way to the AI', () => {
  let world: World
  beforeEach(async () => {
    world = new World()
    world.canRead = true
    world.openPane(true)
    await world.pass(500)
  })
  afterEach(() => {
    while (world.pane) world.closePane()
    world.turnOff()
  })
  const storage = (): Map<string, unknown> => world['storage']
  const stateOf = (text: string): string | undefined =>
    (storage().get(BOT_WORDS_STORAGE_KEY) as { words: { text: string; state: { kind: string } }[] } | undefined)?.words.find((word) => word.text === text)?.state.kind
  const texts = (pane: Pane): unknown[] => Array.from(pane.el.querySelectorAll('.ai-chat__queued-text'), ({ textContent }) => textContent)
  async function send(text: string): Promise<void> {
    const input = world.pane!.input!
    input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await world.pass(500)
  }
  async function sendNow(): Promise<void> {
    Array.from(world.pane!.el.querySelectorAll<HTMLElement>('.ai-chat__queued button')).find(({ textContent }) => textContent === 'Send now')!.click()
    await world.pass(1000)
  }
  /** What this device says of the message when the AI is given it. */
  function watch(step: 'prompt' | 'steer', text: string): (string | undefined)[] {
    const seen: (string | undefined)[] = []
    const of = AgentProcess.prototype as unknown as Record<string, (...given: unknown[]) => unknown>
    const real = of[step]
    jest.spyOn(of, step).mockImplementation(function (this: unknown, ...given) {
      if (JSON.stringify(given[0]).includes(text)) seen.push(stateOf(text))
      return real.apply(this, given)
    })
    return seen
  }

  test('sent in its turn, this device says so before the AI is given it', async () => {
    const seen = watch('prompt', 'FIRST')
    await send('FIRST')
    expect(seen).toEqual(['handed'])
  })

  test('sent in between, this device says so before the AI is given it', async () => {
    const seen = watch('steer', 'SECOND')
    await send('FIRST')
    await send('SECOND')
    expect(stateOf('SECOND')).toBe('waiting')
    await sendNow()
    expect(seen).toEqual(['handed'])
  })

  test('sent in between, and this device does not take that: the AI is not given it, and it stays in its row', async () => {
    const seen = watch('steer', 'SECOND')
    await send('FIRST')
    await send('SECOND')
    const save = storage().set.bind(storage())
    // That it is prepared is still saved.
    jest.spyOn(storage(), 'set').mockImplementation((key, value) => {
      if (key === BOT_WORDS_STORAGE_KEY && JSON.stringify(value).includes('"attempt":1,"state":{"kind":"handed"') && JSON.stringify(value).split('"handed"').length > 2) throw new Error('full')
      return save(key, value)
    })
    await sendNow()
    expect(seen).toEqual([])
    expect(texts(world.pane!)).toContain('SECOND')
    expect(world.processes.flatMap(({ messages }) => messages)).toEqual(['FIRST'])
  })
})

describe('its AI began to answer: it is in the chat only, and nothing says that it may not have arrived', () => {
  let world: World
  beforeEach(() => {
    world = new World()
    world.canRead = true
  })
  afterEach(() => {
    while (world.pane) world.closePane()
    world.turnOff()
    World.leave = 'handled'
  })
  const BEGINS: Record<string, (agent: AgentProcess) => void> = {
    'with a text': (agent) => {
      agent.session!.said.push({ by: 'agent', text: 'The course has three parts, and the fir' })
      agent.say('The course has three parts, and the fir')
    },
    'with a thought': (agent) => agent.events.onUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Hm' } }),
    'with a tool': (agent) => agent.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Look', kind: 'read', status: 'pending' }),
  }
  const AFTER: Record<string, () => Promise<void>> = {
    'Obsidian is closed and opened': () => again('quit'),
    'Obsidian is killed and opened': () => again('killed'),
    'the plugin is loaded again': () => again('handled'),
    'the person stops it': async () => {
      const { manager } = world
      manager!.stopRun(manager!.getRuns()[0].id)
      await world.pass(1000)
    },
    'the pane is closed and opened': async () => {
      world.closePane()
      await world.pass(500)
      world.openPane(true)
      await world.pass(1000)
    },
  }
  async function again(how: Leave): Promise<void> {
    World.leave = how
    world.reload()
    await world.pass(1000)
  }
  async function send(text: string): Promise<void> {
    const input = world.pane!.input!
    input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await world.pass(500)
  }
  const rows = () => Array.from(world.pane!.el.querySelectorAll('.ai-chat__queued'), (row) =>
    ['label', 'text'].map((part) => row.querySelector(`.ai-chat__queued-${part}`)?.textContent ?? '').join(': '))
  const said = () => Array.from(world.pane!.el.querySelectorAll('.ai-chat__user-text'), ({ textContent }) => textContent)
  const sent = () => world.processes.flatMap(({ messages }) => messages)
  async function begin(...texts: string[]): Promise<AgentProcess> {
    if (!world.pane) world.openPane(true)
    await world.pass(500)
    for (const text of texts) await send(text)
    return world.processes.at(-1)!
  }

  test.each(['the first message', 'a later message'].flatMap((which) => Object.keys(BEGINS).flatMap((begun) => Object.keys(AFTER).map((after) => [which, begun, after] as const))))('%s, %s, and %s', async (which, begun, after) => {
    if (which === 'a later message') {
      (await begin('BEFORE')).reply()
      await world.pass(500)
    }
    BEGINS[begun](await begin('FIRST'))
    await world.pass(1000)
    await AFTER[after]()
    expect(rows()).toEqual([])
    expect(said().filter((text) => text === 'FIRST')).toEqual(['FIRST'])
    expect(sent().filter((text) => text === 'FIRST')).toEqual(['FIRST'])
  })

  test.each(['quit', 'killed', 'handled'] as const)('it can still be read where its AI keeps nothing that can be read (%s)', async (how) => {
    BEGINS['with a text'](await begin('FIRST'))
    await world.pass(1000)
    world.canRead = false
    await again(how)
    expect([rows(), said()]).toEqual([[], ['FIRST']])
  })

  const LEAVES = Object.keys(AFTER).filter((after) => after !== 'the pane is closed and opened')

  test.each(LEAVES)('not what waits behind it: that is still there (%s)', async (after) => {
    BEGINS['with a thought'](await begin('FIRST', 'SECOND', 'THIRD'))
    await world.pass(1000)
    await AFTER[after]()
    expect(rows()).toEqual(['Not sent: SECOND', 'Not sent: THIRD'])
    expect(sent()).toEqual(['FIRST'])
  })

  test.each(LEAVES)('not what was sent in between: nobody knows whether it was read (%s)', async (after) => {
    const agent = await begin('FIRST', 'SECOND')
    Array.from(world.pane!.el.querySelectorAll<HTMLElement>('.ai-chat__queued button')).find(({ textContent }) => textContent === 'Send now')!.click()
    await world.pass(1000)
    expect(sent()).toEqual(['FIRST', 'SECOND'])
    BEGINS['with a thought'](agent)
    BEGINS['with a text'](agent)
    await world.pass(1000)
    await AFTER[after]()
    expect(rows()).toEqual(['Delivery unconfirmed: SECOND'])
  })

  test.each(['quit', 'killed', 'handled'] as const)('not the next one, when more comes of an answer that was stopped (%s)', async (how) => {
    BEGINS['with a text'](await begin('FIRST'))
    world.pane!.view['conversation']!.stopReply()
    await world.pass(1000)
    const agent = await begin('SECOND')
    expect(sent()).toEqual(['FIRST', 'SECOND'])
    for (const begun of Object.values(BEGINS)) begun(agent)
    await world.pass(1000)
    await again(how)
    expect(rows()).toEqual(['Delivery unconfirmed: SECOND'])
  })

  test.each(['quit', 'killed', 'handled'] as const)('not the next one, when more comes of an answer that was over (%s)', async (how) => {
    const first = await begin('FIRST')
    const late = [
      { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'The course has three parts, and more' } },
      { sessionUpdate: 'agent_thought_chunk', messageId: 'm1', content: { type: 'text', text: 'Hm' } },
      { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Look', kind: 'read', status: 'pending' },
      { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' },
    ] as const
    for (const update of late) first.events.onUpdate(update)
    first.reply()
    await world.pass(500)
    const agent = await begin('SECOND')
    expect(agent).toBe(first)
    for (const update of late) agent.events.onUpdate(update)
    await world.pass(1000)
    await again(how)
    expect(rows()).toEqual(['Delivery unconfirmed: SECOND'])
  })

  const NOTICES: string[][] = [
    ['Not logged in · Please run /login'],
    ['API Error: 401', ' · Please run /login'],
    ['API Error: Connection error.'],
    ['API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'],
    ["You've hit your session limit · resets 3pm (Asia/Tokyo)"],
    ['Claude AI usage limit reached|1767603600'],
    ['Credit balance is too low'],
    ['Request timed out'],
    ['Unable to connect to API (ECONNREFUSED)'],
    ['The course has three parts, and the first', ' request failed: network error'],
    ['OK'],
  ]
  test.each(NOTICES.flatMap((pieces) => (['quit', 'killed'] as const).map((how) => [pieces.join(''), how, pieces] as const)))('not when it may only say that it could not ask its AI: %s (%s)', async (_all, how, pieces) => {
    const agent = await begin('FIRST')
    for (const piece of pieces) agent.say(piece)
    await world.pass(1000)
    await again(how)
    expect(rows()).toEqual(['Delivery unconfirmed: FIRST'])
  })
})

test('the plugin is loaded again while a message waits and another is with its AI: the picture is still there, and the other is not offered', () => {
  const all = new Map<string, string>()
  const app = { loadLocalStorage: (key: string) => JSON.parse(all.get(key) ?? 'null') as unknown, saveLocalStorage: (key: string, value: unknown) => void all.set(key, JSON.stringify(value)) } as unknown as App
  const bot = { id: 'bot-1', createdAt: '2026-01-01' }
  const chat = { id: 'r1', host: 'claude' as const }
  const image = { kind: 'image', name: 'a.png', mimeType: 'image/png', data: 'PICTURE' } as const
  const before = botDrafts(app, bot)
  const run = before.enter()
  const waits = before.send(undefined, chat, { text: 'WAITS', attachments: [image] }, run)!.word!
  before.stay(waits)
  const going = before.send(undefined, chat, { text: 'GOING', attachments: [] }, run)!.word!
  expect(botWords(app).prepare(going, run) && botWords(app).hand(going, run)).toBe(true)
  stopBotDrafts(app)

  const after = botDrafts(app, bot)
  expect(after).not.toBe(before)
  expect(after.waiting('r1').map(({ draft }) => draft)).toEqual([{ text: 'WAITS', attachments: [image] }])
  expect([...all.values()].join()).not.toContain('PICTURE')
  expect(botWords(app).received(going)).toBe(true)
  stopBotDrafts(app)
})
