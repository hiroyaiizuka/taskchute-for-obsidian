/**
 * What this device has of the words written to a Bot: those that are with no AI yet have a store of their own, and the
 * runs have none of them.
 */
import {
  AI_RUN_SESSION_MAX_RUNS,
  AI_RUN_SESSION_STATE_STORAGE_KEY,
  AiRunSessionStateStore,
} from '@/features/ai-task/services/AiRunSessionStateStore'
import { World, type Pane } from '@tests/features/ai-task/chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeObsidian')>('@tests/features/ai-task/chatTabs/fakeObsidian')
    .fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeFitAddon }))

const WORDS = 'taskchute-plus.bot-words.v1'
const COPIES = 'taskchute-plus.ai-chat-recovery.v1'
const ROW = { id: 'm1', attempt: 1, text: 'Waits', evidence: 'notDelivered', intent: 'stopped' }

const clone = (value: unknown): unknown => (value == null ? null : JSON.parse(JSON.stringify(value)))
function device(start: Record<string, unknown> = {}) {
  const all = new Map(Object.entries(start))
  return {
    all,
    text: () => JSON.stringify([...all.values()]),
    store: () => new AiRunSessionStateStore({
      loadLocalStorage: (key: string) => clone(all.get(key)),
      saveLocalStorage: (key: string, value: unknown) => void (value == null ? all.delete(key) : all.set(key, clone(value))),
    }),
  }
}
const run = (id: string, more: object) => ({
  record: { id, taskPath: '', taskName: '', host: 'claude', status: 'interrupted', mode: 'chat', startedAt: 1, events: [], ...more },
  extraArgs: [],
})
const runs = (...all: object[]) => ({ [AI_RUN_SESSION_STATE_STORAGE_KEY]: { version: 1, runs: all } })

test('one copy of another shape makes every copy of the AI tasks unreadable', () => {
  const copy = {
    owner: { runId: 'r1', tabId: 'r1', surface: 'right', host: 'claude', sessionId: 's1' },
    revision: 1, rows: [{ ...ROW, intent: 'closed' }], place: { folder: '/vault', cwd: '/vault' },
  }
  const { all, store } = device({ [COPIES]: [copy] })
  expect(store().readClosed()).toEqual([copy])
  all.set(COPIES, [copy, { ...copy, owner: { ...copy.owner, runId: 'r2', tabId: 'r2' }, state: 'draft' }])
  expect(store().readClosed()).toBeUndefined()
})

test('a picture that was not sent leaves only that there was one', () => {
  const draft = { text: 'Look', attachments: [{ kind: 'image', name: 'a.png', mimeType: 'image/png', data: 'PICTURE' }] }
  const { text, store } = device(runs(run('r1', { undelivered: draft }), run('r2', { waiting: [{ ...ROW, hasImage: true }] })))
  const used = store()
  const loaded = used.load()
  expect(loaded.find(({ record }) => record.id === 'r1')?.record.undelivered).toEqual({ text: 'Look', attachments: [], hadImages: true })
  expect(used.saveNow(loaded)).toBe(true)
  expect(text()).not.toContain('PICTURE')
  expect(text()).toContain('"hasImage":true')
})

test('two stores of one window: the one that read before the other wrote does not write over it', () => {
  const { text, store } = device(runs(run('r1', {})))
  const [first, second] = [store(), store()]
  const [one, two] = [first.load(), second.load()]
  one[0].record.undelivered = { text: 'Of the first', attachments: [] }
  two[0].record.undelivered = { text: 'Of the second', attachments: [] }
  expect([first.saveNow(one), second.saveNow(two)]).toEqual([true, false])
  expect(text()).toContain('Of the first')
  expect(text()).not.toContain('Of the second')
})

test('a run that waits is never let go of for room, one with only returned words is', () => {
  const many = Array.from({ length: AI_RUN_SESSION_MAX_RUNS + 3 }, (_, i) => i)
  const kept = (more: (i: number) => object) => device(runs(...many.map((i) => run(`r${i}`, more(i))))).store().load().length
  expect(kept((i) => ({ waiting: [{ ...ROW, id: `m${i}` }] }))).toBe(many.length)
  expect(kept(() => ({ undelivered: { text: 'Returned', attachments: [] } }))).toBe(AI_RUN_SESSION_MAX_RUNS)
})

describe('on the screen of a Bot', () => {
  let world: World
  beforeEach(() => {
    jest.useFakeTimers()
    world = new World()
    world.canRead = true
  })
  afterEach(() => {
    while (world.pane) world.closePane()
    world.turnOff()
    World.leave = 'handled'
    jest.useRealTimers()
  })
  const storage = () => world['storage']
  const open = async (): Promise<Pane> => {
    if (!world.pane) world.openPane(true)
    await world.pass(500)
    return world.pane!
  }
  const type = (pane: Pane, text: string) => {
    pane.input!.value = text
    pane.input!.dispatchEvent(new Event('input'))
  }
  const send = async (pane: Pane, text: string) => {
    type(pane, text)
    pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await world.pass(500)
  }

  test.each([
    ['only written', [], { sent: [], kept: [] }],
    ['while another message is prepared', ['FIRST'], { sent: [], kept: [['FIRST', 'preparing']] }],
    ['while a message waits for the reply', ['FIRST', 'SECOND'], { sent: ['FIRST'], kept: [['FIRST', 'handed'], ['SECOND', 'waiting']] }],
    ['while the AI has not answered', ['FIRST'], { sent: ['FIRST'], kept: [['FIRST', 'handed']] }],
  ])('each is on this device once, and says how far it is (%s)', async (stage, messages, { sent, kept }) => {
    const pane = await open()
    if (stage.includes('prepared')) world.wait = () => new Promise(() => {})
    for (const message of messages) await send(pane, message)
    type(pane, 'DRAFT')
    await world.pass(1500)
    expect(world.processes.flatMap((agent) => agent.messages)).toEqual(sent)
    const { words } = storage().get(WORDS) as { words: { text: string; state: { kind: string } }[] }
    expect(words.map((word) => [word.text, word.state.kind])).toEqual([...kept, ['DRAFT', 'draft']])
    expect(JSON.stringify([...storage()].filter(([key]) => key !== WORDS))).not.toContain('DRAFT')
    const state = storage().get(AI_RUN_SESSION_STATE_STORAGE_KEY) as { runs: { record: { waiting?: unknown[]; undelivered?: unknown } }[] } | undefined
    expect((state?.runs ?? []).flatMap(({ record }) => [record.waiting, record.undelivered]).filter(Boolean)).toEqual([])
  })

  test.each(['handled', 'quit', 'killed'] as const)('what a later release has among them is left as it is, and is not shown or sent (%s)', async (leave) => {
    const words = { version: 1, words: [{ id: 'w1', text: 'Of a later release', state: { kind: 'waiting' } }, 'not a word'] }
    storage().set(WORDS, clone(words))
    await send(await open(), 'FIRST')
    await send(world.pane!, 'SECOND')
    World.leave = leave
    world.reload()
    const pane = await open()
    world.turnOff()
    await world.pass(500)
    await world.turnOn()
    await world.pass(500)
    expect((storage().get(WORDS) as typeof words).words).toEqual(expect.arrayContaining(words.words))
    expect(pane.el.textContent + pane.input!.value).not.toContain('Of a later release')
    expect(world.processes.flatMap((agent) => agent.messages).join()).not.toContain('Of a later release')
  })
})
