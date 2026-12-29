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

  async function choose(host?: 'claude' | 'codex'): Promise<void> {
    world.pane!.find('.ai-chat-model-picker__trigger')!.click()
    const press = (selector: string) => document.querySelector<HTMLElement>('.ai-chat-model-picker ' + selector)!.click()
    if (host) {
      press('[data-host="' + host + '"]')
      press('.mod-cta')
    } else {
      press('[data-effort="high"]')
      press('[data-model-id="opus"]')
    }
    await world.pass(400)
  }

  async function attach(): Promise<void> {
    const file = { name: 'draft.png', type: 'image/png', size: 1, arrayBuffer: () => Promise.resolve(new Uint8Array([1]).buffer) }
    world.pane!.input!.dispatchEvent(Object.assign(new Event('paste'), { clipboardData: { files: [file] } }))
    await world.pass(400)
  }

  test.each(['close and add', 'switch back', 'refused model'])('a reopened unsent chat starts fresh after reload: %s', async (route) => {
    const resume = jest.spyOn(AgentProcess.prototype, 'resumeSession').mockRejectedValue(new Error('No saved conversation'))
    const start = AgentProcess.prototype.newSession
    jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementation(function (this: AgentProcess) {
      this.configOptions = [
        { type: 'select', name: 'Model', category: 'model', id: 'model', currentValue: 'sonnet', options: [{ name: 'Sonnet', value: 'sonnet' }, { name: 'Opus', value: 'opus' }] },
        { type: 'select', name: 'Effort', category: 'thought_level', id: 'thought_level', currentValue: 'low', options: [{ name: 'Low', value: 'low' }, { name: 'High', value: 'high' }] },
      ]
      return start.call(this)
    })
    const pane = world.pane!
    const origin = route === 'switch back' ? { bot: BOT } : { project: COURSE }
    pane.view.openNew(origin)
    expect(write(world, pane)).not.toBeNull()
    await world.pass(400)
    await choose()
    const run = pane.shown
    if (route === 'switch back') {
      await choose('codex')
      await choose('claude')
    } else {
      pane.input!.value = ''
      pane.input!.dispatchEvent(new Event('input'))
      pane.tabs.find((tab) => tab.id === run)!.close!.click()
      await world.pass(400)
      pane.view.openNew(origin)
      await world.pass(400)
    }
    expect(pane.shown).toBe(run)
    expect(world.processes[0].isAlive).toBe(true)
    world.reload()
    await world.pass(400)
    expect(world.processes).toHaveLength(1)
    expect(world.processes[0].sent).toEqual([])
    if (route === 'refused model') jest.spyOn(AgentProcess.prototype, 'setConfigOption').mockRejectedValue(new Error('Not available'))
    const again = world.pane!
    expect(again.input?.value).toBe('')
    again.input!.value = 'first'
    expect(ACTIONS.send(world, again)).not.toBeNull()
    await world.pass(400)
    expect(resume).not.toHaveBeenCalled()
    expect(world.processes).toHaveLength(2)
    const next = world.processes[1]
    expect(next.isNew).toBe(true)
    expect(world.manager!.getRun(again.shown)?.origin).toMatchObject(origin)
    if (route === 'refused model') {
      expect(next.sent).toEqual([])
      expect(world.manager!.getConversation(again.shown)?.queue.map(({ text }) => text)).toEqual(['first'])
    } else {
      expect(next.configOptions.map(({ currentValue }) => currentValue)).toEqual(['opus', 'high'])
      expect(next.messages).toEqual(['first'])
      expect(next.sent[0]).toContain(origin.bot ? 'You are a coach.' : 'Be brief.')
    }
  })

  test('turning AI back on returns the draft and attachment once to their own tab', async () => {
    const pane = world.pane!
    const text = write(world, pane)!.wrote
    await world.pass(400)
    await attach()
    pane.view.openNew({ project: COURSE, pick: { settings: {}, newTab: true } })
    await world.pass(400)
    world.turnOff()
    await world.turnOn()
    await world.pass(400)
    const project = pane.shown
    const check = (expected: string, images: number) => {
      expect(pane.input?.value).toBe(expected)
      expect(pane.el.querySelectorAll('.ai-chat__attachment img')).toHaveLength(images)
    }
    check('', 0)
    for (const id of [pane.tabs.find((tab) => tab.id !== project)!.id, project]) {
      pane.tabs.find((tab) => tab.id === id)!.button!.click()
      await world.pass(400)
      if (id === project) check('', 0)
      else check(text, 1)
    }
    expect(world.processes.map(({ stopped, sent }) => [stopped, sent])).toEqual([[true, []]])
  })

  test.each(['before input', 'after input and reload'])('a renamed project supplies the first instructions: %s', async (when) => {
    const vault = world.pane!.view.app.vault
    world.closePane()
    let rename: ((file: { path: string }, oldPath: string) => void) | undefined
    Object.assign(vault, { on: (event: string, callback: typeof rename) => {
      if (event === 'rename') rename = callback
      return {}
    } })
    world.openPane()
    await world.pass(400)
    const moved = 'Projects/Moved.md'
    const pane = world.pane!
    pane.view.openNew({ project: COURSE })
    if (when === 'after input and reload') {
      expect(write(world, pane)).not.toBeNull()
      await world.pass(400)
    }
    rename?.({ path: moved }, COURSE)
    if (when === 'after input and reload') {
      world.reload()
      await world.pass(400)
    }
    const again = world.pane!
    const manager = world.manager!
    const read = manager.readInstructions.bind(manager)
    jest.spyOn(manager, 'readInstructions').mockImplementation((run) => run.origin?.project === moved ? read(run) : Promise.resolve(undefined))
    const before = when === 'before input' ? 0 : 1
    expect(world.processes).toHaveLength(before)
    again.input!.value = 'question'
    expect(ACTIONS.send(world, again)).not.toBeNull()
    await world.pass(400)
    expect(world.processes).toHaveLength(before + 1)
    expect(world.processes[before].messages).toEqual(['question'])
    expect(world.processes[before].sent[0]).toContain('Be brief.')
    expect(manager.getRun(again.shown)?.origin?.project).toBe(moved)
  })

  test('switching back to the live AI moves the draft only once', async () => {
    const pane = world.pane!
    const text = write(world, pane)!.wrote
    await world.pass(400)
    await attach()
    const run = pane.shown
    await choose('codex')
    const other = pane.shown
    expect(pane.input?.value).toBe(text)
    await choose('claude')
    expect(pane.shown).toBe(run)
    expect(pane.input?.value).toBe(text)
    expect(pane.el.querySelectorAll('.ai-chat__attachment img')).toHaveLength(1)
    expect(world.processes[0].sent).toEqual([])
    expect(ACTIONS.send(world, pane)).not.toBeNull()
    await world.pass(400)
    pane.tabs.find((tab) => tab.id === other)!.button!.click()
    await world.pass(400)
    expect(pane.input?.value).toBe('')
    expect(pane.el.querySelectorAll('.ai-chat__attachment img')).toHaveLength(0)
    expect(world.processes.map(({ messages }) => messages)).toEqual([[text]])
  })

  test.each([true, false])('choosing an AI with its own draft keeps both drafts separate (running=%s)', async (running) => {
    const pane = world.pane!
    if (running) expect(write(world, pane)).not.toBeNull()
    await world.pass(400)
    await attach()
    const original = pane.input!.value
    pane.view.openNew({ host: 'codex', pick: { settings: {}, newTab: true } })
    const second = write(world, pane)!.wrote
    await world.pass(400)
    const codex = pane.shown
    await choose('claude')
    expect(pane.input?.value).toBe(original)
    expect(pane.el.querySelectorAll('.ai-chat__attachment img')).toHaveLength(1)
    pane.tabs.find((tab) => tab.id === codex)!.button!.click()
    await world.pass(400)
    expect(pane.input?.value).toBe(second)
    expect(pane.el.querySelectorAll('.ai-chat__attachment img')).toHaveLength(0)
    expect(world.processes.flatMap(({ sent }) => sent)).toEqual([])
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
