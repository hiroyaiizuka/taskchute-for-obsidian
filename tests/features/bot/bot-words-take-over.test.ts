/**
 * What beta.17, beta.18 and beta.19 left of the messages to the Bots comes into BotWords: none is lost, each is there
 * once and in its own chat, and none is ready to go out by itself. The three saved it in the same shape.
 */
import { AI_RUN_SESSION_STATE_STORAGE_KEY } from '@/features/ai-task/services/AiRunSessionStateStore'
import { BOT_WORDS_STORAGE_KEY, BotWords } from '@/features/bot/BotWords'
import { readBotWordsBefore } from '@/features/bot/botWordsBefore'
import { World, type Leave, type Pane } from '@tests/features/ai-task/chatTabs/chatTabsWorld'
import { BOT_OF_BETA_20, LEFT_BY_BETA_20, LEFT_BY_BETA_20_AGAIN } from './botWords/beta20'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeObsidian')>('@tests/features/ai-task/chatTabs/fakeObsidian')
    .fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeFitAddon }))

const COACH = { id: 'bot-1', createdAt: '2026-01-01T00:00:00.000Z', room: 'Bots/Coach' }
const EDITOR = { id: 'bot-2', createdAt: '2026-01-01T00:00:00.000Z', room: 'Bots/Editor' }
const LATER = Date.parse('2026-01-05')
const NOTE = { kind: 'note', path: 'Notes/A.md', name: 'A' } as const

class Device {
  readonly all = new Map<string, string>()
  isFull = false
  loadLocalStorage = (key: string): unknown => JSON.parse(this.all.get(key) ?? 'null')
  saveLocalStorage = (key: string, value: unknown): void => {
    if (key !== BOT_WORDS_STORAGE_KEY) throw new Error(`Another place: ${key}`)
    if (this.isFull) throw new Error('No room')
    this.put(key, value)
  }
  put(key: string, value: unknown): void {
    if (value === null) this.all.delete(key)
    else this.all.set(key, JSON.stringify(value))
  }
}

interface Before { runs?: object[]; copies?: object[]; threads?: object[]; tabs?: Record<string, string[]> }
function leave(device: Device, { runs = [], copies, threads, tabs }: Before): void {
  device.put(AI_RUN_SESSION_STATE_STORAGE_KEY, { version: 1, runs, ...(copies ? { copies } : {}) })
  if (threads) device.put('taskchute-plus.ai-chat-threads', { version: 1, threads })
  if (tabs) device.put('taskchute-plus.bot-chat-tabs.v1', Object.fromEntries(Object.entries(tabs).map(([bot, ids]) => [bot, { ids, active: ids[0] }])))
}
const run = (id: string, more: object): object => ({
  record: { id, taskPath: '', taskName: '', host: 'claude', status: 'running', mode: 'chat', startedAt: LATER,
    events: [{ kind: 'init', sessionId: 's1' }, { kind: 'user-text', text: 'FIRST' }], cwd: '/vault', usedAt: LATER, ...more },
  extraArgs: ['--permission-mode', 'auto'],
})
const row = (id: string, text: string, more: object = {}): object => ({ id, attempt: 1, text, evidence: 'notDelivered', intent: 'stopped', ...more })
const copy = (runId: string, rows: object[], owner: object = {}): object =>
  ({ runId, copy: { owner: { runId, tabId: runId, surface: 'bot', host: 'claude', bot: COACH.room, sessionId: 's1', ...owner }, revision: 1, rows } })
const thread = (id: string, sessionId: string, more: object = {}): object => ({ id, host: 'claude', sessionId, name: 'FIRST', bot: COACH.room, startedAt: LATER, learned: 0, ...more })

let device: Device
beforeEach(() => { device = new Device() })

/** One start of Obsidian with this release. */
function start(bots = [COACH, EDITOR]): BotWords {
  const words = new BotWords(device)
  const before = readBotWordsBefore(device, bots)
  if (before) words.takeOver(before)
  return words
}
const seen = (words: BotWords) => words.all().filter(({ state }) => state.kind !== 'done').map(({ text, chat, bot, state }) => [text, chat.id, 'id' in bot ? bot.id : undefined, state.kind])

