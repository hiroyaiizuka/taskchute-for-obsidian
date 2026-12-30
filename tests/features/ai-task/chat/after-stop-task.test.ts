/**
 * A task is started, and its chat is stopped before the AI is there. The
 * task's own request waits until it is chosen, like every other message (the
 * owner's answer of 2026-12-30), and is never kept as something the person wrote.
 */
import { resumeChatTask } from '@/features/goal/resumeSessionTask'
import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import type { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { ChatView, type ChatViewHost } from '@/features/ai-task/ui/chat/ChatView'
import { VIEW_TYPE_AI_CHAT } from '@/types'
import { flush, type Window } from '../aiRunTurnsHarness'
import { EarlierChat, REPORT } from '../earlierChatHarness'
import { ChatPane } from './chatPane'
import { FakeAcpClient } from './fakeAcpClient'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeObsidian(jest.requireActual<Record<string, unknown>>('../../../../__mocks__/obsidian.js')),
)
jest.mock('@/features/ai-task/ui/chat/ChatList', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeChatList())
jest.mock('@/features/ai-task/ui/TerminalViewAdapter', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeTerminalScreen())

const REQUEST = 'Do the thing'
let days: EarlierChat
let pane: ChatPane

/** Until the pane has drawn what happened. */
const drawn = async (): Promise<void> => {
  await flush()
  await new Promise((resolve) => setTimeout(resolve, 200))
  await flush()
}
const el = (): HTMLElement => (pane.view as unknown as { chatEl: HTMLElement }).chatEl
const rows = (): HTMLElement[] => Array.from(el().querySelectorAll<HTMLElement>('.ai-chat__queued'))
const textOf = (row: HTMLElement): string => row.querySelector('.ai-chat__queued-text')?.textContent ?? ''
const waiting = (): string[] => rows().map((row) => `${row.querySelector('.ai-chat__queued-label')?.textContent ?? ''}: ${textOf(row)}`)
const said = (): string[] => Array.from(el().querySelectorAll('.ai-chat__user-text'), ({ textContent }) => textContent ?? '')
const sent = (): string[] => days.app.agents.flatMap(({ prompts }) => prompts).map((blocks) => blocks.map((block) => ('text' in block ? block.text : '')).join(''))

async function press(name: string, row: HTMLElement = el()): Promise<void> {
  const button = Array.from(row.querySelectorAll('button')).find(({ textContent }) => textContent === name)
  if (!button) throw new Error(`No "${name}"`)
  button.click()
  await drawn()
}

async function sendNow(text: string): Promise<void> {
  const row = rows().find((each) => textOf(each) === text)
  if (!row) throw new Error(`"${text}" does not wait`)
  await press('Send now', row)
}

async function reply(): Promise<void> {
  days.app.agents[days.app.agents.length - 1].finish()
  await drawn()
}

async function write(text: string): Promise<void> {
  await pane.send(text)
  await drawn()
}

/** From its next start on, the AI answers. */
let heal: () => void

/** The chat is stopped with ■ while its AI starts. `written` was sent before that. */
async function stopped(...written: string[]): Promise<string> {
  await days.app.play(REPORT)
  await flush()
  const [{ id }] = days.live()
  await pane.openRun(id)
  for (const text of written) await write(text)
  days.chat().stopReply()
  await drawn()
  heal()
  return id
}

beforeEach(async () => {
  days = new EarlierChat()
  const { app } = days
  const { deps } = (app as unknown as { window: Window }).window
  deps.chatThreads = new ChatThreadStore((deps.sessionState as AiRunSessionStateStore)['storage'])
  deps.listTaskNotes = () => app.vault.app.vault.getMarkdownFiles()
  app.aiTask('Report', 'tc-report', days.daily())
  pane = new ChatPane()
  Object.assign(app.vault.app, { loadLocalStorage: () => null, saveLocalStorage: () => undefined })
  // ChatPane's ItemView expects cleanup functions. Only the vault returns an event reference.
  const registerEvent = ChatView.prototype.registerEvent
  jest.spyOn(ChatView.prototype, 'registerEvent').mockImplementation(function (this: ChatView, ref) {
    registerEvent.call(this, typeof ref === 'function' ? ref : () => app.vault.app.vault.offref(ref))
  })
  Object.assign(app.vault.app.metadataCache, { on: () => () => undefined })
  Object.assign(app.vault.app.workspace, { offref: () => undefined, iterateAllLeaves: () => undefined })
  Object.assign(pane, { app: app.vault.app })
  pane.manager = app.manager
  await pane.open()
  const { host } = pane.view as unknown as { host: ChatViewHost }
  host.resumeTask = (chat) => resumeChatTask(app.plugin, chat)
  const { workspace } = app.vault.app
  const leaves = workspace.getLeavesOfType.bind(workspace)
  Object.assign(workspace, {
    getLeavesOfType: (type: string) => type === VIEW_TYPE_AI_CHAT ? (pane.isOpen ? [{ view: pane.view }] : []) : leaves(type),
    revealLeaf: () => Promise.resolve(),
  })
  await app.openView()
  const start = jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementation(() => new Promise(() => undefined))
  heal = () => start.mockRestore()
})

afterEach(async () => {
  if (pane.isOpen) await pane.close()
  days.end()
  jest.restoreAllMocks()
})

test('Continue sends nothing by itself, and each message goes out once when it is chosen', async () => {
  await stopped('Keep it short.')
  expect(waiting()).toEqual([`Not sent: ${REQUEST}`, 'Not sent: Keep it short.'])
  await press('Continue')
  expect(sent()).toEqual([])
  await sendNow(REQUEST)
  await reply()
  expect(sent()).toEqual([REQUEST])
  expect(said()).toEqual([REQUEST])
  expect(waiting()).toEqual(['Not sent: Keep it short.'])
  await sendNow('Keep it short.')
  await reply()
  expect(sent()).toEqual([REQUEST, 'Keep it short.'])
  expect(waiting()).toEqual([])
})

test('after Continue, a new message goes out alone', async () => {
  await stopped()
  await press('Continue')
  await write('Add a table.')
  await reply()
  expect(sent()).toEqual(['Add a table.'])
  expect(waiting()).toEqual([`Not sent: ${REQUEST}`])
})

test('× closes the chat when only the request of the task waits', async () => {
  await stopped()
  await pane.press('Report', 'close')
  await press('Stop and close', document.body)
  expect(pane.tabs).toEqual(['New chat'])
  expect(days.notices().join()).not.toMatch(/not s(aved|ent)/i)
})

test('when the task was stopped, too, it asks its request once as it starts again', async () => {
  await stopped('Keep it short.')
  await days.app.stop(REPORT)
  await drawn()
  await write('Add a table.')
  await reply()
  await reply()
  expect(sent()).toEqual([REQUEST, 'Add a table.'])
  expect(waiting()).toEqual(['Not sent: Keep it short.'])
})

test('after a restart of Obsidian, only what the person wrote is given back to the box', async () => {
  const id = await stopped('Keep it short.')
  await days.reopen(5)
  pane.manager = days.app.manager
  pane.view.onAiTaskSettingsChanged()
  await pane.openRun(id)
  await drawn()
  expect(sent()).toEqual([])
  await press('Continue')
  expect(sent()).toEqual([REQUEST])
  expect(pane.input.value).toBe('Keep it short.')
})
