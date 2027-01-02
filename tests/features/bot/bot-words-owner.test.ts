/**
 * Whatever a message to a Bot was written in, and whatever becomes of Obsidian after that: the person finds it in one
 * place, and never with another Bot.
 */
import { Notice } from 'obsidian'
import { FakeAcpClient } from '@tests/features/ai-task/chat/fakeAcpClient'
import { itemsOfMenu } from '@tests/features/ai-task/chatTabs/fakeObsidian'
import { BOT, World, type Pane } from '@tests/features/ai-task/chatTabs/chatTabsWorld'
import { knowBots } from '@/features/bot/BotDrafts'
import { BOT_WORDS_STORAGE_KEY } from '@/features/bot/BotWords'
import { nobodysWords } from './botWords/nobodys'
import { FakeLocks, TASK, createHarness, leaveWorld } from './scheduleHarness'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeObsidian')>('@tests/features/ai-task/chatTabs/fakeObsidian').fakeObsidian({
    ...jest.requireActual<Record<string, unknown>>('obsidian'),
    stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
  }),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeFitAddon }))
jest.mock('@/features/log/services/ExecutionLogService', () => ({ ExecutionLogService: jest.fn() }))

const TEXT = 'THE WORDS'
const EDITOR = { id: 'bot-of-editor', room: 'Bots/Editor', createdAt: '2025-12-01' }
type Bot = typeof EDITOR
let world: World
let coach: Bot

beforeEach(() => {
  jest.useFakeTimers()
  Object.defineProperty(window.navigator, 'locks', { configurable: true, value: new FakeLocks() })
})
afterEach(() => {
  while (world.pane) world.closePane()
  world.turnOff()
  leaveWorld()
  World.leave = 'handled'
  Object.defineProperty(window.navigator, 'locks', { configurable: true, value: undefined })
  jest.restoreAllMocks()
  jest.useRealTimers()
})

/** The notes of the Bots were read, as happens right after the start. */
function know(...bots: readonly Bot[]): void {
  for (const app of [world['app'], world.manager!['deps'].app as never]) knowBots(app, bots)
  world.manager!.botsKnown()
}

// --- what the person does ---

async function type(pane: Pane, text: string): Promise<void> {
  pane.input!.value = text
  pane.input!.dispatchEvent(new Event('input', { bubbles: true }))
  pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  await world.pass(1000)
}
async function plus(pane: Pane): Promise<void> {
  pane.find('.ai-chat__new')!.click()
  itemsOfMenu().find(({ title }) => title === 'Claude')!.press()
  await world.pass(1000)
}
async function closeTab(pane: Pane): Promise<void> {
  pane.tabs.find(({ id }) => id === pane.shown)!.close!.click()
  await world.pass(1000)
  if (!world.confirm) return
  Array.from(world.confirm.querySelectorAll('button')).at(-1)!.click()
  await world.pass(1000)
}
async function screenOf(bot: Bot): Promise<Pane> {
  const open = world.panes.find((pane) => pane.isMiddle && pane.view['onlyBot']?.id === bot.id)
  if (open) return open
  world.bot = { ...bot }
  world.openPane(true)
  await world.pass(1000)
  return world.pane!
}

// --- what there is ---

const places = (pane: Pane): string[] => [
  ...(pane.input?.value.includes(TEXT) ? ['input'] : []),
  ...Array.from(pane.el.querySelectorAll('.ai-chat__queued')).filter((row) => row.textContent?.includes(TEXT)).map(() => 'row'),
]
/** In its tabs, one after the other. Of the right also in the chats of its list. */
async function found(pane: Pane): Promise<string[]> {
  const all: string[] = []
  const ids = pane.tabs.map(({ id }) => id)
  if (!ids.length) all.push(...places(pane))
  for (const id of ids) {
    pane.tabs.find((tab) => tab.id === id)?.button?.click()
    await world.pass(500)
    all.push(...places(pane))
  }
  if (pane.isMiddle || all.length) return all
  for (const { id } of world.manager!.getRuns()) {
    pane.view.openRun(id)
    await world.pass(500)
    all.push(...places(pane))
  }
  return all
}
interface Stored { text: string; bot?: { id?: string; room?: string }; state: { kind: string } }
const stored = (): Stored[] => ((world['storage'].get(BOT_WORDS_STORAGE_KEY) as { words: Stored[] } | undefined)?.words ?? []).filter(({ text, state }) => text.includes(TEXT) && state.kind !== 'done')
const delivered = (): number => world.processes.flatMap(({ messages }) => messages).filter((text) => text.includes(TEXT)).length

// --- where it is written ---

const ENTRIES = ['home', 'a new chat of the Bot', 'a new chat on the right', 'a past chat on the right', 'the chat of a schedule on the right'] as const
type Entry = typeof ENTRIES[number]

