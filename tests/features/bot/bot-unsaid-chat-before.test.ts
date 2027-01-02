/**
 * The same chats as in bot-unsaid-chat.test.ts, begun before that was kept of them (3.2.0-beta.19): they are found once,
 * when the Bot is opened for the first time afterwards, and only when their record says for certain that nothing was said.
 */
import { CHOSEN_MODES_STORAGE_KEY } from '@/features/ai-task/chat/ChosenModes'
import { CHAT_THREADS_STORAGE_KEY, ChatThreadStore, threadKey } from '@/features/ai-task/chat/ChatThreadStore'
import { AI_RUN_SESSION_STATE_STORAGE_KEY } from '@/features/ai-task/services/AiRunSessionStateStore'
import { itemsOfMenu } from '@tests/features/ai-task/chatTabs/fakeObsidian'
import { BOT, World, type Leave, type Pane } from '@tests/features/ai-task/chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeObsidian')>('@tests/features/ai-task/chatTabs/fakeObsidian')
    .fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeFitAddon }))

const TABS = 'taskchute-plus.bot-chat-tabs.v1'
const HOME = 'taskchute-plus.bot-home-chat.v1'
const FOUND = 'taskchute-plus.bot-unsaid-chats-found.v1'
const PLACES = ['Home', 'a second tab'] as const
type Place = (typeof PLACES)[number]
type Run = Record<string, unknown>
const ENDINGS: readonly Leave[] = ['quit', 'killed']
const CASES = ENDINGS.flatMap((how) => PLACES.map((place) => [how, place] as const))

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
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const storage = (): Map<string, unknown> => world['storage']
const sent = (): string[] => world.processes.flatMap(({ messages }) => messages)
const homeId = (): string | undefined => (storage().get(HOME) as { id: string }[] | undefined)?.[0]?.id
const permission = (pane: Pane): string => pane.find('.ai-chat-mode__trigger')?.textContent ?? ''
const said = (pane: Pane): string[] => Array.from(pane.el.querySelectorAll('.ai-chat__user-text'), ({ textContent }) => textContent ?? '')

async function open(): Promise<Pane> {
  world.openPane(true)
  await world.pass(500)
  return world.pane!
}
function type(pane: Pane, text: string): void {
  pane.input!.value = text
  pane.input!.dispatchEvent(new Event('input', { bubbles: true }))
}
async function answered(pane: Pane, text: string): Promise<void> {
  type(pane, text)
  await world.pass(500)
  pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  await world.pass(1500)
  for (const process of world.processes) process.reply()
  await world.pass(1500)
}
async function begun(place: Place): Promise<Pane> {
  const pane = await open()
  if (place === 'a second tab') {
    await answered(pane, 'Hello home')
    pane.find('.ai-chat__new')!.click()
    itemsOfMenu().find(({ title }) => title === 'Claude')!.press()
    await world.pass(500)
  }
  type(pane, 'Half')
  await world.pass(3000)
  return pane
}
/** Takes away what beta.19 does not write. The rest of the record is as it was there. */
function asBefore(): void {
  const all = storage().get(TABS) as Record<string, { blanks?: unknown }>
  for (const tabs of Object.values(all)) delete tabs.blanks
  storage().delete(FOUND)
}
/** What the panes of a Bot keep in memory goes with the window. */
function reload(): void {
  const held = world.panes.flatMap(({ view }) => [view['drafts'], view['closed']])
  const openWindow = world['newApp'].bind(world)
  jest.spyOn(world as unknown as { newApp(): unknown }, 'newApp').mockImplementationOnce(() => {
    for (const each of held) each.clear()
    return openWindow()
  })
  world.reload()
}
async function restart(how: Leave, change: () => void = asBefore): Promise<Pane> {
  World.leave = how
  const close = world.closePane.bind(world)
  // Between the two windows: the old one has saved what it does, the new one has read nothing.
  jest.spyOn(world, 'closePane').mockImplementationOnce(() => { close(); change() })
  reload()
  await world.pass(1000)
  return world.pane!
}
const nothing = (): void => undefined

