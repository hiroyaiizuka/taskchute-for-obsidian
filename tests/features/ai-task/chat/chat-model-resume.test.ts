import { Notice, TFile } from 'obsidian'
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import { ACTIONS } from '../chatTabs/chatTabsActions'
import { AgentProcess, COURSE, World, type Pane } from '../chatTabs/chatTabsWorld'
import { FakeAcpClient } from './fakeAcpClient'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('../chatTabs/fakeObsidian')>('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('../chatTabs/fakeShells')>('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('../chatTabs/fakeShells')>('../chatTabs/fakeShells').FakeFitAddon }))

let world: World
const calls: string[] = []
const pass = () => world.pass(500)
const trigger = (pane: Pane) => pane.find('.ai-chat-model-picker__trigger')!
const pick = async (pane: Pane) => {
  trigger(pane).click()
  document.querySelector<HTMLButtonElement>('[data-effort="high"]')!.click()
  document.querySelector<HTMLButtonElement>('[data-model-id="opus"]')!.click()
  await pass()
  expect(trigger(pane).textContent).toContain('Opus · High')
}
const open = async () => {
  world.openPane()
  await pass()
  return world.pane!
}
async function history(pane: Pane, row: 'row:a' | 'row:b') {
  expect(ACTIONS[row](world, pane)).not.toBeNull()
  await pass()
}
async function send(pane: Pane, text: string) {
  pane.input!.value = text
  pane.input!.dispatchEvent(new Event('input'))
  await pass()
  expect(ACTIONS.send(world, pane)).not.toBeNull()
  await pass()
}

/** A chat says which permission it is in, as Claude Code does. Not where a test offers permissions of its own, which are listed in `calls`. */
let saysMode = true

function offer(client: AgentProcess) {
  if (!saysMode) client.startingMode = undefined
  client.configOptions = [
    { type: 'select', name: 'Model', category: 'model', id: 'model', currentValue: 'sonnet', options: [{ name: 'Sonnet', value: 'sonnet' }, { name: 'Opus', value: 'opus' }, { name: 'Haiku', value: 'haiku' }] },
    { type: 'select', name: 'Effort', category: 'thought_level', id: 'thought_level', currentValue: 'low', options: [{ name: 'Low', value: 'low' }, { name: 'High', value: 'high' }] },
  ]
  client.events.onConfig?.(client.configOptions)
}

beforeEach(() => {
  jest.useFakeTimers()
  calls.length = 0
  saysMode = true
  world = new World()
  world.canRead = true
  const start = AgentProcess.prototype.newSession
  jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementation(function (this: AgentProcess) {
    offer(this)
    return start.call(this)
  })
  const resume = AgentProcess.prototype.resumeSession
  jest.spyOn(AgentProcess.prototype, 'resumeSession').mockImplementation(function (this: AgentProcess, id) {
    const mode = this.startingMode
    offer(this)
    if (saysMode) this.startingMode = mode
    return resume.call(this, id)
  })
  const set = FakeAcpClient.prototype.setConfigOption
  jest.spyOn(FakeAcpClient.prototype, 'setConfigOption').mockImplementation(function (this: FakeAcpClient, id, value) {
    calls.push(id + '=' + value)
    return set.call(this, id, value)
  })
  const prompt = AgentProcess.prototype.prompt
  jest.spyOn(AgentProcess.prototype, 'prompt').mockImplementation(function (this: AgentProcess, ...args) {
    calls.push('prompt ' + this.configOptions.filter(option => !saysMode || option.category !== 'mode').map(option => option.currentValue).join('/'))
    return prompt.apply(this, args)
  })
})

afterEach(() => {
  while (world.panes.length) world.closePane()
  world.manager?.dispose()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const expected = ['model=opus', 'thought_level=high', 'prompt opus/high']

async function stoppedTask(early: boolean, noteModel?: string) {
  saysMode = true
  const note = Object.assign(new TFile(), { path: 'Tasks/T.md', basename: 'T', stat: { mtime: 10, size: 20, ctime: 1 } })
  const manager = world.manager!
  const deps = manager['deps']
  const app = world['app']
  const find = (path: string) => path === note.path ? note : null
  Object.assign(app.vault, deps.app.vault, { getAbstractFileByPath: find, getFileByPath: find, cachedRead: async () => '' })
  Object.assign(app.metadataCache, { getFileCache: (file: unknown) => file === note
    ? { frontmatter: {
      taskId: '00000000-0000-4000-8000-000000000001', ai_task: true, ai_task_host: 'claude',
      ai_task_args: noteModel ? ['--permission-mode', 'default', '--model', noteModel] : undefined,
    } } : null })
  Object.assign(deps, { app })
  deps.listTaskNotes = () => [note]
  deps.chatOriginProvider!.getOrigin = () => ({ project: COURSE })
  const pane = await open()
  pane.view['host'].resumeTask = async chat => {
    if (chat.taskPath !== note.path) return undefined
    const session = { prompt: '', cwd: chat.cwd, resumeSessionId: chat.sessionId }
    const prepared = noteModel
      ? await manager.preparePickedRun(note, { host: chat.host, modelId: '', effort: 'automatic', mode: 'advance' }, { mode: 'chat' })
      : await manager.prepareSessionRun(note, { host: chat.host, modelId: '', effort: 'automatic', mode: 'brainstorm', session })
    return (await manager.startPreparedRun(prepared, {})).id
  }
  if (early) jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(() => new Promise(() => undefined))
  const run = await manager.startRun(note, { mode: 'chat' })
  await pass()
  pane.view.openRun(run.id)
  await pass()
  if (!early) {
    ACTIONS.reply(world)
    await pass()
  }
  manager.stopRun(run.id)
  await pass()
  expect(pane.view['conversation']?.sessionId).toBeUndefined()
  calls.length = 0
  return pane
}

test.each([true, false])('an unnamed task applies the pick before sending (stopped at startup=%s)', async (early) => {
  const pane = await stoppedTask(early)
  await pick(pane)
  await send(pane, 'Add a table.')
  expect(calls).toEqual(expected)
})

test.each(['task', 'history'])('cancelling a pick restores the display and launch settings of the %s', async source => {
  const pane = source === 'task' ? await stoppedTask(true, 'haiku') : await open()
  if (source === 'history') await history(pane, 'row:a')
  const before = trigger(pane).textContent
  await pick(pane)
  trigger(pane).click()
  document.querySelector<HTMLButtonElement>('[data-model-id=""]')!.click()
  await pass()
  const display = trigger(pane).textContent
  trigger(pane).click()
  const dialog = document.querySelector('.ai-chat-model-picker')!
  const selected = dialog.querySelectorAll('[data-model-id][aria-pressed="true"], [data-effort][aria-pressed="true"]')
  trigger(pane).click()
  await send(pane, 'Go on.')
  const task = source === 'task'
  expect({ display, selected: selected.length, calls }).toEqual({
    display: before, selected: 0, calls: task ? ['model=haiku', 'prompt haiku/low'] : ['prompt sonnet/low'],
  })
  expect(trigger(pane).textContent).toContain(task ? 'Haiku' : 'Sonnet · Low')
  expect(world.processes.flatMap(agent => agent.messages)).toEqual(['Go on.'])
})

test('a task with no pick starts on the model from the note', async () => {
  const pane = await stoppedTask(true, 'haiku')
  await send(pane, 'Use the note.')
  expect(calls).toEqual(['model=haiku', 'prompt haiku/low'])
  expect(trigger(pane).textContent).toContain('Haiku')
})

test.each(['', '  ', 'opus'])('Enter in a past chat only picks a model for a search (%j)', async query => {
  const pane = await open()
  await history(pane, 'row:a')
  const before = trigger(pane).textContent
  trigger(pane).click()
  const search = document.querySelector<HTMLInputElement>('.ai-chat-model-picker input')!
  search.value = query
  search.dispatchEvent(new Event('input'))
  search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await pass()
  const display = trigger(pane).textContent
  const stayed = search.isConnected && document.activeElement === search
  if (search.isConnected) trigger(pane).click()
  await send(pane, 'Go on.')
  if (query.trim()) {
    expect(display).toContain('Opus')
    expect(stayed).toBe(false)
    expect(calls).toEqual(['model=opus', 'prompt opus/low'])
  } else {
    expect({ display, stayed, calls }).toEqual({ display: before, stayed: true, calls: ['prompt sonnet/low'] })
  }
  expect(world.processes.flatMap(agent => agent.messages)).toEqual(['Go on.'])
})

test.each(['haiku', 'sonnet'])('revisiting a tab leaves the other pane’s live model at %s', async model => {
  const first = await open()
  await history(first, 'row:a')
  const tab = first.shown
  await pick(first)
  await history(first, 'row:b')
  const second = await open()
  await history(second, 'row:a')
  if (model === 'haiku') {
    trigger(second).click()
    document.querySelector<HTMLButtonElement>('[data-model-id="haiku"]')!.click()
    await pass()
  }
  await send(second, 'First')
  const current = trigger(second).textContent
  expect(current).toContain(model === 'haiku' ? 'Haiku' : 'Sonnet')
  calls.length = 0
  first.tabs.find(each => each.id === tab)!.button!.click()
  await pass()
  const displays = [trigger(first).textContent, trigger(second).textContent]
  ACTIONS.reply(world)
  await pass()
  await send(second, 'Next')
  expect({ displays, calls }).toEqual({ displays: [current, current], calls: ['prompt ' + model + '/low'] })
  expect(world.processes.flatMap(agent => agent.messages)).toEqual(['First', 'Next'])
  await history(first, 'row:b')
  world.manager!.stopRun(world.manager!.getRuns()[0].id)
  await pass()
  await history(first, 'row:a')
  expect(trigger(first).textContent).not.toContain('Opus')
})

test('the pending pick survives a stop during resume without sending the stopped message', async () => {
  const pane = await open()
  await history(pane, 'row:a')
  await pick(pane)
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(() => new Promise(() => undefined))
  await send(pane, 'Stopped')
  world.manager!.stopRun(world.manager!.getRuns()[0].id)
  await pass()
  expect(trigger(pane).textContent).toContain('Opus · High')
  await send(pane, 'Again')
  expect(calls).toEqual(expected)
  expect(world.processes.flatMap(agent => agent.messages)).toEqual(['Again'])
})

test.each([false, true])('a pick follows a message to the other pane’s live chat (refused=%s)', async refused => {
  const first = await open()
  await history(first, 'row:a')
  const second = await open()
  await history(second, 'row:a')
  await send(second, 'First')
  ACTIONS.reply(world)
  await pass()
  calls.length = 0
  await pick(first)
  if (refused) jest.spyOn(FakeAcpClient.prototype, 'setConfigOption').mockRejectedValueOnce(new AcpRequestError(-32602, 'Unavailable'))
  await send(first, 'Second')
  expect(calls).toEqual(refused ? [] : expected)
  expect(world.processes.flatMap(agent => agent.messages)).toEqual(refused ? ['First'] : ['First', 'Second'])
  if (refused) expect(first.view['conversation']?.queue).toMatchObject([{ text: 'Second', isHeld: true }])
})

test.each(['history', 'stopped'])('the pick stays on its own tab across a visit to another chat (%s)', async source => {
  const pane = await open()
  if (source === 'history') await history(pane, 'row:a')
  else {
    ACTIONS.new(world, pane)
    await pass()
    await send(pane, 'First')
    ACTIONS.reply(world)
    await pass()
    world.manager!.stopRun(world.manager!.getRuns()[0].id)
    await pass()
  }
  const tab = pane.shown
  calls.length = 0
  await pick(pane)
  pane.input!.value = 'Draft'
  pane.input!.dispatchEvent(new Event('input'))
  await pass()
  await history(pane, 'row:b')
  expect(trigger(pane).textContent).not.toContain('Opus')
  if (source === 'history') await history(pane, 'row:a')
  else {
    pane.tabs.find(each => each.id === tab)!.button!.click()
    await pass()
  }
  expect(pane.input!.value).toBe('Draft')
  expect(trigger(pane).textContent).toContain('Opus · High')
  await send(pane, 'Draft')
  expect(calls).toEqual(expected)
})

test.each(['claude', 'codex'] as const)('a stop during startup keeps the pick on its own tab while viewing another %s chat', async host => {
  world.sessions.get('past-b')!.host = host
  const pane = await open()
  await history(pane, 'row:a')
  await pick(pane)
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(() => new Promise(() => undefined))
  await send(pane, 'Stopped')
  const tab = pane.shown
  expect(pane.view['conversation']?.phase.kind).toBe('opening')
  await history(pane, 'row:b')
  world.manager!.stopRun(world.manager!.getRuns()[0].id)
  await pass()
  expect(pane.view['conversation']?.host).toBe(host)
  expect(trigger(pane).textContent).not.toMatch(/Opus|High/)
  pane.tabs.find(each => each.id === tab)!.button!.click()
  await pass()
  const display = trigger(pane).textContent
  expect(pane.input!.value).toBe('Stopped')
  expect(calls).toEqual([])
  await send(pane, 'Again')
  expect({ display, calls }).toEqual({ display: expect.stringContaining('Opus · High'), calls: expected })
  expect(world.processes.flatMap(agent => agent.messages)).toEqual(['Again'])
})

test('a stop on a background tab keeps its pending pick and leaves the waiting message held', async () => {
  const pane = await open()
  await history(pane, 'row:a')
  await send(pane, 'First')
  const tab = pane.shown
  await send(pane, 'Waits')
  jest.spyOn(FakeAcpClient.prototype, 'setConfigOption').mockImplementationOnce(() => new Promise(() => undefined))
  await pick(pane)
  await history(pane, 'row:b')
  world.manager!.stopRun(world.manager!.getRuns()[0].id)
  await pass()
  calls.length = 0
  pane.tabs.find(each => each.id === tab)!.button!.click()
  await pass()
  const display = trigger(pane).textContent
  expect(pane.find('.ai-chat__queued')?.textContent).toContain('Waits')
  await send(pane, 'Again')
  ACTIONS.reply(world)
  await pass()
  expect(world.processes.flatMap(agent => agent.messages)).toEqual(['First', 'Again'])
  expect(pane.view['conversation']?.queue).toMatchObject([{ text: 'Waits', isHeld: true }])
  expect({ display, calls }).toEqual({ display: expect.stringContaining('Opus · High'), calls: expected })
})

test.each([false, true])('keeping the conversation model retains only the effort picked in the same window (applied before=%s)', async applied => {
  const pane = await open()
  await history(pane, 'row:a')
  trigger(pane).click()
  document.querySelector<HTMLButtonElement>('[data-model-id="opus"]')!.click()
  await pass()
  trigger(pane).click()
  document.querySelector<HTMLButtonElement>('[data-effort="high"]')!.click()
  if (applied) {
    document.querySelector<HTMLButtonElement>('.ai-chat-model-picker .mod-cta')!.click()
    await pass()
    expect(trigger(pane).textContent).toContain('Opus · High')
    trigger(pane).click()
  }
  document.querySelector<HTMLButtonElement>('[data-model-id=""]')!.click()
  await pass()
  const display = trigger(pane).textContent
  await send(pane, 'Go on.')
  expect({ display, calls }).toEqual(applied
    ? { display: 'Claude', calls: ['prompt sonnet/low'] }
    : { display: 'Claude · High', calls: ['thought_level=high', 'prompt sonnet/high'] })
  expect(trigger(pane).textContent).toContain(applied ? 'Sonnet · Low' : 'Sonnet · High')
  expect(world.processes.flatMap(agent => agent.messages)).toEqual(['Go on.'])
})

function writeCommand(pane: Pane, value: string) {
  const input = pane.input!
  input.focus()
  input.value = value
  input.dispatchEvent(new Event('input'))
}

function enterCommand(pane: Pane, isComposing = false) {
  pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing }))
}