/** The message does not get away: the AI is starting, or at work on another one. */
async function write(entry: Entry, isStarting: boolean): Promise<void> {
  if (entry === 'the chat of a schedule on the right') {
    const harness = await createHarness()
    world = harness.world
    world.bot = { id: harness.bot.id, room: harness.bot.room, createdAt: harness.bot.createdAt }
    world.manager!['deps'].chatOriginProvider!.getBotInstructions = () => new Promise(() => undefined)
    const job = await harness.store.addJob(harness.bot, { ...TASK, aiPermission: 'auto' })
    void harness.runner.run(harness.store.bot(harness.bot.id)!, job)
    await world.pass(500)
    world.openPane(false)
    await world.pass(500)
    world.pane!.view.openRun(harness.store.runs(harness.bot.id)[0].chatRunId!)
    await world.pass(500)
  } else {
    world = new World()
    world.canRead = true
    world.openPane(entry === 'home' || entry === 'a new chat of the Bot')
    await world.pass(500)
    if (entry === 'a new chat of the Bot') await plus(world.pane!)
    if (entry === 'a new chat on the right') world.pane!.view.openNew({ bot: BOT })
    if (entry === 'a past chat on the right') world.pane!.el.querySelector<HTMLElement>('[data-session="past-bot"] .ai-chat__row-self')!.click()
    await world.pass(entry === 'a new chat on the right' ? 50 : 1000)
    if (isStarting) jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementation(() => new Promise(() => undefined))
    else await type(world.pane!, 'WORK')
  }
  coach = { ...world.bot }
  know(coach, EDITOR)
  await type(world.pane!, TEXT)
  expect(delivered()).toBe(0)
}
async function again(how: 'quit' | 'killed' | 'handled' | 'updated', isKnown = true): Promise<void> {
  World.leave = how === 'updated' ? 'handled' : how
  world.reload(how === 'updated')
  jest.restoreAllMocks()
  if (isKnown) know(coach, EDITOR)
  await world.pass(1500)
}

const CASES = ENTRIES.flatMap((entry) => [true, false].flatMap((isStarting) => (['quit', 'killed', 'handled', 'updated'] as const).flatMap((how) =>
  (['the right', 'the Bot', 'another Bot'] as const).map((first) => [entry, isStarting ? 'starting' : 'at work', how, first] as const)))).filter(([entry, step]) => entry !== 'the chat of a schedule on the right' || step === 'starting')

test.each(CASES)('%s, the AI is %s, %s, and %s is opened first: it is in one place, and not with the other Bot', async (entry, step, how, first) => {
  await write(entry, step === 'starting')
  expect(stored().map(({ bot }) => !!(bot?.id ?? bot?.room))).toEqual([true])
  await again(how)
  const right = async (): Promise<string[]> => {
    if (!world.rightPanes.length) world.openPane(false)
    await world.pass(500)
    return found(world.rightPanes[0])
  }
  const own = async (): Promise<string[]> => found(await screenOf(coach))
  const other = async (): Promise<string[]> => {
    const pane = await screenOf(EDITOR)
    await plus(pane)
    return found(pane)
  }
  const look = { 'the right': [right, other, own], 'the Bot': [own, right, other], 'another Bot': [other, right, own] }[first]
  let seen = 0
  for (const each of look) {
    const at = await each()
    expect(each === other ? at : at.slice(1)).toEqual([])
    seen += at.length
  }
  expect(seen).toBeGreaterThan(0)
  // All of them are open now. Two panes with one chat have the same row, which goes from both when it is sent.
  const open = world.panes.flatMap(places)
  expect(open).not.toEqual(expect.arrayContaining(['input', 'row']))
  expect(open.filter((place) => place === 'input').length).toBeLessThanOrEqual(1)
  expect(stored()).toHaveLength(1)
  expect(delivered()).toBe(0)
})

describe('a new chat on the right that its AI did not know of', () => {
  const acts = (['another message', 'the tab is closed', 'nothing'] as const).flatMap((act) => [true, false].map((isKnown) => [act, isKnown] as const))
  test.each(acts)('after a restart, then %s (the Bots are known: %s): only its own Bot can have it', async (act, isKnown) => {
    await write('a new chat on the right', true)
    await again('killed', isKnown)
    const right = world.pane!
    expect(places(right)).toEqual(['row'])
    if (act === 'another message') await type(right, 'NEXT')
    if (act === 'the tab is closed') {
      await closeTab(right)
      expect(jest.mocked(Notice).mock.calls.at(-1)?.[0]).toContain('not sent')
      expect(JSON.stringify([...world['storage']]).split(TEXT)).toHaveLength(2)
    }
    world.processes.at(-1)?.reply()
    await world.pass(1000)
    const editor = await screenOf(EDITOR)
    await plus(editor)
    expect(await found(editor)).toEqual([])
    const mine = await screenOf(coach)
    // As with a tab that is closed on the screen of the Bot: a new chat with the same AI takes it.
    if (act === 'the tab is closed') await plus(mine)
    expect([...await found(right), ...await found(mine)].length + delivered()).toBeGreaterThan(0)
    expect(new Set(world.panes.flatMap(places)).size + delivered()).toBe(1)
    expect(stored().length + delivered()).toBe(1)
  })
})

