import { AI_TASK_HOSTS } from '@/features/ai-task/types'
import { BotChats } from '@/features/bot/BotChats'
import type { BotPlugin } from '@/features/bot/BotService'
import type { BotStore } from '@/features/bot/BotStore'
import { chatPrompt } from '@/features/bot/botPrompt'
import { AgentProcess, BOT, World, type Pane } from './chatTabs/chatTabsWorld'
import { chooseFirst, closeMenu, itemsOfMenu } from './chatTabs/fakeObsidian'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatTabs/fakeObsidian')>('./chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeFitAddon }))

let world: World
beforeEach(() => {
  jest.useFakeTimers()
  world = new World(AI_TASK_HOSTS, chatPrompt({
    notes: { soul: 'Coach role', agents: 'Coach rules', memory: 'Coach memory', skills: [] },
    digest: '', items: [], jobs: [], suggestions: [],
  }))
})
afterEach(() => {
  while (world.pane) world.closePane()
  world.turnOff()
  World.leave = 'handled'
  jest.restoreAllMocks()
  jest.useRealTimers()
})

async function open(middle = true) {
  world.openPane(middle)
  await world.pass(500)
  return world.pane!
}
function menu(pane: Pane) {
  closeMenu()
  pane.find('.ai-chat__new')!.click()
  return itemsOfMenu().filter(item => !item.isLabel)
}
async function add(pane: Pane, title = 'Claude') {
  menu(pane).find(item => item.title === title)!.press()
  await world.pass(500)
  return pane.shown
}
async function select(pane: Pane, id: string) {
  pane.tabs.find(tab => tab.id === id)!.button!.click()
  await world.pass(500)
}
function write(pane: Pane, text: string) {
  pane.input!.value = text
  pane.input!.dispatchEvent(new Event('input'))
}
async function send(pane: Pane, text: string) {
  write(pane, text)
  pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  await world.pass(500)
}

test('five menu choices add five tabs without starting any AI', async () => {
  const right = await open(false)
  const bot = await open()
  expect(menu(bot).map(item => item.title)).toEqual(menu(right).map(item => item.title))
  const before = bot.tabs.length
  for (let n = 1; n <= 5; n++) {
    await add(bot)
    expect(new Set(bot.tabs.map(tab => tab.id)).size).toBe(before + n)
  }
  expect(world.processes).toHaveLength(0)
})

test.each(['Claude', 'Codex', 'Antigravity', 'Cursor'])('%s receives Bot instructions and memory on its first prompt', async title => {
  const pane = await open()
  await add(pane, title)
  await send(pane, 'Only here')
  expect(world.processes.map(p => p.host)).toEqual([title.toLowerCase()])
  const [agent] = world.processes
  expect(agent.messages).toEqual(['Only here'])
  for (const expected of ['Coach role', 'Coach rules', 'Coach memory']) expect(agent.sent[0]).toContain(expected)
})

test('two panes adding to the same Bot preserve both tabs and texts on reopen', async () => {
  const x = await open()
  const y = await open()
  await add(x)
  write(x, 'from x')
  await world.pass(500)
  const a = x.shown
  await add(y)
  write(y, 'from y')
  await world.pass(500)
  const b = y.shown
  expect(a).not.toBe(b)
  world.closePane()
  world.closePane()
  const next = await open()
  expect(next.tabs.map(t => t.id)).toEqual(expect.arrayContaining([a, b]))
  await select(next, a)
  expect(next.input!.value).toBe('from x')
  await select(next, b)
  expect(next.input!.value).toBe('from y')
})

test('renaming a Bot and reusing its former room never sends the draft to the new occupant', async () => {
  const first = await open()
  await add(first)
  write(first, 'my draft')
  await world.pass(500)
  const started = first.shown
  world.bot = { ...world.bot, room: 'Bots/New name' }
  world.rename({ path: world.bot.room }, BOT)
  world.closePane()
  const next = await open()
  expect(next.shown).toBe(started)
  expect(next.input!.value).toBe('my draft')
  await send(next, 'my draft')
  expect(world.manager!.getRuns().map(r => r.origin?.bot)).toEqual(['Bots/New name'])
  const original = world.bot
  world.bot = { id: 'someone else', createdAt: '2026-01-01', room: BOT }
  const other = await open()
  await add(other)
  expect(other.input!.value).toBe('')
  world.bot = { ...original, room: BOT }
  await send(other, 'do not send')
  expect(world.processes.flatMap(p => p.messages)).toEqual(['my draft'])
  expect(other.input!.value).toBe('do not send')
})

test('a delayed first launch failure returns the text to its own tab only', async () => {
  const bot = await open()
  const a = await add(bot)
  let fail!: () => void
  jest.spyOn(world.manager!, 'startAgentSession').mockImplementationOnce(() =>
    new Promise((_resolve,reject) => { fail = () => reject(new Error('not started')) }))
  await send(bot, 'first')
  await add(bot)
  await send(bot, 'second')
  fail()
  await world.pass(400)
  await add(bot)
  expect(bot.input!.value).toBe('')
  await select(bot, a)
  expect(bot.input!.value).toBe('first')
  expect(world.processes.flatMap(p => p.messages)).toEqual(['second'])
})