const checkButton = (pane: Pane) => pane.find<HTMLButtonElement>('.ai-chat__slash-check')
const menuText = (pane: Pane) => pane.find('.ai-chat__slash:not(.is-hidden)')?.textContent
const announce = (agent: AgentProcess) => agent.events.onUpdate({
  sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: 'Check a branch' }],
})

test.each(['/', '／'])('looking up %s and dismissing it never starts a new chat', async slash => {
  const pane = await open()
  pane.view.openNew({ host: 'claude' })
  await pass()
  writeCommand(pane, slash)
  writeCommand(pane, slash + 're')
  pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await pass()
  expect(world.processes).toHaveLength(0)
  expect(pane.input!.value).toBe(slash + 're')
  writeCommand(pane, 'ordinary words')
  await pass()
  expect(world.processes).toHaveLength(1)
  expect(calls).toEqual([])
})

test('readable history connects once without sending and completes before the first prompt', async () => {
  const pane = await open()
  await history(pane, 'row:a')
  await pick(pane)
  writeCommand(pane, '/re')
  await pass()
  expect(world.processes).toHaveLength(0)
  const button = checkButton(pane)
  expect(button).toBeTruthy()
  button!.click()
  button!.click()
  await pass()
  expect(world.processes).toHaveLength(1)
  const [agent] = world.processes
  expect(agent.sessions).toEqual(['past-a'])
  expect(agent.prompts).toEqual([])
  expect(agent.steered).toEqual([])
  expect(pane.input!.value).toBe('/re')
  expect(menuText(pane)).toContain('Connected.')
  announce(agent)
  await pass()
  expect(menuText(pane)).toContain('Check a branch')
  enterCommand(pane, true)
  expect(pane.input!.value).toBe('/re')
  enterCommand(pane)
  expect(pane.input!.value).toBe('/review ')
  expect(agent.prompts).toEqual([])
  writeCommand(pane, '/review main')
  enterCommand(pane)
  await pass()
  expect(calls).toEqual(expected)
  expect(agent.prompts).toEqual([[{ type: 'text', text: '/review main' }]])
})

test('an old tab cannot connect or supply suggestions in a different chat', async () => {
  const pane = await open()
  await history(pane, 'row:a')
  writeCommand(pane, '/')
  const button = checkButton(pane)
  expect(button).toBeTruthy()
  button!.click()
  await pass()
  await history(pane, 'row:b')
  writeCommand(pane, '/')
  button!.click()
  announce(world.processes[0])
  await pass()
  expect(world.processes).toHaveLength(1)
  expect(menuText(pane)).not.toContain('Check a branch')
  expect(checkButton(pane)).toBeTruthy()
  expect(calls).toEqual([])
})

test('checking from both controls keeps attachments and input through a failed launch, retry and sign-in', async () => {
  const pane = await open()
  await history(pane, 'row:a')
  const draft = { text: '/', attachments: [{ kind: 'image', name: 'sample.png', data: 'AA', mimeType: 'image/png' }] } as const
  pane.view['screen']!.composer.restore({ ...draft, attachments: [...draft.attachments] })
  writeCommand(pane, draft.text)
  const shared = pane.view['screen']!.composer['options'].connection
  expect(shared?.kind).toBe('disconnected')
  world.holding = 'connect'
  checkButton(pane)!.click()
  if (shared && 'connect' in shared) shared.connect()
  await pass()
  expect(menuText(pane)).toContain('Connecting to the AI')
  const launches = world.waits.filter(wait => wait.what === 'start')
  expect(launches).toHaveLength(1)
  world.holding = null
  launches[0].answer(false)
  await pass()
  expect(menuText(pane)).toContain('Could not connect')
  jest.spyOn(FakeAcpClient.prototype, 'authState').mockResolvedValueOnce('unauthenticated')
  checkButton(pane)!.click()
  await pass()
  expect(menuText(pane)).toContain('Waiting for sign-in')
  expect(pane.view['screen']!.composer.draft).toEqual(draft)
  expect(calls).toEqual([])
})

test('checking in one tab and switching during launch leaves the other conversation alone', async () => {
  const pane = await open()
  await history(pane, 'row:a')
  writeCommand(pane, '/')
  world.holding = 'connect'
  checkButton(pane)!.click()
  await pass()
  world.holding = null
  await history(pane, 'row:b')
  writeCommand(pane, '/')
  world.waits.find(wait => wait.what === 'start')!.answer(true)
  await pass()
  expect(world.processes).toHaveLength(1)
  announce(world.processes[0])
  await pass()
  expect(pane.view['conversation']?.sessionId).toBe('past-b')
  expect(menuText(pane)).not.toContain('Check a branch')
  expect(checkButton(pane)).toBeTruthy()
  expect(calls).toEqual([])
})

test('a Bot checks without sending, then sends only the completed command once', async () => {
  world.openPane(true)
  await pass()
  const pane = world.pane!
  expect(ACTIONS.new(world, pane)).not.toBeNull()
  await pass()
  writeCommand(pane, '/')
  await pass()
  expect(world.processes).toHaveLength(0)
  checkButton(pane)!.click()
  await pass()
  expect(world.processes).toHaveLength(1)
  announce(world.processes[0])
  await pass()
  enterCommand(pane)
  expect(pane.input!.value).toBe('/review ')
  expect(calls).toEqual([])
  enterCommand(pane)
  await pass()
  expect(world.processes[0].prompts).toEqual([[{ type: 'text', text: '/review' }]])
})

test.each(['history', 'bot'])('explicit %s launch reports progress, failure and sign-in without sending the draft', async source => {
  world.canRead = false
  let reject!: (error: Error) => void
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
  world.openPane(source === 'bot')
  await pass()
  const pane = world.pane!
  if (source === 'bot') pane.startBotChat()
  else await history(pane, 'row:a')
  await pass()
  expect(world.processes).toHaveLength(1)
  const note = { kind: 'note', name: 'Draft', path: 'Draft.md' } as const
  pane.view['screen']!.composer.restore({ text: '', attachments: [note] })
  writeCommand(pane, '/re')
  expect(menuText(pane)).toContain('Connecting to the AI')
  reject(new Error('offline'))
  await pass()
  expect(menuText(pane)).toContain('Could not connect')
  jest.spyOn(FakeAcpClient.prototype, 'authState').mockResolvedValueOnce('unauthenticated')
  checkButton(pane)!.click()
  await pass()
  expect(menuText(pane)).toContain('Waiting for sign-in')
  expect(pane.view['screen']!.composer.draft).toEqual({ text: '/re', attachments: [note] })
  expect(world.processes.flatMap(agent => [...agent.prompts, ...agent.steered])).toEqual([])
})

test('restoring the last Bot tab and refreshing its list do not replay missing history', async () => {
  world.canRead = false
  world.reopenBotThread()
  world.openPane(true)
  await pass()
  const pane = world.pane!
  expect(pane.shown).toBe('bot-run')
  expect(world.processes).toHaveLength(0)
  pane.settingsChanged()
  await pass()
  expect(world.processes).toHaveLength(0)
  writeCommand(pane, '/re')
  expect(checkButton(pane)).toBeTruthy()
  world.reload()
  await pass()
  expect(world.pane!.shown).toBe('bot-run')
  expect(world.processes).toHaveLength(0)
  expect(calls).toEqual([])
})

test('restoring the sidebar and refreshing the list do not replay missing history', async () => {
  const pane = await open()
  await history(pane, 'row:b')
  writeCommand(pane, '/')
  world.canRead = false
  world.reload()
  await pass()
  expect(world.pane!.view['conversation']?.sessionId).toBe('past-b')
  expect(world.processes).toHaveLength(0)
  await world.pane!.view['list']!.refresh()
  await pass()
  expect(world.processes).toHaveLength(0)
  expect(calls).toEqual([])
})

test('a command submitted while the check is starting uses that connection only once', async () => {
  const pane = await open()
  await history(pane, 'row:a')
  writeCommand(pane, '/')
  world.holding = 'connect'
  checkButton(pane)!.click()
  await pass()
  writeCommand(pane, '/review main')
  enterCommand(pane)
  await pass()
  world.holding = null
  expect(world.waits.map(wait => wait.what)).toEqual(['start'])
  world.waits[0].answer(true)
  await pass()
  expect(world.processes).toHaveLength(1)
  expect(world.processes[0].prompts).toEqual([[{ type: 'text', text: '/review main' }]])
})

test.each(['failed', 'sign-in'])('a %s replay keeps the selected Bot row and its draft', async state => {
  world.canRead = false
  world.openPane(true)
  await pass()
  const pane = world.pane!
  if (state === 'failed') jest.spyOn(FakeAcpClient.prototype, 'start').mockRejectedValueOnce(new Error('offline'))
  else jest.spyOn(FakeAcpClient.prototype, 'authState').mockResolvedValueOnce('unauthenticated')
  const row = () => pane.list.querySelector<HTMLButtonElement>('.bot-view__chat[title="past-bot"]')
  await pane.fromHistory('past-bot')
  await pass()
  writeCommand(pane, '/review')
  expect(menuText(pane)).toContain(state === 'failed' ? 'Could not connect' : 'Waiting for sign-in')
  expect(row()?.getAttribute('aria-current')).toBe('true')
  expect(pane.shown).toBe('bot-run')
  expect(pane.input!.value).toBe('/review')
  expect(world.processes.flatMap(agent => [...agent.prompts, ...agent.steered])).toEqual([])
})

test('a connection check leaves held and unconfirmed messages in the same chat without sending', async () => {
  const pane = await open()
  await history(pane, 'row:a')
  pane.view['conversation']!.showEvents([], undefined, false, [
    { id: 'one', attempt: 1, intent: 'stopped', evidence: 'queued', text: '/review main' },
    { id: 'two', attempt: 1, intent: 'stopped', evidence: 'unknown', text: '/compact' },
  ])
  await pass()
  writeCommand(pane, '/')
  checkButton(pane)!.click()
  await pass()
  expect(world.processes).toHaveLength(1)
  expect(world.processes[0].prompts).toEqual([])
  expect(world.processes[0].steered).toEqual([])
  expect(pane.view['conversation']?.queue).toMatchObject([
    { text: '/review main', isHeld: true },
    { text: '/compact', isHeld: true, deliveryWarning: expect.stringMatching(/duplicate/i) },
  ])
  expect(pane.input!.value).toBe('/')
})

test.each(['new', 'history', 'bot'])('checking commands in a %s chat leads to the sign-in card without sending', async source => {
  world.isNarrow = true
  if (source === 'bot') world.reopenBotThread()
  world.openPane(source === 'bot')
  await pass()
  const pane = world.pane!
  if (source === 'new') pane.view.openNew({ host: 'claude' })
  if (source === 'history') await history(pane, 'row:a')
  await pass()
  jest.spyOn(FakeAcpClient.prototype, 'authState').mockImplementationOnce(async function (this: FakeAcpClient) {
    this.signInMethods = [{ id: 'browser', name: 'In the browser' }]
    return 'unauthenticated'
  })
  const signIn = jest.spyOn(FakeAcpClient.prototype, 'signIn')
  writeCommand(pane, '/')
  expect(world.processes).toHaveLength(0)
  checkButton(pane)!.click()
  await pass()
  const button = pane.find<HTMLButtonElement>('.ai-chat__end .is-sign-in .mod-cta')
  expect(button?.textContent).toBe('Sign in')
  expect(menuText(pane)).toContain('Close this list with ×')
  pane.find('.ai-chat__slash-close')!.click()
  expect(menuText(pane)).toBeUndefined()
  button!.click()
  await pass()
  expect(signIn).toHaveBeenCalledTimes(1)
  expect(pane.view['screen']!.composer['options'].connection?.kind).toBe('connected')
  expect(pane.find('.is-sign-in')).toBeUndefined()
  expect(pane.input!.value).toBe('/')
  expect(world.processes.flatMap(agent => [...agent.prompts, ...agent.steered])).toEqual([])
})

