import { ACTIONS, type Step } from './chatTabs/chatTabsActions'
import { run } from './chatTabs/chatTabsRules'
import { AgentProcess, BOT, COURSE, World } from './chatTabs/chatTabsWorld'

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

describe('reopening sidebar inputs', () => {
  let world: World

  beforeEach(async () => {
    world = new World()
    world.openPane()
    await world.pass(400)
  })

  afterEach(() => {
    while (world.panes.length) world.closePane()
  })

  test.each([
    { beforeId: true, reject: true, type: true, origin: { project: COURSE } },
    { beforeId: false, reject: true, type: false, origin: { project: COURSE } },
    { beforeId: false, reject: false, type: false, origin: { bot: BOT } },
    { beforeId: false, reject: true, type: true, origin: { bot: BOT } },
  ])('a first send after reload starts fresh %j', async ({ beforeId, reject, type, origin }) => {
    if (beforeId) jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementationOnce(() => new Promise<string>(() => {}))
    const resume = jest.spyOn(AgentProcess.prototype, 'resumeSession')
    if (reject) resume.mockRejectedValueOnce(new Error('No saved conversation'))
    const first = world.pane!
    first.view.openNew(origin)
    await world.pass(400)
    expect(write(world, first)).not.toBeNull()
    await world.pass(400)
    expect(world.processes).toHaveLength(1)
    expect(world.manager!.getRuns()[0].sessionId === undefined).toBe(beforeId)
    expect(world.processes[0].sent).toEqual([])
    world.reload()
    await world.pass(400)
    const again = world.pane!
    expect(world.processes).toHaveLength(1)
    expect(again.input?.value).toBe('')
    if (type) {
      expect(write(world, again)).not.toBeNull()
      await world.pass(400)
      expect(world.processes).toHaveLength(2)
      expect(world.processes[1].sent).toEqual([])
    }
    again.input!.value = 'first send'
    expect(ACTIONS.send(world, again)).not.toBeNull()
    await world.pass(400)
    expect(world.processes.flatMap((process) => process.messages)).toEqual(['first send'])
    expect(resume).not.toHaveBeenCalled()
    expect(world.processes).toHaveLength(2)
    expect(world.processes[1].isNew).toBe(true)
    expect(world.manager!.getRun(again.shown)?.origin).toMatchObject(origin)
  })

  test('a delayed project launch after first input keeps both panes and drafts', async () => {
    const first = world.pane!
    first.view.openNew({ project: COURSE })
    await world.pass(400)
    const input = first.input!
    world.holding = 'write'
    const draft = write(world, first)!.wrote
    input.setSelectionRange(1, 3)
    await world.pass(400)
    world.holding = null
    expect(world.waits.map(({ what, during }) => [what, during])).toEqual([['instructions', 'write']])
    expect(first.shown).toMatch(/^new:/u)
    expect(world.processes).toHaveLength(1)
    const project = world.manager!.getRuns()[0]
    expect(project.origin?.project).toBe(COURSE)
    const stop = jest.spyOn(world.manager!, 'stopRun')
    world.openPane()
    await world.pass(400)
    const other = world.pane!
    other.view.openNew({ host: 'codex' })
    const second = write(world, other)!.wrote
    await world.pass(400)
    const shown = other.shown
    const otherInput = other.input!
    otherInput.setSelectionRange(2, 4)
    expect(world.manager!.getRun(shown)?.host).toBe('codex')
    expect(stop).not.toHaveBeenCalledWith(project.id)
    world.waits.shift()!.answer(true)
    await world.pass(400)
    expect(first.shown).toBe(project.id)
    expect(first.input).toBe(input)
    expect(first.input?.value).toBe(draft)
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3])
    expect(other.shown).toBe(shown)
    expect(other.input).toBe(otherInput)
    expect(other.input?.value).toBe(second)
    expect([otherInput.selectionStart, otherInput.selectionEnd]).toEqual([2, 4])
    expect(world.processes.map(({ isAlive, sent }) => [isAlive, sent])).toEqual([[true, []], [true, []]])
  })

  test.each(['another project', 'another manager'])('a pending launch does not protect an unused run of %s', async (which) => {
    const other = which === 'another manager' ? new World() : world
    const first = world.pane!
    first.view.openNew({ project: COURSE })
    await world.pass(400)
    world.holding = 'write'
    expect(write(world, first)).not.toBeNull()
    await world.pass(400)
    world.holding = null
    expect(world.waits).toHaveLength(1)
    const manager = other.manager!
    const unused = await manager.startAgentSession({
      host: 'claude', cwd: '/vault', name: '', prompt: '', project: other === world ? 'Other.md' : COURSE,
    })
    const stop = jest.spyOn(manager, 'stopRun')
    other.openPane()
    try {
      await other.pass(400)
      other.pane!.view.openNew({ host: 'codex' })
      expect(write(other, other.pane!)).not.toBeNull()
      await other.pass(400)
      expect(stop.mock.calls.map(([id]) => id)).toEqual([unused.id])
    } finally {
      world.waits.shift()!.answer(true)
      await world.pass(400)
      other.closePane()
    }
  })
})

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