test('each terminal stays in its own pane through tab changes, Bot changes, pane closure and exit', async () => {
  const right = await open(false)
  const r = await add(right, 'New terminal')
  const bot = await open()
  const b = await add(bot, 'New terminal')
  await world.pass(800)
  expect(bot.tabs.map(t => t.id)).not.toContain(r)
  expect(right.tabs.map(t => t.id)).not.toContain(b)
  for (const ch of 'echo coach\r') bot.xterm!.type(ch)
  await world.pass(500)
  expect(world.broker.shells.find(s => s.id === b)?.executed.map(e => e.text)).toEqual(['echo coach'])
  await add(bot)
  await select(bot, b)
  expect(bot.xterm!.received).toContain('echo coach')
  world.closePane()
  expect(world.broker.alive.map(s => s.id)).toEqual([r, b])
  const original = world.bot
  world.bot = { ...original, id: 'second', room: 'Bots/Second' }
  const other = await open()
  expect(other.tabs.map(t => t.id)).not.toContain(b)
  world.closePane()
  world.closePane()
  world.bot = original
  const again = await open()
  await select(again, b)
  expect(again.xterm!.received).toContain('echo coach')
  const sidebar = await open(false)
  await select(sidebar, r)
  expect(sidebar.xterm!.received).not.toContain('echo coach')
  world.closePane()
  expect(world.broker.alive.map(s => s.id)).toEqual([r, b])
  const back = await open(false)
  for (const ch of 'exit\r') again.xterm!.type(ch)
  await world.pass(1500)
  expect(again.tabs.map(t => t.id)).not.toContain(b)
  expect(back.tabs.map(t => t.id)).not.toContain(b)
  expect(world.broker.alive.map(s => s.id)).toEqual([r])
})

test.each(['handled', 'quit', 'killed'] as const)('Bot and right shells survive %s in their own panes with the original output', async leave => {
  const right = await open(false)
  const r = await add(right, 'New terminal')
  const bot = await open()
  const b = await add(bot, 'New terminal')
  await world.pass(800)
  for (const ch of 'echo same\r') bot.xterm!.type(ch)
  await world.pass(500)
  World.leave = leave
  world.reload()
  await world.pass(2000)
  const [sidebar, middle] = world.panes
  expect(sidebar.tabs.map(t => t.id)).toContain(r)
  expect(sidebar.tabs.map(t => t.id)).not.toContain(b)
  expect(middle.tabs.map(t => t.id)).not.toContain(r)
  await select(middle, b)
  expect(middle.xterm!.received).toContain('echo same')
  expect(world.broker.shells).toHaveLength(2)
})

function rows(pane: Pane) {
  return Array.from(pane.list.querySelectorAll<HTMLButtonElement>('.bot-view__chat:not(.bot-view__home)'))
}

test.each([true, false])('a closed chat opens from its own row only once, loading from the AI only if needed (readable=%s)', async readable => {
  world.canRead = readable
  const bot = await open()
  expect(rows(bot)).toHaveLength(0)
  expect(bot.find('[aria-label="Past chats"]')).toBeUndefined()
  expect(world.processes).toHaveLength(0)
  await bot.fromHistory('past-bot')
  expect(bot.shown).toBe('bot-run')
  expect(rows(bot)[0].getAttribute('aria-current')).toBe('true')
  expect(bot.el.textContent).toContain('Question of past-bot')
  expect(world.processes).toHaveLength(readable ? 0 : 1)
  rows(bot)[0].click()
  await world.pass(500)
  expect(bot.tabs).toHaveLength(2)
  bot.tabs[1].close!.click()
  await world.pass(500)
  expect(rows(bot)).toHaveLength(0)
  await bot.fromHistory('past-bot')
  expect(bot.shown).toBe('bot-run')
  expect(bot.el.textContent).toContain('Question of past-bot')
  // The unchanged replay is now cached, even if the file itself was unreadable.
  expect(world.processes).toHaveLength(readable ? 0 : 1)
  expect(world.processes.filter(process => process.isAlive)).toHaveLength(0)
  expect(world.processes.flatMap(process => process.sent)).toEqual([])
})

test.each(['Cursor', 'Antigravity'])('%s replays a closed chat once without sending and stops on leaving', async title => {
  const bot = await open()
  await add(bot, title)
  await send(bot, 'Show my earlier answer')
  const [original] = world.processes
  original.reply()
  await world.pass(800)
  bot.tabs.find(tab => tab.id === bot.shown)!.close!.click()
  await world.pass(500)
  expect(original.isAlive).toBe(false)
  expect(bot.el.textContent).not.toContain('Reply 1')
  for (let i = 0; i < 2; i++) bot.list.querySelector<HTMLButtonElement>('.bot-view__fold')!.click()
  await world.pass(500)
  expect(world.processes).toHaveLength(1)
  await bot.fromHistory('Show my earlier answer')
  await world.pass(500)
  expect(bot.el.textContent).toContain('Reply 1')
  expect(world.processes).toHaveLength(2)
  const replay = world.processes[1]
  expect(replay.host).toBe(title.toLowerCase())
  expect(replay.currentSessionId).toBe(original.session!.id)
  expect(replay.sent).toEqual([])
  expect(replay.isAlive).toBe(true)
  await add(bot)
  expect(replay.isAlive).toBe(false)
  expect(world.processes).toHaveLength(2)
  expect(replay.sent).toEqual([])
})

