import type { SessionConfigOption } from '@agentclientprotocol/sdk'
import type { WorkspaceLeaf } from 'obsidian'
import { BotView } from '@/features/bot/ui/BotView'
import { ChatView } from '@/features/ai-task/ui/chat/ChatView'
import { OpenChatTabs } from '@/features/ai-task/chat/openChatTabs'
import { FakeAcpClient } from './chat/fakeAcpClient'
import { BOT, COURSE, World } from './chatTabs/chatTabsWorld'
import { itemsOfMenu, closeMenu } from './chatTabs/fakeObsidian'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatTabs/fakeObsidian')>('./chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@/features/project/ui/ProjectView', () => ({
  ProjectView: class {
    containerEl = document.createElement('div')
    load() {}
    async onOpen() {}
    async show(path: string) { this.containerEl.textContent = path }
    async onClose() {}
    unload() { this.containerEl.remove() }
  },
}))

const sol = 'gpt-5.6-sol'
const terra = 'gpt-5.6-terra'
const wanted = [['model', terra], ['thought_level', 'high']]
const defaults = [['model', sol], ['thought_level', 'medium']]
const option = (id: 'model' | 'thought_level', values: string[]): SessionConfigOption => ({
  id, name: id, category: id, type: 'select', currentValue: values[0], options: values.map(value => ({ value, name: value })),
})
beforeAll(() => { jest.useFakeTimers() })

let board: BotView
afterEach(() => {
  board['leaveMain']()
  board.unload()
  jest.restoreAllMocks()
})

// Exercise BotView's actual chat teardown and rebuild, with a stand-in for the project contents.
function setup() {
  const world = new World()
  const host = world['host']()
  Object.assign(host.settings(), { aiTaskDefaultHost: 'codex', aiTaskAgentDefaults: { codex: { modelId: sol, effort: 'medium' } } })
  const newSession = FakeAcpClient.prototype.newSession
  jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementation(async function (this: FakeAcpClient) {
    // Start outside every expected pair so both ACP requests are observable.
    this.configOptions = [option('model', ['gpt-5.6-luna', sol, terra]), option('thought_level', ['xhigh', 'low', 'medium', 'high'])]
    return newSession.call(this)
  })
  const requests = new Map<FakeAcpClient, string[][]>()
  const original = FakeAcpClient.prototype.setConfigOption
  jest.spyOn(FakeAcpClient.prototype, 'setConfigOption').mockImplementation(async function (this: FakeAcpClient, key, value) {
    const log = requests.get(this) ?? []
    log.push([key, value])
    requests.set(this, log)
    await original.call(this, key, value)
  })
  const a = { id: world.botId, room: BOT }
  const b = { id: world.botId + '-b', room: 'Bots/Other' }
  const leaf = { app: host.app } as unknown as WorkspaceLeaf
  const service = { store: { bots: [a, b], waiting: () => 0 }, chats: { canOpen: true } }
  board = new BotView(leaf, {} as never, service as never, (at, bot) =>
    Object.assign(new ChatView(at, host, bot), { load: () => undefined }))
  const mainEl = board.contentEl.createDiv()
  mainEl.removeClasses = (names: string[]) => mainEl.classList.remove(...names)
  Object.assign(board, { mainEl, buildSide: () => {}, showSide: () => {}, resizeHandle: () => {}, drawWaiting: () => {} })
  const settle = () => world.pass(500)
  const show = async (dest: typeof a | 'project') => {
    board['projectPath'] = dest === 'project' ? COURSE : null
    if (dest !== 'project') board['botId'] = dest.id
    board['drawMain']()
    await settle()
    if (dest === 'project') expect(board.contentEl.textContent).toContain(COURSE)
    else expect(board['chat']!['onlyBot']?.id).toBe(dest.id)
  }
  const el = () => board['chat']!.contentEl
  const title = () => el().querySelector('.ai-chat-model-picker__trigger')?.getAttribute('aria-label')
  const input = () => el().querySelector<HTMLTextAreaElement>('.ai-chat__input')!
  const active = () => el().querySelector<HTMLElement>('.ai-chat__tab.is-active')?.dataset.chat
  const pick = async (agent = 'Codex') => {
    closeMenu()
    el().querySelector<HTMLElement>('.ai-chat__new')!.click()
    itemsOfMenu().find(({ title }) => title === agent)!.press()
    await settle()
    return active()!
  }
  const choose = async (model?: string, effort?: string, agent?: string) => {
    el().querySelector<HTMLElement>('.ai-chat-model-picker__trigger')!.click()
    const dialog = document.querySelector('.ai-chat-model-picker')!
    if (agent) dialog.querySelector<HTMLElement>(`[data-host="${agent}"]`)!.click()
    if (effort) dialog.querySelector<HTMLElement>(`[data-effort="${effort}"]`)!.click()
    dialog.querySelector<HTMLElement>(model ? `[data-model-id="${model}"]` : '.mod-cta')!.click()
    await settle()
  }
  const switchTo = async (id: string) => {
    el().querySelector<HTMLElement>(`[data-chat="${id}"] .ai-chat__tab-open`)!.click()
    await settle()
    expect(active()).toBe(id)
  }
  const type = async (text: string) => {
    input().value += text
    input().dispatchEvent(new Event('input'))
    await settle()
  }
  const send = async () => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle()
  }
  const reload = async (close: boolean) => {
    world.manager!.persistSessionStateForRendererReload()
    // Without a close callback only the writes made before teardown survive.
    const freeze = close ? undefined : jest.spyOn(host.app, 'saveLocalStorage').mockImplementation(() => {})
    await show('project')
    freeze?.mockRestore()
    world.reload()
    await show(a)
  }
  return { world, host, requests, a, b, show, title, input, active, pick, choose, switchTo, type, send, reload, el }
}

