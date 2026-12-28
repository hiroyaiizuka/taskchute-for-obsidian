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

async function botAgents(hosts = ['claude', 'codex']) {
  await pane.close()
  const app = {
    vault: { adapter: {} }, metadataCache: { on: () => () => undefined },
    workspace: { on: () => ({}), offref: () => undefined, getMostRecentLeaf: () => null, iterateAllLeaves: () => undefined },
    loadLocalStorage: () => null, saveLocalStorage: () => undefined,
  } as unknown as App
  const manager = pane.manager!
  const host = {
    app, manager: () => pane.manager, recordsFolder: () => 'Log',
    settings: () => ({ aiTaskEnabledHosts: hosts }),
  } as unknown as ChatViewHost
  const chats = new Map<string, ChatConversation>()
  const agents: FakeAcpClient[] = []
  jest.spyOn(manager, 'getConversation').mockImplementation((id) => chats.get(id))
  jest.spyOn(manager, 'startAgentSession').mockImplementation(async ({ host, bot, prompt }) => {
    const id = `${bot}/run-${chats.size}`
    const { chat } = fakeConversation({
      host, setUp: (agent) => {
        agent.newSession = async () => `session-${id}`
        agents.push(agent)
      },
      instructions: async () => chatPrompt({
        notes: { soul: 'coach', agents: `rules for ${bot}`, memory: `memory of ${bot}`, skills: [] },
        digest: `digest of ${bot}`, items: [], suggestions: [], jobs: [],
      }),
    })
    chats.set(id, chat)
    jest.spyOn(chat, 'setWantedSettings')
    chat.start(prompt ? { text: prompt, attachments: [] } : undefined)
    const record: AiRunRecord = { id, host, origin: { bot }, mode: 'chat', status: 'running', taskPath: '', taskName: '', events: [], startedAt: 1 }
    pane.runs.set(id, record)
    await pane.waits.of('start')
    return record
  })
  const open = async (room: string) => {
    pane.view = new ChatView({ app } as unknown as WorkspaceLeaf, host, { id: room, room })
    await pane.view.onOpen()
  }
  const switchOnRight = async (source: string, outcome: string) => {
    const bot = pane.view
    pane.view = new ChatView({ app } as unknown as WorkspaceLeaf, host)
    try {
      await pane.view.onOpen()
      pane.view.openRun(source)
      await changeAI()
      const finish = pane.waits.hold('start')
      pane.write('x')
      pane.write('')
      if (outcome === 'cancel') pane.view.openRun(source)
      await finish(outcome === 'fail' ? new Error('No agent') : undefined)
    } finally {
      await pane.close()
      pane.view = bot
    }
  }
  return { open, manager, agents, chats, switchOnRight }
}

async function changeAI(host = 'codex') {
  pane.view.contentEl.querySelector<HTMLElement>('.ai-chat-model-picker__trigger')!.click()
  const dialog = document.querySelector('.ai-chat-model-picker')!
  dialog.querySelector<HTMLElement>(`[data-host="${host}"]`)!.click()
  dialog.querySelector<HTMLElement>(host === 'codex' ? '[data-model-id="gpt-5.6-terra"]' : '.mod-cta')!.click()
  await settle(400)
}

const ids = () => tabs().map((tab) => tab.dataset['chat'])
const images = () => Array.from(pane.view.contentEl.querySelectorAll('.ai-chat__attachment.is-image img'), (img) => img.getAttribute('alt'))

async function pasteImage() {
  const file = { name: 'plan.png', type: 'image/png', size: 1, arrayBuffer: async () => new Uint8Array([1]).buffer }
  pane.input.dispatchEvent(Object.assign(new Event('paste'), { clipboardData: { files: [file] } }))
  await settle()
}

test.each([
  ['Codex', ''],
  ['Claude', ''],
  ['Codex', 'sibling draft'],
])('switching a Bot draft keeps its place beside %s with "%s"', async (first, draft) => {
  const { open, agents, chats } = await botAgents()
  const room = `Bots/${first}-${draft}`
  await open(room)
  await pane.pick(first)
  pane.write('x')
  pane.write(draft)
  await settle()
  await pane.pick('Claude')
  pane.write('hello')
  await pasteImage()
  if (draft) {
    await pane.pick('Claude')
    await press(1)
  }
  const [sibling, source, ...rest] = ids()
  const target = `${room}/run-2`
  expect([sibling, source]).toEqual([`${room}/run-0`, `${room}/run-1`])
  await changeAI()
  expect({ tabs: ids(), stopped: pane.stopAsked, active: tabs().findIndex((tab) => tab.hasClass('is-active')), text: pane.input.value })
    .toEqual({ tabs: [sibling, target, ...rest], stopped: [source], active: 1, text: 'hello' })
  expect([pane.input.value, images()]).toEqual(['hello', ['plan.png']])
  expect(chats.get(target)?.setWantedSettings).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-5.6-terra' }))
  expect(chats.get(sibling!)?.setWantedSettings).not.toHaveBeenCalled()
  await press(0)
  expect([pane.input.value, images()]).toEqual([draft, []])
  await press(1)
  expect([pane.input.value, images()]).toEqual(['hello', ['plan.png']])
  expect(agents.flatMap((agent) => agent.prompts)).toEqual([])
})

test('changing AI leaves an empty run of another Bot alone', async () => {
  const { open, agents } = await botAgents()
  await open('Bots/Other')
  await pane.pick('Claude')
  pane.write('x')
  pane.write('')
  await settle()
  await pane.close()
  await open('Bots/Current')
  await pane.pick('Claude')
  pane.write('here')
  await settle()
  await changeAI()
  expect(pane.stopAsked).toEqual(['Bots/Current/run-1'])
  expect(pane.input.value).toBe('here')
  expect(agents.flatMap((agent) => agent.prompts)).toEqual([])
})