test('the open chats have times, a toggle and history, updated on send and close', async () => {
  const bot = await open()
  expect(bot.list.querySelector('.bot-view__all-chats')?.textContent).toContain('1')
  for (let n = 1; n <= 5; n++) {
    await add(bot)
    await send(bot, 'Question ' + n)
    world.processes[n - 1].reply()
    await world.pass(800)
    expect(rows(bot)[0].title).toBe('Question ' + n)
  }
  expect(rows(bot).map(row => row.title)).toEqual([5,4,3,2,1].map(n => 'Question ' + n))
  expect(bot.list.querySelectorAll('.bot-view__time')).toHaveLength(5)
  bot.list.querySelector<HTMLButtonElement>('.bot-view__fold')!.click()
  expect(rows(bot)).toHaveLength(0)
  bot.list.querySelector<HTMLButtonElement>('.bot-view__fold')!.click()
  expect(rows(bot)).toHaveLength(5)
  bot.tabs.find(t => t.id === bot.shown)!.close!.click()
  await world.pass(500)
  expect(rows(bot)).toHaveLength(4)
  expect(bot.list.querySelector('.bot-view__all-chats')?.textContent).toContain('2')
  bot.list.querySelector<HTMLButtonElement>('.bot-view__all-chats')!.click()
  await world.pass(500)
  expect(world.processes).toHaveLength(5)
})

test('two inputs send to their own AI once, even while the first is preparing, then stop only the selected chat', async () => {
  const bot = await open()
  await add(bot)
  world.holding = 'send'
  write(bot, 'first')
  await world.pass(500)
  const a = bot.shown
  world.holding = null
  await add(bot, 'Codex')
  write(bot, 'second')
  await world.pass(500)
  const b = bot.shown
  await select(bot, a)
  expect(bot.input!.value).toBe('first')
  world.holding = 'send'
  await send(bot, 'first')
  world.holding = null
  expect(world.waits.length).toBeGreaterThan(0)
  await select(bot, b)
  expect(bot.input!.value).toBe('second')
  await send(bot, 'second')
  for (const wait of world.waits.splice(0)) wait.answer(true)
  await world.pass(800)
  expect(world.processes.map(p => [p.host, p.messages])).toEqual(expect.arrayContaining([['claude', ['first']], ['codex', ['second']]]))
  expect(world.processes).toHaveLength(2)
  bot.find('[aria-label="Stop"]')!.click()
  await world.pass(500)
  expect(world.processes.find(p => p.host === 'claude')!.isWorking).toBe(true)
  expect(world.processes.flatMap(p => p.messages).sort()).toEqual(['first', 'second'])
})

test.each(['archived', 'deleted'])('a shell whose Bot was %s can still be stopped on the right', async change => {
  let entry: { archived: boolean } | undefined = { archived: false }
  const bots = new BotChats({} as BotPlugin, { loaded: true, bot: () => entry } as unknown as BotStore)
  world.hasTerminalTabs = id => bots.hasTerminalTabs(id)
  const right = await open(false)
  const bot = await open()
  const id = await add(bot, 'New terminal')
  await world.pass(800)
  expect(right.tabs.map(t => t.id)).not.toContain(id)
  entry = change === 'archived' ? { archived: true } : undefined
  for (const update of world.botUpdates) update()
  await world.pass(500)
  expect(bot.tabs.map(t => t.id)).not.toContain(id)
  const tab = right.tabs.find(t => t.id === id)!
  tab.close!.click()
  await world.pass(800)
  expect(world.broker.alive).toHaveLength(0)
  expect(right.tabs.map(t => t.id)).not.toContain(id)
})

test('putting a command into a terminal still targets the sidebar when a Bot shell is free', async () => {
  world.canRead = true
  const right = await open(false)
  const bot = await open()
  const id = await add(bot, 'New terminal')
  await world.pass(800)
  await bot.fromHistory('past-bot')
  bot.find('.ai-chat__to-terminal')!.click()
  await world.pass(1800)
  expect(bot.shown).toBe('bot-run')
  expect(right.showsTerminal).toBe(true)
  expect(right.shown).not.toBe(id)
  expect(world.shellOf(right.shown)?.line).toContain('npm run bot')
  expect(world.shellOf(id)?.line).toBe('')
})

test.each(['close neighbor', 'reload then hold instructions'])('the selected blank is the only recipient after %s', async action => {
  let pane = await open()
  if (action === 'close neighbor') await add(pane)
  const blank = await add(pane, 'Codex')
  if (action === 'reload then hold instructions') {
    world.reload()
    await world.pass(800)
    pane = world.pane!
    expect(pane.shown).toBe(blank)
    world.holding = 'send'
  }
  const at = pane.tabs.findIndex(t => t.id === blank)
  write(pane, 'Only on this tab')
  await world.pass(500)
  const active = pane.tabs[at].id
  expect(world.manager!.getRun(active)?.host).toBe('codex')
  if (action === 'close neighbor') {
    pane.tabs[1].close!.click()
    await world.pass(500)
  }
  expect(pane.shown).toBe(active)
  expect(pane.input!.value).toBe('Only on this tab')
  const index = pane.tabs.findIndex(t => t.id === active)
  await send(pane, 'Only on this tab')
  const id = pane.tabs[index].id
  expect(pane.shown).toBe(id)
  expect(world.manager!.getRun(id)?.origin?.bot).toBe(BOT)
  if (action !== 'close neighbor') {
    world.holding = null
    expect(world.processes.map(agent => agent.host)).toEqual(['codex'])
    await pane.fromHistory('past-bot')
    await world.pass(500)
    expect(pane.el.textContent).toContain('Question of past-bot')
    expect(world.processes[1].currentSessionId).toBe('past-bot')
    for (const wait of world.waits.splice(0)) wait.answer(false)
    await world.pass(800)
    await select(pane, id)
    expect(world.processes[1].isAlive).toBe(false)
  }
  const expected = [['codex', ['Only on this tab']]]
  if (action !== 'close neighbor') expected.push(['claude', []])
  expect(world.processes.map(agent => [agent.host, agent.messages])).toEqual(expected)
  expect(world.manager!.getConversation(id)?.sessionId).toBe(world.processes[0].session!.id)
  expect(pane.el.textContent).toContain('Only on this tab')
})

