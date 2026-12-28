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
  const pick = async () => {
    closeMenu()
    el().querySelector<HTMLElement>('.ai-chat__new')!.click()
    itemsOfMenu().find(({ title }) => title === 'Codex')!.press()
    await settle()
    return active()!
  }
  const choose = async (model?: string, effort?: string) => {
    el().querySelector<HTMLElement>('.ai-chat-model-picker__trigger')!.click()
    const dialog = document.querySelector('.ai-chat-model-picker')!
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
  return { world, host, requests, a, b, show, title, input, active, pick, choose, switchTo, type, send }
}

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