test.each(['opening', 'replying', 'bot', 'disabled', 'stopped', 'another tab'])('a connection check keeps the unsent text once after %s', async when => {
  world.openPane(when === 'bot')
  await pass()
  const pane = world.pane!
  if (when === 'bot') pane.startBotChat()
  else await history(pane, 'row:a')
  await pass()
  const opening = when !== 'replying' && when !== 'bot'
  if (opening) jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(() => new Promise(() => undefined))
  await send(pane, 'Opening words')
  if (when !== 'stopped') await send(pane, 'Waiting words')
  if (when === 'disabled') {
    world.turnOff()
    await pass()
    await world.turnOn()
  } else if (when === 'stopped') {
    world.manager!.stopRun(pane.view['chatTab']!.runId!)
  } else world.reload()
  await world.pass(1500)
  const next = world.pane!
  if (next.shown === 'list') await history(next, 'row:a')
  const previousTab = next.shown
  const start = world.processes.length
  const note = { kind: 'note', path: 'Draft.md', name: 'Draft' } as const
  const image = { kind: 'image', name: 'sample.png', data: 'AA', mimeType: 'image/png' } as const
  next.view['screen']!.composer.restore({ text: '', attachments: [image, note] })
  writeCommand(next, '/rev')
  if (when === 'another tab') world.holding = 'connect'
  checkButton(next)!.click()
  await pass()
  if (when === 'another tab') {
    world.holding = null
    await history(next, 'row:b')
    writeCommand(next, 'Other draft')
    world.waits[0].answer(true)
    await pass()
    expect(next.input!.value).toBe('Other draft')
    next.tabs.find(tab => tab.id === previousTab)!.button!.click()
    await pass()
  }
  await world.pass(1500)
  const draft = next.view['screen']!.composer.draft
  expect(draft.attachments).toEqual([image, note])
  expect(draft.text).toContain('/rev')
  expect(world.processes.slice(start).flatMap(agent => [...agent.prompts, ...agent.steered])).toEqual([])
  const words = opening ? ['Opening words'] : []
  if (when !== 'stopped') words.push('Waiting words')
  for (const text of words) {
    expect(draft.text.split(text)).toHaveLength(2)
    expect(next.view['conversation']?.queue.some(row => row.text === text)).toBe(false)
    expect([...world['storage'].values()].filter(value => JSON.stringify(value)?.includes(text))).toHaveLength(1)
  }
  if (when === 'bot') {
    expectHalfWritten(await reloadBotModule(), draft.text)
    // The picture is not kept on this device, the note is.
    expect(world.pane!.view['screen']!.composer.draft.attachments).toEqual([note])
    expect(world.processes.slice(start).flatMap(agent => [...agent.prompts, ...agent.steered])).toEqual([])
  }
})

async function namedTask() {
  const file = Object.assign(new TFile(), { path: 'Tasks/T.md', basename: 'T', stat: { mtime: 10, size: 20, ctime: 1 } })
  const manager = world.manager!
  const deps = manager['deps']
  const app = world['app']
  const find = (path: string) => path === file.path ? file : null
  Object.assign(app.vault, deps.app.vault, { getAbstractFileByPath: find, getFileByPath: find, cachedRead: async () => '' })
  Object.assign(app.metadataCache, { getFileCache: (note: unknown) => note === file
    ? { frontmatter: { taskId: '00000000-0000-4000-8000-000000000001', ai_task: true, ai_task_host: 'claude' } } : null })
  deps.app = app
  deps.listTaskNotes = () => [file]
  deps.chatOriginProvider!.getOrigin = () => ({ project: COURSE })
  const pane = await open()
  const resume = jest.spyOn(pane.view['host'], 'resumeTask').mockImplementation(async chat => {
    if (chat.taskPath !== file.path) return undefined
    const session = { prompt: '', cwd: chat.cwd, resumeSessionId: chat.sessionId }
    const prepared = await manager.prepareSessionRun(file, { host: chat.host, modelId: '', effort: 'automatic', mode: 'brainstorm', session })
    return (await manager.startPreparedRun(prepared, {})).id
  })
  const run = await manager.startRun(file, { mode: 'chat' })
  await pass()
  pane.view.openRun(run.id)
  await pass()
  await send(pane, 'First request')
  world.processes[0].reply()
  await pass()
  manager.stopRun(run.id)
  await pass()
  expect(pane.view['conversation']?.sessionId).toBeTruthy()
  calls.length = 0
  return { pane, manager, resume, file }
}

test.each(['normal', 'command', 'loading', 'second pane', 'held'])('the first %s send after checking resumes the task exactly once', async kind => {
  const { pane, manager, resume, file } = await namedTask()
  if (kind === 'held') pane.view['conversation']!.showEvents([], undefined, false, [
    { id: 'one', attempt: 1, intent: 'stopped', evidence: 'queued', text: 'Continue' },
    { id: 'two', attempt: 1, intent: 'stopped', evidence: 'queued', text: 'Later' },
  ])
  writeCommand(pane, '/')
  if (kind === 'loading') world.holding = 'connect'
  checkButton(pane)!.click()
  await pass()
  expect(resume).not.toHaveBeenCalled()
  expect(calls).toEqual([])
  let sender = pane
  if (kind === 'second pane') {
    sender = await open()
    sender.view['host'].resumeTask = pane.view['host'].resumeTask
    sender.view.openRun(pane.view['chatTab']!.runId!)
    await pass()
  }
  if (kind === 'command') {
    await pick(sender)
    announce(world.processes[1])
    await pass()
    writeCommand(sender, '/re')
    enterCommand(sender)
    expect(sender.input!.value).toBe('/review ')
    expect(resume).not.toHaveBeenCalled()
  }
  const text = kind === 'command' ? '/review main' : 'Continue'
  if (kind === 'held') sender.find('.ai-chat__queued-send')!.click()
  else await send(sender, text)
  if (kind === 'loading') {
    world.holding = null
    world.waits[0].answer(true)
  }
  await pass()
  expect(resume).toHaveBeenCalledTimes(1)
  expect(manager.getRun(sender.view['chatTab']!.runId!)?.taskPath).toBe(file.path)
  expect(world.processes.slice(1).flatMap(agent => agent.messages)).toEqual([text])
  if (kind === 'command') expect(calls.at(-1)).toBe('prompt opus/high')
  world.processes.at(-1)!.reply()
  await pass()
  await send(sender, 'Next')
  expect(resume).toHaveBeenCalledTimes(1)
  expect(world.processes.slice(1).flatMap(agent => agent.messages)).toEqual([text, 'Next'])
  if (kind === 'held') expect(sender.view['conversation']?.queue.map(row => row.text)).toEqual(['Later'])
})

test.each(['denied', 'agent failed', 'model refused'])('a task that cannot resume after checking returns the message (%s)', async reason => {
  const { pane, manager, resume, file } = await namedTask()
  writeCommand(pane, '/')
  checkButton(pane)!.click()
  await pass()
  const stop = jest.spyOn(pane.view['host'], 'stop')
  if (reason === 'denied') resume.mockResolvedValueOnce(null)
  if (reason === 'agent failed') jest.spyOn(FakeAcpClient.prototype, 'start').mockRejectedValueOnce(new Error('offline'))
  if (reason === 'model refused') {
    await pick(pane)
    jest.spyOn(FakeAcpClient.prototype, 'setConfigOption').mockRejectedValueOnce(new Error('unavailable'))
  }
  await send(pane, 'Return this message')
  expect(pane.input!.value).toBe('Return this message')
  expect(world.processes.slice(1).flatMap(agent => agent.prompts)).toEqual([])
  expect(manager.getActiveRunForTask(file.path)).toBeUndefined()
  if (reason !== 'denied') expect(stop).toHaveBeenCalledWith(expect.objectContaining({ taskPath: file.path }))
})

test.each(['plan', 'bypassPermissions'])('the checked permission %s is verified before a task send', async mode => {
  saysMode = false
  const { pane, manager, file } = await namedTask()
  const resume = FakeAcpClient.prototype.resumeSession
  jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockImplementation(async function (this: FakeAcpClient, id) {
    const result = await resume.call(this, id)
    this.configOptions.push({
      id: 'mode', name: 'Mode', type: 'select', category: 'mode', currentValue: 'default',
      options: ['default', 'plan', 'bypassPermissions'].map(value => ({ value, name: value })),
    })
    this.events.onConfig?.(this.configOptions)
    return result
  })
  writeCommand(pane, '/')
  checkButton(pane)!.click()
  await pass()
  await pane.view['conversation']!.setOption('mode', mode)
  calls.length = 0
  await send(pane, 'Keep the selected permissions')
  if (mode === 'plan') {
    expect(calls).toEqual(['mode=plan', 'prompt sonnet/low/plan'])
  } else {
    expect(calls).toEqual([])
    expect(manager.getActiveRunForTask(file.path)).toBeUndefined()
    expect(pane.input!.value).toBe('Keep the selected permissions')
  }
})

test.each(['off', 'no session'])('an unavailable connection explains why instead of offering a button (%s)', async reason => {
  const pane = reason === 'off' ? await open() : await stoppedTask(true)
  if (reason === 'off') {
    await history(pane, 'row:a')
    const settings = pane.view['host'].settings() as { aiTaskEnabledHosts: readonly string[] }
    settings.aiTaskEnabledHosts = ['codex']
    pane.settingsChanged()
    await pass()
  }
  const count = world.processes.length
  writeCommand(pane, '/')
  expect(menuText(pane)).toContain(reason === 'off' ? 'This AI is turned off' : "Commands can't be listed before you send in this chat. Sending a message starts the task again.")
  expect(checkButton(pane)).toBeUndefined()
  expect(world.processes).toHaveLength(count)
})

test('a reply leaves the scrolled list and its close button in place until the commands change', async () => {
  const pane = await open()
  pane.view.openNew({ host: 'claude' })
  await pass()
  await send(pane, 'Working')
  const agent = world.processes[0]
  agent.events.onUpdate({
    sessionUpdate: 'available_commands_update',
    availableCommands: Array.from({ length: 40 }, (_, i) => ({ name: 'command-' + i, description: '' })),
  })
  writeCommand(pane, '/')
  await pass()
  const close = pane.find('.ai-chat__slash-close')
  const list = pane.find('.ai-chat__slash-list')!
  list.scrollTop = 200
  agent.say('Another word')
  await pass()
  expect(pane.find('.ai-chat__slash-list')?.scrollTop).toBe(200)
  expect(pane.find('.ai-chat__slash-list') === list).toBe(true)
  expect(pane.find('.ai-chat__slash-close') === close).toBe(true)
  announce(agent)
  await pass()
  expect(menuText(pane)).toContain('Check a branch')
  expect(menuText(pane)).not.toContain('command-1')
})

test('a restored Bot chat without a transcript offers to read it again, with no list to go back to, without starting the AI', async () => {
  world.canRead = false
  world.reopenBotThread()
  world.openPane(true)
  await pass()
  const pane = world.pane!
  const buttons = Array.from(pane.el.querySelectorAll('button')).map(button => button.textContent)
  expect(buttons).toContain('Read again')
  expect(buttons).not.toContain('Back to the list')
  expect(world.processes).toHaveLength(0)
})

test('clicking the same slash opens the list again only after leaving sign-in', async () => {
  const pane = await open()
  await history(pane, 'row:a')
  jest.spyOn(FakeAcpClient.prototype, 'authState').mockImplementationOnce(async function (this: FakeAcpClient) {
    this.signInMethods = [{ id: 'browser', name: 'In the browser' }]
    return 'unauthenticated'
  })
  writeCommand(pane, '/')
  checkButton(pane)!.click()
  await pass()
  pane.find('.ai-chat__slash-close')!.click()
  pane.input!.click()
  expect(menuText(pane)).toBeUndefined()
  pane.find('.is-sign-in .mod-cta')!.click()
  await pass()
  announce(world.processes.at(-1)!)
  await pass()
  pane.input!.click()
  expect(menuText(pane)).toContain('Check a branch')
  pane.find('.ai-chat__slash-close')!.click()
  pane.input!.click()
  expect(menuText(pane)).toBeUndefined()
  expect(calls).toEqual([])
})

test('a failed connection check gives the draft submitted while waiting back to the input', async () => {
  const pane = await open()
  await history(pane, 'row:a')
  writeCommand(pane, '/')
  world.holding = 'connect'
  checkButton(pane)!.click()
  await pass()
  await send(pane, 'Keep this text')
  world.holding = null
  world.waits.find(wait => wait.what === 'start')!.answer(false)
  await pass()
  expect(pane.input!.value).toBe('Keep this text')
  expect(pane.view['chatTab']!.resuming).toBeUndefined()
  expect(calls).toEqual([])
})

test.each([
  ['cursor', '--force', true],
  ['cursor', '--force', false],
  ['antigravity', '--dangerously-skip-permissions', true],
  ['antigravity', '--dangerously-skip-permissions', false],
] as const)('%s resumes a task launched with %s without reapplying it (check first: %s)', async (host, flag, check) => {
  world.manager?.dispose()
  world = new World([host])
  world.canRead = true
  const file = Object.assign(new TFile(), { path: 'Tasks/T.md', basename: 'T', stat: { mtime: 10, size: 20, ctime: 1 } })
  const manager = world.manager!
  const deps = manager['deps']
  const app = world['app']
  const find = (path: string) => path === file.path ? file : null
  Object.assign(app.vault, deps.app.vault, { getAbstractFileByPath: find, getFileByPath: find, cachedRead: async () => '' })
  Object.assign(app.metadataCache, { getFileCache: (note: unknown) => note === file
    ? { frontmatter: { taskId: '00000000-0000-4000-8000-000000000001', ai_task: true, ai_task_host: host, ai_task_args: flag } } : null })
  deps.app = app
  deps.listTaskNotes = () => [file]
  deps.chatOriginProvider!.getOrigin = () => ({ project: COURSE })
  const conversations = jest.spyOn(deps.chat!, 'createConversation')
  const pane = await open()
  const resume = jest.spyOn(pane.view['host'], 'resumeTask').mockImplementation(async chat => {
    if (chat.taskPath !== file.path) return undefined
    const session = { prompt: '', cwd: chat.cwd, resumeSessionId: chat.sessionId }
    const prepared = await manager.prepareSessionRun(file, { host: chat.host, modelId: '', effort: 'automatic', mode: 'brainstorm', session })
    return (await manager.startPreparedRun(prepared, {})).id
  })
  const run = await manager.startRun(file, { mode: 'chat', allowSkipPermissions: true })
  await pass()
  pane.view.openRun(run.id)
  await pass()
  await send(pane, 'First request')
  world.processes[0].reply()
  await pass()
  manager.stopRun(run.id)
  await pass()
  expect(pane.view['conversation']?.sessionId).toBeTruthy()
  if (check) {
    writeCommand(pane, '/')
    checkButton(pane)!.click()
    await pass()
    expect(resume).not.toHaveBeenCalled()
    expect(world.processes.slice(1).flatMap(agent => agent.messages)).toEqual([])
  }
  await send(pane, '/review main')
  expect(resume).toHaveBeenCalledTimes(1)
  expect(conversations.mock.calls.map(([options]) => options.allowsEverything)).toEqual(check ? [true, false, false] : [true, false])
  expect(world.processes.slice(1).flatMap(agent => agent.messages)).toEqual(['/review main'])
  expect(manager.getActiveRunForTask(file.path)?.id).toBe(pane.view['chatTab']!.runId)
})

