/**
 * What beta.20 left of the messages to a Bot is on this device until BotWords has it there, whatever becomes of the run
 * that it was left with: a person may go on with the chat on the right before any screen of the Bot was opened.
 */
import { AI_RUN_SESSION_MAX_RUNS, AI_RUN_SESSION_SERIALIZED_LIMIT, AI_RUN_SESSION_STATE_STORAGE_KEY, AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { knowBots } from '@/features/bot/BotDrafts'
import { BOT_WORDS_STORAGE_KEY } from '@/features/bot/BotWords'
import { selectChatKindFor } from '@tests/features/ai-task/chatTabs/selectChatKind'
import { World, type Leave, type Pane } from '@tests/features/ai-task/chatTabs/chatTabsWorld'
import { BOT_OF_BETA_20, LEFT_BY_BETA_20 } from './botWords/beta20'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeObsidian')>('@tests/features/ai-task/chatTabs/fakeObsidian')
    .fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeFitAddon }))

const RUNS = AI_RUN_SESSION_STATE_STORAGE_KEY
interface Saved { version: 1; runs: { record: Record<string, unknown> & { id: string } }[]; copies?: unknown[] }
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

/** The same two messages, in each of the three places that beta.20 kept them in. */
const PLACES = {
  waiting: { texts: ['SECOND', 'THIRD'], left: () => clone(LEFT_BY_BETA_20.killed) },
  'given back': { texts: ['SECOND\nTHIRD'], left: () => clone(LEFT_BY_BETA_20.quit) },
  'in a copy': {
    texts: ['SECOND', 'THIRD'],
    left: () => {
      const left = clone(LEFT_BY_BETA_20.killed)
      const state = left[RUNS] as Saved
      const { record } = state.runs[0]
      state.copies = [{ runId: record.id, copy: { owner: { runId: record.id, tabId: record.id, surface: 'bot', host: 'claude', bot: BOT_OF_BETA_20.room, sessionId: 'new-1' }, revision: 1, rows: record.waiting } }]
      delete record.waiting
      return left
    },
  },
} as const
type Place = keyof typeof PLACES
const EVERY = Object.keys(PLACES) as Place[]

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
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const storage = (): Map<string, unknown> => world['storage']
/** Without what the button itself asks. */
const sent = (): string[] => world.processes.flatMap(({ messages }) => messages).filter((text) => text !== 'Continue')
const rows = (pane: Pane): HTMLElement[] => Array.from(pane.el.querySelectorAll('.ai-chat__queued'))
/** What the person finds of their own that is not sent. */
const texts = (pane: Pane): string[] => [...rows(pane).map((row) => row.querySelector('.ai-chat__queued-text')?.textContent ?? ''), pane.input?.value ?? ''].filter((text) => text && text !== 'Continue')
/** Whether it is on this device as something that was not sent: with the runs, or with the words to the Bots. */
function isKept(text: string): boolean {
  const state = storage().get(RUNS) as Saved | undefined
  const left = [state?.runs.map(({ record }) => [record.waiting, record.undelivered]), state?.copies, storage().get(BOT_WORDS_STORAGE_KEY)]
  return JSON.stringify(left).includes(JSON.stringify(text).slice(1, -1))
}
async function press(pane: Pane, selector: string, label?: string): Promise<void> {
  selectChatKindFor(pane.el.querySelector(selector))
  const target = Array.from(pane.el.querySelectorAll<HTMLElement>(selector)).find((el) => !el.closest('.is-hidden, [hidden]') && (!label || el.textContent === label))
  expect(target).toBeDefined()
  target!.click()
  await world.pass(1000)
}
/** Obsidian with this release, on what the one before it left. */
async function start(left?: Record<string, unknown>, how: Leave = 'killed', isMiddle = false): Promise<Pane> {
  World.leave = how
  while (world.pane) world.closePane()
  if (left) for (const [key, value] of Object.entries(left)) storage().set(key, value)
  world.reload()
  world.openPane(isMiddle)
  await world.pass(1000)
  return world.pane!
}
async function goOn(pane: Pane, how: 'Continue' | 'a message'): Promise<void> {
  await press(pane, '[data-run] .ai-chat__row-self')
  if (how === 'Continue') await press(pane, 'button', 'Continue')
  else {
    pane.input!.value = 'NEW'
    pane.input!.dispatchEvent(new Event('input', { bubbles: true }))
    pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await world.pass(1000)
  }
  world.processes.at(-1)!.reply()
  await world.pass(1000)
}
const asked = (how: 'Continue' | 'a message'): string[] => (how === 'Continue' ? [] : ['NEW'])