test.each(['no close', 'close', 'switch sibling', 'close sibling', 'start sibling'])('empty Bot choice survives reload after %s', async path => {
  const { world, host, a, show, pick, choose, active, switchTo, type, title, requests, send, reload, el } = setup()
  await show(a)
  const first = await pick()
  await choose(terra, 'high')
  if (path.endsWith('sibling')) {
    const sibling = await pick()
    await choose(sol, 'low')
    if (path === 'close sibling') el().querySelector<HTMLElement>(`[data-chat="${sibling}"] .ai-chat__tab-close`)!.click()
    else {
      if (path === 'start sibling') await type('sibling draft')
      await switchTo(first)
    }
  }
  const count = path === 'start sibling' ? 1 : 0
  await reload(path === 'close')
  expect(active()).toBe(first)
  expect(world.processes).toHaveLength(count)
  expect(title()).toMatch(/terra.*high/i)
  if (path === 'switch sibling') {
    const tabs = new OpenChatTabs(host.app, a.id)
    expect(tabs.blank(tabs.ids[1])?.selection).toMatchObject({ model: sol, thought_level: 'low' })
  }
  await type('first choice')
  expect(world.processes).toHaveLength(count + 1)
  expect(requests.get(world.processes[count])).toEqual(wanted)
  expect(world.processes.flatMap(agent => agent.sent)).toEqual([])
  await send()
  expect(world.processes.flatMap(agent => agent.messages)).toEqual(['first choice'])
  expect(world.processes[count].sent).toEqual(['first choice\n\n\n<taskchute-context>\nYou are a coach.\n</taskchute-context>'])
})