test.each(['handled', 'quit', 'killed'] as const)('the order of Bot chats, their replies and blank inputs survive %s', async leave => {
  world.canRead = true
  const bot = await open()
  const home = bot.shown
  await bot.fromHistory('past-bot')
  const a = await add(bot)
  const b = await add(bot, 'Codex')
  await select(bot, a)
  expect(bot.tabs.map(tab => tab.id)).toEqual([home, 'bot-run', a, b])
  World.leave = leave
  world.reload()
  await world.pass(1200)
  const reopened = world.pane!
  expect(reopened.tabs.map(tab => tab.id)).toEqual([home, 'bot-run', a, b])
  expect(reopened.shown).toBe(a)
  await select(reopened, b)
  expect(reopened.input!.value).toBe('')
  await select(reopened, 'bot-run')
  expect(reopened.el.textContent).toContain('Question of past-bot')
  expect(world.processes).toHaveLength(0)
})

test('an empty Bot has an empty history and cannot show the first Bot’s conversation', async () => {
  world.bot = { ...world.bot, id: 'other', room: 'Bots/Other' }
  const bot = await open()
  expect(bot.list.querySelector('.bot-view__all-chats')?.textContent).toContain('0')
  expect(bot.list.textContent).not.toContain('past-bot')
  await add(bot)
  expect(bot.list.querySelector('.bot-view__all-chats')?.textContent).toContain('0')
  expect(bot.list.textContent).not.toContain('past-bot')
})

async function picture(pane: Pane) {
  const file = { name: 'sheet.png', type: 'image/png', size: 3, arrayBuffer: () => Promise.resolve(new Uint8Array([1, 2, 3]).buffer) }
  pane.input!.dispatchEvent(Object.assign(new Event('paste'), { clipboardData: { files: [file] } }))
  await world.pass(500)
}

const images = (pane: Pane) => Array.from(pane.el.querySelectorAll('.ai-chat__attachment.is-image img'), el => el.getAttribute('alt'))

test('the next plus returns a signed-out message and image once, never into the second conversation', async () => {
  const pane = await open()
  await add(pane)
  const auth = jest.spyOn(AgentProcess.prototype, 'authState').mockResolvedValueOnce('unauthenticated')
  await picture(pane)
  await send(pane, 'Not delivered')
  auth.mockRestore()
  expect(pane.find('.is-sign-in')).toBeDefined()
  expect(world.processes.flatMap(agent => agent.sent)).toEqual([])
  pane.tabs.find(tab => tab.id === pane.shown)!.close!.click()
  await world.pass(500)
  Array.from(world.confirm!.querySelectorAll('button')).find(button => button.textContent === 'Stop and close')!.click()
  await world.pass(500)
  expect(pane.tabs).toHaveLength(1)
  await add(pane)
  const recovered = [pane.input!.value, images(pane)]
  const start = AgentProcess.prototype.newSession
  let release!: () => void
  const delayed = jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementationOnce(async function (this: AgentProcess) {
    await new Promise<void>(resolve => { release = resolve })
    return start.call(this)
  })
  await send(pane, 'Second message')
  const second = pane.shown
  await add(pane)
  expect([pane.input!.value, images(pane)]).toEqual(['', []])
  await select(pane, second)
  const returned = [pane.input!.value, images(pane)]
  release()
  delayed.mockRestore()
  await world.pass(800)
  expect([recovered, returned]).toEqual([['Not delivered', ['sheet.png']], ['', []]])
  expect(world.processes.flatMap(agent => agent.messages)).toEqual(['Second message'])
})

test.each([true, false])('the Talk to the bot draft after AI is turned off and on (starting=%s)', async starting => {
  const start = jest.spyOn(AgentProcess.prototype, 'newSession')
  if (starting) start.mockImplementationOnce(() => new Promise(() => undefined))
  const bot = await open()
  bot.startBotChat()
  await world.pass(500)
  write(bot, 'Keep this note')
  await picture(bot)
  world.turnOff()
  await world.turnOn()
  await world.pass(800)
  start.mockRestore()
  const restored = bot.shown
  expect([bot.input!.value, images(bot)]).toEqual(['Keep this note', ['sheet.png']])
  await add(bot)
  expect([bot.input!.value, images(bot)]).toEqual(['', []])
  await select(bot, restored)
  expect([bot.input!.value, images(bot)]).toEqual(['Keep this note', ['sheet.png']])
  expect(world.processes.flatMap(agent => agent.sent)).toEqual([])
})

test('typing starts the Bot without changing the input, selection or picture and closing stops it', async () => {
  const pane = await open()
  await add(pane)
  await picture(pane)
  const field = pane.input!
  field.focus()
  write(pane, 'draft one')
  field.setSelectionRange(2, 4)
  await world.pass(800)
  expect(pane.input).toBe(field)
  expect(field.ownerDocument.activeElement).toBe(field)
  expect([field.value, field.selectionStart, field.selectionEnd, images(pane)]).toEqual(['draft one', 2, 4, ['sheet.png']])
  expect(world.processes.map(p => p.isAlive)).toEqual([true])
  const first = pane.shown
  await add(pane)
  write(pane, 'draft two')
  await world.pass(800)
  const second = pane.shown
  await select(pane, first)
  expect([pane.input!.value, images(pane)]).toEqual(['draft one', ['sheet.png']])
  pane.tabs.find(tab => tab.id === first)!.close!.click()
  await world.pass(800)
  Array.from(world.confirm!.querySelectorAll('button')).find(b => b.textContent === 'Close')!.click()
  await world.pass(500)
  await select(pane, second)
  expect([pane.input!.value, images(pane)]).toEqual(['draft two', []])
  expect(world.processes.map(p => p.isAlive)).toEqual([false, true])
})