describe('A chat that was begun under beta.19', () => {
  test('left the record that these tests start from', async () => {
    const { shown } = await begun('Home')
    await restart('quit', () => {
      asBefore()
      const { runs } = storage().get(AI_RUN_SESSION_STATE_STORAGE_KEY) as { runs: { record: Run }[] }
      const { record } = runs.find((run) => run.record.id === shown)!
      expect(record).toEqual({
        id: shown, taskPath: '', taskName: '', host: 'claude', status: 'running', mode: 'chat', cwd: '/vault', sessionId: 'new-1',
        startedAt: expect.any(Number) as number, events: [{ kind: 'init', sessionId: 'new-1' }],
      })
      expect(storage().get(TABS)).toEqual({ [world.bot.id]: { ids: [shown], active: shown } })
    })
  })

  test.each(CASES)('%s, %s: takes a message once, in Auto, and goes on after the next start', async (how, place) => {
    let pane = await begun(place)
    const before = sent().length
    const tabs = pane.tabs.length
    const at = pane.tabs.findIndex(({ id }) => id === pane.shown)
    pane = await restart(how)
    const processes = world.processes.length
    expect(permission(pane)).toContain('Auto')
    expect(pane.tabs.findIndex(({ id }) => id === pane.shown)).toBe(at)
    pane = await restart(how, nothing)
    expect([world.processes.length, sent().length]).toEqual([processes, before])

    await answered(pane, 'Written again')
    expect(sent().slice(before)).toEqual(['Written again'])
    const session = world.processes.at(-1)!.session!.id
    if (place === 'Home') expect(pane.shown).toBe(homeId())
    pane = await restart(how, nothing)
    expect(said(pane)).toEqual(['Written again'])
    expect(pane.tabs).toHaveLength(tabs)
    await answered(pane, 'And more')
    expect(sent().slice(before)).toEqual(['Written again', 'And more'])
    expect(world.processes.at(-1)!.session!.id).toBe(session)
  })

  test.each(PLACES)('%s: when only the plugin was loaded again and the chats are still in the hands of beta.19, it can be written in, and is found at the next start', async (place) => {
    let pane = await begun(place)
    const before = sent().length
    const { mayKnow } = ChatThreadStore.prototype
    Object.assign(ChatThreadStore.prototype, { mayKnow: undefined })
    try {
      pane = await restart('quit')
      expect(pane.input).toBeDefined()
      expect(pane.tabs).toHaveLength(place === 'Home' ? 1 : 2)
      expect(storage().get(FOUND)).toBeUndefined()
    } finally {
      Object.assign(ChatThreadStore.prototype, { mayKnow })
    }
    pane = await restart('quit', nothing)
    await answered(pane, 'Written again')
    expect(sent().slice(before)).toEqual(['Written again'])
    pane = await restart('quit', nothing)
    await answered(pane, 'And more')
    expect(sent().slice(before)).toEqual(['Written again', 'And more'])
  })

  test('is found at the next start when looking for it failed on the way', async () => {
    await begun('Home')
    const looked = jest.spyOn(ChatThreadStore.prototype, 'mayKnow').mockImplementation(() => { throw new Error('No') })
    let pane = await restart('quit')
    expect(pane.input).toBeDefined()
    expect(storage().get(FOUND)).toBeUndefined()
    looked.mockRestore()
    pane = await restart('quit', nothing)
    await answered(pane, 'Written again')
    expect(sent()).toEqual(['Written again'])
  })

  test('is found when AI was off at the first start', async () => {
    await begun('Home')
    await restart('quit', () => { asBefore(); world.manager?.dispose(); world.manager = undefined })
    await world.turnOn()
    await world.pass(1000)
    await answered(world.pane!, 'Written again')
    expect(sent()).toEqual(['Written again'])
  })
})