test.each(['send', 'delayed', 'failed start', 'lost Bot', 'lost during start', 'lost after start'])('changing AI in an interrupted unsent Bot tab: %s', async path => {
  const { world, host, a, show, pick, choose, active, switchTo, type, title, requests, send, input, reload, el } = setup()
  await show(a)
  await pick('Claude')
  await type('only this draft')
  const source = active()!
  const sibling = await pick()
  await choose(sol, 'low')
  await switchTo(source)
  await reload(true)
  const manager = world.manager!
  expect(manager.getRun(source)?.status).toBe('interrupted')
  expect(active()).toBe(source)
  const resume = jest.spyOn(manager, 'resumeAgentSession')
  const stop = jest.spyOn(manager, 'stopRun')
  const start = manager.startAgentSession.bind(manager)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  jest.spyOn(manager, 'startAgentSession').mockImplementationOnce(async options => {
    if (path === 'failed start') throw new Error('unavailable')
    if (path === 'delayed' || path === 'lost during start') await gate
    return start(options)
  })
  const file = { name: 'plan.png', type: 'image/png', size: 1, arrayBuffer: async () => new Uint8Array([1]).buffer }
  input().dispatchEvent(Object.assign(new Event('paste'), { clipboardData: { files: [file] } }))
  await world.pass(100)
  const images = () => Array.from(el().querySelectorAll('.ai-chat__attachment.is-image img'), img => img.getAttribute('alt'))
  const tabs = () => new OpenChatTabs(host.app, a.id).ids
  await choose(terra, 'high', 'codex')
  expect([input().value, images()]).toEqual(['only this draft', ['plan.png']])
  expect(tabs()).toEqual([active(), sibling])
  expect(world.processes.flatMap(agent => agent.sent)).toEqual([])
  if (path === 'lost after start') await type('!')
  if (path === 'lost Bot' || path === 'lost after start') host.bots = () => undefined
  if (path === 'delayed') await type(' continued')
  await send()
  expect(resume).not.toHaveBeenCalled()
  expect(stop).not.toHaveBeenCalled()
  expect(world.processes[0].sent).toEqual([])
  if (path === 'lost during start') {
    host.bots = () => undefined
    release()
    await world.pass(500)
  }
  if (path.startsWith('lost') || path === 'failed start') {
    expect([input().value, images()]).toEqual([path === 'lost after start' ? 'only this draft!' : 'only this draft', ['plan.png']])
    expect(world.processes.flatMap(agent => agent.sent)).toEqual([])
    if (path.startsWith('lost')) {
      expect(resume).not.toHaveBeenCalled()
      expect(stop).not.toHaveBeenCalledWith(source)
      expect(tabs()).toEqual([active(), sibling])
      return
    }
    await send()
  }
  if (path === 'delayed') {
    expect(world.processes).toHaveLength(1)
    world.holding = 'instructions'
    release()
    await world.pass(500)
    expect(world.processes.flatMap(agent => agent.sent)).toEqual([])
    expect(world.waits.map(wait => wait.what)).toContain('instructions')
    world.holding = null
    for (const wait of world.waits.splice(0)) wait.answer(true)
    await world.pass(500)
  }
  expect(world.processes.map(agent => agent.host)).toEqual(['claude', 'codex'])
  expect(title()).toMatch(/codex.*terra.*high/i)
  expect(manager.getRun(active()!)?.origin?.bot).toBe(BOT)
  expect(tabs()).toEqual([active(), sibling])
  const target = world.processes[1]
  expect(requests.get(target)).toEqual(wanted)
  expect(target.prompts).toEqual([[
    { type: 'text', text: path === 'delayed' ? 'only this draft continued' : 'only this draft' },
    { type: 'image', data: 'AQ==', mimeType: 'image/png' },
    { type: 'text', text: '\n\n<taskchute-context>\nYou are a coach.\n</taskchute-context>' },
  ]])
  await switchTo(sibling)
  expect(title()).toMatch(/sol.*low/i)
  expect([input().value, images()]).toEqual(['', []])
})

