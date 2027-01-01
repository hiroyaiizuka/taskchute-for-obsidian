import { Notice } from 'obsidian'
import { AI_TASK_HOSTS } from '@/features/ai-task/types'
import { BOT, World } from './chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatTabs/fakeObsidian')>('./chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeFitAddon }))

let world: World
beforeEach(() => {
  jest.useFakeTimers()
  world = new World(AI_TASK_HOSTS)
})
afterEach(() => {
  while (world.pane) world.closePane()
  world.turnOff()
  jest.useRealTimers()
})

async function openBot() {
  world.openPane(true)
  await world.pass(500)
  return world.pane!
}

test('the chat of a run that ended, and of one still at work, comes up by the run', async () => {
  const pane = await openBot()
  expect(pane.view.openBotRun('bot-run')).toBe(true)
  await world.pass(500)
  expect(pane.shown).toBe('bot-run')

  const live = await world.manager!.startAgentSession({ host: 'claude', cwd: '/vault', name: 'Cleanup 9:00', prompt: 'Close what is finished.', bot: BOT })
  await world.pass(500)
  expect(pane.shown).toBe('bot-run')
  expect(pane.view.openBotRun(live.id)).toBe(true)
  await world.pass(500)
  expect(pane.shown).toBe(live.id)
})

test('a chat that is gone is told each time, and leaves the one on screen', async () => {
  const pane = await openBot()
  const before = pane.shown
  expect(pane.view.openBotRun('never-here')).toBe(false)
  // That of a project is not the Bot's.
  expect(pane.view.openBotRun('old-run')).toBe(false)
  expect(pane.shown).toBe(before)

  world.sessions.delete('past-bot')
  jest.mocked(Notice).mockClear()
  expect(pane.view.openBotRun('bot-run')).toBe(true)
  await world.pass(500)
  expect(Notice).toHaveBeenCalledTimes(1)
  // Known to be gone by now: the caller says so.
  expect(pane.view.openBotRun('bot-run')).toBe(false)
})
