/**
 * A chat with a Bot whose AI was started for what the person began to write, and in which nothing was said when Obsidian
 * went away: the message can be sent in it afterwards, once, under the permission that was chosen for it.
 */
import { AcpExitError } from '@/features/ai-task/acp/AcpClient'
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import { CHAT_THREADS_STORAGE_KEY } from '@/features/ai-task/chat/ChatThreadStore'
import { AI_RUN_SESSION_STATE_STORAGE_KEY } from '@/features/ai-task/services/AiRunSessionStateStore'
import { BotView } from '@/features/bot/ui/BotView'
import { FakeAcpClient } from '@tests/features/ai-task/chat/fakeAcpClient'
import { itemsOfMenu } from '@tests/features/ai-task/chatTabs/fakeObsidian'
import { AgentProcess, BOT, World, type Leave, type Pane } from '@tests/features/ai-task/chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeObsidian')>('@tests/features/ai-task/chatTabs/fakeObsidian')
    .fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeShells')>('@tests/features/ai-task/chatTabs/fakeShells').FakeFitAddon }))

const TABS = 'taskchute-plus.bot-chat-tabs.v1'
const HOME = 'taskchute-plus.bot-home-chat.v1'
const LEAVES: readonly Leave[] = ['handled', 'quit', 'killed']
const PLACES = ['Home', 'a second tab'] as const
type Place = (typeof PLACES)[number]
type Option = { id: string; category?: string; currentValue?: unknown }
type Chat = { options: Option[]; setOption(id: string, value: string, source: string): Promise<void> }

