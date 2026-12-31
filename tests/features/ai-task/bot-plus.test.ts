import { AI_TASK_HOSTS } from '@/features/ai-task/types'
import { chatPrompt } from '@/features/bot/botPrompt'
import { BOT, World, type Pane } from './chatTabs/chatTabsWorld'
import { closeMenu, itemsOfMenu } from './chatTabs/fakeObsidian'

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
  const a = await add(x)
  write(x, 'from x')
  const b = await add(y)
  write(y, 'from y')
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
  world.bot = { ...world.bot, room: 'Bots/New name' }
  world.closePane()
  const next = await open()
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