describe.each(EVERY)('what was left %s', (place) => {
  const { texts: expected, left } = PLACES[place]

  test.each(['Continue', 'a message'] as const)('the person goes on with %s on the right before the Bot is opened: it is there once, and only what they send goes out', async (how) => {
    const right = await start(left())
    await goOn(right, how)
    expect(sent()).toEqual(asked(how))
    for (const text of expected) expect(isKept(text)).toBe(true)

    // Killed right now, and the Bot is opened after that.
    const pane = await start(undefined, 'killed', true)
    expect(texts(pane)).toEqual(expected)
    expect(rows(pane).every((row) => row.textContent?.startsWith('Not sent'))).toBe(true)
    for (const leave of ['quit', 'killed', 'handled'] as const) expect(texts(await start(undefined, leave, true))).toEqual(expected)
    expect(sent()).toEqual(asked(how))
  })

  test.each(['Continue', 'a message'] as const)('with %s on the right, and the Bot opened beside it: it is in one place, and what is sent from there does not come back', async (how) => {
    await goOn(await start(left()), how)
    world.openPane(true)
    await world.pass(1000)
    // Two panes with one chat have the same rows.
    for (const pane of world.panes) expect(texts(pane)).toEqual(expected)

    const at = world.panes.find((pane) => texts(pane).length)!
    if (rows(at).length) await press(at, 'button', 'Send now')
    else {
      at.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await world.pass(1000)
    }
    world.processes.at(-1)!.reply()
    await world.pass(1000)
    expect(sent()).toEqual([...asked(how), expected[0]])
    for (const leave of ['killed', 'quit'] as const) expect(texts(await start(undefined, leave, true))).toEqual(expected.slice(1))
    expect(isKept(expected[0])).toBe(false)
    expect(sent()).toEqual([...asked(how), expected[0]])
  })

  test('it is in the chat on the right before and after the person goes on, and no screen of the Bot was opened', async () => {
    for (const [key, value] of Object.entries(left())) storage().set(key, value)
    World.leave = 'killed'
    world.reload()
    world.openPane(false)
    await world.pass(1000)
    const right = world.pane!
    await press(right, '[data-run] .ai-chat__row-self')
    expect(texts(right)).toEqual(expected)
    await press(right, 'button', 'Continue')
    expect(texts(right)).toEqual(expected)
    expect(sent()).toEqual([])
    expect(texts(await start(undefined, 'killed', true))).toEqual(expected)
  })

  test('the device has no room for it: what the run had is not let go of', async () => {
    const save = storage().set.bind(storage())
    let isFull = true
    jest.spyOn(storage(), 'set').mockImplementation((key, value) => {
      if (isFull && key === BOT_WORDS_STORAGE_KEY && value !== null) throw new Error('full')
      return save(key, value)
    })
    for (const [key, value] of Object.entries(left())) storage().set(key, value)
    World.leave = 'killed'
    world.reload()
    world.openPane(false)
    await world.pass(1000)
    await goOn(world.pane!, 'Continue')
    for (const text of expected) expect(isKept(text)).toBe(true)
    isFull = false
    expect(texts(await start(undefined, 'killed', true))).toEqual(expected)
    expect(sent()).toEqual([])
  })

  test('the device had no room for it and has some again: it is sent once, and nothing of it comes back', async () => {
    const save = storage().set.bind(storage())
    let isFull = true
    jest.spyOn(storage(), 'set').mockImplementation((key, value) => {
      if (isFull && key === BOT_WORDS_STORAGE_KEY && value !== null) throw new Error('full')
      return save(key, value)
    })
    const right = await start(left())
    await goOn(right, 'Continue')
    isFull = false
    await press(right, 'button', 'Send now')
    world.processes.at(-1)!.reply()
    await world.pass(1000)
    expect(sent()).toEqual([expected[0]])
    for (const how of ['killed', 'quit', 'handled'] as const) expect(texts(await start(undefined, how, true))).toEqual(expected.slice(1))
    expect(sent()).toEqual([expected[0]])
    expect(isKept(expected[0])).toBe(false)
  })

  test('nobody can tell whose it is: it stays', async () => {
    const other = left()
    storage().set('taskchute-plus.bot-chat-tabs.v1', undefined)
    await goOn(await start(other), 'Continue')
    world.bot = { id: 'bot-9', room: BOT_OF_BETA_20.room, createdAt: '2026-06-01' }
    for (const how of ['killed', 'quit'] as const) {
      const pane = await start(undefined, how, true)
      // It is in its chat, and in no input.
      expect(rows(pane).map((row) => row.querySelector('.ai-chat__queued-text')?.textContent)).toEqual(expected)
      expect(pane.input?.value).toBe('')
      for (const text of expected) expect(isKept(text)).toBe(true)
    }
    Object.assign(world.bot, BOT_OF_BETA_20)
    const pane = await start(undefined, 'killed', true)
    expect(world.panes.flatMap(texts)).toEqual(expected)
    expect(pane.shown).not.toBe('')
  })

  test('more runs than are kept come after it: it is still there', async () => {
    const before = left()
    await start(before)
    const state = storage().get(RUNS) as Saved
    const [{ record }] = state.runs
    const later = Array.from({ length: AI_RUN_SESSION_MAX_RUNS + 2 }, (_, at) => ({
      record: { ...record, id: `later-${at}`, sessionId: `later-${at}`, status: 'succeeded', startedAt: Number(record.startedAt) + at + 1, waiting: undefined, undelivered: undefined }, extraArgs: [],
    }))
    for (const { record: each } of later) world.manager!['runs'].set(each.id, { ...world.manager!['runs'].get(record.id)!, record: each as never, chat: undefined })
    world.manager!['persistSessionStateNow']()
    for (const text of expected) expect(isKept(text)).toBe(true)
    expect(texts(await start(undefined, 'killed', true))).toEqual(expected)
  })
})

