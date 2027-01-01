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
    { type: 'select', name: 'Model', category: 'model', id: 'model', currentValue: 'sonnet', options: [{ name: 'Sonnet', value: 'sonnet' }, { name: 'Opus', value: 'opus' }] },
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

test.each([true, false])('an unnamed task applies the pick before sending (stopped at startup=%s)', async (early) => {
  const note = Object.assign(new TFile(), { path: 'Tasks/T.md', basename: 'T', stat: { mtime: 10, size: 20, ctime: 1 } })
  const manager = world.manager!
  const deps = manager['deps']
  const app = world['app']
  const find = (path: string) => path === note.path ? note : null
  Object.assign(app.vault, deps.app.vault, { getAbstractFileByPath: find, getFileByPath: find, cachedRead: async () => '' })
  Object.assign(app.metadataCache, { getFileCache: (file: unknown) => file === note
    ? { frontmatter: { taskId: '00000000-0000-4000-8000-000000000001', ai_task: true, ai_task_host: 'claude' } } : null })
  Object.assign(deps, { app })
  deps.listTaskNotes = () => [note]
  deps.chatOriginProvider!.getOrigin = () => ({ project: COURSE })
  const pane = await open()
  pane.view['host'].resumeTask = async chat => {
    if (chat.taskPath !== note.path) return undefined
    const session = { prompt: '', cwd: chat.cwd, resumeSessionId: chat.sessionId }
    const prepared = await manager.prepareSessionRun(note, { host: chat.host, modelId: '', effort: 'automatic', mode: 'brainstorm', session })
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
  await pick(pane)
  await send(pane, 'Add a table.')
  expect(calls).toEqual(expected)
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