test.each(['missing', 'replaced', 'no longer an AI task'])('an unavailable task does not promise a restart (%s)', async reason => {
  const pane = await stoppedTask(true)
  const app = pane.view['host'].app
  if (reason === 'missing') jest.spyOn(app.vault, 'getFileByPath').mockReturnValue(null)
  else Object.assign(app.metadataCache, { getFileCache: () => ({ frontmatter: {
    ai_task: reason === 'replaced',
    taskId: reason === 'replaced' ? '00000000-0000-4000-8000-000000000002' : '00000000-0000-4000-8000-000000000001',
  } }) })
  writeCommand(pane, '/')
  expect(menuText(pane)).toContain("This chat can't be continued. Start a new chat.")
  expect(checkButton(pane)).toBeUndefined()
  expect(pane.view['screen']!.composer['options'].connection).toEqual({ kind: 'disconnected', reason: 'noSession' })
})

test.each(['history', 'bot'])('permission and slash buttons share one connection and send nothing on %s', async source => {
  saysMode = false
  world.openPane(source === 'bot')
  await pass()
  const pane = world.pane!
  if (source === 'bot') expect(ACTIONS.new(world, pane)).not.toBeNull()
  else await history(pane, 'row:a')
  await pass()
  const image = { kind: 'image', name: 'sample.png', data: 'AA', mimeType: 'image/png' } as const
  pane.view['screen']!.composer.restore({ text: '/re', attachments: [image] })
  writeCommand(pane, '/re')
  await pass()
  const slash = checkButton(pane)!
  const mode = pane.find<HTMLButtonElement>('.ai-chat-mode__trigger')
  expect(mode?.textContent).toBe('Auto')
  mode!.click()
  expect(world.processes).toHaveLength(0)
  const connect = document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions button')!
  connect.click()
  slash.click()
  connect.click()
  await pass()
  expect(world.processes).toHaveLength(1)
  expect(world.processes[0].prompts).toEqual([])
  expect(world.processes[0].steered).toEqual([])
  expect(pane.view['screen']!.composer.draft).toEqual({ text: '/re', attachments: [image] })
  expect(pane.find('.ai-chat-mode__trigger')?.textContent).toBe('Permissions: Unknown')
})

test('checking permissions shows retry and sign-in guidance without covering the card or submitting a draft', async () => {
  saysMode = false
  world.isNarrow = true
  const pane = await open()
  await history(pane, 'row:a')
  writeCommand(pane, 'Keep this draft')
  const mode = () => pane.find<HTMLButtonElement>('.ai-chat-mode__trigger')!
  const connect = () => {
    mode().click()
    document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions button')!.click()
  }
  world.holding = 'connect'
  connect()
  await pass()
  expect(mode().textContent).toBe('Permissions: Connecting…')
  world.holding = null
  world.waits.find(wait => wait.what === 'start')!.answer(false)
  await pass()
  expect(mode().textContent).toBe('Permissions: Connection failed')
  jest.spyOn(FakeAcpClient.prototype, 'authState').mockImplementationOnce(async function (this: FakeAcpClient) {
    this.signInMethods = [{ id: 'browser', name: 'In the browser' }]
    return 'unauthenticated'
  })
  const signIn = jest.spyOn(FakeAcpClient.prototype, 'signIn')
  connect()
  await pass()
  expect(mode().textContent).toBe('Permissions: Waiting for sign-in')
  expect(pane.find('.ai-chat-mode__hint')?.textContent).toContain('end of the chat')
  expect(document.querySelector('.ai-chat-mode')).toBeNull()
  pane.find('.ai-chat__end .is-sign-in .mod-cta')!.click()
  await pass()
  expect(signIn).toHaveBeenCalledTimes(1)
  expect(pane.input!.value).toBe('Keep this draft')
  expect(mode().textContent).toBe('Permissions: Unknown')
  expect(world.processes.flatMap(agent => [...agent.prompts, ...agent.steered])).toEqual([])
})

test('a full-access confirmation belongs to the open tab and cannot grant permissions in a second pane', async () => {
  saysMode = false
  const first = await open()
  await history(first, 'row:a')
  const second = await open()
  await history(second, 'row:b')
  for (const pane of [first, second]) {
    pane.find('.ai-chat-mode__trigger')!.click()
    document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions button')!.click()
    await pass()
    const agent = world.processes.at(-1)!
    agent.configOptions.push({
      id: 'mode', category: 'mode', type: 'select', name: 'Mode', currentValue: 'default',
      options: [{ name: 'Manual', value: 'default' }, { name: 'Bypass permissions', value: 'bypassPermissions' }],
    })
    agent.events.onConfig?.(agent.configOptions)
    await pass()
    expect(pane.find('.ai-chat-mode__trigger')!.textContent).toBe('Manual')
  }
  const confirm = () => {
    first.find('.ai-chat-mode__trigger')!.click()
    document.querySelector<HTMLButtonElement>('.ai-chat-mode__row[aria-pressed="false"]')!.click()
    return document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-warning')!
  }
  const tab = first.shown
  const stale = confirm()
  expect(ACTIONS.new(world, first)).not.toBeNull()
  await pass()
  expect(first.shown).not.toBe(tab)
  stale.click()
  await pass()
  expect(calls).toEqual([])
  first.tabs.find(each => each.id === tab)!.button!.click()
  await pass()
  confirm().click()
  await pass()
  expect(calls).toEqual(['mode=bypassPermissions'])
  expect(first.find('.ai-chat-mode__trigger')!.textContent).toBe('Bypass permissions')
  expect(second.find('.ai-chat-mode__trigger')!.textContent).toBe('Manual')
  expect(world.processes.flatMap(agent => agent.prompts)).toEqual([])
})

test('a past chat offers a permission change before it is connected, and none while it is or after that failed', async () => {
  const pane = await open()
  await history(pane, 'row:a')
  const check = (status: string, canConnect: boolean) => {
    writeCommand(pane, '/mode')
    expect(Array.from(pane.view.contentEl.querySelectorAll('.ai-chat__slash-row'), row => row.textContent)).not.toContain('Mode')
    writeCommand(pane, '')
    const button = pane.find<HTMLButtonElement>('.ai-chat-mode__trigger')!
    expect(button.textContent).toBe(status)
    button.click()
    expect(document.querySelectorAll('.ai-chat-mode__row')).toHaveLength(status === 'Auto' ? 3 : 0)
    const connect = document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions button')
    expect(!!connect).toBe(canConnect)
    connect?.click()
  }
  world.holding = 'connect'
  check('Auto', true)
  await pass()
  check('Permissions: Connecting…', false)
  world.holding = null
  world.waits.find(wait => wait.what === 'start')!.answer(false)
  await pass()
  jest.spyOn(FakeAcpClient.prototype, 'authState').mockResolvedValueOnce('unauthenticated')
  check('Permissions: Connection failed', true)
  await pass()
  check('Permissions: Waiting for sign-in', false)
  expect(calls).toEqual([])
})

test.each(['model', 'thought_level', 'refused', 'mismatch', 'disconnect', 'stop', 'another tab', 'close', 'off'])(
  'a checked task waits for settings before restarting (%s)', async action => {
    const { pane, manager, resume, file } = await namedTask()
    pane.find('.ai-chat-mode__trigger')!.click()
    document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions button')!.click()
    await pass()
    const id = pane.shown
    const preview = world.processes[1]
    jest.mocked(Notice).mockClear()
    const set = preview.setConfigOption.bind(preview)
    let finish!: () => void
    const waiting = new Promise<void>(resolve => { finish = resolve })
    const delayed = action === 'thought_level' ? 'thought_level' : 'model'
    preview.setConfigOption = jest.fn(async (option: string, value: string) => {
      if (option === delayed) await waiting
      if (action === 'refused') throw new AcpRequestError(-32602, 'Unavailable')
      if (action !== 'mismatch') await set(option, value)
    })
    await pick(pane)
    expect(preview.setConfigOption).toHaveBeenCalledWith(delayed, delayed === 'model' ? 'opus' : 'high', expect.any(Function))
    await send(pane, 'Keep this draft')
    if (action === 'model' || action === 'thought_level') {
      expect(resume).not.toHaveBeenCalled()
      expect(manager.getActiveRunForTask(file.path)).toBeUndefined()
      expect(pane.el.textContent).toContain('Keep this draft')
      await send(pane, 'Keep the second draft')
      expect(pane.input!.value).toBe('Keep the second draft')
    }
    if (action === 'stop') {
      await world.pass(30000)
      expect(pane.el.textContent).toContain('Pending')
      pane.find('.ai-chat__send[aria-label="Stop"]')!.click()
    }
    if (action === 'disconnect') preview.die()
    if (action === 'another tab') await history(pane, 'row:b')
    if (action === 'off') world.turnOff()
    if (action === 'close') {
      pane.tabs.find(tab => tab.id === id)!.close!.click()
      await pass()
      expect(ACTIONS.yes(world, pane)).not.toBeNull()
    }
    await pass()
    finish()
    await pass()
    expect(preview.prompts).toEqual([])
    if (action === 'model' || action === 'thought_level') {
      expect(resume).toHaveBeenCalledTimes(1)
      expect(calls.slice(-3)).toEqual(expected)
      expect(pane.input!.value).toBe('Keep the second draft')
      expect(world.processes.slice(1).flatMap(agent => agent.messages)).toEqual(['Keep this draft'])
      return
    }
    expect(resume).not.toHaveBeenCalled()
    expect(world.processes.slice(1).flatMap(agent => agent.prompts)).toEqual([])
    if (['refused', 'mismatch', 'disconnect'].includes(action)) {
      expect(Notice).toHaveBeenCalledWith(expect.stringContaining('Settings · Could not confirm the result.'))
    }
    expect(Notice).not.toHaveBeenCalledWith(expect.stringContaining('The task could not be started again'))
    if (action === 'another tab') {
      expect(pane.input!.value).toBe('')
      pane.tabs.find(tab => tab.id === id)!.button!.click()
      await pass()
    }
    if (action === 'off' || action === 'close') {
      expect([...world['storage'].values()].some(value => JSON.stringify(value)?.includes('Keep this draft'))).toBe(true)
    } else expect(pane.input!.value).toBe('Keep this draft')
  },
)

test.each([
  ['aiOff', 'This AI is turned off. Choose an enabled AI.'],
  ['startsTask', "Permissions can't be checked before you send in this chat. Sending a message starts the task again."],
  ['noSession', "This chat can't be continued. Start a new chat."],
])('the permissions dialog explains %s without offering a connection', async (reason, text) => {
  const pane = reason === 'aiOff' ? await open() : await stoppedTask(true)
  if (reason === 'aiOff') {
    await history(pane, 'row:a')
    Object.assign(pane.view['host'].settings(), { aiTaskEnabledHosts: ['codex'] })
    pane.settingsChanged()
    await pass()
  } else if (reason === 'noSession') {
    jest.spyOn(pane.view['host'].app.vault, 'getFileByPath').mockReturnValue(null)
  }
  const before = world.processes.length
  const trigger = pane.find('.ai-chat-mode__trigger')!
  trigger.click()
  const dialog = document.querySelector<HTMLElement>('.ai-chat-mode')
  expect(dialog?.textContent).toContain(text)
  expect(dialog!.querySelector('.ai-chat-mode__actions, .ai-chat-mode__row')).toBeNull()
  expect(document.activeElement).toBe(dialog!.querySelector('button'))
  dialog!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(document.activeElement).toBe(trigger)
  expect(world.processes).toHaveLength(before)
  expect(calls).toEqual([])
})

const fullAccess = 'bypassPermissions'
const unconfirmedPermission = 'Permissions: Unconfirmed — select again'
const permissionButton = (pane: Pane) => pane.find('.ai-chat-mode__trigger')!

async function choosePermission(pane: Pane, value: string) {
  permissionButton(pane).click()
  const rows = Array.from(document.querySelectorAll<HTMLButtonElement>('.ai-chat-mode__row'))
  rows.find(row => row.textContent?.startsWith(value))!.click()
  if (value === fullAccess) {
    const allow = document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-warning')
    expect(allow?.textContent).toBe('Allow everything')
    allow!.click()
  }
  await pass()
  expect(permissionButton(pane).textContent).toBe(value)
}

async function checkedPermission(value = fullAccess) {
  saysMode = false
  const task = await namedTask()
  const load = FakeAcpClient.prototype.resumeSession
  jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockImplementation(async function (this: FakeAcpClient, id) {
    const result = await load.call(this, id)
    this.configOptions.push({
      id: 'mode', name: 'Mode', type: 'select', category: 'mode', currentValue: value === 'default' ? 'auto' : 'default',
      options: ['default', 'plan', 'auto', 'acceptEdits', fullAccess].map(mode => ({ name: mode, value: mode })),
    })
    this.events.onConfig?.(this.configOptions)
    return result
  })
  permissionButton(task.pane).click()
  document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions button')!.click()
  await pass()
  await choosePermission(task.pane, value)
  const set = jest.mocked(FakeAcpClient.prototype.setConfigOption)
  set.mockClear()
  calls.length = 0
  return { ...task, set }
}