test.each([true, false])('an existing thread can continue after an unannounced rename unless its old room is occupied (%s)', async occupied => {
  world.canRead = true
  world.bot = { ...world.bot, room: 'Bots/Renamed' }
  world.oldRoomOccupied = occupied
  world.reopenBotThread()
  const bot = await open()
  expect(bot.shown).toBe('bot-run')
  await send(bot, 'Continue')
  expect(world.processes.flatMap(p => p.messages)).toEqual(occupied ? [] : ['Continue'])
  expect(bot.input!.value).toBe(occupied ? 'Continue' : '')
})

test('the left rows omit chats archived on the right while both panes are open', async () => {
  const pane = await open()
  const right = await open(false)
  expect(pane.view.botHistoryCount()).toBe(1)
  right.find('[data-session="past-bot"] [aria-label="Archive"]')!.click()
  await world.pass(500)
  expect(pane.view.botHistoryCount()).toBe(0)
})

test('the left rows omit a record found missing on open', async () => {
  const next = await open()
  expect(next.view.botHistoryCount()).toBe(1)
  world.sessions.delete('past-bot')
  next.view.openBotChat('bot-run')
  await world.pass(500)
  expect(rows(next)).toHaveLength(0)
  expect(next.view.botHistoryCount()).toBe(0)
})

test('a draft started by typing stays with its Bot across another Bot and another pane', async () => {
  const bot = await open()
  await add(bot)
  write(bot, 'Only the original')
  await picture(bot)
  const id = bot.shown
  const original = world.bot
  world.closePane()
  world.bot = { ...original, id: 'second', room: 'Bots/Second' }
  const other = await open()
  await add(other)
  expect([other.input!.value, images(other)]).toEqual(['', []])
  world.bot = original
  const back = await open()
  expect(back.shown).toBe(id)
  expect([back.input!.value, images(back)]).toEqual(['Only the original', ['sheet.png']])
  expect(world.processes.flatMap(p => p.sent)).toEqual([])
})

test('an unconfirmed picture stays out of plus and disappears from both panes only after consent', async () => {
  World.leave = 'quit'
  world.canRead = true
  const source = await open(false)
  source.find('[data-session="past-bot"] .ai-chat__row-self')!.click()
  await world.pass(500)
  await picture(source)
  await send(source, 'Check this picture')
  world.reload()
  await world.pass(1000)
  const right = world.pane!
  const bot = await open()
  const pending = () => Array.from(bot.el.querySelectorAll('.ai-chat__queued-text'), el => el.textContent)
  const check = () => {
    expect(pending()).toEqual(['Check this picture'])
    expect(bot.find('.ai-chat__queued-label')?.textContent).toBe('Delivery unconfirmed')
    expect([bot.input!.value, images(bot)]).toEqual(['', []])
    expect(right.el.querySelectorAll('[data-run]')).toHaveLength(1)
    expect(rows(bot)).toHaveLength(bot.tabs.length - 1)
    expect(rows(bot)[0].getAttribute('aria-current')).toBe('true')
  }
  check()
  const id = bot.shown
  const close = async (choice: string) => {
    bot.tabs.find(tab => tab.id === id)!.close!.click()
    await world.pass(500)
    expect(world.confirm?.textContent).toContain('Check this picture')
    Array.from(world.confirm!.querySelectorAll('button')).find(button => button.textContent === choice)!.click()
    await world.pass(500)
  }
  await close('Cancel')
  expect(bot.shown).toBe(id)
  check()
  await add(bot)
  expect([bot.input!.value, images(bot), pending()]).toEqual(['', [], []])
  rows(bot)[0].click()
  await world.pass(500)
  expect(bot.shown).toBe(id)
  check()
  await close('Close without saving')
  expect(bot.tabs.map(tab => tab.id)).not.toContain(id)
  expect(right.find('[data-run]')).toBeUndefined()
  expect(rows(bot).map(row => row.title)).toEqual(['New chat'])
  await bot.fromHistory('past-bot')
  await world.pass(500)
  expect([bot.input!.value, images(bot), pending()]).toEqual(['', [], []])
  await add(bot)
  expect([bot.input!.value, images(bot), pending()]).toEqual(['', [], []])
  expect(world.processes.flatMap(agent => agent.messages)).toEqual(['Check this picture'])
})

async function switchToClaude(pane: Pane) {
  pane.find('.ai-chat-model-picker__trigger')!.click()
  const dialog = document.querySelector('.ai-chat-model-picker')!
  dialog.querySelector<HTMLButtonElement>('[data-host="claude"]')!.click()
  dialog.querySelector<HTMLButtonElement>('.mod-cta')!.click()
  await world.pass(800)
}

const queued = (pane: Pane) => Array.from(pane.el.querySelectorAll('.ai-chat__queued-text'), el => el.textContent)

