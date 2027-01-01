import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import { flush } from '../aiRunTurnsHarness'
import { EarlierChat } from '../earlierChatHarness'
import { forgetElements } from '../chatTabs/fakeObsidian'
import { ChatPane, past, settle } from './chatPane'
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

describe('pressing a live row while the list changes', () => {
  let pane: ChatPane
  let first: HTMLElement
  const pointer = (target: EventTarget, type: string) =>
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, isPrimary: true }))
  const click = (target: HTMLElement) => target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))

  beforeEach(async () => {
    jest.useFakeTimers()
    pane = new ChatPane()
    emptyHistory(pane)
    pane.addRun('run', title)
    await pane.open()
    pane.view.showList()
    await settle(400)
    first = row(pane)
  })

  afterEach(async () => {
    if (pane.isOpen) await pane.close()
  })

  test.each(['run update', 'history refresh'])('%s between down and up opens once without sending', async cause => {
    const talk = pane.talks.get('run')!
    pane.view.openRun('run')
    pane.write('Half a thought')
    Object.assign(talk, { canSendNow: () => false })
    talk.queue.push({ text: 'waiting', attachments: [] })
    pane.view.showList()
    await settle(400)
    first = row(pane)
    const open = jest.spyOn(pane.view, 'openRun')
    pointer(first, 'pointerdown')
    if (cause === 'run update') await pane.change('run', {})
    else await pane.view['list']!.refresh()
    expect(open).not.toHaveBeenCalled()
    expect(talk.sent).toEqual([])
    const released = row(pane)
    pointer(released, 'pointerup')
    // The browser emits click only if the original target survived.
    if (first === released) click(released)
    await settle(400)
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith('run')
    expect(pane.screen).toBe('chat ' + title)
    expect(pane.input.value).toBe('Half a thought')
    expect(talk.queue.map(item => item.text)).toEqual(['waiting'])
    expect(talk.sent).toEqual([])
  })

  test('history already loading and repeated changes draw the latest rows once after release', async () => {
    const list = pane.view['list']!
    const history = pane.manager!.getSessionHistory()!.history
    const active = jest.spyOn(list['host'], 'active')
    let resume!: () => void
    const gate = new Promise<void>(resolve => { resume = resolve })
    history.page = async () => {
      await gate
      return { items: [{ ...past('earlier'), updatedAt: Date.now() }], nextCursor: null }
    }
    const loading = list.refresh()
    await settle()
    pointer(first, 'pointerdown')
    resume()
    await loading
    await pane.change('run', { taskName: 'Intermediate' })
    await list.refresh()
    await pane.change('run', { taskName: 'Latest' })
    expect(active).not.toHaveBeenCalled()
    expect(row(pane)).toBe(first)
    pointer(document.body, 'pointerup')
    await settle()
    expect(active).toHaveBeenCalledTimes(1)
    expect(row(pane).textContent).toContain('Latest')
    expect(list.el.querySelector('[data-session="earlier"]')).not.toBeNull()
  })

  test.each(['outside', 'close', 'drag', 'pointercancel', 'blur', 'outside window'])(
    'release or cancellation on %s does not open and leaves updates working', async where => {
      const open = jest.spyOn(pane.view, 'openRun')
      const text = first.querySelector<HTMLElement>('.tree-item-inner')!
      pointer(text, 'pointerdown')
      await pane.change('run', { taskName: 'Updated' })
      expect(row(pane)).toBe(first)
      if (where === 'blur') window.dispatchEvent(new Event('blur'))
      if (where === 'pointercancel') pointer(text, 'pointercancel')
      if (where === 'outside window') pointer(text, 'pointerout')
      if (where === 'outside') pointer(document.body, 'pointerup')
      if (where === 'drag') text.dispatchEvent(new Event('dragstart', { bubbles: true }))
      if (where === 'close') {
        pointer(first.querySelector('button')!, 'pointerup')
        // The row head is the common ancestor of the title and the close button.
        click(first.querySelector<HTMLElement>('.ai-chat__row-head')!)
      }
      await settle(400)
      expect(open).not.toHaveBeenCalled()
      expect(pane.screen).toBe('list')
      expect(row(pane).textContent).toContain('Updated')
      await pane.change('run', { taskName: 'Latest' })
      expect(row(pane).textContent).toContain('Latest')
      expect(pane.talks.get('run')!.sent).toEqual([])
    },
  )

  test('closing the pane discards a pending redraw and the new pane handles clicks', async () => {
    pointer(first, 'pointerdown')
    await pane.change('run', { taskName: 'Renamed' })
    expect(row(pane)).toBe(first)
    const old = pane.view['list']!
    const render = jest.spyOn(old, 'render')
    await pane.close()
    pointer(window, 'pointerup')
    await settle(400)
    expect(render).not.toHaveBeenCalled()
    await pane.open()
    pane.view.showList()
    await settle(400)
    expect(row(pane).textContent).toContain('Renamed')
    row(pane).click()
    expect(pane.screen).toBe('chat Renamed')
  })
})