test.each(['other Bot', 'project', 'other Bot plus', 'untouched', 'already typed', 'sibling', 'no detour', 'model only', 'effort only'])('empty Codex choice after %s', async (path) => {
  const { world, host, requests, a, b, show, title, input, active, pick, choose, switchTo, type, send } = setup()
  const message = '本人の依頼「空タブの照合」 ' + path + ' 末尾まで。'
  await show(a)
  const initial = await pick()
  if (path !== 'untouched') await choose(path === 'effort only' ? undefined : terra, path === 'model only' ? undefined : 'high')
  expect(world.processes).toHaveLength(0)
  if (path === 'already typed') await type(message)
  const before = { id: active(), label: title(), draft: input().value }
  if (path === 'sibling') {
    expect(await pick()).not.toBe(initial)
    expect(title()).toMatch(/sol.*medium/i)
    await switchTo(initial)
  } else if (path !== 'no detour') {
    await show(path === 'project' ? 'project' : b)
    if (path === 'untouched' || path === 'already typed') expect(new OpenChatTabs(host.app, a.id).blank(initial)).toBeUndefined()
    if (path === 'other Bot plus') {
      await pick()
      expect(title()).toMatch(/sol.*medium/i)
    }
    await show(a)
  }
  const restored = { id: active(), label: title(), draft: input().value }
  expect(world.processes).toHaveLength(path === 'already typed' ? 1 : 0)
  if (path !== 'already typed') await type(message)
  expect(input().value).toBe(message)
  expect(world.processes).toHaveLength(1)
  const [agent] = world.processes
  const config = [...(requests.get(agent) ?? [])]
  expect(agent.sent).toEqual([])
  await send()
  expect(world.processes).toHaveLength(1)
  expect(agent.host).toBe('codex')
  expect(world.manager!.getRuns().find(run => world.manager!.getConversation(run.id)?.sessionId === agent.session?.id)?.origin?.bot).toBe(BOT)
  expect(agent.messages).toEqual([message])
  expect(agent.sent).toEqual([message + '\n\n\n<taskchute-context>\nYou are a coach.\n</taskchute-context>'])
  expect(config).toEqual([
    path === 'untouched' || path === 'effort only' ? defaults[0] : wanted[0],
    path === 'untouched' || path === 'model only' ? defaults[1] : wanted[1],
  ])
  expect(requests.get(agent)).toEqual(config)
  expect(restored).toEqual(before)
})

test('each Bot and sibling keeps its own choice even when another tab starts first', async () => {
  const { world, host, requests, a, b, show, title, input, pick, choose, switchTo, type } = setup()
  await show(a)
  const first = await pick()
  await choose(terra, 'high')
  await pick()
  await choose(sol, 'low')
  await show(b)
  expect(new OpenChatTabs(host.app, a.id).blank(first)?.selection).toEqual({
    model: terra, modelSource: 'explicit', thought_level: 'high', effortSource: 'explicit',
  })
  expect(await pick()).toBe(first)
  await choose(terra, 'medium')
  await show(a)
  expect(world.processes).toHaveLength(0)
  expect(title()).toMatch(/sol.*low/i)
  await type('sibling draft')
  await show(b)
  expect(input().value).toBe('')
  expect(title()).toMatch(/terra.*medium/i)
  await show(a)
  expect(input().value).toBe('sibling draft')
  await switchTo(first)
  expect(input().value).toBe('')
  expect(title()).toMatch(/terra.*high/i)
  await type('first draft')
  expect(world.processes.map(agent => requests.get(agent))).toEqual([[defaults[0], ['thought_level', 'low']], wanted])
  expect(world.processes.flatMap(agent => agent.sent)).toEqual([])
  expect(new OpenChatTabs(host.app, a.id).blank(first)).toBeUndefined()
})

test('a disabled host cannot pass its saved settings to the fallback host', async () => {
  const { world, host, a, b, show, pick, choose, title, type, requests } = setup()
  await show(a)
  await pick()
  await choose(terra, 'high')
  await show(b)
  Object.assign(host.settings(), { aiTaskEnabledHosts: ['claude'] })
  await show(a)
  expect(world.processes).toHaveLength(0)
  expect(title()).toMatch(/Claude/)
  expect(title()).not.toMatch(/terra|high/i)
  await type('another host')
  expect(world.processes.map(agent => agent.host)).toEqual(['claude'])
  expect(requests.get(world.processes[0])).toBeUndefined()
  expect(world.processes[0].sent).toEqual([])
})
