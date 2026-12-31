/**
 * Whose text it is. What was written in one chat is in the box of that chat,
 * by its AI and its number, whatever run it goes on with; another text that is
 * already there is not lost. Looked at in the box and on the device only.
 */
import { ACTIONS, type ActionName } from '../chatTabs/chatTabsActions'
import { World, type Pane } from '../chatTabs/chatTabsWorld'

jest.mock('obsidian', () => jest.requireActual('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')))
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual('../chatTabs/fakeShells').FakeFitAddon }))

const KEY = 'taskchute-plus.ai-chat-drafts.v1'
const COPIES = 'taskchute-plus.ai-chat-recovery.v1'
let w: World
const wait = (): Promise<void> => w.pass(500)
const pane = (): Pane => w.pane!
const disk = (): Map<string, unknown> => w['storage']
const drafts = (): string[] => Object.values((disk().get(KEY) ?? {}) as Record<string, string>)
const sent = (): string[] => w.processes.flatMap(({ messages }) => messages)
const rows = (selector: string): HTMLElement[] => Array.from(pane().el.querySelectorAll<HTMLElement>(`${selector}:not(.is-hidden) .ai-chat__row-self`))

beforeEach(async () => {
  jest.useFakeTimers()
  w = new World()
  w.canRead = true
  // The same number with the other AI, as each AI gives its own.
  w.sessions.set('of-codex', { id: 'past-a', host: 'codex', said: [{ by: 'user', text: 'Question to Codex' }], at: Date.now() - 9e6 })
  w.openPane()
  await wait()
})
afterEach(() => {
  while (w.pane) w.closePane()
  w.manager?.dispose()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

async function press(el: HTMLElement | undefined): Promise<void> {
  if (!el) throw new Error('Nothing to press')
  el.click()
  await wait()
}
async function act(name: ActionName): Promise<void> {
  const does = ACTIONS[name] as (world: World, on: Pane) => unknown
  if (!does(w, pane())) throw new Error(`Nothing to press for ${name}`)
  await wait()
}
function type(input: HTMLTextAreaElement, text: string): void {
  input.value = text
  input.dispatchEvent(new Event('input'))
}
async function write(text: string): Promise<void> {
  type(pane().input!, text)
  await wait()
}
async function again(): Promise<void> {
  w.reload()
  await wait()
}
/** Goes on with the chat by a message, and Obsidian is opened again in the middle of what is written next. */
async function goesOn(message: string, next: string): Promise<void> {
  await act('row:a')
  await write(message)
  await act('send')
  await act('reply')
  await write(next)
  await again()
}
async function boxesOf(session: string): Promise<string[]> {
  const found: string[] = []
  for (const { id } of pane().tabs) {
    await press(pane().tabs.find((tab) => tab.id === id)?.button)
    const tab = pane().view['chatTab'] as { sessionId?: string } | null
    if (tab?.sessionId === session) found.push(pane().input?.value ?? '(no box)')
  }
  return found
}

test('the same number with another AI is another chat', async () => {
  const [claude, codex] = [0, 1].map((at) => () => press(rows('[data-session="past-a"]')[at]))
  await claude()
  await write('to Claude')
  await codex()
  expect(pane().input?.value).toBe('')
  await write('to Codex')
  await again()
  expect(drafts().sort()).toEqual(['to Claude', 'to Codex'])
  await claude()
  expect(pane().input?.value).toBe('to Claude')
  await codex()
  expect(pane().input?.value).toBe('to Codex')
  await write('')
  await again()
  await claude()
  expect(pane().input?.value).toBe('to Claude')
  await codex()
  expect(pane().input?.value).toBe('')
})

test('another number with the same AI is another chat', async () => {
  await act('row:a')
  await write('half')
  await again()
  await act('row:b')
  expect(pane().input?.value).toBe('')
  await act('row:bot')
  expect(pane().input?.value).toBe('')
  await act('row:a')
  expect(pane().input?.value).toBe('half')
})

test('the text goes along with the chat, whichever run it goes on with, and is in one tab', async () => {
  await goesOn('one', 'first half')
  expect(await boxesOf('past-a')).toEqual(['first half'])
  // The second run of the same chat.
  await write('two')
  await act('send')
  await act('reply')
  await write('second half')
  await again()
  expect(await boxesOf('past-a')).toEqual(['second half'])
  expect(drafts()).toEqual(['second half'])
  expect(sent()).toEqual(['one', 'two'])
})

test('the text is kept with what was not sent, in the one copy of the chat, and each goes out once when it is chosen', async () => {
  await act('new')
  await write('first')
  await act('send')
  await write('waits')
  await act('send')
  await write('half')
  w.manager!.prepareForRendererReload()
  const copies = () => (disk().get(COPIES) as { draft?: string; rows?: { text: string; evidence: string }[] }[]).map(({ draft, rows }) => [draft, rows?.map(({ text, evidence }) => [text, evidence])])
  const all = [['half', [['first', 'unknown'], ['waits', 'queued']]]]
  expect([copies(), drafts()]).toEqual([all, []])
  await again()
  expect([copies(), drafts()]).toEqual([all, []])
  await act('row:live')
  const waiting = () => Array.from(pane().el.querySelectorAll('.ai-chat__queued'), (row) => ['.ai-chat__queued-label', '.ai-chat__queued-text'].map((part) => row.querySelector(part)?.textContent).join(': '))
  expect(waiting()).toEqual(['Delivery unconfirmed: first', 'Not sent: waits'])
  expect(pane().input?.value).toBe('half')
  await act('resume')
  expect(sent()).toEqual(['first'])
  await press(Array.from(pane().el.querySelectorAll('button')).find(({ textContent }) => textContent === 'Send now'))
  await act('reply')
  expect(sent()).toEqual(['first', 'waits'])
  await again()
  expect(sent()).toEqual(['first', 'waits'])
  await press(rows('[data-run]').find(({ textContent }) => textContent?.includes('Delivery unconfirmed')))
  expect(waiting()).toEqual(['Delivery unconfirmed: first'])
  expect(pane().input?.value).toBe('half')
})

test('a box that was left can neither write nor clear', async () => {
  await act('row:a')
  await write('half')
  const old = pane().input!
  await act('row:b')
  await write('other')
  type(old, 'late')
  await wait()
  type(old, '')
  await wait()
  expect(pane().input?.value).toBe('other')
  expect(drafts().sort()).toEqual(['half', 'other'])
  // Also when the chat has a new box by now.
  await act('row:a')
  type(old, 'late')
  await wait()
  expect(pane().input?.value).toBe('half')
  expect(drafts().sort()).toEqual(['half', 'other'])
})

test.each(['its tab was not looked at yet', 'it has no tab'])('a message that comes back joins the text that is there already (%s)', async (how) => {
  await act('row:a')
  await write('half')
  if (how === 'it has no tab') await press(pane().tabs.find(({ id }) => id === pane().shown)?.close)
  await act('row:b')
  await again()
  expect(drafts()).toEqual(['half'])
  const manager = w.manager!
  const run = await manager.resumeAgentSession({ host: 'claude', sessionId: 'past-a', cwd: '/vault', name: 'Elsewhere' })
  manager.getConversation(run.id)!.send({ text: 'came back', attachments: [] })
  manager.stopRun(run.id)
  await wait()
  expect(drafts()).toEqual(['came back\nhalf'])
  await act('row:a')
  expect(pane().input?.value).toBe('came back\nhalf')
  expect(sent()).toEqual([])
})

test('a new chat in another pane does not take the place of the text of the first', async () => {
  // Its AI does not start, so the chat keeps the number that only its pane gave it.
  jest.spyOn(w.manager!, 'startAgentSession').mockRejectedValue(new Error('No agent'))
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  const first = pane()
  w.openPane()
  await wait()
  // Each pane counts its new chats by itself.
  ACTIONS.new(w, first)
  await wait()
  await act('new')
  await write('in the second')
  type(first.input!, 'in the first')
  await wait()
  expect(pane().input?.value).toBe('in the second')
  expect(drafts().sort()).toEqual(['in the first', 'in the second'])
})