const KINDS: [string, Before, unknown[]][] = [
  ['messages that waited when Obsidian was killed',
    { runs: [run('r1', { sessionId: 's1', waiting: [row('m1', 'SECOND'), row('m2', 'THIRD')] })], threads: [thread('r1', 's1')] },
    [['SECOND', 'r1', 'bot-1', 'waiting'], ['THIRD', 'r1', 'bot-1', 'waiting']]],
  ['messages that were given back when Obsidian was quit',
    { runs: [run('r1', { sessionId: 's1', undelivered: { text: 'SECOND\nTHIRD', attachments: [] } })], threads: [thread('r1', 's1')] },
    [['SECOND\nTHIRD', 'r1', 'bot-1', 'waiting']]],
  ['the copy of a chat that was stopped',
    { copies: [copy('r1', [row('m1', 'SECOND', { evidence: 'queued', intent: 'closed' })])], threads: [thread('r1', 's1')] },
    [['SECOND', 'r1', 'bot-1', 'waiting']]],
  ['a message that may have arrived',
    { runs: [run('r1', { sessionId: 's1', waiting: [row('m1', 'SECOND', { evidence: 'unknown' }), row('m2', 'THIRD')] })], threads: [thread('r1', 's1')] },
    [['SECOND', 'r1', 'bot-1', 'unconfirmed'], ['THIRD', 'r1', 'bot-1', 'waiting']]],
  ['a chat that has no number yet and is a tab of the Bot',
    { runs: [run('r1', { waiting: [row('m1', 'FIRST')] })], tabs: { 'bot-1': ['r0', 'r1'] } },
    [['FIRST', 'r1', 'bot-1', 'waiting']]],
  ['a chat that goes on in a later run',
    { runs: [run('r2', { sessionId: 's1', waiting: [row('m1', 'SECOND')] })], threads: [thread('r1', 's1')], tabs: { 'bot-1': ['r1'] } },
    [['SECOND', 'r1', 'bot-1', 'waiting']]],
  ['one message in two runs of a chat and in the copy',
    { runs: [run('r1', { sessionId: 's1', waiting: [row('m1', 'SECOND', { evidence: 'unknown' })] }), run('r2', { sessionId: 's1', startedAt: LATER + 1, waiting: [row('m1', 'SECOND')] })],
      copies: [copy('r1', [row('m1', 'SECOND')])], threads: [thread('r1', 's1')] },
    [['SECOND', 'r1', 'bot-1', 'unconfirmed']]],
  ['chats of two Bots',
    { runs: [run('r1', { sessionId: 's1', waiting: [row('m1', 'For Coach')] }), run('r2', { sessionId: 's2', waiting: [row('m2', 'For Editor')] })],
      threads: [thread('r1', 's1'), thread('r2', 's2', { bot: EDITOR.room })] },
    [['For Coach', 'r1', 'bot-1', 'waiting'], ['For Editor', 'r2', 'bot-2', 'waiting']]],
]

test.each(KINDS)('%s: each is there once after every start, and the old place still has it', (_, before, expected) => {
  leave(device, before)
  const old = device.all.get(AI_RUN_SESSION_STATE_STORAGE_KEY)
  for (let time = 0; time < 3; time += 1) expect(seen(start())).toEqual(expected)
  expect(device.all.get(AI_RUN_SESSION_STATE_STORAGE_KEY)).toBe(old)
})

test('none of them has anyone that would send it', () => {
  leave(device, { runs: [run('r1', { sessionId: 's1', waiting: [row('m1', 'SECOND'), row('m2', 'THIRD', { evidence: 'unknown' })], undelivered: { text: 'BACK', attachments: [] } })], threads: [thread('r1', 's1')] })
  expect(start().all().map(({ state }) => state)).toEqual([{ kind: 'waiting' }, { kind: 'waiting' }, { kind: 'unconfirmed' }])
})

