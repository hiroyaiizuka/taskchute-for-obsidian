import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { ChatPane, settle } from './chatPane'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeObsidian(jest.requireActual<Record<string, unknown>>('../../../../__mocks__/obsidian.js')),
)
jest.mock('@/features/ai-task/ui/chat/ChatList', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeChatList())
jest.mock('@/features/ai-task/ui/TerminalViewAdapter', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeTerminalScreen())
jest.mock('@/ui/modals/ConfirmModal', () => ({ showConfirmModal: jest.fn() }))

let pane: ChatPane

beforeEach(async () => {
  jest.useFakeTimers()
  document.body.empty()
  jest.mocked(showConfirmModal).mockResolvedValue(true)
  pane = await new ChatPane().open()
})

afterEach(async () => {
  await pane.close()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

test('a narrow pane opens on the input and the list button still opens the list', async () => {
  expect(pane.view.contentEl.hasClass('is-wide')).toBe(false)
  expect(pane.screen).toBe('chat New chat')
  expect(pane.input.placeholder).toBe('Message Claude')
  await pane.showList()
  expect(pane.screen).toBe('list')
  await pane.press('New chat')
  expect(pane.screen).toBe('chat New chat')
  pane.view.showList('all')
  expect(pane.screen).toBe('list')
  expect(pane.runs.size).toBe(0)
})

test('opening a new tab twice starts nothing, typing starts once and never sends', async () => {
  await pane.pick('Claude')
  pane.view.openNew({})
  await settle()
  expect(pane.runs.size).toBe(0)
  const finish = pane.waits.hold('start')
  const input = pane.input
  input.focus()
  pane.write('a')
  pane.write('abc')
  input.setSelectionRange(1, 2)
  expect(pane.runs.size).toBe(1)
  await finish()
  expect(pane.input).toBe(input)
  expect(document.activeElement).toBe(input)
  expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(['abc', 1, 2])
  expect(pane.talks.get('new 1')?.sent).toEqual([])
})

test('a send during startup follows its tab and leaves later typing alone', async () => {
  const finish = pane.waits.hold('start')
  await pane.send('hello')
  pane.write('later')
  await pane.openPast('B')
  await finish()
  expect(pane.screen).toBe('chat B')
  expect(pane.runs.size).toBe(1)
  expect(pane.talks.get('new 1')?.sent).toEqual(['hello'])
  await pane.press(pane.tabs[0])
  expect(pane.input.value).toBe('later')
})

test('an attachment alone starts only on send and reaches the first message once', async () => {
  const file = { name: 'image.png', type: 'image/png', size: 1, arrayBuffer: () => Promise.resolve(new Uint8Array([1]).buffer) }
  pane.input.dispatchEvent(Object.assign(new Event('paste'), { clipboardData: { files: [file] } }))
  await settle()
  expect(pane.runs.size).toBe(0)
  const finish = pane.waits.hold('start')
  pane.view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__send')!.click()
  const send = jest.spyOn(pane.manager!.getConversation('new 1')!, 'send')
  await finish()
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith({ text: '', attachments: [expect.objectContaining({ name: 'image.png', data: 'AQ==' })] })
})

test('restores the last conversation and its neighbors without starting an AI', async () => {
  pane.recorded.add('A')
  pane.recorded.add('B')
  await pane.openPast('A')
  await pane.openPast('B')
  await pane.press('A')
  await pane.close()
  await pane.open()
  expect(pane.tabs).toEqual(['A', 'B'])
  expect(pane.screen).toBe('chat A')
  expect(pane.talk).toContain('A')
  await pane.press('A', 'close')
  expect(pane.screen).toBe('chat B')
  await pane.press('B', 'close')
  expect(pane.screen).toBe('chat New chat')
  expect(pane.runs.size).toBe(0)
  expect(pane.looked.some(({ isAlive }) => isAlive)).toBe(false)
})

test('only an explicit history row can fetch missing messages through an AI', async () => {
  await pane.openPast('A')
  expect(pane.looked).toHaveLength(1)
  await pane.close()
  await pane.open()
  expect(pane.screen).toBe('chat A')
  await pane.press('A')
  expect(pane.looked).toHaveLength(1)
  expect(pane.runs.size).toBe(0)
  await pane.openPast('A')
  expect(pane.looked).toHaveLength(2)
})

test('closing during startup never reopens a stopping run in place of the draft', async () => {
  await pane.openPast('A')
  await pane.pick('Claude')
  pane.write('draft')
  await pane.press('New chat', 'close')
  expect(pane.stopAsked).toEqual(['new 1'])
  expect(pane.runs.get('new 1')?.status).toBe('stopping')
  await pane.pick('Claude')
  expect(pane.view.contentEl.querySelector('.ai-chat__open-tab.is-active')?.getAttribute('data-tab')).not.toBe('new 1')
  expect(pane.input.value).toBe('draft')
})

test('repeated requests while starting do not duplicate the run or the first send', async () => {
  const finish = pane.waits.hold('start')
  pane.write('hello')
  pane.view.openNew({})
  await pane.pick('Claude')
  await pane.send('hello')
  await pane.send('second')
  expect(pane.runs.size).toBe(1)
  await finish()
  expect(pane.talks.get('new 1')?.sent).toEqual(['hello', 'second'])
  expect(pane.tabs).toEqual(['hello'])
})

test('a failed send comes back before later typing and is only sent on explicit retry', async () => {
  const start = jest.spyOn(pane.manager!, 'startAgentSession')
  const finish = pane.waits.hold('start')
  await pane.send('hello')
  pane.write('later')
  await finish(new Error('offline'))
  expect(pane.input.value).toBe('hello\nlater')
  expect(start).toHaveBeenCalledTimes(1)
  pane.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  await settle()
  expect(start).toHaveBeenCalledTimes(2)
  expect(pane.talks.get('new 1')?.sent).toEqual([])
  expect(pane.talks.get('new 2')?.sent).toEqual(['hello\nlater'])
})

test('restoring a running chat keeps its draft, without starting or sending again', async () => {
  const start = jest.spyOn(pane.manager!, 'startAgentSession')
  await pane.send('sent')
  pane.write('unfinished')
  await pane.close()
  await pane.open()
  expect(pane.screen).toBe('chat sent')
  expect(pane.input.value).toBe('unfinished')
  expect(pane.talks.get('new 1')?.sent).toEqual(['sent'])
  expect(start).toHaveBeenCalledTimes(1)
})

test('an empty tab beside the last conversation remains selectable after reopening', async () => {
  pane.recorded.add('A')
  await pane.openPast('A')
  await pane.pick('Claude')
  await pane.press('A')
  expect(pane.tabs).toEqual(['A', 'New chat'])
  await pane.close()
  await pane.open()
  expect(pane.screen).toBe('chat A')
  expect(pane.tabs).toEqual(['A', 'New chat'])
  await pane.press('New chat')
  expect(pane.input.value).toBe('')
  expect(pane.runs.size).toBe(0)
})

test('opening the same new chat from another tab while starting keeps one composer and its draft', async () => {
  const finish = pane.waits.hold('start')
  pane.write('unfinished')
  await pane.openPast('A')
  await pane.pick('Claude')
  expect(pane.input.value).toBe('unfinished')
  await finish()
  expect(pane.tabs).toEqual(['New chat', 'A'])
  expect(pane.input.value).toBe('unfinished')
  expect(pane.runs.size).toBe(1)
})

test.each([
  ['list', 'list', 'chat B'],
  ['new', 'chat New chat', 'chat New chat'],
  ['run', 'chat running', 'chat running'],
  ['row', 'chat A', 'chat A'],
])('restores saved neighbors despite pressing %s during history refresh', async (action, screen, reopened) => {
  pane.recorded.add('A')
  pane.recorded.add('B')
  await pane.openPast('A')
  await pane.openPast('B')
  await pane.close()
  const finish = pane.waits.hold('refresh')
  jest.spyOn(pane.manager!.getSessionHistory()!.history, 'refresh').mockImplementationOnce(() => pane.waits.of('refresh'))
  await pane.open()
  if (action === 'list') pane.view.showList('all')
  if (action === 'new') pane.view.openNew({})
  if (action === 'row') await pane.openPast('A')
  if (action === 'run') {
    pane.addRun('running')
    pane.view.openRun('running')
  }
  await finish()
  expect(pane.screen).toBe(screen)
  await pane.close()
  await pane.open()
  expect(pane.tabs.slice(0, 2)).toEqual(['A', 'B'])
  expect(pane.screen).toBe(reopened)
  expect(pane.tabs).toHaveLength(action === 'new' || action === 'run' ? 3 : 2)
  expect(pane.runs.size).toBe(action === 'run' ? 1 : 0)
})

test('a send during history refresh keeps the run attached for confirm and stop', async () => {
  pane.recorded.add('A')
  await pane.openPast('A')
  await pane.close()
  const finish = pane.waits.hold('refresh')
  jest.spyOn(pane.manager!.getSessionHistory()!.history, 'refresh').mockImplementationOnce(() => pane.waits.of('refresh'))
  await pane.open()
  await pane.openPast('A')
  await pane.send('continue')
  expect(pane.talks.get('run of A')?.sent).toEqual(['continue'])
  await finish()
  expect(pane.tabs).toHaveLength(1)
  const confirm = jest.mocked(showConfirmModal).mockClear().mockResolvedValueOnce(false)
  await pane.press(pane.tabs[0], 'close')
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(pane.stopAsked).toEqual([])
  await pane.press(pane.tabs[0], 'close')
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(pane.stopAsked).toEqual(['run of A'])
})

test('a session id arriving in the background keeps the draft on reopen', async () => {
  pane.write('half')
  const talk = pane.talks.get('new 1')!
  Object.assign(talk, { sessionId: undefined })
  await settle()
  pane.recorded.add('A')
  await pane.openPast('A')
  talk.sessionId = 'late'
  pane.view.showList('all')
  await pane.close()
  await pane.open()
  await pane.press('New chat')
  expect(pane.input.value).toBe('half')
  expect(talk.sent).toEqual([])
  expect(pane.runs.size).toBe(1)
})

test.each(['sent', 'task', 'undelivered', 'held'])('a saved blank cannot replace an interrupted chat with %s work', async (kind) => {
  pane.write('x')
  pane.write('')
  await settle()
  await pane.close()
  const run = pane.runs.get('new 1')!
  run.status = 'interrupted'
  const draft = { text: 'pending', attachments: [] }
  if (kind === 'sent') run.events.push({ kind: 'user-text', text: 'sent' })
  if (kind === 'task') run.taskPath = 'task.md'
  if (kind === 'undelivered') run.undelivered = draft
  if (kind === 'held') Object.assign(pane.talks.get(run.id)!, { queue: [{ ...draft, id: 1, isHeld: true }], canSendNow: () => false })
  await pane.open()
  expect(pane.view.contentEl.querySelector('.ai-chat__open-tab.is-active')?.getAttribute('data-tab')).toBe(run.id)
  expect(pane.runs.size).toBe(1)
  expect(pane.talks.get(run.id)?.sent).toEqual([])
})

test.each([{ project: 'Course.md' }, { bot: 'Helper' }])('retains an unstarted sidebar origin %j', async (origin) => {
  pane.view.openNew(origin)
  await pane.close()
  await pane.open()
  expect(pane.runs.size).toBe(0)
  const start = jest.spyOn(pane.manager!, 'startAgentSession')
  pane.write('draft')
  await settle()
  expect(start).toHaveBeenCalledWith(expect.objectContaining(origin))
})

test('only an explicit shared history choice fetches missing messages for the selected thread', async () => {
  pane.withBot.push('A', 'B')
  await pane.view.openShared('B')
  expect(pane.talk).toContain('B')
  expect(pane.looked).toHaveLength(1)
  await pane.close()
  await pane.open()
  await pane.press('B')
  expect(pane.looked).toHaveLength(1)
})

test('finishing a project start leaves the other active input alone', async () => {
  pane.addRun('other', '')
  const finish = pane.waits.hold('start')
  pane.view.openNew({ project: 'Course.md' })
  pane.write('project')
  await pane.openRun('other')
  pane.write('other draft')
  await finish()
  expect(pane.stopAsked).toEqual([])
  expect(pane.input.value).toBe('other draft')
  expect(pane.tabs).toHaveLength(2)
})

test('after a failed start typing does not retry until explicit send', async () => {
  const start = jest.spyOn(pane.manager!, 'startAgentSession')
  pane.view.openNew({ project: 'Course.md' })
  const finish = pane.waits.hold('start')
  pane.write('a')
  await finish(new Error('instructions unavailable'))
  pane.write('ab')
  await settle()
  expect(start).toHaveBeenCalledTimes(1)
  expect(pane.input.value).toBe('ab')
  await pane.send('abc')
  expect(start).toHaveBeenCalledTimes(2)
  expect(pane.talks.get('new 2')?.sent).toEqual(['abc'])
})