describe('It stays as it was, and the message with the person', () => {
  const ROW = { id: 'm1', attempt: 1, text: 'WAITS', evidence: 'queued', handed: false, intent: 'active' }
  const CHANGES: readonly (readonly [string, (run: Run) => void])[] = [
    ['when a message waits', (run) => { run.waiting = [ROW] }],
    ['when a message may have arrived', (run) => { run.waiting = [{ ...ROW, evidence: 'unknown' }] }],
    ['when a message was not given', (run) => { run.undelivered = { text: 'WAITS', attachments: [] } }],
    ['when something was said', (run) => { run.events = [...(run.events as unknown[]), { kind: 'user-text', text: 'SAID' }] }],
    ['when the AI answered', (run) => { run.events = [...(run.events as unknown[]), { kind: 'assistant-text', text: 'SAID' }] }],
    ['when a part of the record was left out', (run) => { run.events = [...(run.events as unknown[]), { kind: 'elision', omittedCount: 2 }] }],
    ['when all that happened was left out', (run) => { run.events = [] }],
    ['when the AI had not opened its conversation', (run) => { delete run.sessionId }],
    ['when it is of a schedule', (run) => { run.taskName = 'Morning 9:00' }],
    ['when it is of a task', (run) => { run.taskPath = 'Tasks/One.md' }],
  ]
  async function expectAsItWas(shown: string, pane: Pane): Promise<void> {
    expect(homeId()).toBe(shown)
    expect(pane.shown).toBe(shown)
    expect(JSON.stringify(storage().get(TABS))).not.toContain('unsaid')
    expect(sent()).toEqual([])
  }
  test.each(CHANGES)('%s', async (_what, change) => {
    const { shown } = await begun('Home')
    const pane = await restart('killed', () => {
      asBefore()
      const state = storage().get(AI_RUN_SESSION_STATE_STORAGE_KEY) as { runs: { record: Run }[] }
      change(state.runs.find(({ record }) => record.id === shown)!.record)
    })
    await expectAsItWas(shown, pane)
  })

  test.each([
    ['cannot be read', () => ({ version: 1, threads: [{ id: 1 }] })],
    ['know the chat', (id: string) => ({ version: 1, threads: [{ id, host: 'claude', sessionId: 'other', name: 'x', bot: BOT }] })],
    ['know the conversation', () => ({ version: 1, threads: [{ id: 'x', host: 'claude', sessionId: 'new-1', name: 'x', bot: BOT, role: 'later' }] })],
  ] as const)('when the chats %s', async (_what, threads) => {
    const { shown } = await begun('Home')
    const pane = await restart('killed', () => { asBefore(); storage().set(CHAT_THREADS_STORAGE_KEY, threads(shown)) })
    await expectAsItWas(shown, pane)
    await answered(pane, 'Kept')
    expect(sent()).toEqual([])
    expect(pane.input!.value).toBe('Kept')
  })

  test.each([
    ['is known', (): unknown => ({ chats: { [threadKey('claude', 'new-1')]: { mode: 'default', at: Date.now() } } })],
    ['cannot be read', (): unknown => 'half of it'],
  ] as const)('when the permission that the person chose in it %s', async (_what, modes) => {
    const { shown } = await begun('Home')
    await expectAsItWas(shown, await restart('killed', () => { asBefore(); storage().set(CHOSEN_MODES_STORAGE_KEY, modes()) }))
  })

  test('when the runs cannot be read', async () => {
    const { shown } = await begun('Home')
    await restart('killed', () => { asBefore(); storage().set(AI_RUN_SESSION_STATE_STORAGE_KEY, 'half of it') })
    expect(homeId()).not.toBe(`new:claude:${shown}`)
    expect(sent()).toEqual([])
  })

  test('when it lost its mark later on: then the permission that was chosen is not known', async () => {
    const { shown } = await begun('Home')
    expect(storage().get(FOUND)).toEqual([world.bot.id])
    const pane = await restart('killed', () => {
      for (const tabs of Object.values(storage().get(TABS) as Record<string, { blanks?: unknown }>)) delete tabs.blanks
    })
    await expectAsItWas(shown, pane)
  })

  test('when that it was looked for cannot be saved', async () => {
    const { shown } = await begun('Home')
    const set = storage().set.bind(storage())
    jest.spyOn(storage(), 'set').mockImplementation((key, value) => {
      if (key === FOUND) throw new Error('QuotaExceededError')
      return set(key, value)
    })
    await expectAsItWas(shown, await restart('killed'))
  })

  test.each(ENDINGS)('%s: the chat of a schedule whose AI said nothing yet', async (how) => {
    const pane = await open()
    const record = await world.manager!.startAgentSession({ host: 'claude', cwd: '/vault', name: 'Morning 9:00', bot: BOT, isScheduled: true, prompt: '' })
    await world.pass(1000)
    pane.view.openRun(record.id)
    await world.pass(500)
    const again = await restart(how)
    expect(again.tabs.some(({ id }) => id === `new:claude:${record.id}`)).toBe(false)
    expect(JSON.stringify(storage().get(TABS))).not.toContain('unsaid')
    expect(sent()).toEqual([])
  })
})