test('it comes behind what is there, and keeps its notes and that it had a picture', () => {
  leave(device, { runs: [run('r1', { sessionId: 's1', waiting: [row('m1', 'LOOK', { hasImage: true, notes: [NOTE] }), row('m2', '', { hasImage: true })] })], threads: [thread('r1', 's1')] })
  const before = new BotWords(device)
  before.write(before.enter(), { id: 'r1', host: 'claude' }, { text: 'DRAFT', attachments: [] }, COACH)
  const words = start()
  expect(words.all().map(({ text, notes, images }) => [text, notes, images])).toEqual([['DRAFT', undefined, undefined], ['LOOK', [NOTE], 'unknown'], ['', undefined, 'unknown']])
  // Nobody gets it before the person knows that the picture is gone.
  expect(words.prepare('m1', words.enter())).toBe(false)
  expect(words.goWithoutPictures('m1')).toBe(true)
  expect(words.prepare('m1', words.enter())).toBe(true)
})

test.each<[string, Before, { id: string; createdAt: string; room: string }[]?]>([
  ['another Bot has the folder of its Bot now', { runs: [run('r1', { sessionId: 's1', waiting: [row('m1', 'X')] })], threads: [thread('r1', 's1')], tabs: { 'bot-1': ['r1'] } },
    [{ id: 'bot-9', createdAt: '2026-01-09T00:00:00.000Z', room: COACH.room }]],
  ['two Bots could have it', { runs: [run('r1', { sessionId: 's1', waiting: [row('m1', 'X')] })], threads: [thread('r1', 's1')], tabs: { 'bot-2': ['r1'] } }],
])('it is in its chat, and nobody\'s, when %s', (_, before, ...[bots]) => {
  leave(device, before)
  const words = start(bots)
  expect(words.all().map(({ text, chat, state }) => [text, chat.id, state.kind])).toEqual([['X', 'r1', 'waiting']])
  words.settle(bots ?? [COACH, EDITOR])
  expect(words.all().map(({ bot }) => 'id' in bot)).toEqual([false])
  expect(seen(start(bots))).toHaveLength(1)
})

test.each<[string, Before, (typeof COACH)[]?]>([
  ['its chat is in no list', { runs: [run('r1', { sessionId: 's1', waiting: [row('m1', 'X')] })] }],
  ['its chat has no number and is no tab', { runs: [run('r1', { waiting: [row('m1', 'X')] })], tabs: { 'bot-1': ['r0'] } }],
  ['its chat is of a project', { runs: [run('r1', { sessionId: 's1', waiting: [row('m1', 'X')] })], threads: [thread('r1', 's1', { bot: undefined, project: 'Projects/A.md' })], tabs: { 'bot-1': ['r1'] } }],
  ['it is of a task', { runs: [run('r1', { mode: 'headless', sessionId: 's1', waiting: [row('m1', 'X')] })], threads: [thread('r1', 's1')] }],
  ['its Bot was made again with the same number', { runs: [run('r1', { waiting: [row('m1', 'X')] })], tabs: { 'bot-1': ['r1'] } }, [{ ...COACH, createdAt: '2026-01-09T00:00:00.000Z' }]],
  ['it is the copy of a chat that got a number of its own', { copies: [copy('r1', [row('m1', 'X')], { runId: 'other', tabId: 'other', sessionId: undefined })] }],
])('it is left where it is when %s', (_, before, ...[bots]) => {
  leave(device, before)
  const old = new Map(device.all)
  expect(seen(start(bots))).toEqual([])
  expect(device.all).toEqual(old)
})

test('a Bot that got another name on another device still has its own', () => {
  leave(device, { runs: [run('r1', { sessionId: 's1', waiting: [row('m1', 'SECOND')] })], threads: [thread('r1', 's1')], tabs: { 'bot-1': ['r1'] } })
  expect(seen(start([{ ...COACH, room: 'Bots/Trainer' }]))).toEqual([['SECOND', 'r1', 'bot-1', 'waiting']])
})

