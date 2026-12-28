import { ACTIONS, type Step } from './chatTabs/chatTabsActions'
import { run } from './chatTabs/chatTabsRules'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatTabs/fakeObsidian')>('./chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeFitAddon }))

beforeAll(() => {
  jest.useFakeTimers()
})

afterEach(() => {
  jest.restoreAllMocks()
})

test.each<{ steps: Step[] }>([
  { steps: ['new', 'write'] },
  { steps: ['middle', 'new', 'write'] },
  { steps: ['new', 'middle', 'new', 'write', 'pane:other', 'write'] },
  { steps: ['row:a', 'new', 'write', 'write'] },
  { steps: ['bot', 'write'] },
  { steps: ['new:course', 'write'] },
])('first write stays in the requested chat: $steps', async ({ steps }) => {
  const { did, broken } = await run(steps)
  expect(did).toEqual(steps)
  expect(broken).toEqual([])
})

const write = ACTIONS.write

test.each(['another tab', 'another AI', 'another Bot', 'mixed text', 'another tab on second write'] as const)('rule 6 still catches %s', async (fault) => {
  const steps: Step[] = ['row:a', 'new', 'write']
  const writes = jest.spyOn(ACTIONS, 'write')
  if (fault === 'another tab on second write') {
    steps.push('write')
    writes.mockImplementationOnce(write)
  }
  writes.mockImplementationOnce((world, pane) => {
    const { manager } = world
    if (!manager) throw new Error('Missing manager')
    const start = manager.startAgentSession.bind(manager)
    if (fault === 'another AI') jest.spyOn(manager, 'startAgentSession').mockImplementationOnce((options) => start({ ...options, host: 'codex' }))
    if (fault === 'another Bot') jest.spyOn(manager, 'startAgentSession').mockImplementationOnce((options) => start({ ...options, bot: 'Bots/Other' }))
    const done = write(world, pane)
    const settle = world.settle.bind(world)
    jest.spyOn(world, 'settle').mockImplementationOnce(async () => {
      await settle()
      if (fault.startsWith('another tab')) {
        const other = pane.tabs[0]
        expect(other.id).not.toBe(pane.shown)
        other.button?.click()
        await settle()
        expect(pane.shown).toBe(other.id)
      }
      if (fault === 'mixed text' && pane.input) pane.input.value += 'foreign text'
    })
    return done
  })
  const { did, broken } = await run(steps)
  expect(did).toEqual(steps)
  expect(broken).toContainEqual(expect.objectContaining({ at: steps.length - 1, key: '6:write takes the screen' }))
})
