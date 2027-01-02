/**
 * What is half written to a Bot is still there after Obsidian was closed, killed or loaded again, and after an update:
 * once, in the chat it was written in, and never sent by itself.
 */
import { Notice } from 'obsidian'
import { BOT_WORDS_STORAGE_KEY } from '@/features/bot/BotWords'
import { stopBotDrafts } from '@/features/bot/BotDrafts'
import { itemsOfMenu } from '@tests/features/ai-task/chatTabs/fakeObsidian'
import { World, type Leave, type Pane } from '@tests/features/ai-task/chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeObsidian')>('@tests/features/ai-task/chatTabs/fakeObsidian')
    .fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeFitAddon }))

const NOT_SAVED = 'Draft not saved. Copy your text before leaving this pane.'
const LEAVES: readonly Leave[] = ['handled', 'quit', 'killed']

let world: World
beforeEach(() => {
  jest.useFakeTimers()
  world = new World()
  world.canRead = true
  jest.mocked(Notice).mockClear()
})
afterEach(() => {
  while (world.pane) world.closePane()
  world.turnOff()
  World.leave = 'handled'
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const storage = (): Map<string, unknown> => world['storage']
/** How often a text is on this device as something written to a Bot. */
const kept = (text: string): number => JSON.stringify(storage().get(BOT_WORDS_STORAGE_KEY) ?? null).split(text).length - 1
const notices = (): unknown[] => jest.mocked(Notice).mock.calls.map(([text]) => text)
const sent = (): string[] => world.processes.flatMap(({ messages }) => messages)
/** Where a text is that the person can see, or will see in a chat they open. */
const places = (text: string): string[] => world.panes.flatMap((pane) => (pane.input?.value.includes(text) ? [pane.shown] : []))

async function open(): Promise<Pane> {
  world.openPane(true)
  await world.pass(500)
  return world.pane!
}
function type(pane: Pane, text: string): void {
  pane.input!.value = text
  pane.input!.dispatchEvent(new Event('input', { bubbles: true }))
}
async function send(pane: Pane, text: string): Promise<void> {
  type(pane, text)
  pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  await world.pass(500)
}
async function answered(pane: Pane, text: string): Promise<void> {
  await send(pane, text)
  world.processes.at(-1)!.reply()
  await world.pass(500)
}
async function add(pane: Pane, ai = 'Claude'): Promise<void> {
  pane.find('.ai-chat__new')!.click()
  itemsOfMenu().find(({ title }) => title === ai)!.press()
  await world.pass(500)
}
async function toTab(pane: Pane, id: string): Promise<void> {
  pane.tabs.find((tab) => tab.id === id)!.button!.click()
  await world.pass(500)
}
async function picture(pane: Pane): Promise<void> {
  const input = pane.find<HTMLInputElement>('.ai-chat__file-input')!
  Object.defineProperty(input, 'files', { configurable: true, value: [{ name: 'a.png', type: 'image/png', size: 1, arrayBuffer: () => Promise.resolve(new Uint8Array([1]).buffer) }] })
  input.dispatchEvent(new Event('change'))
  await world.pass(100)
}
/** Obsidian is there again. Of what was in memory nothing is left. */
async function restart(how: Leave): Promise<Pane> {
  World.leave = how
  world.reload()
  await world.pass(1000)
  return world.pane!
}

/** Where a person can be writing to a Bot. */
const CHATS: Record<string, (pane: Pane) => Promise<unknown>> = {
  'an empty Home': () => Promise.resolve(),
  'Home after an answer': (pane) => answered(pane, 'FIRST'),
  'Home while the AI works': (pane) => send(pane, 'FIRST'),
  'a new chat beside Home': (pane) => add(pane),
  'a new chat of another AI': (pane) => add(pane, 'Codex'),
  'another chat after an answer': async (pane) => {
    await add(pane)
    await answered(pane, 'FIRST')
  },
  'a past chat': (pane) => pane.fromHistory('past-bot'),
}

describe.each(Object.keys(CHATS))('%s', (chat) => {
  test.each(LEAVES)('has what was being written in it, once (%s)', async (how) => {
    const pane = await open()
    await CHATS[chat](pane)
    type(pane, 'HALF')
    await world.pass(1000)
    const before = { shown: pane.shown, sent: sent() }

    for (let start = 0; start < 3; start += 1) {
      const again = await restart(how)
      expect(again.input?.value).toBe('HALF')
      expect(Array.from(again.el.querySelectorAll('.ai-chat__queued-text'), (row) => row.textContent)).not.toContain('HALF')
      // A chat that had no number yet goes on as a new one.
      if (!before.shown.startsWith('new:') && before.sent.length) expect(again.shown).toBe(before.shown)
      expect(kept('HALF')).toBe(1)
      expect(sent()).toEqual(before.sent)
    }
  })

  test('has it after AI was turned off and on, and after the pane was closed and opened', async () => {
    const pane = await open()
    await CHATS[chat](pane)
    type(pane, 'HALF')
    await world.pass(1000)
    const before = sent()
    world.turnOff()
    await world.pass(500)
    await world.turnOn()
    await world.pass(1000)
    expect(pane.input?.value).toBe('HALF')
    world.closePane()
    const again = await open()
    expect(again.input?.value).toBe('HALF')
    expect([kept('HALF'), sent()]).toEqual([1, before])
  })
})

test.each(LEAVES)('each chat has its own after a start, also those that are not on screen (%s)', async (how) => {
  const pane = await open()
  await answered(pane, 'FIRST')
  const home = pane.shown
  type(pane, 'For Home')
  await add(pane, 'Codex')
  await answered(pane, 'SECOND')
  const other = pane.shown
  type(pane, 'For the other')
  await world.pass(1000)
  const again = await restart(how)
  for (const [id, text] of [[home, 'For Home'], [other, 'For the other'], [home, 'For Home']]) {
    await toTab(again, id)
    expect(again.input?.value).toBe(text)
  }
  expect([kept('For Home'), kept('For the other')]).toEqual([1, 1])
  expect(sent()).toEqual(['FIRST', 'SECOND'])
})

test.each([['another Bot', { id: 'another' }], ['one made again in its place', { createdAt: '2026-01-02' }]])('%s has none of it', async (_, other) => {
  const pane = await open()
  type(pane, 'HALF')
  await world.pass(1000)
  world.closePane()
  const { bot } = world
  world.bot = { ...bot, ...other }
  const shown = await open()
  expect(shown.input?.value).toBe('')
  await add(shown)
  expect(shown.input?.value).toBe('')
  expect(kept('HALF')).toBe(1)
  if (world.bot.id === bot.id) return
  world.closePane()
  world.bot = bot
  expect((await open()).input?.value).toBe('HALF')
  expect(kept('HALF')).toBe(1)
})

test('what is sent is not there any more after a start', async () => {
  const pane = await open()
  type(pane, 'FIRST')
  await world.pass(1000)
  expect(kept('FIRST')).toBe(1)
  await answered(pane, 'FIRST')
  expect(kept('FIRST')).toBe(0)
  const again = await restart('killed')
  expect(again.input?.value).toBe('')
  expect(sent()).toEqual(['FIRST'])
})

test('what the person deletes is not there any more after a start', async () => {
  const pane = await open()
  type(pane, 'HALF')
  await world.pass(1000)
  type(pane, '')
  await world.settle()
  expect(kept('HALF')).toBe(0)
  expect((await restart('killed')).input?.value).toBe('')
})

test('it is saved a moment after the last letter, and at once when another chat is shown or the window is left', async () => {
  const pane = await open()
  await answered(pane, 'FIRST')
  const home = pane.shown
  await add(pane)
  await toTab(pane, home)
  type(pane, 'HA')
  jest.advanceTimersByTime(300)
  type(pane, 'HALF')
  jest.advanceTimersByTime(300)
  expect(kept('HA')).toBe(0)
  jest.advanceTimersByTime(100)
  expect(kept('HALF')).toBe(1)

  type(pane, 'HALF of it')
  window.dispatchEvent(new Event('blur'))
  expect(kept('HALF of it')).toBe(1)
  type(pane, 'HALF and more')
  pane.tabs.find(({ id }) => id !== home)!.button!.click()
  expect(kept('HALF and more')).toBe(1)
})

test.each(LEAVES)('two panes: what was written in each is there once (%s)', async (how) => {
  const a = await open()
  await answered(a, 'FIRST')
  const b = await open()
  type(a, 'From A')
  type(b, 'From B')
  await world.pass(1000)
  await restart(how)
  for (const text of ['From A', 'From B']) expect([places(text).length, kept(text)]).toEqual([1, 1])
  expect(sent()).toEqual(['FIRST'])
})

test('a pane that closes leaves its text to the one beside it that shows the chat, when nothing is written there', async () => {
  const a = await open()
  await answered(a, 'FIRST')
  const b = await open()
  type(b, 'From B')
  await world.pass(100)
  world.closePane()
  expect(a.input?.value).toBe('From B')

  const c = await open()
  type(c, 'From C')
  world.closePane()
  // It is not written into what the person is writing.
  expect(a.input?.value).toBe('From B')
  expect([kept('From B'), kept('From C')]).toEqual([1, 1])
  await toTab(a, a.shown)
  world.closePane()
  expect((await open()).input?.value.split('\n').sort()).toEqual(['From B', 'From C'])
})

describe('Start fresh', () => {
  const fresh = async (pane: Pane) => {
    Array.from(pane.el.querySelectorAll<HTMLElement>('button')).find(({ textContent }) => textContent === 'Start fresh')!.click()
    await world.pass(500)
    world.confirm?.querySelector<HTMLElement>('.mod-warning, .mod-cta')?.click()
    await world.pass(500)
  }

  test.each(LEAVES)('takes what is half written along to the new Home, in one write (%s)', async (how) => {
    const pane = await open()
    await answered(pane, 'FIRST')
    const before = pane.shown
    type(pane, 'HALF')
    await world.pass(1000)
    const save = storage().set.bind(storage())
    const counts: number[] = []
    jest.spyOn(storage(), 'set').mockImplementation((key, value) => {
      save(key, value)
      counts.push(kept('HALF'))
      return storage()
    })
    await fresh(pane)
    expect(new Set(counts)).toEqual(new Set([1]))
    expect([pane.shown === before, pane.input?.value]).toEqual([false, 'HALF'])
    const again = await restart(how)
    expect([again.shown === before, again.input?.value, kept('HALF')]).toEqual([false, 'HALF', 1])
    await again.fromHistory('FIRST')
    expect(again.input?.value).toBe('')
    expect(sent()).toEqual(['FIRST'])
  })
})

test.each(LEAVES)('Start fresh with two panes takes along what is written in both (%s)', async (how) => {
  const a = await open()
  await answered(a, 'FIRST')
  const b = await open()
  type(a, 'From A')
  type(b, 'From B')
  // Right away: neither is saved yet.
  Array.from(a.el.querySelectorAll<HTMLElement>('button')).find(({ textContent }) => textContent === 'Start fresh')!.click()
  await world.pass(1000)
  for (let start = 0; start < 2; start += 1) {
    for (const text of ['From A', 'From B']) expect([places(text).length, kept(text)]).toEqual([1, 1])
    await restart(how)
  }
  await world.pane!.fromHistory('FIRST')
  expect(world.pane!.input?.value).toBe('')
  expect(sent()).toEqual(['FIRST'])
})

test.each(LEAVES)('a chat whose record is gone: its text is offered in a new chat with the same AI only (%s)', async (how) => {
  const pane = await open()
  await pane.fromHistory('past-bot')
  type(pane, 'HALF')
  await world.pass(1000)
  world.sessions.delete('past-bot')
  const again = await restart(how)
  expect(places('HALF')).toEqual([])
  expect(kept('HALF')).toBe(1)
  await add(again, 'Codex')
  expect(again.input?.value).toBe('')
  await add(again)
  expect(again.input?.value).toBe('HALF')
  expect([kept('HALF'), sent()]).toEqual([1, []])
})

test.each(LEAVES)('another AI for Home takes what is half written along, in one write (%s)', async (how) => {
  const pane = await open()
  type(pane, 'HALF')
  await world.pass(1000)
  const save = storage().set.bind(storage())
  const counts: number[] = []
  jest.spyOn(storage(), 'set').mockImplementation((key, value) => {
    save(key, value)
    counts.push(kept('HALF'))
    return storage()
  })
  pane.view['composerOptions'](pane.view['conversation']!).onOpenNewTab('codex', {})
  await world.pass(1000)
  expect(new Set(counts)).toEqual(new Set([1]))
  expect([pane.view['conversation']!.host, pane.input?.value]).toEqual(['codex', 'HALF'])
  const again = await restart(how)
  expect([again.view['conversation']!.host, again.input?.value, kept('HALF')]).toEqual(['codex', 'HALF', 1])
  expect(sent()).toEqual([])
})

test('a picture is not kept, but that there was one is said', async () => {
  const pane = await open()
  type(pane, 'HALF')
  await picture(pane)
  await world.pass(1000)
  expect(pane.find('.ai-chat__attachments')!.childElementCount).toBe(1)
  world.closePane()
  // As long as Obsidian is open the picture stays with it.
  const same = await open()
  expect([same.input?.value, same.find('.ai-chat__attachments')!.childElementCount]).toEqual(['HALF', 1])
  jest.mocked(Notice).mockClear()
  const again = await restart('killed')
  expect([again.input?.value, again.find('.ai-chat__attachments')!.childElementCount]).toEqual(['HALF', 0])
  expect(notices()).toEqual(['Images were not saved. Attach them again before sending.'])
  const home = again.shown
  await add(again)
  await toTab(again, home)
  expect(again.input?.value).toBe('HALF')
  expect(notices()).toHaveLength(1)
})

describe('when this device does not take it', () => {
  const full = () => {
    const save = storage().set.bind(storage())
    return jest.spyOn(storage(), 'set').mockImplementation((key, value) => {
      if (key === BOT_WORDS_STORAGE_KEY) throw new Error('No room')
      return save(key, value)
    })
  }

  test('the person is told once, the text stays, and it is saved as soon as there is room', async () => {
    const pane = await open()
    const device = full()
    type(pane, 'HALF')
    await world.pass(500)
    type(pane, 'HALF more')
    await world.pass(13_000)
    expect(notices()).toEqual([NOT_SAVED])
    expect([pane.input?.value, kept('HALF')]).toEqual(['HALF more', 0])
    device.mockRestore()
    await world.pass(61_000)
    expect(kept('HALF more')).toBe(1)
    expect((await restart('killed')).input?.value).toBe('HALF more')
  })

  test('it is tried again after 2, 10 and 60 seconds, and then with the next change', async () => {
    const pane = await open()
    // The first letter starts the AI, and with that the chat gets its number.
    type(pane, 'H')
    await world.pass(1000)
    const device = full()
    type(pane, 'HALF')
    const tried = async (ms: number) => {
      const before = device.mock.calls.filter(([key]) => key === BOT_WORDS_STORAGE_KEY).length
      await world.pass(ms)
      return device.mock.calls.filter(([key]) => key === BOT_WORDS_STORAGE_KEY).length - before
    }
    const tries: number[] = []
    for (const ms of [500, 1_800, 200, 9_700, 400, 59_500, 600, 300_000]) tries.push(await tried(ms))
    expect(tries).toEqual([1, 0, 1, 0, 1, 0, 1, 0])
    type(pane, 'HALF more')
    expect(await tried(500)).toBe(1)
  })

  test('it is still there when the pane was closed and opened again', async () => {
    const pane = await open()
    full()
    type(pane, 'HALF')
    world.closePane()
    expect((await open()).input?.value).toBe('HALF')
    expect(notices()).toEqual([NOT_SAVED])
  })
})

test('what another release wrote under the same key is left as it is, and nothing is lost on screen', async () => {
  const later = { version: 2, words: { a: 'of a later release' } }
  storage().set(BOT_WORDS_STORAGE_KEY, later)
  const pane = await open()
  type(pane, 'HALF')
  await world.pass(1000)
  expect(storage().get(BOT_WORDS_STORAGE_KEY)).toEqual(later)
  expect([pane.input?.value, notices()]).toEqual(['HALF', [NOT_SAVED]])
})

test('when the plugin goes away, what was typed last is saved, and nothing of it runs on', async () => {
  const pane = await open()
  type(pane, 'HALF')
  stopBotDrafts(pane.view['host'].app)
  expect(kept('HALF')).toBe(1)
  const write = jest.spyOn(storage(), 'set')
  jest.advanceTimersByTime(120_000)
  expect(write.mock.calls.filter(([key]) => key === BOT_WORDS_STORAGE_KEY)).toEqual([])
})