test.each([
  [fullAccess, 'refused'], [fullAccess, 'mismatch'], [fullAccess, 'disconnected'], [fullAccess, 'sign-in'],
  [fullAccess, 'exception'], [fullAccess, 'empty'], ['auto', 'refused'], ['acceptEdits', 'mismatch'],
])('a failed restart requires a fresh pick of the same permission (%s, %s)', async (value, reason) => {
  const { pane, resume, set } = await checkedPermission(value)
  if (reason === 'exception') resume.mockRejectedValueOnce(new Error('No restart'))
  if (reason === 'empty') resume.mockResolvedValueOnce(undefined)
  if (reason === 'sign-in') jest.spyOn(FakeAcpClient.prototype, 'authState').mockResolvedValueOnce('unauthenticated')
  if (reason === 'refused') set.mockRejectedValueOnce(new AcpRequestError(-32602, 'Refused'))
  if (reason === 'mismatch') set.mockResolvedValueOnce(undefined)
  if (reason === 'disconnected') set.mockImplementationOnce(async function (this: FakeAcpClient) { this.die() })
  await send(pane, 'Try this')
  expect(pane.input!.value).toBe('Try this')
  const label = permissionButton(pane).textContent
  const requests = set.mock.calls.length
  expect(requests).toBe(['refused', 'mismatch', 'disconnected'].includes(reason) ? 1 : 0)
  await send(pane, 'Try this')
  expect(set).toHaveBeenCalledTimes(requests)
  expect(world.processes.slice(1).flatMap(agent => agent.messages)).toEqual([])
  expect(pane.input!.value).toBe('Try this')
  expect(label).toBe(unconfirmedPermission)
  await choosePermission(pane, value)
  await send(pane, 'Try this')
  expect(set.mock.calls.slice(requests).map(([id, mode]) => [id, mode])).toEqual([['mode', value], ['mode', value]])
  expect(world.processes.slice(1).flatMap(agent => agent.messages)).toEqual(['Try this'])
  expect(calls.at(-1)).toBe('prompt sonnet/low/' + value)
})

test.each(['stop', 'another tab', 'cancel close', 'close pane'])('cancelling a checked send revokes full access (%s)', async action => {
  const task = await checkedPermission()
  let { pane } = task
  const id = pane.shown
  const preview = world.processes[1]
  const set = preview.setConfigOption.bind(preview)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  preview.setConfigOption = async (key, value) => {
    await pending
    await set(key, value)
  }
  await pick(pane)
  await send(pane, 'Keep me')
  if (action === 'stop') pane.find('.ai-chat__send[aria-label="Stop"]')!.click()
  if (action === 'another tab') await history(pane, 'row:b')
  if (action === 'cancel close') {
    pane.tabs.find(tab => tab.id === id)!.close!.click()
    await pass()
    expect(ACTIONS.no(world, pane)).not.toBeNull()
  }
  if (action === 'close pane') world.closePane()
  await pass()
  release()
  await pass()
  if (action === 'another tab') pane.tabs.find(tab => tab.id === id)!.button!.click()
  if (action === 'close pane') {
    pane = await open()
    pane.view['host'].resumeTask = task.pane.view['host'].resumeTask
  }
  await pass()
  expect(task.resume).not.toHaveBeenCalled()
  expect(pane.input!.value).toBe('Keep me')
  const label = permissionButton(pane).textContent
  await send(pane, 'Keep me')
  expect(task.set.mock.calls.filter(([, value]) => value === fullAccess)).toEqual([])
  expect(world.processes.slice(1).flatMap(agent => agent.messages)).toEqual([])
  expect(label).toBe(unconfirmedPermission)
})

