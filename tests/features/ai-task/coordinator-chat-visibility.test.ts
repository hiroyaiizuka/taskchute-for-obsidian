import { OpenChatTabs } from '@/features/ai-task/chat/openChatTabs'
import { BOT, COURSE, World } from './chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatTabs/fakeObsidian')>('./chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeFitAddon }))

let world: World

beforeEach(() => {
  jest.useFakeTimers()
  world = new World()
  world.canRead = true
})

afterEach(() => {
  while (world.pane) world.closePane()
  world.turnOff()
  jest.useRealTimers()
})

async function open(bot = false) {
  world.openPane(bot)
  await world.pass(500)
  return world.pane!
}

const center = { id: 'center', host: 'claude', sessionId: 'past-a', name: 'Project chat', role: 'coordinator', project: COURSE } as const

test('the project chat stays out of both project and agent history, including restored tabs and direct links', async () => {
  world.manager!.getChatThreads()!.keep(center)
  new OpenChatTabs(world['app']).remember(['claude:past-a', 'claude:past-b'], 'claude:past-a')
  const right = await open()
  expect(right.find('[data-session="past-b"]')).toBeDefined()
  expect(right.find('[data-session="past-a"]')).toBeUndefined()
  expect(right.tabs.map(tab => tab.id)).toEqual(['claude:past-b'])
  await right.view.openShared('center')
  await world.pass(500)
  expect(right.shown).toBe('claude:past-b')
  expect(world.processes).toHaveLength(0)
})

test('a row drawn before the role was known cannot open the project chat', async () => {
  const right = await open()
  const before = right.shown
  const row = right.find('[data-session="past-a"] .ai-chat__row-self')!
  world.manager!.getChatThreads()!.keep(center)
  row.click()
  await world.pass(500)
  expect(right.shown).toBe(before)
})

test.each(['coordinator', 'asked'] as const)('shared chat with role %s in the list and by id', async role => {
  world['far'].role = role
  const right = await open()
  const before = right.shown
  expect(!!right.find('[data-elsewhere="far-run"]')).toBe(role === 'asked')
  await right.view.openShared('far-run')
  expect(right.shown).toBe(role === 'asked' ? 'far' : before)
})

test('a Bot keeps its own tab and history when a saved tab points to the project chat', async () => {
  world.manager!.getChatThreads()!.keep({ ...center, bot: BOT })
  world.reopenBotThread()
  new OpenChatTabs(world['app'], world.bot.id).show('center')
  const bot = await open(true)
  const rows = bot.view.botChats()
  const homes = rows.filter(row => row.home)
  expect(homes).toHaveLength(1)
  expect(homes[0]).toMatchObject({ id: expect.stringMatching(/^new:claude:/), title: 'Home chat' })
  expect(rows.filter(row => !row.home).map(row => row.id)).toEqual(['bot-run'])
  expect(bot.el.querySelectorAll('.ai-chat__tab.is-home')).toHaveLength(1)
  expect(bot.tabs[0]).toMatchObject({ id: homes[0].id, name: 'Home chat' })
  expect(bot.tabs.slice(1).map(tab => tab.id)).toEqual(['bot-run'])
  bot.view.openBotChat('center')
  await world.pass(500)
  expect(bot.shown).toBe('bot-run')
  expect(world.processes).toHaveLength(0)
})

test('the sidebar cannot restore or open a running coordinator', async () => {
  const record = await world.manager!.startAgentSession({ host: 'claude', cwd: '/vault', name: 'Center', prompt: 'Only in center' })
  record.origin = { role: 'coordinator', project: COURSE }
  await world.pass(500)
  expect(world.processes[0].messages).toEqual(['Only in center'])
  new OpenChatTabs(world['app']).remember(['run:' + record.id, 'claude:past-b'], 'run:' + record.id)
  const right = await open()
  expect(right.find('[data-run]')).toBeUndefined()
  expect(right.find(`[data-session="${world.processes[0].session!.id}"]`)).toBeUndefined()
  expect(right.tabs.map(tab => tab.id)).toEqual(['claude:past-b'])
  right.view.openRun(record.id)
  await world.pass(500)
  expect(right.shown).toBe('claude:past-b')
})

test('stopping with a message waiting in the coordinator leaves the sidebar alone', async () => {
  const manager = world.manager!
  const record = await manager.startAgentSession({ host: 'claude', cwd: '/vault', name: 'Center', prompt: 'First' })
  record.origin = { role: 'coordinator', project: COURSE }
  const right = await open()
  const before = right.tabs.map(tab => tab.id)
  manager.getConversation(record.id)!.send({ text: 'Waiting for the center', attachments: [] })
  await world.pass(500)
  manager.stopRun(record.id)
  await world.pass(500)
  expect(world.processes[0].messages).toEqual(['First'])
  expect(right.find('[data-run]')).toBeUndefined()
  expect(right.tabs.map(tab => tab.id)).toEqual(before)
  expect(right.input!.value).toBe('')
})

test('a new sidebar chat cannot take over an empty coordinator of the same project', async () => {
  const record = await world.manager!.startAgentSession({ host: 'claude', cwd: '/vault', name: 'Center', prompt: '' })
  record.origin = { role: 'coordinator', project: COURSE }
  const right = await open()
  right.view.openNew({ host: 'claude', project: COURSE, send: 'For the sidebar' })
  await world.pass(500)
  expect(world.processes.map(process => process.messages)).toEqual([[], ['For the sidebar']])
  expect(world.processes[0].isAlive).toBe(true)
})