test('applying the same AI keeps the run and changing AI after sending opens a blank tab', async () => {
  const { open, agents } = await botAgents()
  await open('Bots/Sent')
  await pane.pick('Claude')
  pane.write('hello')
  await settle()
  await changeAI('claude')
  expect(pane.input.value).toBe('hello')
  expect(ids()).toEqual(['Bots/Sent/run-0'])
  await pane.send('hello')
  pane.write('next')
  await changeAI()
  expect(tabs()).toHaveLength(2)
  expect(pane.input.value).toBe('')
  await press(0)
  expect(pane.input.value).toBe('next')
  expect(pane.stopAsked).toEqual([])
  expect(agents).toHaveLength(1)
  expect(agents[0].prompts).toHaveLength(1)
})

test('leaving during a Bot AI change keeps the original draft and the newly selected sibling', async () => {
  const { open, agents } = await botAgents()
  await open('Bots/Waiting')
  await pane.pick('Claude')
  pane.write('sibling')
  await settle()
  await pane.pick('Claude')
  pane.write('changing')
  await settle()
  const finish = pane.waits.hold('start')
  await changeAI()
  pane.write('changing more')
  await press(0)
  await finish()
  expect(pane.input.value).toBe('sibling')
  expect(ids()).toEqual(['Bots/Waiting/run-0', 'Bots/Waiting/run-1'])
  expect(pane.stopAsked).toEqual(['Bots/Waiting/run-2'])
  await press(1)
  expect(pane.input.value).toBe('changing more')
  expect(agents.flatMap((agent) => agent.prompts)).toEqual([])
})

test.each(['Claude', 'Codex'])('a pending %s sibling finishes in its own tab after a Bot switch', async (ai) => {
  const { open, agents, manager } = await botAgents()
  const room = `Bots/Pending-${ai}`
  await open(room)
  await pane.pick('Claude')
  pane.write('here')
  await settle()
  const finish = pane.waits.hold('sibling')
  const start = manager.startAgentSession.bind(manager)
  jest.spyOn(manager, 'startAgentSession').mockImplementationOnce(async (options) => {
    const record = await start(options)
    await pane.waits.of('sibling')
    return record
  })
  await pane.pick(ai)
  pane.write('pending')
  await settle()
  await press(0)
  await changeAI()
  await finish()
  expect(ids()).toEqual([`${room}/run-2`, `${room}/run-1`])
  expect(pane.stopAsked).toEqual([`${room}/run-0`])
  expect(pane.input.value).toBe('here')
  await press(1)
  expect(pane.input.value).toBe('pending')
  expect(agents.flatMap((agent) => agent.prompts)).toEqual([])
})

test('sending while a Bot AI change starts keeps the sent conversation and the next draft', async () => {
  const { open, agents } = await botAgents()
  await open('Bots/Sending')
  await pane.pick('Claude')
  pane.write('send this')
  await settle()
  const finish = pane.waits.hold('start')
  await changeAI()
  await pane.send('send this')
  pane.write('next')
  await finish()
  expect(ids()).toEqual(['Bots/Sending/run-0'])
  expect(pane.input.value).toBe('next')
  expect(pane.stopAsked).toEqual(['Bots/Sending/run-1'])
  expect(agents[0].lastPrompt).toBe('send this')
  expect(agents[1].prompts).toEqual([])
})

test.each(['success', 'fail', 'cancel', 'replaced run', 'new manager', 'already sent'])('only a matching switch on the right shares a Bot draft: %s', async (outcome) => {
  const { open, agents, manager, switchOnRight } = await botAgents()
  const room = `Bots/Shared-${outcome}`
  await open(room)
  await pane.pick('Claude')
  pane.write('sibling')
  await settle()
  await pane.pick('Claude')
  pane.write('here')
  await pasteImage()
  const [sibling, source] = ids() as string[]
  await switchOnRight(source, outcome)
  const other = `${room}/run-2`
  expect(pane.runs.get(other)?.host).toBe('codex')
  if (outcome === 'replaced run') pane.runs.set(other, { ...pane.runs.get(other)! })
  if (outcome === 'new manager') {
    pane.manager = Object.create(manager) as typeof manager
    pane.view.onAiTaskSettingsChanged()
    await settle()
  }
  if (outcome === 'already sent') {
    const finish = pane.waits.hold('instructions')
    await changeAI()
    manager.getConversation(other)!.send({ text: 'sent on the right', attachments: [] })
    await finish()
    expect(ids()).toEqual([sibling, source])
    expect([pane.input.value, images()]).toEqual(['here', ['plan.png']])
    expect(pane.stopAsked).toEqual([])
    return
  }
  await changeAI()
  const shared = outcome === 'success'
  expect(ids()).toEqual(shared ? [sibling, source, other] : [sibling, `${room}/run-3`])
  expect([pane.input.value, images()]).toEqual(['here', ['plan.png']])
  if (shared) {
    await press(1)
    expect([pane.input.value, images()]).toEqual(['', []])
    await press(2)
    await changeAI('claude')
    expect([pane.input.value, images()]).toEqual(['here', ['plan.png']])
    await press(2)
    expect([pane.input.value, images()]).toEqual(['', []])
  }
  await press(0)
  expect([pane.input.value, images()]).toEqual(['sibling', []])
  expect(pane.stopAsked).not.toContain(sibling)
  expect(agents.flatMap((agent) => agent.prompts)).toEqual([])
})

test('Antigravity receives only the selected Bot instructions and memory with the first message', async () => {
  const { open, manager, agents } = await botAgents(['codex', 'antigravity'])
  for (const room of ['Bots/First', 'Bots/Second']) {
    await open(room)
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