describe('after the person', () => {
  const WAITED = { runs: [run('r1', { sessionId: 's1', waiting: [row('m1', 'SECOND'), row('m2', 'THIRD')] })], threads: [thread('r1', 's1')] }

  test('sent one and deleted the other, neither comes back from the old place', () => {
    leave(device, WAITED)
    const words = start()
    const by = words.enter()
    expect([words.prepare('m1', by), words.hand('m1', by), words.received('m1'), words.remove('m2')]).toEqual([true, true, true, true])
    for (let time = 0; time < 2; time += 1) expect(seen(start())).toEqual([])
    // The old place let go of them: nothing has to be remembered any more.
    leave(device, {})
    start()
    expect(device.all.has(BOT_WORDS_STORAGE_KEY)).toBe(false)
  })

  test('went back to the release before and sent one there, it is not offered as unsent', () => {
    leave(device, WAITED)
    start()
    leave(device, { ...WAITED, runs: [run('r1', { sessionId: 's1', waiting: [row('m2', 'THIRD')] })] })
    const expected = [['SECOND', 'r1', 'bot-1', 'unconfirmed'], ['THIRD', 'r1', 'bot-1', 'waiting']]
    expect(seen(start())).toEqual(expected)
    const words = start()
    // Asked again by the person, it is not put back to that at the next start.
    const by = words.enter()
    expect([words.prepare('m1', by, true), words.hand('m1', by), words.notTaken('m1')]).toEqual([true, true, true])
    expect(seen(start())).toEqual([['SECOND', 'r1', 'bot-1', 'waiting'], expected[1]])
  })

  test.each([['the same run', 'r1'], ['a later run of the chat', 'r2']])('went back to it and quit, which gives all back as one text of %s: each is there once', (_, id) => {
    leave(device, WAITED)
    start()
    leave(device, { ...WAITED, runs: [run(id, { sessionId: 's1', undelivered: { text: 'SECOND\nTHIRD\nFOURTH', attachments: [] } })] })
    for (let time = 0; time < 2; time += 1) expect(seen(start())).toEqual([['SECOND\nTHIRD\nFOURTH', 'r1', 'bot-1', 'waiting']])
    leave(device, { ...WAITED, runs: [run(id, { sessionId: 's1', undelivered: { text: 'SECOND\nTHIRD\nFOURTH\nFIFTH', attachments: [] } })] })
    for (let time = 0; time < 2; time += 1) expect(seen(start())).toEqual([['SECOND\nTHIRD\nFOURTH\nFIFTH', 'r1', 'bot-1', 'waiting']])
  })

  test('sent one here and went back to it before the old place let go of it, the text that has it is not offered as unsent', () => {
    leave(device, WAITED)
    const words = start()
    const by = words.enter()
    words.prepare('m1', by)
    words.hand('m1', by)
    words.received('m1')
    leave(device, { ...WAITED, runs: [run('r1', { sessionId: 's1', undelivered: { text: 'SECOND\nTHIRD', attachments: [] } })] })
    for (let time = 0; time < 2; time += 1) expect(seen(start())).toEqual([['SECOND\nTHIRD', 'r1', 'bot-1', 'unconfirmed']])
  })
})

