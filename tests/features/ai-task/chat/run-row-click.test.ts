import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import { flush } from '../aiRunTurnsHarness'
import { EarlierChat } from '../earlierChatHarness'
import { forgetElements } from '../chatTabs/fakeObsidian'
import { ChatPane, settle } from './chatPane'
import { FakeAcpClient } from './fakeAcpClient'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('../chatTabs/fakeObsidian')>('../chatTabs/fakeObsidian')
    .fakeObsidian(jest.requireActual<Record<string, unknown>>('../../../../__mocks__/obsidian.js')),
)
jest.mock('@/features/ai-task/ui/TerminalViewAdapter', () =>
  jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeTerminalScreen(),
)

const title = 'Morning briefing'
const task = 'Morning briefing.md'
const row = (pane: ChatPane) => pane.view.contentEl.querySelector<HTMLElement>('.ai-chat__row[data-run] .ai-chat__row-self')!

function emptyHistory(pane: ChatPane): void {
  const history = { refresh: async () => {}, prepareSearch: async () => {}, page: async () => ({ items: [], nextCursor: null }) }
  Object.assign(pane.manager!, { getSessionHistory: () => ({ folder: '/vault', history }) })
}

afterEach(() => {
  forgetElements()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

test('click after AI assigns a session, while the original task row is still shown', async () => {
  const days = new EarlierChat()
  const pane = new ChatPane()
  const { app } = days
  const store = new ChatThreadStore({})
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const start = FakeAcpClient.prototype.newSession
  jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(async function (this: FakeAcpClient) {
    await gate
    return start.call(this)
  })
  try {
    app['window'].deps.chatThreads = store
    app.aiTask(title, 'tc-task', days.daily({ scheduled_time: '00:00' }))
    await app.openView()
    await days.check()
    const [run] = days.live()
    const chat = days.chat()
    pane.manager = app.manager
    emptyHistory(pane)
    await pane.open()
    Object.assign(app.vault.app.workspace, { getLeavesOfType: pane.view.app.workspace.getLeavesOfType })
    await days.views.triggerOpenSessionHistory()
    await flush()
    const first = row(pane)
    expect(first.textContent).toContain(title)
    expect(chat.sessionId).toBeUndefined()
    expect(days.prompts()).toEqual([0])
    release()
    await flush()
    expect(store.find('claude', chat.sessionId)?.id).toBe(run.id)
    expect(row(pane)).toBe(first)
    expect(days.prompts()).toEqual([1])
    first.click()
    expect(pane.screen).toBe('chat ' + title)
    await days.leave('after the reply')
    await new Promise(resolve => window.setTimeout(resolve, 100))
    expect(pane.talk).toContain('Here it is.')
    expect(days.prompts()).toEqual([1])
  } finally {
    release()
    if (pane.isOpen) await pane.close()
    days.end()
  }
})

test.each(['another conversation', 'restarted task', 'another task', 'different project', 'other run id', 'replaced thread'])(
  'the old row must not open a different chat: %s', async change => {
    jest.useFakeTimers()
    const pane = new ChatPane()
    const manager = pane.manager!
    const store = new ChatThreadStore({})
    jest.spyOn(manager, 'getChatThreads').mockReturnValue(store)
    emptyHistory(pane)
    const talk = pane.addRun('run', title)
    const record = pane.runs.get('run')!
    Object.assign(record, { taskPath: task, origin: { task } })
    Object.assign(talk, { phase: { kind: 'opening' }, sessionId: undefined })
    const thread = { host: 'claude' as const, id: record.id, sessionId: 'assigned', task, name: title, startedAt: record.startedAt }
    const register = () => {
      talk.sessionId = record.sessionId = thread.sessionId
      talk.phase.kind = 'working'
      store.keep(thread)
    }
    if (change === 'replaced thread') register()
    await pane.open()
    try {
      pane.view.showList()
      await settle()
      const first = row(pane)
      if (change === 'another task') thread.task = 'Other.md'
      if (change === 'different project') Object.assign(thread, { project: 'Other project.md' })
      if (change === 'other run id') thread.id = 'other'
      if (change === 'replaced thread') jest.spyOn(store, 'find').mockReturnValue({ ...thread })
      else register()
      if (change === 'another conversation') pane.talks.set(record.id, { ...talk })
      if (change === 'restarted task') {
        record.status = 'stopped'
        pane.runs.delete(record.id)
        pane.addRun('next', title)
        Object.assign(pane.runs.get('next')!, { taskPath: task, origin: { task } })
      }
      const open = jest.spyOn(pane.view, 'openRun')
      first.click()
      expect(open).not.toHaveBeenCalled()
      expect(pane.screen).toBe('list')
      expect(pane.tabs).toEqual(['New chat'])
      expect(talk.sent).toEqual([])
    } finally {
      await pane.close()
    }
  },
)
