import { TFile } from 'obsidian'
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

function offer(client: AgentProcess) {
  client.configOptions = [
    { type: 'select', name: 'Model', category: 'model', id: 'model', currentValue: 'sonnet', options: [{ name: 'Sonnet', value: 'sonnet' }, { name: 'Opus', value: 'opus' }, { name: 'Haiku', value: 'haiku' }] },
    { type: 'select', name: 'Effort', category: 'thought_level', id: 'thought_level', currentValue: 'low', options: [{ name: 'Low', value: 'low' }, { name: 'High', value: 'high' }] },
  ]
  client.events.onConfig?.(client.configOptions)
}

beforeEach(() => {
  jest.useFakeTimers()
  calls.length = 0
  world = new World()
  world.canRead = true
  const start = AgentProcess.prototype.newSession
  jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementation(function (this: AgentProcess) {
    offer(this)
    return start.call(this)
  })
  const resume = AgentProcess.prototype.resumeSession
  jest.spyOn(AgentProcess.prototype, 'resumeSession').mockImplementation(function (this: AgentProcess, id) {
    offer(this)
    return resume.call(this, id)
  })
  const set = FakeAcpClient.prototype.setConfigOption
  jest.spyOn(FakeAcpClient.prototype, 'setConfigOption').mockImplementation(function (this: FakeAcpClient, id, value) {
    calls.push(id + '=' + value)
    return set.call(this, id, value)
  })
  const prompt = AgentProcess.prototype.prompt
  jest.spyOn(AgentProcess.prototype, 'prompt').mockImplementation(function (this: AgentProcess, ...args) {
    calls.push('prompt ' + this.configOptions.map(option => option.currentValue).join('/'))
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