describe('when it cannot be', () => {
  const before = { runs: [run('r1', { sessionId: 's1', waiting: [row('m1', 'SECOND')] })], threads: [thread('r1', 's1')] }

  test('saved, it is on screen all the same, and saved at the next start', () => {
    leave(device, before)
    device.isFull = true
    const words = start()
    expect([seen(words), words.isSaved]).toEqual([[['SECOND', 'r1', 'bot-1', 'waiting']], false])
    device.isFull = false
    expect(start().isSaved).toBe(true)
    expect(seen(new BotWords(device))).toEqual([['SECOND', 'r1', 'bot-1', 'waiting']])
  })

  test('read, what was taken before stays as it is', () => {
    leave(device, before)
    start()
    for (const broken of [{ version: 2, runs: [] }, { version: 1 }]) {
      device.put(AI_RUN_SESSION_STATE_STORAGE_KEY, broken)
      expect(readBotWordsBefore(device, [COACH])).toBeUndefined()
      expect(seen(start())).toEqual([['SECOND', 'r1', 'bot-1', 'waiting']])
    }
  })

  test('told what a later release has, nothing is taken or written', () => {
    leave(device, before)
    const later = { version: 2, words: [{ id: 'm1' }] }
    device.put(BOT_WORDS_STORAGE_KEY, later)
    expect(seen(start())).toEqual([])
    device.put(BOT_WORDS_STORAGE_KEY, { version: 1, words: [{ id: 'm1', state: 'of a later release' }] })
    expect(seen(start())).toEqual([])
  })
})

describe('what beta.20 itself left', () => {
  let world: World
  beforeEach(() => {
    jest.useFakeTimers()
    world = new World()
    world.canRead = true
    Object.assign(world.bot, BOT_OF_BETA_20)
    world.sessions.set('new-1', { id: 'new-1', host: 'claude', said: [{ by: 'user', text: 'FIRST' }, { by: 'agent', text: 'Done' }], at: 1767603601500 })
  })
  afterEach(() => {
    while (world.pane) world.closePane()
    world.turnOff()
    World.leave = 'handled'
    jest.useRealTimers()
  })
  const bring = (left: Record<string, unknown>): void => Object.entries(left).forEach(([key, value]) => world['storage'].set(key, value))
  async function restart(how: Leave): Promise<Pane> {
    World.leave = how
    world.reload()
    if (!world.pane) world.openPane(true)
    await world.pass(1000)
    return world.pane!
  }
  const rows = (pane: Pane): HTMLElement[] => Array.from(pane.el.querySelectorAll('.ai-chat__queued'))
  const texts = (pane: Pane) => [...rows(pane).map((each) => each.querySelector('.ai-chat__queued-text')?.textContent), pane.input?.value]
  const sent = (): string[] => world.processes.flatMap(({ messages }) => messages)
  const press = async (root: HTMLElement, label: string): Promise<void> => {
    Array.from(root.querySelectorAll<HTMLElement>('button')).find((each) => each.textContent === label || each.getAttribute('aria-label') === label)!.click()
    await world.pass(1000)
  }

  test.each([['killed', ['SECOND', 'THIRD']], ['quit', ['SECOND\nTHIRD']]] as const)('%s while two wait: both are there once after every start, and only what the person sends goes to the AI', async (how, expected) => {
    bring(LEFT_BY_BETA_20[how])
    for (const leave of ['killed', 'quit', 'handled'] as const) expect(texts(await restart(leave))).toEqual([...expected, ''])
    expect(sent()).toEqual([])

    await press(rows(world.pane!)[0], 'Send now')
    world.processes.at(-1)!.reply()
    await world.pass(500)
    expect(sent()).toEqual([expected[0]])
    for (const leave of ['killed', 'quit'] as const) expect(texts(await restart(leave))).toEqual([...expected.slice(1), ''])
    expect(sent()).toEqual([expected[0]])
  })

  test('the person goes back to it for a while: what waits and what is half written is there once after that, and what was removed is not', async () => {
    bring(LEFT_BY_BETA_20.killed)
    const pane = await restart('killed')
    await press(rows(pane)[0], 'Remove')
    pane.input!.value = 'HALF'
    pane.input!.dispatchEvent(new Event('input', { bubbles: true }))
    await world.pass(1000)
    expect(texts(await restart('killed'))).toEqual(['THIRD', 'HALF'])

    // It does not touch what it does not know.
    World.leave = 'killed'
    world.closePane()
    bring(LEFT_BY_BETA_20_AGAIN)
    for (const leave of ['killed', 'quit'] as const) expect(texts(await restart(leave))).toEqual(['THIRD', 'HALF'])
    expect(sent()).toEqual([])
  })
})