describe.each(['first', 'second', 'sidebar'])('while writing in the %s pane', place => {
  async function both() {
    const first = await open()
    const second = await open(place !== 'sidebar')
    const [writer, picker] = place === 'first' ? [first, second] : [second, first]
    if (writer.isMiddle) await add(writer)
    else {
      writer.openBot()
      await world.pass(500)
    }
    return { writer, picker }
  }

  test('changing AI in another pane keeps the drafts, pictures and recipients separate', async () => {
    const { writer, picker } = await both()
    write(writer, 'First')
    await picture(writer)
    const first = writer.shown
    const agent = world.processes[0]
    await add(picker, 'Codex')
    write(picker, 'Second')
    await world.pass(500)
    await switchToClaude(picker)
    const second = picker.shown
    expect(second).not.toBe(first)
    expect([writer.input!.value, images(writer)]).toEqual(['First', ['sheet.png']])
    expect([picker.input!.value, images(picker)]).toEqual(['Second', []])
    let a = writer
    let b = picker
    if (writer.isMiddle) {
      world.closePane()
      world.closePane()
      a = b = await open()
      expect(a.tabs.filter(t => !t.id.startsWith('new:')).map(t => t.id).sort()).toEqual([first, second].sort())
      await select(a, first)
    }
    expect([a.input!.value, images(a)]).toEqual(['First', ['sheet.png']])
    a.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await world.pass(500)
    if (a === b) await select(b, second)
    expect([b.input!.value, images(b)]).toEqual(['Second', []])
    b.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await world.pass(500)
    expect(agent.messages).toEqual(['First'])
    expect(agent.prompts.flat().filter(block => block.type === 'image')).toHaveLength(1)
    const next = world.processes.at(-1)!
    expect(next.host).toBe('claude')
    expect(next.currentSessionId).not.toBe(agent.currentSessionId)
    expect(next.messages).toEqual(['Second'])
    expect(next.prompts.flat().filter(block => block.type === 'image')).toHaveLength(0)
    expect(world.processes.flatMap(p => p.messages)).toEqual(['First', 'Second'])
  })

  test('changing AI in another pane leaves the waiting message in its own conversation', async () => {
    const { writer, picker } = await both()
    await send(writer, 'First')
    await send(writer, 'Wait here')
    expect(queued(writer)).toEqual(['Wait here'])
    await add(picker, 'Codex')
    write(picker, 'Second')
    await world.pass(500)
    await switchToClaude(picker)
    expect(queued(writer)).toEqual(['Wait here'])
    expect(queued(picker)).toEqual([])
    expect(picker.input!.value).toBe('Second')
    await send(picker, 'Second')
    world.processes[0].reply()
    await world.pass(800)
    expect(world.processes[0].messages).toEqual(['First', 'Wait here'])
    expect(world.processes.at(-1)!.messages).toEqual(['Second'])
    expect(world.processes.flatMap(p => p.messages)).toEqual(['First', 'Wait here', 'Second'])
  })
})

async function closeCursorChat() {
  const bot = await open()
  await add(bot, 'Cursor')
  await send(bot, 'Cursor question')
  const [agent] = world.processes
  agent.reply()
  await world.pass(500)
  const id = bot.shown
  bot.tabs.find(tab => tab.id === id)!.close!.click()
  await world.pass(500)
  expect(agent.isAlive).toBe(false)
  const session = agent.session!
  const found = world.manager!.getSessionHistory()!
  await found.history.refresh()
  expect((await found.history.page({ folder: found.folder })).items.some(item => item.id === session.id)).toBe(false)
  expect(await found.history.unlisted('cursor', session.id)).toMatchObject({
    path: `/home/person/.cursor/acp-sessions/${session.id}/meta.json`, cwd: found.folder,
  })
  return { bot, id, session }
}

test('a Cursor chat with only ACP metadata reopens from the left and continues the same session once', async () => {
  const { bot, id, session } = await closeCursorChat()
  await bot.fromHistory('Cursor question')
  await world.pass(800)
  expect(bot.el.textContent).toContain('Reply 1')
  expect(bot.shown).toBe(id)
  expect(world.processes.flatMap(p => p.messages)).toEqual(['Cursor question'])
  await send(bot, 'Follow up')
  expect(world.processes.filter(p => p.messages.length).map(p => p.currentSessionId)).toEqual([session.id, session.id])
  expect(world.processes.flatMap(p => p.messages)).toEqual(['Cursor question', 'Follow up'])
})

test.each(['another vault', 'another Bot'])('a closed Cursor chat from %s is neither listed nor opened', async other => {
  const { id, session } = await closeCursorChat()
  world.closePane()
  if (other === 'another vault') session.cwd = '/other-vault'
  else world.bot = { ...world.bot, id: 'second', room: 'Bots/Second' }
  const next = await open()
  expect(rows(next).map(row => row.title)).not.toContain('Cursor question')
  next.list.querySelector<HTMLButtonElement>('.bot-view__all-chats')!.click()
  await world.pass(500)
  expect(next.list.textContent).not.toContain('Cursor question')
  next.view.openBotChat(id)
  await world.pass(500)
  expect(next.el.textContent).not.toContain('Reply 1')
  expect(world.processes).toHaveLength(1)
})

test('a failed Cursor history read tries again only on the next redraw', async () => {
  await closeCursorChat()
  world.closePane()
  const history = world.manager!.getSessionHistory()!.history
  const read = jest.spyOn(history, 'cursorChats').mockRejectedValueOnce(new Error('Temporarily unavailable'))
  const pane = await open()
  await world.pass(1000)
  expect(read).toHaveBeenCalledTimes(1)
  expect(rows(pane).map(row => row.title)).not.toContain('Cursor question')
  for (const update of world.botUpdates) update()
  await world.pass(500)
  expect(read).toHaveBeenCalledTimes(2)
  expect(pane.view.botHistoryCount()).toBe(2)
  pane.list.querySelector<HTMLButtonElement>('.bot-view__all-chats')!.click()
  await world.pass(500)
  expect(pane.list.querySelector('.bot-view__history')?.textContent).toContain('Cursor question')
  expect(world.processes).toHaveLength(1)
})