test('a superseded model refusal keeps the checked send waiting for the last selection', async () => {
  const { pane, resume } = await namedTask()
  permissionButton(pane).click()
  document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions button')!.click()
  await pass()
  const preview = world.processes[1]
  const set = preview.setConfigOption.bind(preview)
  let refuse!: () => void
  let accept!: () => void
  const first = new Promise<void>((_, reject) => { refuse = () => reject(new AcpRequestError(-32602, 'Refused')) })
  const last = new Promise<void>(resolve => { accept = resolve })
  preview.setConfigOption = async (id, value) => {
    if (value === 'opus') await first
    if (value === 'haiku') await last
    await set(id, value)
  }
  await pick(pane)
  await send(pane, 'Use the latest model')
  trigger(pane).click()
  document.querySelector<HTMLButtonElement>('[data-model-id="haiku"]')!.click()
  await pass()
  refuse()
  await pass()
  expect(resume).not.toHaveBeenCalled()
  expect(pane.input!.value).toBe('')
  accept()
  await pass()
  expect(resume).toHaveBeenCalledTimes(1)
  expect(calls.at(-1)).toMatch(/^prompt haiku\//)
  expect(world.processes.slice(1).flatMap(agent => agent.messages)).toEqual(['Use the latest model'])
})

test('a late permission response cannot restore full access after Stop', async () => {
  const { pane, resume, set } = await checkedPermission('auto')
  const preview = world.processes[1]
  const apply = preview.setConfigOption.bind(preview)
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  preview.setConfigOption = async (key, value) => {
    await wait
    await apply(key, value)
  }
  permissionButton(pane).click()
  const rows = Array.from(document.querySelectorAll<HTMLButtonElement>('.ai-chat-mode__row'))
  rows.find(row => row.textContent?.startsWith(fullAccess))!.click()
  document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-warning')!.click()
  await pass()
  await send(pane, 'Wait')
  pane.find('.ai-chat__send[aria-label="Stop"]')!.click()
  release()
  await pass()
  expect(resume).not.toHaveBeenCalled()
  expect(pane.input!.value).toBe('Wait')
  expect(permissionButton(pane).textContent).toBe(unconfirmedPermission)
  await send(pane, 'Wait')
  expect(set.mock.calls.filter(([, value]) => value === fullAccess)).toHaveLength(1)
  expect(world.processes.slice(1).flatMap(agent => agent.messages)).toEqual([])
})

test.each(['model change', 'reply'])('a window reload preserves the draft and the message waiting for a %s', async stage => {
  const pane = await open()
  await history(pane, 'row:a')
  await send(pane, 'First question')
  if (stage === 'model change') {
    ACTIONS.reply(world)
    await pass()
    jest.spyOn(FakeAcpClient.prototype, 'setConfigOption').mockImplementationOnce(() => new Promise(() => undefined))
    await pick(pane)
  }
  await send(pane, 'Waiting question')
  writeCommand(pane, 'Half written')
  await pass()
  const messages = () => world.processes.flatMap(agent => agent.messages)
  expect(messages()).toEqual(['First question'])
  world.reload()
  await world.pass(1500)
  const reopened = world.pane!
  if (reopened.shown === 'list') await history(reopened, 'row:a')
  const kept = [reopened.input!.value, ...reopened.view['conversation']!.queue.map(draft => draft.text),
    reopened.view['conversation']!.undelivered?.text].join(' ')
  expect(kept.split('Half written')).toHaveLength(2)
  expect(kept.split('Waiting question')).toHaveLength(2)
  expect(messages()).toEqual(['First question'])
})

async function reloadBotModule() {
  const before = world.pane!.view['drafts']
  const open = jest.spyOn(world, 'openPane').mockImplementationOnce(() => {
    jest.isolateModules(() => {
      const fresh = jest.requireActual<typeof import('../chatTabs/chatTabsWorld')>('../chatTabs/chatTabsWorld')
      world.panes.push(new fresh.Pane(world, world['host'](), true))
    })
  })
  world.reload()
  open.mockRestore()
  expect(world.pane!.view['drafts']).not.toBe(before)
  await world.pass(1500)
  return world.pane!
}

async function returnedBotMessage() {
  world.openPane(true)
  await pass()
  const pane = world.pane!
  pane.startBotChat()
  await pass()
  await send(pane, 'First question')
  await send(pane, 'Waiting question')
  world.reload()
  await world.pass(1500)
  const next = world.pane!
  writeCommand(next, '/')
  checkButton(next)!.click()
  await world.pass(1500)
  expect(next.input!.value).toBe('Waiting question\n/')
  return next
}

const storedBotDraft = () => world['storage'].get('taskchute-plus.ai-chat-drafts.v1')

/** What is half written to the Bot is in the input, and nowhere else on screen or on this device. Empty: it is gone everywhere. */
function expectHalfWritten(pane: Pane, text: string) {
  expect(pane.input!.value).toBe(text)
  const saved = world['storage'].get('taskchute-plus.bot-words.v1') as { words: { text: string; state: { kind: string } }[] } | undefined
  // One that its AI was given and said nothing of is there as well, in a row of its own.
  expect((saved?.words ?? []).filter(word => word.state.kind === 'draft').map(word => word.text)).toEqual(text ? [text] : [])
  if (!text) return
  expect(Array.from(pane.el.querySelectorAll('.ai-chat__queued-text'), el => el.textContent)).not.toContain(text)
  // In the chat it is only as often as it was sent before.
  expect(Array.from(pane.el.querySelectorAll('.ai-chat__user-text'), el => el.textContent).filter(said => said === text))
    .toHaveLength(world.processes.flatMap(agent => agent.messages).filter(message => message === text).length)
  const { runs = [] } = (world['storage'].get('taskchute-plus.ai-run-session-state.v1') ?? {}) as { runs?: { record: object }[] }
  expect(runs.flatMap(({ record }) => ['waiting', 'undelivered', 'copies'].map(kind => JSON.stringify((record as Record<string, unknown>)[kind]) ?? '')).join()).not.toContain(text)
  expect(JSON.stringify(world['storage'].get('taskchute-plus.ai-chat-recovery.v1') ?? '')).not.toContain(text)
}

test.each(['send', 'erase', 'failure'])('a returned Bot draft is not sent automatically (%s)', async action => {
  const next = await returnedBotMessage()
  expect(storedBotDraft()).toBeUndefined()
  expect(world.processes.flatMap(a => a.messages)).toEqual(['First question'])
  if (action === 'erase') writeCommand(next, '')
  else {
    if (action === 'failure') {
      world.manager!.stopRun(next.view['chatTab']!.runId!)
      await pass()
      jest.spyOn(world.manager!, 'resumeAgentSession').mockRejectedValueOnce(new Error('Offline'))
    }
    next.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    enterCommand(next)
    await pass()
    if (action === 'send') world.processes.at(-1)!.reply()
  }
  await pass()
  const again = await reloadBotModule()
  expectHalfWritten(again, action === 'failure' ? 'Waiting question\n/' : '')
  expect(storedBotDraft()).toBeUndefined()
  expect(world.processes.flatMap(a => a.messages)).toEqual(action === 'send' ? ['First question', 'Waiting question\n/'] : ['First question'])
  if (action !== 'failure') return
  // It goes out when the person sends it, once.
  again.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  enterCommand(again)
  await pass()
  world.processes.at(-1)!.reply()
  await pass()
  expect(world.processes.flatMap(a => a.messages)).toEqual(['First question', 'Waiting question\n/'])
  expectHalfWritten(await reloadBotModule(), '')
  expect(world.processes.flatMap(a => a.messages)).toEqual(['First question', 'Waiting question\n/'])
})

test('a returned Bot draft cannot appear under another Bot, creation date or chat', async () => {
  await returnedBotMessage()
  const saved = storedBotDraft()
  const original = world.bot
  for (const bot of [{ ...original, id: 'another' }, { ...original, createdAt: '2026-01-05' }]) {
    world.bot = bot
    const next = await reloadBotModule()
    expect(next.input?.value ?? '').toBe('')
    expect(storedBotDraft()).toEqual(saved)
  }
  world.bot = original
  const next = await reloadBotModule()
  next.view.openBotChat('bot-run')
  await pass()
  expect(next.shown).toBe('bot-run')
  expect(next.input!.value).toBe('')
  expect(storedBotDraft()).toEqual(saved)
})

describe.each(['plan', 'default', 'auto', 'acceptEdits', fullAccess])('retry with %s', value => {
  test.each(['restart error', 'model refusal', 'stop', 'model refusal on the new run'])('only full access expires after %s', async reason => {
    const { pane, resume, set } = await checkedPermission(value)
    let finish: (() => void) | undefined
    if (reason === 'restart error') resume.mockRejectedValueOnce(new Error('No restart'))
    else if (reason === 'model refusal on the new run') {
      await pick(pane)
      set.mockRejectedValueOnce(new AcpRequestError(-32602, 'Unavailable'))
    } else {
      const wait = new Promise<void>(resolve => { finish = resolve })
      const preview = world.processes[1]
      const apply = preview.setConfigOption.bind(preview)
      preview.setConfigOption = async (id, value) => {
        await wait
        if (reason === 'model refusal') throw new AcpRequestError(-32602, 'Unavailable')
        await apply(id, value)
      }
      await pick(pane)
    }
    await send(pane, 'Try again')
    if (reason === 'stop') pane.find('.ai-chat__send[aria-label="Stop"]')!.click()
    finish?.()
    await pass()
    expect(pane.input!.value).toBe('Try again')
    expect(world.processes.slice(1).flatMap(agent => agent.messages)).toEqual([])
    const label = permissionButton(pane).textContent
    set.mockClear()
    await send(pane, 'Try again')
    const full = value === fullAccess
    expect(label).toBe(full ? unconfirmedPermission : value)
    expect(world.processes.slice(1).flatMap(agent => agent.messages)).toEqual(full ? [] : ['Try again'])
    expect(set.mock.calls.filter(([id]) => id === 'mode').map(([, mode]) => mode)).toEqual(full ? [] : [value])
    if (full) expect(pane.input!.value).toBe('Try again')
    else expect(calls.at(-1)?.split('/').at(-1)).toBe(value)
  })
})

test('a newer permission picked in a second pane survives a failed restart', async () => {
  const { pane, resume } = await checkedPermission()
  const other = await open()
  other.view.openRun(pane.view['chatTab']!.runId!)
  await pass()
  let fail!: () => void
  resume.mockImplementationOnce(() => new Promise(resolve => { fail = () => resolve(null) }))
  await send(pane, 'Use the second choice')
  await choosePermission(other, 'auto')
  fail()
  await pass()
  expect(pane.input!.value).toBe('Use the second choice')
  expect(permissionButton(pane).textContent).toBe('auto')
  await send(pane, 'Use the second choice')
  expect(world.processes.slice(1).flatMap(agent => agent.messages)).toEqual(['Use the second choice'])
  expect(calls.at(-1)).toBe('prompt sonnet/low/auto')
})

const returnedText = 'Waiting question'
const botRows = (pane: Pane) => Array.from(pane.el.querySelectorAll('.ai-chat__queued-text, .ai-chat__user-text'))
  .filter(row => row.textContent === returnedText)

/** The rows above the input: what its AI was given and said nothing of, and what was never given. */
const rowsAbove = (pane: Pane, isUnconfirmed: boolean) =>
  Array.from(pane.el.querySelectorAll(`.ai-chat__queued${isUnconfirmed ? '.has-warning' : ':not(.has-warning)'} .ai-chat__queued-text`), el => el.textContent)

test.each(['pane', 'reload', 'crash', 'queue'])('a submitted Bot draft appears only once after %s', async action => {
  const pane = await returnedBotMessage()
  writeCommand(pane, returnedText)
  await pass()
  if (action === 'queue') {
    pane.view['conversation']!.send({ text: 'Another', attachments: [] }, 'user')
    await pass()
  }
  enterCommand(pane)
  await pass()
  const agent = world.processes.at(-1)!
  const expected = ['First question', action === 'queue' ? 'Another' : returnedText]
  expect(world.processes.flatMap(a => a.messages)).toEqual(expected)
  if (action === 'crash') {
    agent.die()
    await pass()
  }
  if (action === 'pane') {
    world.closePane()
    await pass()
    world.openPane(true)
    await pass()
  } else await reloadBotModule()
  const next = world.pane!
  expect(botRows(next)).toHaveLength(1)
  if (action !== 'pane') {
    expect(rowsAbove(next, true)).toEqual(['First question', action === 'queue' ? 'Another' : returnedText])
    expect(rowsAbove(next, false)).toEqual(action === 'queue' ? [returnedText] : [])
  }
  expect(next.input!.value).toBe('')
  if (action === 'pane') {
    agent.reply()
    await pass()
    expect(botRows(next)).toHaveLength(1)
    expect(next.input!.value).toBe('')
  }
  expect(world.processes.flatMap(a => a.messages)).toEqual(expected)
})

test.each(['start', 'sign in'])('a Bot message appears once on failure before handoff (%s)', async action => {
  await returnedBotMessage()
  const pane = await reloadBotModule()
  if (action === 'start') jest.spyOn(FakeAcpClient.prototype, 'start').mockRejectedValueOnce(new Error('offline'))
  else jest.spyOn(FakeAcpClient.prototype, 'authState').mockResolvedValueOnce('unauthenticated')
  writeCommand(pane, returnedText)
  enterCommand(pane)
  await pass()
  if (action === 'sign in') {
    expect(pane.view['conversation']!.phase.kind).toBe('signIn')
    pane.view['conversation']!.cancelSignIn()
    await pass()
  }
  expect(pane.input!.value).toBe('')
  expect(botRows(pane)).toHaveLength(1)
  await reloadBotModule()
  expect(world.processes.flatMap(a => a.messages)).toEqual(['First question'])
})

test.each(['prompt', 'queue'])('a failed Bot %s save does not replay the prompt', async action => {
  const pane = await returnedBotMessage()
  writeCommand(pane, returnedText)
  await pass()
  if (action === 'queue') {
    pane.view['conversation']!.send({ text: 'Another', attachments: [] }, 'user')
    await pass()
  }
  const before = storedBotDraft()
  expect(before).toBeUndefined()
  jest.spyOn(world.manager!['deps'].sessionState!, 'saveNow').mockReturnValue(false)
  enterCommand(pane)
  await pass()
  expect(storedBotDraft()).toEqual(before)
  expect(world.processes.flatMap(a => a.messages)).toEqual(['First question', action === 'queue' ? 'Another' : returnedText])
})

test('a returned Bot draft does not reappear while its conversation opens', async () => {
  await returnedBotMessage()
  const pane = await reloadBotModule()
  writeCommand(pane, 'Waiting question\n/')
  let ready!: () => void
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(function (this: FakeAcpClient) {
    return new Promise<void>(resolve => { ready = () => { this.isRunning = true; resolve() } })
  })
  enterCommand(pane)
  await pass()
  expect(pane.view['conversation']!.phase.kind).toBe('opening')
  expect(pane.input!.value).toBe('')
  ready()
  await pass()
  expect(world.processes.flatMap(a => a.messages)).toEqual(['First question', 'Waiting question\n/'])
})

async function botQueueAction(pane: Pane, name: string) {
  const buttons = Array.from(pane.el.querySelectorAll<HTMLButtonElement>('.ai-chat__queued button'))
  buttons.find(button => (button.textContent || button.getAttribute('aria-label')) === name)!.click()
  await pass()
}

test.each(['direct', 'automatic', 'Send now', 'stop preparing', 'Edit then send', 'Edit', 'close', 'Edit new', 'close new'])(
  'a returned Bot message is delivered only when chosen via %s', async route => {
    const pane = await returnedBotMessage()
    const chat = pane.view['conversation']!
    const agent = world.processes.at(-1)!
    if (route.endsWith(' new')) {
      writeCommand(pane, '')
      await pass()
    }
    const queued = route !== 'direct' && route !== 'stop preparing'
    if (queued) {
      chat.send({ text: 'Other', attachments: [] }, 'user')
      await pass()
    }
    let ready!: () => void
    if (route === 'stop preparing') {
      chat['deps'].instructions = () => new Promise(resolve => { ready = () => resolve(undefined) })
    }
    writeCommand(pane, returnedText)
    await pass()
    enterCommand(pane)
    await pass()
    if (route === 'stop preparing' || route === 'Send now') {
      chat.stopReply()
      await pass()
      ready?.()
      await pass()
      chat['deps'].instructions = undefined
      await botQueueAction(pane, 'Send now')
    } else if (route.startsWith('close')) {
      const active = pane.shown
      pane.tabs.find(tab => tab.id === active)!.close!.click()
      await pass()
      ACTIONS.yes(world, pane)
      await pass()
      expect(pane.tabs.map(tab => tab.id)).not.toContain(active)
    } else if (route.startsWith('Edit')) {
      await botQueueAction(pane, 'Edit')
      expect(pane.input!.value).toBe(returnedText)
      if (route === 'Edit then send') {
        agent.reply()
        await pass()
        enterCommand(pane)
        await pass()
      }
    } else if (queued) {
      agent.reply()
      await pass()
    }
    const unsent = (route.startsWith('Edit') && route !== 'Edit then send') || route.startsWith('close')
    if (!unsent) {
      agent.reply()
      await pass()
    }
    const next = await reloadBotModule()
    if (route.startsWith('close')) {
      await next.fromHistory('First question')
      await pass()
    }
    expect(world.processes.flatMap(a => a.messages).filter(text => text === returnedText)).toHaveLength(unsent ? 0 : 1)
    expectHalfWritten(next, unsent ? returnedText : '')
    // Nothing waits to go. What its AI had said nothing of when it ended is told so.
    expect(rowsAbove(next, false)).toEqual([])
    const isAnswered = !queued || route === 'automatic' || route === 'Edit then send'
    expect(rowsAbove(next, true)).toEqual(isAnswered ? ['First question'] : ['First question', 'Other'])
    expect(next.view['conversation']!.queue).toHaveLength(isAnswered ? 1 : 2)
    expect(storedBotDraft()).toBeUndefined()
  })

async function twoPastPanes(bot = false, different = false) {
  const show = async (second: boolean) => {
    world.openPane(bot)
    await pass()
    const pane = world.pane!
    if (bot) pane.view.openBotChat('bot-run')
    else await history(pane, different && second ? 'row:b' : 'row:a')
    await pass()
    return pane
  }
  return [await show(false), await show(true)]
}

async function startBoth(panes: Pane[]) {
  world.holding = 'connect'
  for (const [i, pane] of panes.entries()) {
    writeCommand(pane, '/draft' + i)
    checkButton(pane)!.click()
  }
  await pass()
  return async (success = true) => {
    world.holding = null
    for (const wait of world.waits.splice(0)) wait.answer(success)
    await pass()
  }
}

test.each(['ordinary', 'Bot', 'waiting'])('two simultaneous checks share one launch (%s)', async kind => {
  const panes = await twoPastPanes(kind === 'Bot')
  const held = kind === 'waiting'
  if (held) panes[0].view['conversation']!.showEvents([], undefined, false, [
    { id: 'paused', attempt: 1, intent: 'stopped', evidence: 'queued', text: 'Later' },
  ])
  const finish = await startBoth(panes)
  await finish()
  const drafts = panes.map(p => p.input!.value)
  const before = world.processes.flatMap(agent => agent.messages)
  await send(panes[0], 'One')
  await send(panes[1], 'Two')
  const chats = () => [...new Set(panes.map(p => p.view['conversation']!))]
  const queues = () => chats().flatMap(chat => chat.queue.map(d => d.text))
  const pending = queues()
  for (let i = 0; i < 2; i++) {
    world.processes.forEach(agent => agent.reply())
    await pass()
  }
  const measured = { starts: world.processes.length, live: world.processes.filter(a => a.isAlive).length,
    messages: world.processes.flatMap(a => a.messages), conversations: chats().length, pending, left: queues(), before, drafts }
  expect(world.manager!.getRuns().map(run => run.taskPath)).toEqual([''])
  expect(measured).toEqual({ starts: 1, live: 1, messages: ['One', 'Two'], conversations: 1,
    pending: held ? ['Later', 'Two'] : ['Two'], left: held ? ['Later'] : [], before: [], drafts: ['/draft0', '/draft1'] })
})

test.each(['failed', 'close first', 'close second', 'AI off'])('two simultaneous checks can recover from %s', async action => {
  const panes = await twoPastPanes()
  const finish = await startBoth(panes)
  const other = panes[action === 'close first' ? 1 : 0]
  if (action.startsWith('close')) {
    const closing = panes.find(p => p !== other)!
    const active = closing.shown
    closing.tabs.find(tab => tab.id === active)!.close!.click()
    await pass()
    expect(closing.tabs.some(tab => tab.id === active)).toBe(false)
  }
  if (action === 'AI off') world.turnOff()
  await finish(action !== 'failed')
  if (action === 'AI off') await world.turnOn()
  await pass()
  if (action === 'failed') {
    for (const p of panes) {
      writeCommand(p, p.input!.value)
      expect(menuText(p)).toContain('Could not connect')
    }
    await (await startBoth(panes))()
  }
  expect(other.input!.value).toBe('/draft' + panes.indexOf(other))
  if (other.view['conversation']?.phase.kind === 'ended') {
    writeCommand(other, other.input!.value)
    if (action.startsWith('close')) expect(menuText(other)).toContain('Could not connect')
    expect(checkButton(other)).toBeTruthy()
    checkButton(other)!.click()
    await pass()
  }
  expect(other.view['conversation']?.phase.kind).toBe('idle')
  expect(world.processes.filter(a => a.isAlive)).toHaveLength(1)
  expect(world.processes.flatMap(a => a.messages)).toEqual([])
})

test.each(['session', 'host', 'folder'])('two simultaneous checks separate a different %s', async difference => {
  const panes = await twoPastPanes(false, difference === 'session')
  const second = panes[1].view
  if (difference === 'host') {
    const own = world.manager!['deps'].chat!.createConversation({ host: 'codex', sessionId: 'past-a', cwd: '/vault' })
    own.showItems([])
    second['show']({ kind: 'past', chat: { host: 'codex', sessionId: 'past-a', cwd: '/vault', title: 'Other' } }, own)
  }
  const shown = second['shown']
  if (difference === 'folder' && shown?.kind === 'past') shown.chat.cwd = '/other'
  await (await startBoth(panes))()
  expect(world.processes.filter(a => a.isAlive)).toHaveLength(2)
  expect(second['conversation']).not.toBe(panes[0].view['conversation'])
  expect(world.processes.flatMap(a => a.messages)).toEqual([])
})

test.each(['sent', 'before reply', 'before handoff', 'crash', 'failure', 'erase', 'erase before handoff'])('Edit during Bot startup does not send the edited message after reload (%s)', async action => {
  world.openPane(true)
  await pass()
  const pane = world.pane!
  pane.startBotChat()
  await pass()
  await send(pane, 'First question')
  await send(pane, 'WAITS')
  await send(pane, 'SECOND')
  pane.view['conversation']!.stopReply()
  await pass()
  world.manager!.stopRun(pane.view['chatTab']!.runId!)
  await pass()
  await botQueueAction(pane, 'Edit')
  expect(pane.input!.value).toBe('WAITS')
  let finish!: () => void
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(function (this: FakeAcpClient) {
    return new Promise<void>((resolve, reject) => {
      finish = () => {
        if (action === 'failure') return reject(new Error('Offline'))
        this.isRunning = true
        resolve()
      }
    })
  })
  writeCommand(pane, '/')
  checkButton(pane)!.click()
  await pass()
  expect(pane.view['conversation']!.phase.kind).toBe('opening')
  writeCommand(pane, 'WAITS')
  enterCommand(pane)
  await pass()
  await botQueueAction(pane, 'Edit')
  expect(pane.input!.value).toBe('SECOND')
  if (action.startsWith('erase')) writeCommand(pane, '')
  const sent = action === 'sent' || action === 'erase' || action === 'before reply'
  if (sent || action === 'failure') {
    finish()
    await pass()
    if (sent && action !== 'before reply') world.processes.at(-1)!.reply()
    await pass()
  }
  const previous = World.leave
  try {
    if (action === 'crash' || action === 'erase before handoff') World.leave = 'killed'
    const next = await reloadBotModule()
    expect(world.processes.flatMap(agent => agent.messages)).toEqual(sent ? ['First question', 'WAITS'] : ['First question'])
    const queue = next.view['conversation']!.queue.map(row => row.text)
    const isAnswered = sent && action !== 'before reply'
    expect(queue).toEqual(isAnswered ? ['First question'] : ['First question', 'WAITS'])
    expect(rowsAbove(next, true)).toEqual(action === 'before reply' ? ['First question', 'WAITS'] : ['First question'])
    expect(rowsAbove(next, false)).toEqual(isAnswered || action === 'before reply' ? [] : ['WAITS'])
    expectHalfWritten(next, action.startsWith('erase') ? '' : 'SECOND')
    expect(storedBotDraft()).toBeUndefined()
  } finally {
    World.leave = previous
  }
})

const botStages = ['draft', 'opening', 'preparing', 'queued', 'handed']
const botOperations = ['close', 'stop', 'die', 'off', 'fail', 'pane', 'reload', 'crash']
const botCases = botStages.flatMap(stage => botOperations.filter(op => op !== 'fail' || stage === 'opening')
  .flatMap(op => [false, true].map(edit => ({ stage, op, edit }))))

test.each(botCases)('Bot delivery $stage $op edit=$edit', async ({ stage, op, edit }) => {
  world.openPane(true)
  await pass()
  let pane = world.pane!
  pane.startBotChat()
  await pass()
  await send(pane, 'First question')
  await send(pane, 'WAITS')
  if (edit) await send(pane, 'SECOND')
  pane.view['conversation']!.stopReply()
  await pass()
  world.manager!.stopRun(pane.view['chatTab']!.runId!)
  await pass()
  await botQueueAction(pane, 'Edit')
  expect(pane.input!.value).toBe('WAITS')
  let ready!: () => void
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(function (this: FakeAcpClient) {
    return new Promise<void>((resolve, reject) => {
      ready = () => {
        if (op === 'fail' || (op === 'die' && stage === 'opening')) return reject(new Error('Offline'))
        this.isRunning = true
        resolve()
      }
    })
  })
  writeCommand(pane, '/')
  checkButton(pane)!.click()
  await pass()
  writeCommand(pane, 'WAITS')
  const chat = pane.view['conversation']!
  let prepared: (() => void) | undefined
  if (stage === 'preparing') chat['deps'].instructions = () => new Promise(resolve => { prepared = () => resolve(undefined) })
  if (stage !== 'opening') {
    ready()
    await pass()
  }
  if (stage === 'queued') {
    chat.send({ text: 'Busy', attachments: [] }, 'user')
    await pass()
  }
  if (stage !== 'draft') {
    enterCommand(pane)
    await pass()
  }
  if (edit) await botQueueAction(pane, 'Edit')
  const count = (texts: string[], word: string) => texts.join('\n').split(word).length - 1
  const received = () => world.processes.flatMap(agent => agent.messages)
  const device = () => Object.values((storedBotDraft() ?? {}) as Record<string, string>)
  const copies = (texts: string[]) => ['WAITS', 'SECOND'].map(word => count(texts, word))
  expect(copies(device())).toEqual([0, 0])
  expect(count(received(), 'WAITS')).toBe(stage === 'handed' ? 1 : 0)
  if (stage === 'preparing') expect(prepared).toBeDefined()
  if (stage === 'queued') expect(chat.queue.some(row => row.text === 'WAITS')).toBe(true)
  const run = pane.view['chatTab']!.runId!
  const id = pane.shown
  const reopen = async () => {
    if (!pane.input || pane.shown !== id) {
      const row = pane.list.querySelector<HTMLElement>('.bot-view__chat[title="First question"]')
      if (row) row.click()
      else pane.view.openBotChat(id)
      await pass()
    }
  }
  const previous = World.leave
  try {
    if (op === 'close') {
      pane.tabs.find(tab => tab.id === id)!.close!.click()
      await pass()
      ACTIONS.yes(world, pane)
      await pass()
      expect(pane.tabs.map(tab => tab.id)).not.toContain(id)
    } else if (op === 'stop') world.manager!.stopRun(run)
    else if (op === 'die') {
      world.processes.at(-1)!.die()
      if (stage === 'opening') ready()
    } else if (op === 'fail') ready()
    else if (op === 'off') {
      world.turnOff()
      await pass()
      await world.turnOn()
    } else if (op === 'pane') {
      world.closePane()
      await pass()
      world.openPane(true)
      await pass()
      pane = world.pane!
    }
    await pass()
    if (op !== 'pane') {
      if (op === 'crash') World.leave = 'killed'
      pane = await reloadBotModule()
    }
    await reopen()
    const messages = (selector: string) => Array.from(pane.el.querySelectorAll(selector), el => el.textContent ?? '')
    const expected = copies([pane.input?.value ?? '', ...messages('.ai-chat__queued-text, .ai-chat__user-text')])
    // Given, and nothing was heard of it: a row says so until the person decides.
    const isUnconfirmed = stage === 'handed' && op !== 'pane'
    expect(rowsAbove(pane, true).filter(text => text === 'WAITS')).toHaveLength(isUnconfirmed ? 1 : 0)
    // Read back from its AI, the chat has it as well. That the text is the same does not prove which one it is.
    const isInHistory = isUnconfirmed && (op === 'close' || op === 'stop')
    if (isInHistory) {
      expect(copies(messages('.ai-chat__user-text'))[0]).toBe(1)
      expected[0]--
    }
    expect(expected[0]).toBeLessThanOrEqual(1)
    expect(expected[1]).toBeLessThanOrEqual(edit ? 1 : 0)
    expect(copies(received())).toEqual([stage === 'handed' ? 1 : 0, 0])
    if (op === 'pane') {
      if (stage === 'opening') ready()
      prepared?.()
      await pass()
    }
    for (let i = 0; i < 6; i++) {
      world.processes.forEach(agent => agent.reply())
      await pass()
      if (/WAITS|SECOND/.test(pane.input?.value ?? '')) enterCommand(pane)
      else {
        const row = Array.from(pane.el.querySelectorAll<HTMLElement>('.ai-chat__queued:not(.has-warning)'))
          .find(el => /WAITS|SECOND/.test(el.textContent ?? ''))
        if (!row) {
          const resume = pane.find<HTMLButtonElement>('.ai-chat__card.is-interrupted .mod-cta')
          if (!resume || !/WAITS|SECOND/.test(pane.view['conversation']?.undelivered?.text ?? '')) break
          resume.click()
          await pass()
          continue
        }
        const button = row.querySelector<HTMLButtonElement>('.ai-chat__queued-send') ?? row.querySelector<HTMLButtonElement>('[aria-label="Edit"]')
        if (!button) break
        button.click()
      }
      await pass()
    }
    world.processes.forEach(agent => agent.reply())
    await pass()
    expect(copies(received())).toEqual(expected)
    expect(copies(device())).toEqual([0, 0])
    expect(copies([pane.input?.value ?? '', ...messages('.ai-chat__queued-text')])).toEqual([isUnconfirmed ? 1 : 0, 0])
    // Sending the other one is what reads the chat back from its AI.
    const isRead = !isUnconfirmed || isInHistory || edit
    expect(copies(messages('.ai-chat__user-text'))).toEqual(isRead ? expected : [0, 0])
  } finally {
    World.leave = previous
  }
})

test('checking a Bot chat returns its waiting message without writing a device draft', async () => {
  const pane = await returnedBotMessage()
  expect(pane.input!.value).toBe('Waiting question\n/')
  expect(storedBotDraft()).toBeUndefined()
  expect(world.processes.flatMap(agent => agent.messages)).toEqual(['First question'])
})

const otherBotCases = ['opening', 'preparing', 'queued', 'handed'].flatMap(stage =>
  (['pane', 'quit', 'killed', 'handled'] as const).flatMap(exit => [false, true].map(second => ({ stage, exit, second }))))

test.each(otherBotCases)('Bot stopped from another pane $stage $exit second=$second', async ({ stage, exit, second }) => {
  world.openPane(true)
  await pass()
  let pane = world.pane!
  pane.startBotChat()
  await pass()
  await send(pane, 'First question')
  await send(pane, 'WAITS')
  pane.view['conversation']!.stopReply()
  await pass()
  world.manager!.stopRun(pane.view['chatTab']!.runId!)
  await pass()
  await botQueueAction(pane, 'Edit')
  expect(pane.input!.value).toBe('WAITS')
  if (stage === 'opening') jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(() => new Promise(() => {}))
  writeCommand(pane, '/')
  checkButton(pane)!.click()
  await pass()
  const chat = pane.view['conversation']!
  const id = pane.shown
  const run = pane.view['chatTab']!.runId!
  world.openPane(true)
  await pass()
  const other = world.pane!
  other.view.openBotChat(id)
  await pass()
  expect(other.view['conversation']).toBe(chat)
  if (stage === 'preparing') chat['deps'].instructions = jest.fn(() => new Promise<undefined>(() => {}))
  if (stage === 'queued') {
    chat.send({ text: 'Busy', attachments: [] }, 'user')
    await pass()
  }
  await send(pane, 'WAITS')
  if (second) await send(pane, 'SECOND')
  if (stage === 'preparing') expect(chat['deps'].instructions).toHaveBeenCalled()
  const counts = (texts: string[]) => ['WAITS', 'SECOND'].map(word => texts.join('\n').split(word).length - 1)
  const sent = () => counts(world.processes.flatMap(agent => agent.messages))
  const expected = [stage === 'handed' ? 1 : 0, 0]
  expect(sent()).toEqual(expected)
  other.tabs.find(tab => tab.id === id)!.close!.click()
  await pass()
  ACTIONS.yes(world, other)
  await pass()
  expect(world.manager!.getRun(run)).toBeUndefined()
  pane.view.openBotChat(id)
  await pass()
  const messages = (selector: string) => Array.from(pane.el.querySelectorAll(selector), el => el.textContent ?? '')
  const visible = () => [pane.input?.value ?? '', ...messages('.ai-chat__queued-text, .ai-chat__user-text')]
  const unconfirmed = () => counts(rowsAbove(pane, true).map(text => text ?? ''))
  if (stage === 'handed') {
    // Its AI's own history has it, and the row says that nothing was heard of it.
    expect(unconfirmed()).toEqual([1, 0])
    expect(counts(messages('.ai-chat__user-text'))).toEqual([1, 0])
  }
  expect(counts(visible())).toEqual([stage === 'handed' ? 2 : 1, second ? 1 : 0])
  expect(storedBotDraft()).toBeUndefined()
  world.closePane()
  const previous = World.leave
  try {
    if (exit === 'pane') {
      world.closePane()
      world.openPane(true)
      await pass()
      pane = world.pane!
    } else {
      World.leave = exit
      pane = await reloadBotModule()
    }
    if (!pane.input || pane.shown !== id) {
      pane.view.openBotChat(id)
      await pass()
    }
    expect(sent()).toEqual(expected)
    const shown = counts(visible())
    expect(unconfirmed()).toEqual([stage === 'handed' ? 1 : 0, 0])
    expect(shown[0] - unconfirmed()[0]).toBeLessThanOrEqual(1)
    expect(shown[1]).toBeLessThanOrEqual(second ? 1 : 0)
    if (stage === 'handed') {
      expect(counts(messages('.ai-chat__user-text'))).toEqual([1, 0])
      expect(pane.input?.value).not.toContain('WAITS')
    }
    if (pane.input?.value) {
      enterCommand(pane)
      await pass()
    }
    expect(sent()[0]).toBeLessThanOrEqual(1)
    expect(sent()[1]).toBeLessThanOrEqual(second ? 1 : 0)
  } finally {
    World.leave = previous
  }
})

test.each(['', 'Later', 'WAITS'])('a Bot receipt does not resend "%s"', async later => {
  const pane = await returnedBotMessage()
  writeCommand(pane, 'WAITS')
  await pass()
  jest.spyOn(world.manager!['deps'].sessionState!, 'saveNow').mockReturnValueOnce(false)
  enterCommand(pane)
  await pass()
  expect(storedBotDraft()).toBeUndefined()
  if (later) writeCommand(pane, later)
  world.processes.at(-1)!.reply()
  await pass()
  const next = await reloadBotModule()
  expectHalfWritten(next, later)
  expect(world.processes.flatMap(agent => agent.messages)).toEqual(['First question', 'WAITS'])
})

test.each([false, true])('a stopped Bot keeps the delivery warning when the pane closes, queued=%s', async second => {
  const pane = await returnedBotMessage()
  const id = pane.shown
  await send(pane, 'Busy')
  await send(pane, 'WAITS')
  const agent = world.processes.at(-1)!
  const steer = agent.steer.bind(agent)
  jest.spyOn(agent, 'steer').mockImplementationOnce(async (...args) => {
    await steer(...args)
    throw new Error('Lost acknowledgement')
  })
  await botQueueAction(pane, 'Send now')
  if (second) await send(pane, 'SECOND')
  world.manager!.stopRun(pane.view['chatTab']!.runId!)
  await pass()
  const warning = (p: Pane) => Array.from(p.el.querySelectorAll('.ai-chat__queued.has-warning'), el => el.textContent)
  // None of the three was answered.
  const given = ['First question', 'Busy', 'WAITS'].map(text => expect.stringContaining(text) as string)
  expect(warning(pane)).toEqual(given)
  world.closePane()
  world.openPane(true)
  await pass()
  const next = world.pane!
  if (next.shown !== id) next.view.openBotChat(id)
  await pass()
  expect(warning(next)).toEqual(given)
  expect(next.find('.ai-chat__queued-label')?.textContent).toBe('Delivery unconfirmed')
  expect(warning(next)[0]).toMatch(/duplicate/i)
  expect(next.input!.value).not.toContain('WAITS')
  expect(world.processes.flatMap(agent => agent.messages)).toEqual(['First question', 'Busy', 'WAITS'])
})

test.each([0, 2000, 'already connected'] as const)('both Bot panes send once after checking, gap %s', async gap => {
  world.reopenBotThread()
  world.leaveInBotThread({ id: 'held', text: 'WAITS' })
  const panes = await twoPastPanes(true)
  expect(panes.map(p => p.input?.value)).toEqual(['WAITS', ''])
  let ready!: () => void
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(function (this: FakeAcpClient) {
    return new Promise<void>(resolve => { ready = () => { this.isRunning = true; resolve() } })
  })
  await (await startBoth(panes))()
  const chat = panes[0].view['conversation']!
  expect(panes[1].view['conversation']).toBe(chat)
  expect(chat.phase.kind).toBe('opening')
  const submitted = jest.spyOn(chat, 'send')
  if (gap === 'already connected') {
    ready()
    await pass()
  }
  for (const [i, pane] of panes.entries()) {
    if (i && typeof gap === 'number') await world.pass(gap)
    writeCommand(pane, i ? 'SECOND' : 'WAITS')
    enterCommand(pane)
    if (typeof gap === 'number') expect(chat.phase.kind).toBe('opening')
  }
  if (typeof gap === 'number') {
    expect(world.processes.flatMap(p => p.messages)).toEqual([])
    ready()
  }
  await pass()
  for (let i = 0; i < 3; i++) {
    world.processes.forEach(p => p.reply())
    await pass()
  }
  expect(submitted.mock.calls.map(([draft]) => draft.text)).toEqual(['WAITS', 'SECOND'])
  expect(world.processes.flatMap(p => p.messages)).toEqual(['WAITS', 'SECOND'])
  expect(panes.map(p => p.input?.value)).toEqual(['', ''])
  expect(chat.queue).toHaveLength(0)
})

async function stopSharedBot(stage: string, stop: string, second: string, writing: boolean) {
  world.openPane(true)
  await pass()
  let a = world.pane!
  a.startBotChat()
  await pass()
  await send(a, 'First question')
  if (second) {
    await send(a, 'WAITS')
    a.view['conversation']!.stopReply()
    await pass()
    world.manager!.stopRun(a.view['chatTab']!.runId!)
    await pass()
    await botQueueAction(a, 'Edit')
    expect(a.input!.value).toBe('WAITS')
  } else {
    world.processes.at(-1)!.reply()
    await pass()
    world.reload()
    await world.pass(1500)
    a = world.pane!
  }
  if (stage === 'opening') jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(() => new Promise(() => {}))
  writeCommand(a, '/')
  checkButton(a)!.click()
  await pass()
  const chat = a.view['conversation']!
  const id = a.shown
  world.openPane(true)
  await pass()
  const b = world.pane!
  b.view.openBotChat(id)
  await pass()
  expect(b.view['conversation']).toBe(chat)
  if (stage === 'preparing') chat['deps'].instructions = jest.fn(() => new Promise<undefined>(() => {}))
  if (stage === 'queued') {
    chat.send({ text: 'Busy', attachments: [] }, 'user')
    await pass()
  }
  await send(a, 'WAITS')
  if (second === 'A' || second === 'B') await send(second === 'A' ? a : b, 'SECOND')
  if (writing) writeCommand(b, 'Writing')
  if (stage === 'opening') expect(chat.phase.kind).toBe('opening')
  if (stage === 'preparing') expect(chat['deps'].instructions).toHaveBeenCalled()
  if (stage === 'queued') expect(chat.queue.filter(d => !d.deliveryWarning).map(d => d.text)).toEqual(['WAITS', 'SECOND'])
  const run = a.view['chatTab']!.runId!
  await stopBotAt(stop, run, id, a, b)
  return { A: a, B: b, id }
}

async function stopBotAt(stop: string, run: string, id: string, a: Pane, b: Pane) {
  if (stop === 'request' || stop === 'hidden') world.manager!.stopRun(run)
  else {
    const closer = stop === 'list' ? await open() : stop === 'A' ? a : b
    if (stop === 'list') {
      const buttons = Array.from(closer.el.querySelectorAll<HTMLButtonElement>('[aria-label="Stop and close"]'))
      buttons.find(button => !button.closest('.ai-chat__tabs, .view-tabs, [role="tablist"]'))!.click()
    } else closer.tabs.find(t => t.id === id)!.close!.click()
    await pass()
    ACTIONS.yes(world, closer)
    await pass()
    if (stop === 'list') world.closePane()
  }
  await pass()
  expect(world.manager!.getRun(run)).toBeUndefined()
}

const stopOrders = ['opening', 'preparing', 'queued'].flatMap(stage =>
  ['A', 'B', 'list', 'request'].flatMap(stop => ['A', 'B'].flatMap(second =>
    ['AB', 'BA', 'B'].flatMap(order => [false, true].map(writing => ({ stage, stop, second, order, writing }))))))

test.each(stopOrders)('shared Bot $stage stop=$stop second=$second close=$order writing=$writing', async ({ stage, stop, second, order, writing }) => {
  const panes = await stopSharedBot(stage, stop, second, writing)
  expect(storedBotDraft()).toBeUndefined()
  for (const name of order) {
    const pane = name === 'A' ? panes.A : panes.B
    world.panes.splice(world.panes.indexOf(pane), 1)
    pane.close()
    await pass()
  }
  if (!world.panes.length) world.openPane(true)
  await pass()
  const next = world.pane!
  next.view.openBotChat(panes.id)
  await pass()
  const sent = () => world.processes.flatMap(agent => agent.messages).filter(text => /WAITS|SECOND|Writing/.test(text))
  expect(sent()).toEqual([])
  const visible = [next.input?.value, ...Array.from(next.el.querySelectorAll('.ai-chat__queued-text, .ai-chat__user-text'), el => el.textContent)].join('\n')
  for (const word of ['WAITS', 'SECOND', 'Writing']) expect(visible.split(word).length - 1).toBeLessThanOrEqual(1)
  if (next.input?.value) {
    const text = next.input.value
    enterCommand(next)
    await pass()
    expect(sent()).toEqual([text])
  }
  expect(storedBotDraft()).toBeUndefined()
})

test.each(['opening', 'preparing'].flatMap(stage => ['request', 'list'].map(stop => ({ stage, stop }))))(
  'shared Bot single message during $stage stopped via $stop', async ({ stage, stop }) => {
    const { id } = await stopSharedBot(stage, stop, '', false)
    while (world.panes.length) world.closePane()
    world.openPane(true)
    await pass()
    const fresh = await reloadBotModule()
    fresh.view.openBotChat(id)
    await pass()
    expectHalfWritten(fresh, 'WAITS')
    expect(world.processes.flatMap(agent => agent.messages)).toEqual(['First question'])
  },
)

test.each(['AB', 'BA'])('shared Bot opening without a second send, write on B, close %s', async order => {
  const { A, B, id } = await stopSharedBot('opening', 'A', 'none', false)
  B.view.openBotChat(id)
  await pass()
  writeCommand(B, [B.input!.value, 'Writing'].filter(Boolean).join('\n'))
  await pass()
  for (const pane of order === 'AB' ? [A, B] : [B, A]) {
    world.panes.splice(world.panes.indexOf(pane), 1)
    pane.close()
    await pass()
  }
  const before = storedBotDraft()
  world.openPane(true)
  await pass()
  const next = world.pane!
  next.view.openBotChat(id)
  await pass()
  expect([before, storedBotDraft()]).toEqual([undefined, undefined])
  expect(next.input?.value).toContain('Writing')
  expect(world.processes.flatMap(agent => agent.messages)).toEqual(['First question'])
})

test.each(['opening', 'preparing', 'queued', 'handed'].flatMap(stage =>
  (['quit', 'killed'] as const).map(exit => ({ stage, exit }))))('a single Bot pane stopped externally during $stage before $exit', async ({ stage, exit }) => {
  const pane = await returnedBotMessage()
  const id = pane.shown
  if (stage === 'opening') {
    world.manager!.stopRun(pane.view['chatTab']!.runId!)
    await pass()
    jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(() => new Promise(() => {}))
    writeCommand(pane, '/')
    checkButton(pane)!.click()
    await pass()
    expect(pane.view['conversation']!.phase.kind).toBe('opening')
  }
  if (stage === 'preparing') pane.view['conversation']!['deps'].instructions = () => new Promise<undefined>(() => {})
  if (stage === 'queued') await send(pane, 'Busy')
  await send(pane, 'WAITS')
  await send(pane, 'SECOND')
  world.manager!.stopRun(pane.view['chatTab']!.runId!)
  await pass()
  expect(storedBotDraft()).toBeUndefined()
  const previous = World.leave
  try {
    World.leave = exit
    const next = await reloadBotModule()
    next.view.openBotChat(id)
    await pass()
    // One alone is back in the input, two are rows of their own.
    expect(next.input!.value).toBe(stage === 'handed' ? 'SECOND' : '')
    expect(rowsAbove(next, false)).toEqual(stage === 'handed' ? [] : ['WAITS', 'SECOND'])
    expect(world.processes.flatMap(agent => agent.messages).filter(t => /WAITS|SECOND/.test(t))).toEqual(stage === 'handed' ? ['WAITS'] : [])
  } finally {
    World.leave = previous
  }
})

const stopSteer = ['A', 'B', 'list', 'request', 'hidden'].flatMap(stop =>
  (['pane', 'handled', 'quit', 'killed'] as const).flatMap(exit => [false, true].map(second => ({ stop, exit, second }))))

async function stopBeforeSteerAck(stop: string, second: boolean) {
  const a = await returnedBotMessage()
  const id = a.shown
  const run = a.view['chatTab']!.runId!
  writeCommand(a, '')
  await pass()
  await send(a, 'Busy')
  await send(a, 'WAITS')
  const agent = world.processes.at(-1)!
  const steer = agent.steer.bind(agent)
  jest.spyOn(agent, 'steer').mockImplementationOnce(blocks => {
    void steer(blocks, () => {})
    return new Promise(() => {})
  })
  if (stop === 'B') {
    world.openPane(true)
    await pass()
    world.pane!.view.openBotChat(id)
    await pass()
  }
  await botQueueAction(a, 'Send now')
  expect(agent.messages).toEqual(['Busy', 'WAITS'])
  if (second) await send(a, 'SECOND')
  if (stop === 'hidden') {
    a.view.openNew({ bot: world.bot.room })
    await world.pass(1500)
  }
  await stopBotAt(stop, run, id, a, world.pane!)
  return id
}

test.each(stopSteer)('Bot Send now awaiting acknowledgement stop=$stop exit=$exit second=$second', async ({ stop, exit, second }) => {
  const id = await stopBeforeSteerAck(stop, second)
  const previous = World.leave
  try {
    while (world.panes.length > 1) world.closePane()
    if (exit === 'pane') {
      world.closePane()
      world.openPane(true)
    } else {
      World.leave = exit
      await reloadBotModule()
    }
    await pass()
    const next = world.pane!
    next.view.openBotChat(id)
    await world.pass(1500)
    expect(next.input?.value).not.toContain('WAITS')
    expect(storedBotDraft()).toBeUndefined()
    expect(world.processes.flatMap(p => p.messages)).toEqual(['First question', 'Busy', 'WAITS'])
  } finally {
    World.leave = previous
  }
})

test('a hidden Bot tab does not send a waiting message when its run stops before quit', async () => {
  const pane = await returnedBotMessage()
  const id = pane.shown
  const run = pane.view['chatTab']!.runId!
  await send(pane, 'WAITS')
  await send(pane, 'SECOND')
  pane.view.openNew({ bot: world.bot.room })
  await world.pass(1500)
  expect(pane.shown).not.toBe(id)
  world.manager!.stopRun(run)
  await pass()
  const previous = World.leave
  try {
    World.leave = 'quit'
    const next = await reloadBotModule()
    next.view.openBotChat(id)
    await pass()
    expect(next.input!.value).toBe('SECOND')
    expect(Array.from(next.el.querySelectorAll('.ai-chat__queued-text, .ai-chat__user-text'), el => el.textContent)).not.toContain('SECOND')
    expect(world.processes.flatMap(agent => agent.messages)).toEqual(['First question', 'WAITS'])
  } finally {
    World.leave = previous
  }
})

test.each(['note', 'selection', 'caret'])('a stopped Bot leaves the writing position in the %s', async where => {
  const pane = await returnedBotMessage()
  const chat = pane.view['conversation']!
  chat['deps'].instructions = () => new Promise<undefined>(() => {})
  await send(pane, 'WAITS')
  writeCommand(pane, 'Writing')
  const note = document.body.createEl('textarea')
  const input = pane.input!
  const end = where === 'caret' ? 2 : 5
  input.setSelectionRange(2, end, 'backward')
  if (where === 'note') note.focus()
  world.manager!.stopRun(pane.view['chatTab']!.runId!)
  await pass()
  expect(document.activeElement).toBe(where === 'note' ? note : input)
  expect(input.value).toBe('Writing')
  expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([2, end, 'backward'])
})

test.each(['Remove', 'Resend', 'Reconnect'])('a restored Bot warning follows the selected action %s', async action => {
  world.reopenBotThread()
  world.leaveInBotThread({ id: 'held', text: 'WAITS', isUnknown: true })
  world.openPane(true)
  const next = world.pane!
  next.view.openBotChat('bot-run')
  await pass()
  expect(next.find('.ai-chat__queued-label')?.textContent).toBe('Delivery unconfirmed')
  const delivered = () => world.processes.flatMap(p => p.messages).filter(text => text === 'WAITS')
  if (action === 'Remove') await botQueueAction(next, 'Remove')
  else {
    writeCommand(next, '/')
    checkButton(next)!.click()
    await world.pass(1500)
    expect(next.find('.ai-chat__queued-label')?.textContent).toBe('Delivery unconfirmed')
    if (action === 'Resend') {
      await botQueueAction(next, 'Resend')
      expect(delivered()).toEqual([])
      expect(world.confirm?.textContent).toMatch(/duplicate/i)
      Array.from(world.confirm!.querySelectorAll('button')).find(button => button.textContent === 'Resend')!.click()
      await pass()
      expect(delivered()).toEqual(['WAITS'])
      world.processes.at(-1)!.reply()
      await pass()
    }
  }
  expect(next.el.querySelectorAll('.ai-chat__queued.has-warning')).toHaveLength(action === 'Reconnect' ? 1 : 0)
  expect(delivered()).toHaveLength(action === 'Resend' ? 1 : 0)
})
