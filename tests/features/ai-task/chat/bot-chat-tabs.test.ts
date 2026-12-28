import type { App, WorkspaceLeaf } from 'obsidian'
import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import type { AiRunRecord } from '@/features/ai-task/types'
import { ChatView, type ChatViewHost } from '@/features/ai-task/ui/chat/ChatView'
import { PastChatsModal } from '@/features/ai-task/ui/chat/PastChatsModal'
import { BotView } from '@/features/bot/ui/BotView'
import { chatPrompt } from '@/features/bot/botPrompt'
import { ChatPane, screens, settle } from './chatPane'
import { fakeConversation, type FakeAcpClient } from './fakeAcpClient'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeObsidian(jest.requireActual<Record<string, unknown>>('../../../../__mocks__/obsidian.js')),
)
jest.mock('@/features/ai-task/ui/TerminalViewAdapter', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeTerminalScreen())
jest.mock('@/features/ai-task/ui/chat/ChatList', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeChatList())

let pane: ChatPane
const tabs = () => Array.from(pane.view.contentEl.querySelectorAll<HTMLElement>('.ai-chat__tab'))
const press = async (index: number, action = 'open') => {
  tabs()[index].querySelector<HTMLElement>(`.ai-chat__tab-${action}`)!.click()
  await settle()
}

beforeEach(async () => {
  jest.useFakeTimers()
  document.body.empty()
  screens.length = 0
  pane = new ChatPane()
  pane.withBot.push('A')
  await pane.open(['A'])
})