test('See all finds a temporarily missing chat again without starting an AI', async () => {
  world.canRead = true
  const session = world.sessions.get('past-bot')!
  for (let n = 1; n <= 11; n++) {
    const id = 'older-' + n
    const startedAt = session.at - n * 1000
    world.sessions.set(id, { ...session, id, at: startedAt })
    world.manager!.getChatThreads()!.keep({ id, host: 'claude', sessionId: id, name: id, bot: BOT, startedAt })
  }
  const bot = await open()
  world.sessions.delete(session.id)
  bot.view.openBotChat('bot-run')
  await world.pass(500)
  expect(rows(bot).map(row => row.title)).not.toContain('past-bot')
  world.sessions.set(session.id, session)
  bot.list.querySelector<HTMLButtonElement>('.bot-view__all-chats')!.click()
  await world.pass(500)
  bot.list.querySelector<HTMLButtonElement>('.bot-view__history-more')!.click()
  await world.pass(500)
  expect(chooseFirst()).toBe(true)
  await world.pass(500)
  expect(rows(bot)[0].title).toBe('past-bot')
  expect(bot.el.textContent).toContain('Question of past-bot')
  expect(world.processes).toHaveLength(0)
})

test('a temporarily missing chat returns to the left when resumed on the right', async () => {
  world.canRead = true
  const bot = await open()
  const session = world.sessions.get('past-bot')!
  world.sessions.delete(session.id)
  bot.view.openBotChat('bot-run')
  await world.pass(500)
  expect(rows(bot)).toHaveLength(0)
  world.sessions.set(session.id, session)
  const right = await open(false)
  right.find('[data-session="past-bot"] .ai-chat__row-self')!.click()
  await world.pass(500)
  await send(right, 'Here again')
  expect(rows(bot)).toHaveLength(1)
  rows(bot)[0].click()
  await world.pass(500)
  expect(bot.el.textContent).toContain('Here again')
})

describe.each(['Claude', 'Codex'])('the start of a %s Bot chat', title => {
  test('does not repeat the last automatic run', async () => {
    const pane = await open()
    const host = pane.view['host']
    const bots = { ...host.bots!()!, lastRun: () => 'Yesterday’s automatic report' }
    host.bots = () => bots
    await add(pane, title)
    expect(pane.find('.ai-chat__messages')!.textContent).not.toContain('Yesterday’s automatic report')
  })

  test('shows the name and question only until the first send, including after a tab switch', async () => {
    const pane = await open()
    const start = () => pane.find('.ai-chat__start')?.textContent
    const first = await add(pane, title)
    expect(start()).toContain('Coach')
    expect(start()).toContain('Where shall we start?')
    const second = await add(pane, title)
    await select(pane, first)
    expect(start()).toContain('Where shall we start?')
    await send(pane, 'Plan the day')
    const sent = pane.shown
    expect(world.processes[0].messages).toEqual(['Plan the day'])
    expect(start()).not.toContain('Where shall we start?')
    await select(pane, second)
    expect(start()).toContain('Where shall we start?')
    await select(pane, sent)
    expect(start()).not.toContain('Where shall we start?')
  })

  test('hides the question while the first send waits for startup', async () => {
    const pane = await open()
    await add(pane, title)
    world.holding = 'new:codex'
    await send(pane, 'Ready')
    expect(world.waits.some(wait => wait.what === 'start')).toBe(true)
    expect(pane.el.textContent).not.toContain('Where shall we start?')
    world.holding = null
    for (const wait of world.waits.splice(0)) wait.answer(true)
    await world.pass(500)
    expect(world.processes[0].messages).toEqual(['Ready'])
  })

  test('keeps the question for a draft but hides it for a queued first message', async () => {
    const pane = await open()
    await add(pane, title)
    const startup = jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementationOnce(() => new Promise<string>(() => {}))
    try {
      write(pane, 'Draft')
      await world.pass(500)
      expect(pane.el.textContent).toContain('Where shall we start?')
      await send(pane, 'In the queue')
      expect(pane.find('.ai-chat__queued')?.textContent).toContain('In the queue')
      expect(pane.el.textContent).not.toContain('Where shall we start?')
    } finally {
      startup.mockRestore()
    }
  })

  test('keeps an empty history free of the question during and after loading', async () => {
    const host = title === 'Claude' ? 'claude' : 'codex'
    const old = world.sessions.get('past-bot')!
    const id = 'empty'
    world.sessions.set(id, { ...old, id, host })
    const manager = world.manager!
    manager.getChatThreads()!.keep({ id, host, sessionId: id, name: id, bot: BOT, startedAt: old.at })
    const pane = await open()
    await add(pane, title)
    const read = jest.spyOn(manager, 'readPastChat').mockImplementationOnce(async session => {
      await world.wait('file')
      return { session, items: [], version: '1' }
    })
    world.holding = 'history'
    pane.view.openBotChat(id)
    await world.pass(500)
    expect(pane.el.textContent).not.toContain('Where shall we start?')
    world.holding = null
    for (const wait of world.waits.splice(0)) wait.answer(true)
    await world.pass(500)
    expect(read).toHaveBeenCalled()
    expect(pane.shown).toBe(id)
    expect(pane.find('.ai-chat__started')).toBeDefined()
    expect(pane.el.textContent).not.toContain('Where shall we start?')
  })
})

test('only a Bot chat gets the question in the right sidebar', async () => {
  const pane = await open(false)
  expect(pane.el.textContent).not.toContain('Where shall we start?')
  pane.view.openNew({ bot: BOT })
  await world.pass(500)
  expect(pane.find('.ai-chat__start')?.textContent).toContain('Where shall we start?')
})

