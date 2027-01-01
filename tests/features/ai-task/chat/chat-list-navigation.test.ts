import { ACTIONS } from '../chatTabs/chatTabsActions'
import { World } from '../chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('../chatTabs/fakeObsidian')>('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('../chatTabs/fakeShells')>('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('../chatTabs/fakeShells')>('../chatTabs/fakeShells').FakeFitAddon }))

let world: World

beforeEach(async () => {
  jest.useFakeTimers()
  world = new World()
  world.canRead = true
  world.openPane()
  await world.pass(1000)
})

afterEach(() => {
  while (world.panes.length) world.closePane()
  world.manager?.dispose()
  jest.useRealTimers()
})

test('opening a past chat keeps the list at the row that was pressed', async () => {
  const pane = world.pane!
  pane.find('[data-kind="sessions"]')!.click()
  const rows = pane.find('.ai-chat__list-rows')!
  rows.scrollTop = 300
  pane.find('[data-session="past-a"] .ai-chat__row-self')!.click()
  await world.pass(1000)
  expect(pane.shown).toBe('claude:past-a')
  expect(rows.scrollTop).toBe(300)
})

test('sending in the open project chat preserves the manually selected Sessions list', async () => {
  const pane = world.pane!
  pane.find('[data-kind="projects"]')!.click()
  pane.find('[data-session="past-b"] .ai-chat__row-self')!.click()
  await world.pass(1000)
  expect(pane.shown).toBe('claude:past-b')
  pane.find('[data-kind="sessions"]')!.click()
  const rows = pane.find('.ai-chat__list-rows')!
  rows.scrollTop = 240
  pane.input!.value = 'Continue here'
  pane.input!.dispatchEvent(new Event('input'))
  await world.pass(200)
  ACTIONS.send(world, pane)
  await world.pass(1000)
  expect(world.processes.flatMap(process => process.messages)).toEqual(['Continue here'])
  expect(pane.find('[data-kind="sessions"]')!.getAttribute('aria-pressed')).toBe('true')
  expect(rows.scrollTop).toBe(240)
})