afterEach(async () => {
  await pane.close()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

test('five picks add five independent empty Bot tabs, and only typing starts one', async () => {
  expect([...pane.addMenu().keys()]).toEqual(['Claude', 'New terminal'])
  for (let i = 0; i < 5; i++) await pane.pick('Claude')
  expect(tabs()).toHaveLength(6)
  expect(pane.runs.size).toBe(0)
  await press(2)
  const finish = pane.waits.hold('start')
  await pane.send('second')
  pane.write('later')
  await press(4)
  await finish()
  expect(pane.runs.size).toBe(1)
  expect(pane.talks.get('new 1')?.sent).toEqual(['second'])
  expect(pane.input.value).toBe('')
  expect(tabs()[4].hasClass('is-active')).toBe(true)
  await press(2)
  expect(pane.input.value).toBe('later')
  await press(3)
  expect(pane.input.value).toBe('')
  expect(pane.runs.size).toBe(1)
})

test('the narrow Bot row still has the same plus menu', async () => {
  await pane.close()
  jest.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(280)
  await pane.open(['A'])
  expect(pane.view.contentEl.querySelector('.ai-chat__tab-one')).not.toBeNull()
  await pane.pick('Claude')
  expect(pane.input.value).toBe('')
  expect(pane.runs.size).toBe(0)
})

test('typing starts a Bot run in the same input and tab position', async () => {
  await pane.pick('Claude')
  const input = pane.input
  const before = tabs()[1].dataset['chat']
  pane.write('first line')
  await settle()
  expect(pane.input).toBe(input)
  expect(pane.input.value).toBe('first line')
  expect(tabs()).toHaveLength(2)
  expect(tabs()[1].hasClass('is-active')).toBe(true)
  expect(tabs()[1].dataset['chat']).not.toBe(before)
  expect(tabs()[1].dataset['chat']).toBe(pane.manager!.getRuns()[0].id)
})

test('a failed Bot send waits in its own tab for an explicit retry', async () => {
  await pane.pick('Claude')
  const finish = pane.waits.hold('start')
  await pane.send('retry me')
  await pane.pick('Claude')
  await finish(new Error('No agent'))
  expect(pane.input.value).toBe('')
  await press(1)
  expect(pane.input.value).toBe('retry me')
  expect(pane.talks.get('new 1')?.sent).toEqual([])
  await pane.send('retry me')
  expect(pane.talks.get('new 2')?.sent).toEqual(['retry me'])
})

test('a Bot terminal opens only by choice and closing it returns to the chat', async () => {
  pane.shells = 'unsupported'
  expect([...pane.addMenu().keys()]).toEqual(['Claude'])
  pane.shells = 'supported'
  pane.write('keep this')
  await pane.pick('New terminal')
  expect(pane.screen).toMatch(/^terminal /)
  expect(tabs()[1].textContent).toContain('Terminal')
  await press(0)
  expect(pane.input.value).toBe('keep this')
  await press(1)
  await press(1, 'close')
  await settle(600)
  expect(pane.stopAsked).toEqual(['shell 1'])
  expect(tabs()).toHaveLength(1)
  expect(pane.input.value).toBe('keep this')
})

test('a Bot terminal stays with that Bot and remains in the sidebar list of all terminals', async () => {
  await pane.pick('New terminal')
  await pane.close()
  await pane.open([], { id: 'other', room: 'Bots/Other' })
  expect(tabs().map((el) => el.textContent)).toEqual(['New chat'])
  await pane.close()
  await pane.open()
  expect(pane.tabs).toContain('Terminal')
  await pane.close()
  await pane.open(['A'])
  expect(tabs().map((el) => el.textContent)).toEqual(['A', 'Terminal'])
})

test('a suggested command does not overwrite a command typed in a Bot terminal', async () => {
  await pane.pick('New terminal')
  screens[0].type('k')
  await pane.close()
  await pane.open()
  const sent = pane.view.toTerminal('echo test')
  await settle(4500)
  await sent
  expect(pane.runs.size).toBe(2)
  expect(screens.at(-1)?.puts).toEqual(['echo test'])
})

test('opening a terminal while a past chat loads keeps the terminal selected until it closes', async () => {
  const ready = pane.waits.hold('A')
  await pane.close()
  await pane.open(['A'])
  await pane.pick('New terminal')
  await ready()
  expect(pane.screen).toMatch(/^terminal /)
  await press(1, 'close')
  await settle(600)
  expect(pane.talk).toContain('A')
})

test('closing the chat under a Bot terminal leaves the terminal in front', async () => {
  await pane.pick('New terminal')
  await press(0, 'close')
  expect(pane.screen).toMatch(/^terminal /)
  await press(1, 'close')
  await settle(600)
  expect(pane.view.contentEl.querySelector('.ai-chat__start-button')).not.toBeNull()
})

test('reopening a Bot keeps its empty tabs distinct from new ones and starts nothing', async () => {
  await pane.pick('Claude')
  await pane.pick('Claude')
  await pane.close()
  await pane.open(['A'])
  await pane.pick('Claude')
  expect(new Set(tabs().map((el) => el.dataset['chat'])).size).toBe(4)
  expect(pane.runs.size).toBe(0)
  await press(1)
  pane.write('for one')
  await settle()
  await press(3)
  pane.write('for three')
  await settle()
  await press(1)
  expect(pane.input.value).toBe('for one')
  await press(3)
  expect(pane.input.value).toBe('for three')
  expect(pane.runs.size).toBe(2)
})

test('the selected Bot row reopens its closed chat without the tab bar clock', async () => {
  await press(0, 'close')
  pane.recorded.add('A')
  const left = document.body.createDiv()
  const view = Object.assign(Object.create(BotView.prototype), {
    service: { store: { waiting: () => 0 }, chats: { canOpen: true } }, chat: pane.view,
  }) as { botRow(parent: HTMLElement, bot: { id: string; name: string }, selected: boolean): void }
  view.botRow(left, { id: 'other', name: 'Other' }, false)
  expect(left.textContent).not.toContain('Past chats')
  view.botRow(left, { id: 'coach', name: 'Coach' }, true)
  const open = jest.spyOn(PastChatsModal.prototype, 'open').mockImplementation(() => undefined)
  const history = Array.from(left.querySelectorAll('button')).find((button) => button.textContent === 'Past chats')
  expect(history).toBeDefined()
  history!.click()
  await settle()
  const modal = open.mock.instances[0] as unknown as PastChatsModal
  expect(modal.getItems().map(({ title }) => title)).toEqual(['A'])
  modal.onChooseItem(modal.getItems()[0])
  await settle()
  expect(pane.talk).toContain('A')
  expect(pane.view.contentEl.querySelector('[data-focus="past"]')).toBeNull()
})

test('Antigravity receives only the selected Bot instructions and memory with the first message', async () => {
  await pane.close()
  const app = {
    vault: { adapter: {} }, metadataCache: { on: () => () => undefined },
    workspace: { getMostRecentLeaf: () => null, iterateAllLeaves: () => undefined },
    loadLocalStorage: () => null, saveLocalStorage: () => undefined,
  } as unknown as App
  const manager = pane.manager!
  const host = {
    app, manager: () => manager, recordsFolder: () => 'Log',
    settings: () => ({ aiTaskEnabledHosts: ['codex', 'antigravity'] }),
  } as unknown as ChatViewHost
  const chats = new Map<string, ChatConversation>()
  const agents: FakeAcpClient[] = []
  jest.spyOn(manager, 'getConversation').mockImplementation((id) => chats.get(id))
  jest.spyOn(manager, 'startAgentSession').mockImplementation(async ({ host, bot }) => {
    const id = String(chats.size)
    const { chat } = fakeConversation({
      host, setUp: (agent) => agents.push(agent),
      instructions: async () => chatPrompt({
        notes: { soul: 'coach', agents: `rules for ${bot}`, memory: `memory of ${bot}`, skills: [] },
        digest: `digest of ${bot}`, items: [], suggestions: [], jobs: [],
      }),
    })
    chats.set(id, chat)
    chat.start()
    const record: AiRunRecord = { id, host, origin: { bot }, mode: 'chat', status: 'running', taskPath: '', taskName: '', events: [], startedAt: 1 }
    pane.runs.set(id, record)
    return record
  })
  for (const room of ['Bots/First', 'Bots/Second']) {
    pane.view = new ChatView({ app } as unknown as WorkspaceLeaf, host, { id: room, room })
    await pane.view.onOpen()
    expect([...pane.addMenu().keys()]).toEqual(['Codex', 'Antigravity', 'New terminal'])
    const before = agents.length
    await pane.pick('Antigravity')
    expect(agents).toHaveLength(before)
    await pane.send(`question to ${room}`)
    const agent = agents[agents.length - 1]
    expect(manager.getRuns().at(-1)).toMatchObject({ host: 'antigravity', origin: { bot: room } })
    expect(agent.lastPrompt).toBe(`question to ${room}`)
    const prompt = JSON.stringify(agent.prompts[0])
    for (const text of ['rules for', 'memory of', 'digest of']) expect(prompt).toContain(`${text} ${room}`)
    if (room === 'Bots/First') await pane.close()
    else expect(prompt).not.toContain('Bots/First')
  }
})