test('a failed slash check returns the first Bot message and restores the greeting', async () => {
  const pane = await open()
  await add(pane)
  world.holding = 'new:codex'
  write(pane, '/')
  pane.find('.ai-chat__slash-check')!.click()
  await world.pass(500)
  expect(pane.el.textContent).toContain('Where shall we start?')
  await send(pane, 'Ready')
  expect(pane.el.textContent).not.toContain('Where shall we start?')
  world.holding = null
  world.waits.find(wait => wait.what === 'start')!.answer(false)
  await world.pass(500)
  expect(pane.el.textContent).toContain('Where shall we start?')
  expect(pane.input!.value).toBe('Ready')
  expect(world.processes.flatMap(agent => agent.messages)).toEqual([])
})

async function closeFirstBotMessages(stage: string, second: boolean) {
  const pane = await open()
  const startup = jest.spyOn(AgentProcess.prototype, 'newSession')
  if (stage === 'opening') startup.mockImplementationOnce(() => new Promise(() => {}))
  pane.startBotChat()
  await world.pass(500)
  startup.mockRestore()
  const chat = pane.view['conversation']!
  chat['deps'].instructions = jest.fn(() => new Promise<undefined>(() => {}))
  await send(pane, 'FIRST')
  if (second) await send(pane, 'SECOND')
  if (stage === 'queued') {
    chat.stopReply()
    await world.pass(500)
    expect(chat.queue.map(d => d.text)).toEqual(second ? ['FIRST', 'SECOND'] : ['FIRST'])
  }
  if (stage === 'opening') expect(chat.phase.kind).toBe('opening')
  else expect(chat['deps'].instructions).toHaveBeenCalled()
  const id = pane.shown
  pane.tabs.find(t => t.id === id)!.close!.click()
  await world.pass(500)
  Array.from(world.confirm!.querySelectorAll('button')).find(button => button.textContent === 'Stop and close')!.click()
  await world.pass(500)
  expect(pane.tabs.map(t => t.id)).not.toContain(id)
  return pane
}

const firstMessages = ['preparing', 'opening', 'queued'].flatMap(stage =>
  [false, true].flatMap(second => ['new', 'pane'].map(exit => ({ stage, second, exit }))))

test.each(firstMessages)('first Bot messages after closing during $stage second=$second then $exit', async ({ stage, second, exit }) => {
  let pane = await closeFirstBotMessages(stage, second)
  if (exit === 'pane') {
    world.closePane()
    pane = await open()
  }
  await add(pane)
  const sent = () => world.processes.flatMap(agent => agent.messages)
  const rows = () => Array.from(pane.el.querySelectorAll('.ai-chat__queued-text'), row => row.textContent)
  expect(sent()).toEqual([])
  expect([rows(), pane.input!.value]).toEqual(second ? [['FIRST', 'SECOND'], ''] : [[], 'FIRST'])
  if (second) Array.from(pane.el.querySelectorAll('button')).find(button => button.textContent === 'Send now')!.click()
  else pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  await world.pass(500)
  expect(sent()).toEqual(['FIRST'])
  expect([rows(), pane.input!.value]).toEqual([second ? ['SECOND'] : [], ''])
  expect(world['storage'].get('taskchute-plus.ai-chat-drafts.v1')).toBeUndefined()
})

test('after a delivered first Bot message the next one belongs only to the original chat', async () => {
  world.canRead = true
  const pane = await open()
  await add(pane)
  await send(pane, 'Delivered')
  await send(pane, 'Not delivered')
  const id = pane.shown
  pane.tabs.find(t => t.id === id)!.close!.click()
  await world.pass(500)
  Array.from(world.confirm!.querySelectorAll('button')).find(button => button.textContent === 'Stop and close')!.click()
  await world.pass(500)
  await add(pane)
  expect(pane.input!.value).toBe('')
  pane.view.openBotChat(id)
  await world.pass(500)
  expect(pane.input!.value).toBe('Not delivered')
  expect(world.processes.flatMap(p => p.messages)).toEqual(['Delivered'])
})

test.each(['a Home already drawn', 'a Home with a draft'] as const)('Start fresh also switches %s under the terminal of another pane', async what => {
  const other = await open()
  await send(other, 'Old talk')
  world.processes[0].reply()
  await world.pass(500)
  const old = other.shown
  if (what === 'a Home with a draft') write(other, 'Under the terminal')
  const shell = await add(other, 'New terminal')
  await world.pass(800)
  const pressed = await open()
  await select(pressed, old)
  pressed.find('.bot-view__restart')!.click()
  await world.pass(500)
  expect(other.showsTerminal).toBe(true)
  expect(world.broker.alive.map(s => s.id)).toEqual([shell])
  expect(pressed.input!.value).toBe(what === 'a Home with a draft' ? 'Under the terminal' : '')

  other.tabs.find(tab => tab.id === shell)!.close!.click()
  await world.pass(1500)
  expect(other.shown).toBe(pressed.shown)
  expect(other.shown).not.toBe(old)
  expect(other.find('.ai-chat__body')!.textContent).not.toContain('Old talk')
  expect(other.input!.value).toBe('')
  expect(world.processes.flatMap(p => p.messages)).toEqual(['Old talk'])
  await send(other, 'New talk')
  expect(world.processes.map(p => p.messages)).toEqual([['Old talk'], ['New talk']])
  expect(world.processes[1].currentSessionId).not.toBe(world.processes[0].currentSessionId)
})