test('a copy is not given up for the room that the runs need', () => {
  let saved: unknown = null
  const store = new AiRunSessionStateStore({ loadLocalStorage: () => saved, saveLocalStorage: (_key, value) => { saved = clone(value) } })
  const [{ record }] = (clone(LEFT_BY_BETA_20.killed)[RUNS] as Saved).runs
  const copies = Array.from({ length: 30 }, (_, at) => ({ runId: `gone-${at}`, copy: {
    owner: { runId: `gone-${at}`, tabId: `gone-${at}`, surface: 'bot' as const, host: 'claude', bot: BOT_OF_BETA_20.room, sessionId: `s-${at}` }, revision: 1,
    rows: [{ id: `row-${at}`, attempt: 1, text: `Text ${at}`, evidence: 'notDelivered' as const, intent: 'stopped' as const }] } }))
  store.copies = copies
  const long = 'x'.repeat(100_000)
  const runs = Array.from({ length: 40 }, (_, at) => ({ extraArgs: [], record: { ...record, id: `run-${at}`, sessionId: `n-${at}`, waiting: [{ id: `w-${at}`, attempt: 1, text: long, evidence: 'notDelivered', intent: 'stopped' }] } }))
  expect(store.saveNow(runs as never)).toBe(true)
  expect(JSON.stringify(saved).length).toBeGreaterThan(AI_RUN_SESSION_SERIALIZED_LIMIT)
  const again = new AiRunSessionStateStore({ loadLocalStorage: () => saved, saveLocalStorage: () => undefined })
  again.load()
  expect(again.copies).toEqual(copies)
})

test('another AI is picked for the chat that it was left in: it stays, once', async () => {
  // The AI had not opened a conversation yet.
  const left = clone(LEFT_BY_BETA_20.killed)
  const { record } = (left[RUNS] as Saved).runs[0]
  Object.assign(record, { sessionId: undefined, events: [], waiting: (record.waiting as unknown[]).slice(0, 1) })
  left['taskchute-plus.ai-chat-threads'] = { version: 1, threads: [] }
  const pane = await start(left, 'killed', true)
  expect(texts(pane)).toEqual(['SECOND'])
  pane.find('.ai-chat-model-picker__trigger')!.click()
  await world.pass(500)
  const picker = document.querySelector<HTMLElement>('.ai-chat-model-picker')!
  picker.querySelector<HTMLButtonElement>('[data-host="codex"]')!.click()
  picker.querySelector<HTMLButtonElement>('.mod-cta')!.click()
  await world.pass(1000)
  expect(pane.find('.ai-chat-model-picker__trigger')!.getAttribute('aria-label') ?? pane.find('.ai-chat-model-picker__trigger')!.textContent).toMatch(/Codex|GPT/i)
  expect(texts(pane)).toEqual(['SECOND'])
  for (const how of ['killed', 'quit'] as const) expect(texts(await start(undefined, how, true))).toEqual(['SECOND'])
  expect(sent()).toEqual([])
})

describe('only one is left in the chat, and its Bot was made again in the same folder, with the clock back', () => {
  async function open(isRunThere: boolean): Promise<Pane> {
    const left = PLACES[isRunThere ? 'waiting' : 'in a copy'].left()
    const state = left[RUNS] as Saved
    if (isRunThere) state.runs[0].record.waiting = (state.runs[0].record.waiting as unknown[]).slice(0, 1)
    else {
      const [{ copy }] = state.copies as { copy: { rows: unknown[] } }[]
      copy.rows = copy.rows.slice(0, 1)
      state.runs = []
    }
    await start(left)
    knowBots(world.manager!['deps'].app as never, [BOT_OF_BETA_20])
    world.bot = { id: 'bot-9', room: BOT_OF_BETA_20.room, createdAt: '2025-11-01' }
    const pane = await start(undefined, 'killed', true)
    if (!isRunThere) {
      await pane.fromHistory()
      await world.pass(1000)
    }
    return pane
  }

  test.each([true, false])('its run is still there (%s): it stays in its row, also when the chat goes on, and only the person takes it into the input', async (isRunThere) => {
    const pane = await open(isRunThere)
    const isInRow = (): void => {
      expect(rows(pane).map((row) => row.querySelector('.ai-chat__queued-text')?.textContent)).toEqual(['SECOND'])
      expect(pane.input?.value ?? '').toBe('')
    }
    isInRow()
    if (isRunThere) await press(pane, 'button', 'Continue')
    isInRow()
    expect(sent()).toEqual([])
  })
})