let world: World
/** What the AIs offer. The one a chat starts in comes from how it is started. */
let modes: string[]
beforeEach(() => {
  jest.useFakeTimers()
  modes = ['auto', 'default', 'bypassPermissions']
  const start = FakeAcpClient.prototype.start
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementation(async function (this: FakeAcpClient) {
    const all = modes.includes('auto') ? modes : [...modes, 'auto']
    const choices = (values: string[]) => values.map((value) => ({ value, name: value }))
    this.configOptions = [
      { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'auto', options: choices(all) },
      { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'sonnet', options: choices(['sonnet', 'opus']) },
    ]
    await start.call(this)
  })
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
/** What is kept of the chats in which nothing was said. */
const marks = (): Record<string, unknown> => {
  const { blanks = {} } = (storage().get(TABS) as Record<string, { blanks?: Record<string, unknown> }>)?.[world.bot.id] ?? {}
  return Object.fromEntries(Object.entries(blanks).filter(([, blank]) => (blank as { unsaid?: boolean }).unsaid))
}
const modeOf = (process: AgentProcess): unknown => process.configOptions.find(({ category }) => category === 'mode')?.currentValue
const modelOf = (process: AgentProcess): unknown => process.configOptions.find(({ category }) => category === 'model')?.currentValue
const permission = (pane: Pane): string => pane.find('.ai-chat-mode__trigger')?.textContent ?? ''
const said = (pane: Pane): string[] => Array.from(pane.el.querySelectorAll('.ai-chat__user-text'), ({ textContent }) => textContent ?? '')
const chatOf = (pane: Pane): Chat => (pane.view as unknown as { conversation: Chat }).conversation

async function open(): Promise<Pane> {
  world.openPane(true)
  await world.pass(500)
  return world.pane!
}
function type(pane: Pane, text: string): void {
  pane.input!.value = text
  pane.input!.dispatchEvent(new Event('input', { bubbles: true }))
}
function enter(pane: Pane): void {
  pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
}
async function send(pane: Pane, text: string): Promise<void> {
  type(pane, text)
  await world.pass(500)
  enter(pane)
  await world.pass(1500)
}
async function answered(pane: Pane, text: string): Promise<void> {
  await send(pane, text)
  for (const process of world.processes) process.reply()
  await world.pass(1500)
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
/** Obsidian is there again. Of what was in memory nothing is left. */
async function restart(how: Leave, pass = 1000): Promise<Pane> {
  World.leave = how
  reload()
  await world.pass(pass)
  return world.pane!
}
/** The person began to write, and its AI is there. In the second tab the home chat has a message already. */
async function begun(place: Place): Promise<Pane> {
  const pane = await open()
  if (place === 'a second tab') {
    await answered(pane, 'Hello home')
    await add(pane)
  }
  type(pane, 'Half')
  await world.pass(3000)
  return pane
}
async function pick(pane: Pane, category: string, value: string): Promise<void> {
  const chat = chatOf(pane)
  await chat.setOption(chat.options.find((option) => option.category === category)!.id, value, 'picker')
  await world.pass(3000)
}
const CASES = LEAVES.flatMap((how) => PLACES.map((place) => [how, place] as const))

describe('What is written again after Obsidian is opened', () => {
  test.each(CASES)('%s, %s: is given to the AI once, and the chat goes on after the next start', async (how, place) => {
    let pane = await begun(place)
    const before = sent().length
    const tabs = pane.tabs.length
    const at = pane.tabs.findIndex(({ id }) => id === pane.shown)

    pane = await restart(how)
    const processes = world.processes.length
    expect(pane.tabs).toHaveLength(tabs)
    expect(pane.tabs.findIndex(({ id }) => id === pane.shown)).toBe(at)
    // Opened as often as you like: no AI is started, nothing is sent.
    pane = await restart(how)
    pane = await restart(how)
    expect([world.processes.length, sent().length]).toEqual([processes, before])

    await answered(pane, 'Written again')
    expect(sent().slice(before)).toEqual(['Written again'])
    expect(pane.input!.value).toBe('')
    const session = world.processes.at(-1)!.session!.id

    pane = await restart(how)
    expect(said(pane)).toEqual(['Written again'])
    expect(pane.tabs).toHaveLength(tabs)
    expect(pane.tabs.findIndex(({ id }) => id === pane.shown)).toBe(at)
    await answered(pane, 'And more')
    expect(sent().slice(before)).toEqual(['Written again', 'And more'])
    expect(world.processes.at(-1)!.session!.id).toBe(session)
    expect(marks()).toEqual({})
  })

  test.each(LEAVES)('%s: Home is the same chat as the one that is kept as Home', async (how) => {
    await begun('Home')
    let pane = await restart(how)
    expect(pane.shown).toBe(homeId())
    await answered(pane, 'For Home')
    expect(pane.shown).toBe(homeId())
    pane = await restart(how)
    expect(pane.shown).toBe(homeId())
    expect(said(pane)).toEqual(['For Home'])
  })
})

describe('The permission', () => {
  test.each(CASES)('%s, %s: one that was chosen before is on screen, and is the one it starts in', async (how, place) => {
    let pane = await begun(place)
    await pick(pane, 'mode', 'default')
    const shown = permission(pane)
    pane = await restart(how)
    expect(permission(pane)).toBe(shown)
    pane = await restart(how)
    expect(permission(pane)).toBe(shown)
    // It is started, and not sent, and it ends again.
    type(pane, 'Half')
    await world.pass(3000)
    expect([permission(pane), modeOf(world.processes.at(-1)!)]).toEqual([shown, 'default'])
    pane = await restart(how)
    expect(permission(pane)).toBe(shown)

    await answered(pane, 'Ask me first')
    expect([permission(pane), modeOf(world.processes.at(-1)!)]).toEqual([shown, 'default'])
    expect(sent().at(-1)).toBe('Ask me first')
  })

  test('the next new chat does not take it over', async () => {
    let pane = await begun('Home')
    await pick(pane, 'mode', 'default')
    pane = await restart('quit')
    await answered(pane, 'Ask me first')
    await add(pane)
    expect(permission(pane)).toContain('Auto')
    await answered(pane, 'In another')
    expect(modeOf(world.processes.at(-1)!)).toBe('auto')
  })

  test.each(LEAVES)('%s: one the AI no longer has keeps the message from it, and says so', async (how) => {
    let pane = await begun('Home')
    await pick(pane, 'mode', 'default')
    pane = await restart(how)
    modes = ['auto']
    await send(pane, 'Ask me first')
    expect(sent()).toEqual([])
    expect(pane.el.textContent).toContain('Ask me first')
  })

  test.each(LEAVES)('%s: while it is not known which one the AI is in, the chat is not opened as a new one', async (how) => {
    let pane = await begun('Home')
    const { shown } = pane
    const chat = chatOf(pane) as unknown as { modeUnconfirmed: boolean; changed(): void; permissionChange?: { kind: string } }
    chat.modeUnconfirmed = true
    chat.changed()
    expect(chat.permissionChange?.kind).toBe('unconfirmed')
    expect(marks()).toEqual({})
    await pick(pane, 'mode', 'default')
    expect(marks()).toEqual({ [shown]: expect.objectContaining({ mode: { value: 'default', name: 'default' } }) as unknown })
    pane = await restart(how)
    expect(permission(pane)).toContain('default')
  })

  test.each(LEAVES)('%s: full access is given by the person each time', async (how) => {
    let pane = await begun('Home')
    await pick(pane, 'mode', 'bypassPermissions')
    expect(JSON.stringify(marks())).not.toContain('bypass')
    pane = await restart(how)
    expect(permission(pane)).toContain('Auto')
    await answered(pane, 'Carefully')
    expect(modeOf(world.processes.at(-1)!)).toBe('auto')
    expect(sent()).toEqual(['Carefully'])
  })

  test.each(LEAVES)('%s: one chosen after the Bot was left and opened again is the one that is kept', async (how) => {
    await begun('Home')
    world.closePane()
    let pane = await open()
    await pick(pane, 'mode', 'default')
    const shown = permission(pane)
    pane = await restart(how)
    expect(permission(pane)).toBe(shown)
  })

  test.each(LEAVES)('%s: the AI and its model are as they were chosen', async (how) => {
    let pane = await begun('a second tab')
    await pick(pane, 'model', 'opus')
    pane = await restart(how)
    await answered(pane, 'With the big one')
    expect([world.processes.at(-1)!.host, modelOf(world.processes.at(-1)!)]).toEqual(['claude', 'opus'])
    await add(pane, 'Codex')
    type(pane, 'Half')
    await world.pass(3000)
    pane = await restart(how)
    await answered(pane, 'To Codex')
    expect([world.processes.at(-1)!.host, sent().at(-1)]).toEqual(['codex', 'To Codex'])
  })
})

type Blank = Record<string, unknown>
type Saved = { ids: string[]; active: string; blanks?: Record<string, Blank> }
type Run = { record: Record<string, unknown> }
const tabsOf = (): Saved => (storage().get(TABS) as Record<string, Saved>)[world.bot.id]
const runs = (): Run[] => (storage().get(AI_RUN_SESSION_STATE_STORAGE_KEY) as { runs: Run[] }).runs
/** As if the mark had not been taken away when something was said. */
function putBack(id: string): void {
  const all = storage().get(TABS) as Record<string, Saved>
  storage().set(TABS, { ...all, [world.bot.id]: { ...all[world.bot.id], blanks: { ...all[world.bot.id].blanks, [id]: { unsaid: true } } } })
}

describe('What is kept of a chat in which nothing was said', () => {
  test('is the id of the chat, the permission and the model, and nothing that was written or of the vault', async () => {
    const pane = await begun('Home')
    await pick(pane, 'mode', 'default')
    expect(marks()).toEqual({ [pane.shown]: { unsaid: true, mode: { value: 'default', name: 'default' }, selection: { model: 'sonnet', modelSource: 'saved' } } })
    expect(JSON.stringify(marks())).not.toMatch(/Half|Coach|Bots|vault/u)
  })

  test.each(CASES)('%s, %s: is gone before the AI gets the first message', async (how, place) => {
    const pane = await begun(place)
    expect(Object.keys(marks())).toEqual([pane.shown])
    const atHand: unknown[] = []
    const prompt = AgentProcess.prototype.prompt
    jest.spyOn(AgentProcess.prototype, 'prompt').mockImplementation(function (this: AgentProcess, ...given) {
      atHand.push(marks())
      return prompt.apply(this, given)
    })
    enter(pane)
    await world.settle()
    expect(atHand).toEqual([{}])
    const { shown } = pane
    const again = await restart(how)
    // It stays the chat it was: what the AI got is not in a chat that looks new.
    expect(again.shown).toBe(shown)
    expect(marks()).toEqual({})
    expect(sent().filter((text) => text === 'Half')).toHaveLength(1)
  })

  test.each([0, 50, 200, 1000, 3000])('killed %i ms after Enter, with the AI just started: no mark is left of a chat that got the message', async (ms) => {
    const pane = await open()
    type(pane, 'Quick')
    enter(pane)
    await world.pass(ms)
    await restart('killed')
    if (sent().length) expect(Object.keys(marks()).filter((id) => !id.startsWith('new:'))).toEqual([])
    expect(sent().filter((text) => text === 'Quick').length).toBeLessThanOrEqual(1)
  })

  test('goes with the tab', async () => {
    const pane = await begun('a second tab')
    const id = pane.shown
    expect(marks()).toHaveProperty([id])
    pane.tabs.find((tab) => tab.id === id)!.close!.click()
    await world.pass(500)
    world.confirm?.querySelector<HTMLElement>('.mod-warning, .mod-cta')?.click()
    await world.pass(500)
    expect(pane.tabs.map((tab) => tab.id)).not.toContain(id)
    expect(marks()).toEqual({})
  })

  test.each(LEAVES)('%s: without room on the device the chat is as it was before: the message stays with the person', async (how) => {
    const set = storage().set.bind(storage())
    jest.spyOn(storage(), 'set').mockImplementation((key, value) => {
      if (key === TABS && JSON.stringify(value).includes('"unsaid"')) throw new Error('QuotaExceededError')
      return set(key, value)
    })
    const { shown } = await begun('Home')
    expect(marks()).toEqual({})
    const pane = await restart(how)
    expect(pane.shown).toBe(shown)
    await send(pane, 'Kept')
    expect(sent()).toEqual([])
    expect(pane.input!.value).toBe('Kept')
  })

  test.each([TABS, HOME])('without room for it in %s when Obsidian is opened, nothing is changed', async (full) => {
    const { shown } = await begun('Home')
    const before = JSON.parse(JSON.stringify([storage().get(TABS), storage().get(HOME)])) as unknown
    const set = storage().set.bind(storage())
    jest.spyOn(storage(), 'set').mockImplementation((key, value) => {
      if (key === full) throw new Error('QuotaExceededError')
      return set(key, value)
    })
    const pane = await restart('killed')
    expect(pane.shown).toBe(shown)
    expect([storage().get(TABS), storage().get(HOME)]).toEqual(before)
    await send(pane, 'Kept')
    expect(sent()).toEqual([])
    expect(pane.input!.value).toBe('Kept')
  })

  test('goes with the Bot', async () => {
    await begun('Home')
    expect(Object.keys(marks())).toHaveLength(1)
    const app = world['app']
    const gone = { ...world.bot, name: 'Coach' }
    const view = new BotView({ app } as never, { app, settings: {} } as never, { store: { remove: () => Promise.resolve() } } as never, jest.fn())
    Object.assign(view, { app })
    const isDeleted = (view as unknown as { deleteBot(bot: unknown): Promise<void> }).deleteBot(gone)
    await world.pass(100)
    world.confirm!.querySelector<HTMLElement>('.mod-warning, .mod-cta')!.click()
    await isDeleted
    await world.pass(100)
    expect(marks()).toEqual({})
  })

  test.each(LEAVES)('%s: a permission that cannot be kept takes the old one away with it', async (how) => {
    let pane = await begun('Home')
    const set = storage().set.bind(storage())
    jest.spyOn(storage(), 'set').mockImplementation((key, value) => {
      if (key === TABS && JSON.stringify(value).includes('"default"')) throw new Error('QuotaExceededError')
      return set(key, value)
    })
    await pick(pane, 'mode', 'default')
    expect(marks()).toEqual({})
    pane = await restart(how)
    await send(pane, 'Kept')
    expect(sent()).toEqual([])
  })
})

describe('A mark that was left by mistake', () => {
  const ROW = { id: 'm1', attempt: 1, text: 'WAITS', evidence: 'queued', handed: false, intent: 'active', hasImage: false }
  const CHANGES: readonly (readonly [string, (run: Run) => void])[] = [
    ['a message that waits', ({ record }) => { record.waiting = [ROW] }],
    ['a message of which it is not known whether it arrived', ({ record }) => { record.waiting = [{ ...ROW, evidence: 'unknown', handed: true }] }],
    ['a message that was stopped', ({ record }) => { record.waiting = [{ ...ROW, intent: 'stopped', evidence: 'notDelivered' }] }],
    ['a message that was not given', ({ record }) => { record.undelivered = { text: 'WAITS', attachments: [] } }],
    ['something that was said', ({ record }) => { record.events = [{ kind: 'user-text', text: 'SAID' }] }],
    ['something that is left out of it', ({ record }) => { record.events = [{ kind: 'elision', omittedCount: 2 }] }],
    ['the timer of a task', ({ record }) => { record.taskPath = 'Tasks/One.md' }],
  ]
  test.each(CHANGES)('does not count next to %s', async (_what, change) => {
    const { shown } = await begun('Home')
    expect(marks()).toHaveProperty([shown])
    const run = runs().find(({ record }) => record.id === shown)!
    change(run)
    storage().set(AI_RUN_SESSION_STATE_STORAGE_KEY, { ...(storage().get(AI_RUN_SESSION_STATE_STORAGE_KEY) as object), runs: runs().map((each) => (each.record.id === shown ? run : each)) })
    const pane = await restart('killed')
    expect(pane.shown).toBe(shown)
    expect(pane.shown.startsWith('new:')).toBe(false)
    expect(homeId()).toBe(shown)
  })

  test.each(CASES)('%s, %s: does not count in a chat that was answered', async (how, place) => {
    let pane = await begun(place)
    await answered(pane, 'Said already')
    const { shown } = pane
    const session = world.processes.at(-1)!.session!.id
    putBack(shown)
    pane = await restart(how)
    expect([pane.shown, said(pane)]).toEqual([shown, ['Said already']])
    await answered(pane, 'And more')
    expect(world.processes.at(-1)!.session!.id).toBe(session)
  })

  test('does not count while the chats cannot be read', async () => {
    const { shown } = await begun('Home')
    storage().set(CHAT_THREADS_STORAGE_KEY, { version: 1, threads: [{ id: 1 }] })
    const pane = await restart('killed')
    expect([homeId(), pane.shown]).toEqual([shown, shown])
    await send(pane, 'Kept')
    expect(sent()).toEqual([])
    expect(pane.input!.value).toBe('Kept')
  })

  test('does not count while the runs cannot be read', async () => {
    const { shown } = await begun('Home')
    storage().set(AI_RUN_SESSION_STATE_STORAGE_KEY, 'half of it')
    await restart('killed')
    expect(homeId()).not.toBe(`new:claude:${shown}`)
    expect(storage().get(AI_RUN_SESSION_STATE_STORAGE_KEY)).toBe('half of it')
    expect(sent()).toEqual([])
  })

  test.each(['coordinator of another version', undefined])('does not count when the chat is known in another way (%s)', async (role) => {
    const { shown } = await begun('Home')
    const all = storage().get(CHAT_THREADS_STORAGE_KEY) as { threads: unknown[] }
    storage().set(CHAT_THREADS_STORAGE_KEY, { ...all, threads: [...all.threads, { id: shown, host: 'claude', sessionId: 'elsewhere', name: 'x', bot: BOT, role }] })
    await restart('killed')
    expect(homeId()).toBe(shown)
  })
})

describe('The chat of a schedule', () => {
  const START = { host: 'claude' as const, cwd: '/vault', name: 'Morning', bot: BOT, isScheduled: true }
  test.each(LEAVES)('%s: is never taken for one of the person', async (how) => {
    const pane = await open()
    const record = await world.manager!.startAgentSession({ ...START, prompt: '' })
    await world.pass(1000)
    pane.view.openRun(record.id)
    await world.pass(500)
    type(pane, 'Meanwhile')
    await world.pass(1000)
    expect(marks()).toEqual({})
    const again = await restart(how)
    expect(again.tabs.some(({ id }) => id === `new:claude:${record.id}`)).toBe(false)
    expect(sent()).toEqual([])
  })

  test.each(LEAVES)('%s: what it said in the home chat, which nobody had open, makes that chat one to go on with', async (how) => {
    const { shown } = await begun('Home')
    world.closePane()
    world.manager!.getConversation(shown)!.send({ text: 'From the schedule', attachments: [] })
    await world.pass(1000)
    world.processes.at(-1)!.reply()
    await world.pass(1000)
    await restart(how)
    const pane = await open()
    expect(pane.shown).toBe(shown)
    expect(said(pane)).toEqual(['From the schedule'])
  })
})

describe('Two panes with the same Bot', () => {
  test.each(CASES)('%s, %s: have the same chat again, once', async (how, place) => {
    await begun(place)
    await add(world.pane!)
    await toTab(world.pane!, world.pane!.tabs.at(-2)!.id)
    const order = world.pane!.tabs.map(({ id }) => id)
    world.openPane(true)
    await world.pass(500)
    const before = sent().length
    await restart(how)
    const [left, right] = world.panes
    // The tabs, and the one on screen, are where they were.
    expect(left.tabs.map(({ id }) => id.replace(/^new:claude:(?=ai-run)/u, ''))).toEqual(order)
    expect(left.tabs.at(-2)!.id).toBe(left.shown)
    expect(left.shown).toBe(right.shown)
    expect(left.tabs.map(({ id }) => id)).toEqual(right.tabs.map(({ id }) => id))
    expect(new Set(left.tabs.map(({ id }) => id)).size).toBe(left.tabs.length)
    expect(tabsOf().ids).toEqual(left.tabs.map(({ id }) => id))
    await answered(left, 'From the left')
    expect(sent().slice(before)).toEqual(['From the left'])
    expect(left.shown).toBe(right.shown)
    expect(said(right)).toEqual(['From the left'])
  })
})

/** What the AI is asked waits until it is let go: it has not answered when Obsidian closes. */
function holdModes(): () => void {
  const waits: (() => void)[] = []
  let holds = true
  const set = FakeAcpClient.prototype.setConfigOption
  jest.spyOn(FakeAcpClient.prototype, 'setConfigOption').mockImplementation(async function (this: FakeAcpClient, ...given) {
    if (holds && given[0] === 'mode') await new Promise<void>((resolve) => waits.push(resolve))
    return set.apply(this, given)
  })
  return () => { holds = false; waits.splice(0).forEach((go) => go()) }
}
function choose(pane: Pane, value: string): void {
  const chat = chatOf(pane)
  void chat.setOption(chat.options.find(({ category }) => category === 'mode')!.id, value, 'picker').catch(() => undefined)
}
/** Nothing goes to an AI in Auto: it is sent in Manual, or it stays with the person. */
async function expectNotWider(pane: Pane): Promise<void> {
  await answered(pane, 'Ask me first')
  for (const process of world.processes.filter(({ messages }) => messages.includes('Ask me first'))) expect(modeOf(process)).toBe('default')
  if (!sent().includes('Ask me first')) expect(pane.el.textContent + pane.input!.value).toContain('Ask me first')
}

describe('A permission that the AI is not in yet', () => {
  test.each(CASES)('%s, %s: chosen for the first time, it is the one that is kept', async (how, place) => {
    let pane = await begun(place)
    const release = holdModes()
    choose(pane, 'default')
    await world.pass(200)
    pane = await restart(how)
    release()
    expect(permission(pane)).toContain('default')
    await expectNotWider(pane)
    expect(sent()).toContain('Ask me first')
  })

  test.each(CASES)('%s, %s: taken over from before, it stays when Obsidian closes while the AI is asked for it', async (how, place) => {
    let pane = await begun(place)
    await pick(pane, 'mode', 'default')
    pane = await restart(how)
    const release = holdModes()
    type(pane, 'Half')
    await world.pass(1000)
    pane = await restart(how)
    release()
    expect(permission(pane)).toContain('default')
    await expectNotWider(pane)
    expect(sent()).toContain('Ask me first')
  })

  test.each(CASES)('%s, %s: stays when its AI is gone before it answered', async (how, place) => {
    let pane = await begun(place)
    const release = holdModes()
    choose(pane, 'default')
    await world.pass(200)
    const process = world.processes.at(-1)!
    process.isRunning = false
    process.events.onExit?.(new AcpExitError('It has ended', null))
    await world.pass(200)
    pane = await restart(how)
    release()
    expect(JSON.stringify(marks())).not.toContain('"auto"')
    await expectNotWider(pane)
  })

  test.each(LEAVES)('%s: refused by the AI, the chat is not opened in the one from before', async (how) => {
    let pane = await begun('Home')
    jest.spyOn(FakeAcpClient.prototype, 'setConfigOption').mockRejectedValueOnce(new AcpRequestError(-32603, 'No'))
    choose(pane, 'default')
    await world.pass(500)
    expect(marks()).toEqual({})
    pane = await restart(how)
    await expectNotWider(pane)
  })

  test.each(CASES)('%s, %s: a model that the AI is not on yet is the one that is kept', async (how, place) => {
    let pane = await begun(place)
    const set = FakeAcpClient.prototype.setConfigOption
    const waits = jest.spyOn(FakeAcpClient.prototype, 'setConfigOption').mockImplementation(() => new Promise(() => undefined))
    const chat = chatOf(pane)
    void chat.setOption('model', 'opus', 'picker')
    ;(chat as unknown as { setWantedSettings(pick: object, picked: boolean): void }).setWantedSettings({ model: 'opus', modelSource: 'explicit' }, true)
    await world.pass(200)
    pane = await restart(how)
    waits.mockImplementation(function (this: FakeAcpClient, ...given) { return set.apply(this, given) })
    await answered(pane, 'With the big one')
    expect(modelOf(world.processes.at(-1)!)).toBe('opus')
  })

  test.each(LEAVES)('%s: an AI that is signed out changes nothing', async (how) => {
    let pane = await begun('Home')
    await pick(pane, 'mode', 'default')
    const chat = chatOf(pane) as unknown as { setPhase(phase: object): void; options_: Option[] }
    chat.options_ = chat.options_.map((option) => (option.category === 'mode' ? { ...option, currentValue: 'auto' } : option))
    chat.setPhase({ kind: 'signIn', methods: [], state: 'choosing' })
    await world.pass(200)
    pane = await restart(how)
    expect(permission(pane)).toContain('default')
    await expectNotWider(pane)
  })

  test.each(LEAVES)('%s: a Bot that is renamed meanwhile keeps it', async (how) => {
    let pane = await begun('Home')
    await pick(pane, 'mode', 'default')
    world.bot.room = 'Bots/Mentor'
    world.rename({ path: 'Bots/Mentor' }, BOT)
    for (const update of world.botUpdates) update()
    await world.pass(500)
    pane = await restart(how)
    expect(permission(pane)).toContain('default')
    expect(JSON.stringify(marks())).not.toMatch(/Mentor|Coach/u)
    await expectNotWider(pane)
  })

  test('AI turned off and on again: it stays', async () => {
    const pane = await begun('Home')
    await pick(pane, 'mode', 'default')
    world.turnOff()
    await world.pass(500)
    expect(JSON.stringify(marks())).toContain('"default"')
    await world.turnOn()
    await world.pass(1000)
    await expectNotWider(world.pane!)
  })
})

describe('Another window with the same Bot', () => {
  const LEFT = ['closed', 'on another tab', 'there'] as const
  const WINDOWS = LEAVES.flatMap((how) => LEFT.map((left) => [how, left] as const))
  /** The second window has the chat open before its AI runs; the first one begins it and goes away. */
  async function takenOver(left: (typeof LEFT)[number]): Promise<Pane> {
    const first = await open()
    await add(first)
    await toTab(first, first.tabs[0].id)
    world.openPane(true)
    await world.pass(500)
    const second = world.pane!
    expect(second.shown).toBe(first.shown)
    type(first, 'Half')
    await world.pass(3000)
    expect(second.shown).toBe(first.shown)
    if (left === 'on another tab') await toTab(first, first.tabs[1].id)
    if (left === 'closed') {
      world.panes.splice(world.panes.indexOf(first), 1)
      first.close()
      await world.pass(500)
    }
    return second
  }

  test.each(WINDOWS)('%s, the first one %s: what is chosen there is kept', async (how, left) => {
    const second = await takenOver(left)
    await pick(second, 'mode', 'default')
    expect(marks()).toEqual({ [second.shown]: expect.objectContaining({ mode: { value: 'default', name: 'default' } }) as unknown })
    const pane = await restart(how)
    await toTab(pane, pane.tabs[0].id)
    expect(permission(pane)).toContain('default')
    await expectNotWider(pane)
    expect(sent()).toContain('Ask me first')
  })

  test.each(WINDOWS)('%s, the first one %s: what is sent there makes it a chat to go on with', async (how, left) => {
    const second = await takenOver(left)
    const atHand: unknown[] = []
    const prompt = AgentProcess.prototype.prompt
    jest.spyOn(AgentProcess.prototype, 'prompt').mockImplementation(function (this: AgentProcess, ...given) {
      atHand.push(marks())
      return prompt.apply(this, given)
    })
    await answered(second, 'From the second')
    expect(atHand).toEqual([{}])
    const pane = await restart(how)
    await toTab(pane, pane.tabs[0].id)
    expect(said(pane)).toEqual(['From the second'])
    expect(marks()).toEqual({})
  })
})

/** What the AI is asked first is never answered, until Obsidian is opened again. */
function holdStart(at: 'start' | 'newSession'): () => void {
  const now = FakeAcpClient.prototype[at] as unknown as jest.Mock
  const real = (jest.isMockFunction(now) ? now.getMockImplementation()! : now) as (...given: unknown[]) => unknown
  let holds = true
  jest.spyOn(FakeAcpClient.prototype, at).mockImplementation(function (this: FakeAcpClient, ...given: unknown[]) {
    return holds ? new Promise(() => undefined) : real.apply(this, given)
  } as never)
  return () => { holds = false }
}

describe('Obsidian closed before the AI of the chat was there', () => {
  test.each(LEAVES.flatMap((how) => (['start', 'newSession'] as const).map((at) => [how, at] as const)))('%s, held at %s: the message goes out once, under the permission from before', async (how, at) => {
    let pane = await begun('Home')
    await pick(pane, 'mode', 'default')
    pane = await restart(how)
    const release = holdStart(at)
    type(pane, 'Half')
    await world.pass(1000)
    expect(permission(pane)).toBe('Permissions: Connecting…')
    pane = await restart(how)
    release()
    expect(permission(pane)).toBe('default')
    await answered(pane, 'Once')
    expect(sent()).toEqual(['Once'])
    expect(modeOf(world.processes.at(-1)!)).toBe('default')
    expect(marks()).toEqual({})
  })

  test.each(LEAVES)('%s, in the first chat: the message goes out once', async (how) => {
    let pane = await open()
    const release = holdStart('start')
    type(pane, 'Half')
    await world.pass(1000)
    pane = await restart(how)
    release()
    await answered(pane, 'Once')
    expect(sent()).toEqual(['Once'])
  })
})

describe('A permission chosen on the button while the chat is not connected', () => {
  /** As the person does it: the button, then the name. */
  function choose(pane: Pane, name: string): void {
    pane.find('.ai-chat-mode__trigger')!.click()
    const press = (selector: string, label: string) => Array.from(document.querySelectorAll<HTMLElement>(selector))
      .find(({ textContent }) => textContent?.startsWith(label))!.click()
    press('.ai-chat-mode__row', name)
    if (name === 'Bypass permissions') press('button', 'Allow everything')
  }
  const CHANGES = [
    ['default', 'Auto', 'auto'],
    ['auto', 'Manual', 'default'],
  ] as const
  test.each(CASES.flatMap(([how, place]) => CHANGES.map((change) => [how, place, ...change] as const)))(
    '%s, %s: after %s, %s is the one it starts in, also when Obsidian is closed again before that', async (how, place, before, name, value) => {
      let pane = await begun(place)
      await pick(pane, 'mode', before)
      pane = await restart(how)
      const processes = world.processes.length
      choose(pane, name)
      expect(permission(pane)).toBe(name)
      pane = await restart(how)
      expect([permission(pane), world.processes.length]).toEqual([name, processes])
      await answered(pane, 'Written again')
      expect([sent().at(-1), modeOf(world.processes.at(-1)!)]).toEqual(['Written again', value])
    })

  test.each(LEAVES)('%s: before the first word, it is kept with the chat', async (how) => {
    let pane = await open()
    choose(pane, 'Manual')
    type(pane, 'Half')
    await world.pass(3000)
    expect(modeOf(world.processes.at(-1)!)).toBe('default')
    pane = await restart(how)
    await answered(pane, 'Ask me first')
    expect([sent(), modeOf(world.processes.at(-1)!)]).toEqual([['Ask me first'], 'default'])
  })

  test.each(LEAVES)('%s: when Obsidian is closed while the AI starts, it is kept with the chat', async (how) => {
    let pane = await open()
    const release = holdStart('start')
    choose(pane, 'Manual')
    type(pane, 'Half')
    await world.pass(1000)
    pane = await restart(how)
    release()
    await answered(pane, 'Ask me first')
    expect([sent(), modeOf(world.processes.at(-1)!)]).toEqual([['Ask me first'], 'default'])
  })

  test.each(LEAVES)('%s: full access is given by the person each time', async (how) => {
    let pane = await begun('Home')
    await pick(pane, 'mode', 'default')
    pane = await restart(how)
    choose(pane, 'Bypass permissions')
    expect(JSON.stringify(marks())).not.toContain('bypass')
    type(pane, 'Half')
    await world.pass(3000)
    expect(modeOf(world.processes.at(-1)!)).toBe('bypassPermissions')
    expect(JSON.stringify(marks())).not.toContain('bypass')
    pane = await restart(how)
    await answered(pane, 'Carefully')
    expect(modeOf(world.processes.at(-1)!)).toBe('auto')
  })

  test.each([
    ['Manual', 'Manual', 'default'],
    ['Bypass permissions', 'Auto', 'auto'],
  ])('%s: when Obsidian is killed as soon as the chat is kept, it opens in %s', async (name, opensIn, value) => {
    let pane = await open()
    choose(pane, name)
    const set = storage().set.bind(storage())
    let isKept = false
    const disk = jest.spyOn(storage(), 'set').mockImplementation((key, saved) => {
      if (isKept) return storage()
      const done = set(key, saved)
      isKept = Object.keys(marks()).some((id) => !id.startsWith('new:'))
      return done
    })
    type(pane, 'Half')
    await world.pass(3000)
    expect(isKept).toBe(true)
    disk.mockRestore()
    pane = await restart('killed')
    expect(permission(pane)).toBe(opensIn)
    await answered(pane, 'Written again')
    expect([sent(), modeOf(world.processes.at(-1)!)]).toEqual([['Written again'], value])
  })

  test('a message sent at once after that is never in a chat that is kept as one in which nothing was said', async () => {
    let pane = await begun('Home')
    pane = await restart('quit')
    choose(pane, 'Manual')
    const kept: string[] = []
    const set = storage().set.bind(storage())
    jest.spyOn(storage(), 'set').mockImplementation((key, value) => {
      const done = set(key, value)
      if (key === TABS) kept.push(...Object.keys(marks()).filter((id) => !id.startsWith('new:')))
      return done
    })
    type(pane, 'At once')
    enter(pane)
    await world.pass(3000)
    expect([sent(), kept]).toEqual([['At once'], []])
  })

  test.each(LEAVES)('%s: one the AI does not have keeps the message from it', async (how) => {
    modes = ['auto']
    let pane = await open()
    choose(pane, 'Manual')
    type(pane, 'Half')
    await world.pass(3000)
    enter(pane)
    await world.pass(1500)
    expect(sent()).toEqual([])
    expect(pane.el.textContent).toContain('Half')
    pane = await restart(how)
    expect(sent()).toEqual([])
  })
})