test.each((['quit', 'killed', 'not restarted'] as const).flatMap((how) => [true, false].map((isKnown) => [how, isKnown] as const)))('a schedule is turned off while the person writes in its chat on the right, %s (the Bots are known: %s): it is in the home chat of its own Bot', async (how, isKnown) => {
  const harness = await createHarness()
  world = harness.world
  const { store, runner, bot } = harness
  world.manager!['deps'].chatOriginProvider!.getBotInstructions = () => new Promise(() => undefined)
  world.bot = { id: bot.id, room: bot.room, createdAt: bot.createdAt }
  coach = { ...world.bot }
  if (isKnown) know(coach, EDITOR)
  const job = await store.addJob(bot, { ...TASK, aiPermission: 'auto' })
  void runner.run(store.bot(bot.id)!, job)
  await world.pass(200)
  world.openPane(false)
  await world.pass(500)
  world.pane!.view.openRun(store.runs(bot.id)[0].chatRunId!)
  await world.pass(500)
  await type(world.pane!, TEXT)
  await store.changeJob(store.bot(bot.id)!, store.bot(bot.id)!.jobs.find(({ id }) => id === job.id)!, { on: false })
  await world.pass(1000)
  if (how !== 'not restarted') await again(how, isKnown)
  const editor = await screenOf(EDITOR)
  await plus(editor)
  expect(await found(editor)).toEqual([])
  expect(await found(await screenOf(coach))).toEqual(['input'])
  expect(delivered()).toBe(0)
})

test.each([true, false])('the chat is taken out of the list while its words wait (killed after that: %s): another Bot does not get them, and they are kept', async (isKilled) => {
  await write('a new chat on the right', false)
  world.pane!.view['conversation']!.stopReply()
  await world.pass(1000)
  world.manager!.stopRun(world.manager!.getRuns()[0].id)
  await world.pass(1000)
  await closeTab(world.pane!)
  const threads = world.manager!.getChatThreads()!
  for (const thread of threads.list()) if (thread.bot === BOT) threads.forget(thread)
  if (isKilled) await again('killed')
  const editor = await screenOf(EDITOR)
  await plus(editor)
  expect(await found(editor)).toEqual([])
  expect(stored()).toHaveLength(1)
  const mine = await screenOf(coach)
  await plus(mine)
  expect(await found(mine)).toEqual(['input'])
})

test('Continue on the screen of the Bot, which waits for the AI: it is of that Bot, and so is what is written on with it', async () => {
  await write('a new chat of the Bot', false)
  await again('killed')
  const mine = world.pane!
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementation(() => new Promise(() => undefined))
  Array.from(mine.el.querySelectorAll('button')).find(({ textContent }) => textContent === 'Continue')!.click()
  await world.pass(1000)
  const all = (): (Stored & { text: string })[] => (world['storage'].get(BOT_WORDS_STORAGE_KEY) as { words: Stored[] }).words
  expect(all().map(({ text }) => text)).toEqual(expect.arrayContaining(['Continue', TEXT]))
  expect(all().map(({ bot }) => bot?.id)).toEqual(all().map(() => coach.id))
  await closeTab(mine)
  const editor = await screenOf(EDITOR)
  await plus(editor)
  expect(editor.input!.value).toBe('')
})

test('its Bot is deleted, and nothing leads to the chat: it is kept, counted, and with no other Bot', async () => {
  await write('a new chat on the right', true)
  await again('killed')
  await closeTab(world.pane!)
  know(EDITOR)
  await again('killed', false)
  know(EDITOR)
  const editor = await screenOf(EDITOR)
  await plus(editor)
  expect(await found(editor)).toEqual([])
  expect(nobodysWords((key) => world['storage'].get(key), [EDITOR]).map(({ text }) => text)).toEqual([TEXT])
  expect(nobodysWords((key) => world['storage'].get(key), [EDITOR, coach])).toEqual([])
})

test.each([true, false])('the chat is on the right after a restart (the Bots are known: %s): it says which Bot it is with once that is known, also under a new name', async (isKnown) => {
  await write('a new chat on the right', true)
  await again('killed', isKnown)
  const row = (): string => Array.from(world.pane!.el.querySelectorAll('[data-run]')).map(({ textContent }) => textContent).join()
  expect(row().includes('Coach ›')).toBe(isKnown)
  coach = { ...coach, room: 'Bots/Renamed' }
  const { host } = world.pane!.view as unknown as { host: { bots: () => object } }
  const bots = host.bots()
  host.bots = () => ({ ...bots, name: (room: string) => room.split('/').at(-1) })
  know(coach, EDITOR)
  await world.pass(1000)
  expect(row()).toContain('Renamed ›')
  expect(places(world.pane!)).toEqual(['row'])
})
