import type { WorkspaceLeaf } from 'obsidian'
import { ChatView } from '@/features/ai-task/ui/chat/ChatView'
import { World } from '@tests/features/ai-task/chatTabs/chatTabsWorld'
import { FakeAcpClient } from '@tests/features/ai-task/chat/fakeAcpClient'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeObsidian')>('@tests/features/ai-task/chatTabs/fakeObsidian')
    .fakeObsidian(jest.requireActual('obsidian')),
)

let w: World
let views: ChatView[]
beforeEach(() => {
  jest.useFakeTimers()
  w = new World()
  views = []
  w.canRead = true
})

afterEach(async () => {
  for (const view of views) await view.onClose()
  while (w.panes.length) w.closePane()
  w.turnOff()
  document.body.empty()
  World.leave = 'handled'
  jest.restoreAllMocks()
  jest.useRealTimers()
})

async function openThread() {
  const host = w['host']()
  const leaf = { app: host.app } as unknown as WorkspaceLeaf
  const view = new ChatView(leaf, host, undefined, {
    id: 'old-run', project: w.manager!.getChatThreads()!.find('claude', 'past-b')!.project!, permission: jest.fn(),
  })
  views.push(view)
  document.body.append(view.containerEl)
  await view.onOpen()
  await w.pass(300)
  return view
}

function type(view: ChatView, text: string) {
  const box = view.contentEl.querySelector('textarea')!
  box.value = text
  box.dispatchEvent(new Event('input'))
  return box
}

async function sidebar() {
  w.openPane()
  await w.pass(300)
  const view = w.pane!.view
  await view.openShared('old-run')
  await w.pass(300)
  return view
}

function submit(view: ChatView, text: string) {
  type(view, text).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
}

function connect(view: ChatView) {
  const state = view['screen']!.composer['options'].connection
  if (!state || !('connect' in state)) throw Error('Not connectable')
  state.connect()
}

async function close(view: ChatView) {
  const index = views.indexOf(view)
  if (index < 0) w.closePane()
  else await views.splice(index, 1)[0].onClose()
  await w.pass(300)
}

async function prepare(stage: string, side: boolean, two: boolean, writing: boolean, writeInFirst = false) {
  const a = await openThread()
  const b = side ? await sidebar() : await openThread()
  if (stage === 'opening') jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(() => new Promise(() => {}))
  connect(a)
  connect(b)
  await w.pass(300)
  const chat = a['conversation']!
  expect(b['conversation']).toBe(chat)
  if (stage === 'preparing') {
    chat['deps'].readNote = jest.fn(() => new Promise<string>(() => {}))
    a['screen']!.composer.restore({ text: '', attachments: [{ kind: 'note', path: 'Context.md', name: 'Context.md' }] })
  }
  if (stage === 'queued') {
    submit(a, 'Busy')
    await w.pass(300)
    w.processes[0].say('In progress')
    await w.pass(300)
  }
  submit(a, 'FIRST')
  await w.pass(300)
  if (writing && writeInFirst) type(a, 'Writing')
  if (two) {
    submit(b, 'SECOND')
    await w.pass(300)
  }
  if (writing && !writeInFirst) type(b, 'Writing')
  await w.pass(300)
  if (stage === 'opening') expect(chat.phase.kind).toBe('opening')
  if (stage === 'preparing') expect(chat['deps'].readNote).toHaveBeenCalled()
  if (stage === 'queued') expect(chat.queue.map(row => row.text)).toEqual(two ? ['FIRST', 'SECOND'] : ['FIRST'])
  return { a, b, run: a['chatTab']!.runId!, chat }
}

async function stopAt(stop: string, a: ChatView, b: ChatView, run: string) {
  if (stop === 'sender') return close(a)
  if (stop === 'other') return close(b)
  if (stop === 'stop-ai') w.manager!.stopRun(run)
  else {
    const right = w.pane?.view ?? await sidebar()
    const confirm = jest.spyOn(right as unknown as { confirmStop(): Promise<boolean> }, 'confirmStop').mockResolvedValue(true)
    await right['closeChat']('title', run, stop === 'tab' ? right['chatTab']! : undefined)
    expect(confirm).toHaveBeenCalledTimes(1)
  }
  await w.pass(400)
}

async function reopen(a: ChatView, b: ChatView, exit: string, side: boolean) {
  if (exit === 'reload' || exit === 'quit') {
    World.leave = exit === 'quit' ? 'quit' : 'handled'
    w.reload()
    for (const view of views.splice(0)) await view.onClose()
    await w.pass(1000)
    return openThread()
  }
  for (const view of exit === 'BA' ? [b, a] : [a, b]) {
    if (views.includes(view) || w.pane?.view === view) await close(view)
  }
  while (w.panes.length) w.closePane()
  const other = side ? sidebar : openThread
  for (const open of exit === 'BA' ? [other, openThread] : [openThread, other]) await open()
}

const matrix = ['opening', 'preparing', 'queued', 'handed'].flatMap(stage =>
  [false, true].flatMap(side => ['sender', 'other', 'tab', 'list', 'stop-ai'].flatMap(stop =>
    [false, true].flatMap(two => [false, true].flatMap(writing =>
      ['stay', 'AB', 'BA', 'reload', 'quit'].map(exit => ({ stage, side, stop, two, writing, exit })))))))

function savedWords() {
  const manager = w.manager!
  const drafts = (w['storage'].get('taskchute-plus.ai-chat-drafts.v1') ?? {}) as Record<string, string>
  const copies = manager.chatRecoveries(true)
  const runs = manager['deps'].sessionState!.load().map(s => s.record)
  const rows = [...copies.flatMap(copy => copy.rows), ...runs.flatMap(run => run.waiting ?? [])]
  const boxes = [...Object.values(drafts), ...copies.map(copy => copy.draft), ...runs.map(run => run.undelivered?.text)]
  const lines = boxes.flatMap(text => text?.split('\n') ?? [])
  const unconfirmed = rows.filter(row => row.evidence === 'unknown').map(row => row.text)
  const pending = rows.filter(row => row.evidence !== 'unknown').map(row => row.text)
  for (const { id, status } of manager.getRuns()) {
    if (status !== 'interrupted') continue
    const items = manager.getConversation(id)?.items ?? []
    items.forEach((item, i) => {
      const previous = items[i - 1]
      if (item.kind === 'notice' && item.text.includes('Delivery unconfirmed') && previous?.kind === 'user') {
        unconfirmed.push(previous.text)
      }
    })
  }
  return { drafts, lines, pending, unconfirmed }
}

async function checkSidebarTransfer(writing: boolean, previous: HTMLButtonElement | null) {
  const check = () => {
    const { drafts, pending } = savedWords()
    expect(drafts).toEqual({ 'claude:past-b': 'FIRST', ...(writing ? { 'project-thread:old-run': 'Writing' } : {}) })
    expect(pending).toEqual([])
    const thread = views[0].contentEl
    const sidebar = w.pane!.view.contentEl
    expect(thread.querySelector('textarea')?.value).toBe(writing ? 'Writing' : '')
    expect(sidebar.querySelector('textarea')?.value).toBe('FIRST')
    for (const pane of [thread, sidebar]) {
      expect(Array.from(pane.querySelectorAll('.ai-chat__queued-text'), el => el.textContent)).not.toContain('FIRST')
    }
    expect(w.processes.flatMap(agent => agent.messages)).toEqual(['Busy'])
  }
  check()
  await close(views[0])
  await close(w.pane!.view)
  World.leave = 'quit'
  w.reload()
  await openThread()
  const right = await sidebar()
  check()
  // No row remains in the thread. Even a delayed click from the old row cannot deliver another copy.
  expect(previous?.textContent).toBe('Send now')
  previous!.click()
  right.contentEl.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await w.pass(500)
  w.processes[1].reply()
  await w.pass(500)
  expect(w.processes.flatMap(agent => agent.messages)).toEqual(['Busy', 'FIRST'])
  expect(views[0].contentEl.querySelector('textarea')?.value).toBe(writing ? 'Writing' : '')
}

test.each(matrix)('$stage sidebar=$side $stop pair=$two writing=$writing $exit', async ({ stage, side, stop, two, writing, exit }) => {
  const writeInFirst = stop === 'other' || (side && (stop === 'tab' || stop === 'list'))
  const { a, b, run, chat } = await prepare(stage, side, two, writing, writeInFirst)
  const previous = a.contentEl.querySelector<HTMLButtonElement>('.ai-chat__queued-send')
  const handed = stage === 'handed'
  if (handed) {
    // The transport has the first prompt, but the agent has not written it to history.
    expect(chat.deliveries[0]).toMatchObject({ text: 'FIRST', handed: true, evidence: 'unknown' })
    expect(w.sessions.get('past-b')!.said.pop()).toMatchObject({ by: 'user', text: 'FIRST' })
  }
  await stopAt(stop, a, b, run)
  const navigation = stop === 'sender' || stop === 'other'
  expect(!!w.manager!.getRun(run)).toBe(navigation)
  if (exit !== 'stay') await reopen(a, b, exit, side)
  await w.pass(350)
  const { drafts, lines, pending, unconfirmed } = savedWords()
  expect(Object.keys(drafts).every(id => id === 'project-thread:old-run' || (side && id === 'claude:past-b'))).toBe(true)
  expect(lines.filter(line => line === 'Writing')).toEqual(writing ? ['Writing'] : [])
  const sent = w.processes.flatMap(agent => agent.messages)
  expect(sent).toEqual(handed ? ['FIRST'] : stage === 'queued' ? ['Busy'] : [])
  expect(w.processes).toHaveLength(1)
  const expected = [...(handed ? [] : ['FIRST']), ...(two ? ['SECOND'] : [])]
  const waiting: string[] = [...lines, ...pending].filter(text => text === 'FIRST' || text === 'SECOND')
  // An open chat may still own a stopped queue until the window closes.
  const original = exit === 'stay' || (navigation && (exit === 'AB' || exit === 'BA'))
  if (original && !pending.length && !navigation) {
    waiting.push(...(chat.undelivered?.text.split('\n') ?? []))
  }
  expect(waiting).toEqual(expected)
  if (stage === 'queued' && !navigation) {
    // Reopening the sidebar with room for a single stopped prompt brings it back to that box.
    const emptySidebarReopened = stop === 'stop-ai' ? !writing && exit !== 'stay' : exit === 'AB' || exit === 'BA'
    if (side && !two && emptySidebarReopened) return checkSidebarTransfer(writing, previous)
    expect(lines).toEqual(writing ? ['Writing'] : [])
    if (exit === 'stay') expect(chat.queue.map(row => row.text)).toEqual(expected)
    else expect(pending).toEqual(expected)
  }
  if (handed) {
    if (original && !unconfirmed.length) expect(chat.deliveries[0].evidence).toBe('unknown')
    else expect(unconfirmed.filter(text => text === 'FIRST')).toEqual(['FIRST'])
  }
})

test('leaving both thread panes does not stop the run or lose the unconfirmed prompt on a later stop-ai', async () => {
  const { a, b, run } = await prepare('handed', false, false, false)
  expect(w.sessions.get('past-b')!.said.pop()).toMatchObject({ by: 'user', text: 'FIRST' })
  await close(a)
  await close(b)
  expect(w.manager!.getRun(run)?.status).toBe('running')
  w.manager!.stopRun(run)
  await w.pass(400)
  w.reload()
  await openThread()
  w.openPane()
  await w.pass(400)
  const view = w.pane!.view
  const copies = view['activeChats']().filter(row => row.recover && row.runId === 'old-run')
  expect(copies).toHaveLength(1)
  copies[0].recover!()
  await w.pass(400)
  expect(view.contentEl.querySelector('.ai-chat__queued-label')?.textContent).toBe('Delivery unconfirmed')
  expect(view.contentEl.querySelector('.ai-chat__queued-text')?.textContent).toBe('FIRST')
  expect(w.processes.flatMap(agent => agent.messages)).toEqual(['FIRST'])
  expect(savedWords()).toMatchObject({ lines: [], pending: [], unconfirmed: ['FIRST'] })
})

test('a receipt between the stop snapshot and disconnect removes the warning once', async () => {
  const { run, chat } = await prepare('handed', true, false, true)
  const stop = chat.stopRequest.bind(chat)
  jest.spyOn(chat, 'stopRequest').mockImplementationOnce(() => {
    expect(savedWords().unconfirmed).toEqual(['FIRST'])
    w.processes[0].reply()
    stop()
  })
  w.manager!.stopRun(run)
  await w.pass(400)
  expect(chat.deliveries[0].evidence).toBe('received')
  expect(savedWords()).toMatchObject({ lines: ['Writing'], pending: [], unconfirmed: [] })
})

test.each(['discard', 'resend'])('a stale completion after %s cannot bring back the original warning', async action => {
  const { a, b, run } = await prepare('handed', false, false, false)
  const manager = w.manager!
  manager.stopRun(run)
  await w.pass(400)
  await close(a)
  await close(b)
  const copy = manager.chatRecovery('old-run', 'past-b')
  expect(copy?.rows).toMatchObject([{ text: 'FIRST', evidence: 'unknown', attempt: 1 }])
  if (action === 'discard') {
    expect(manager.discardChatRecovery('old-run', copy!.revision, 'past-b')).toBe(true)
  } else {
    const view = await sidebar()
    connect(view)
    await w.pass(400)
    const tab = view['chatTab']!
    expect(view['selectDraft'](tab, tab.record!)).toBe(true)
    const choice = manager.prepareChatRecoveryResend('old-run', copy!.revision, copy!.rows[0].id, 1)
    expect(choice?.warning).toBeTruthy()
    await choice!.confirmDuplicate!()
    await w.pass(400)
    expect(w.processes[1].messages).toEqual(['FIRST'])
    w.processes[1].reply()
    await w.pass(400)
  }
  w.processes[0].finish()
  await w.pass(400)
  expect(manager.chatRecovery('old-run', 'past-b')).toBeUndefined()
  expect(savedWords()).toMatchObject({ lines: [], pending: [], unconfirmed: [] })
})

test.each([false, true])('after stop-ai only the selected thread row goes out (sidebar=%s)', async side => {
  const { a, b, run } = await prepare('queued', side, true, true)
  await stopAt('stop-ai', a, b, run)
  const rows = () => Array.from(a.contentEl.querySelectorAll('.ai-chat__queued'))
  const messages = () => rows().map(row => row.querySelector('.ai-chat__queued-text')?.textContent)
  expect(messages()).toEqual(['FIRST', 'SECOND'])
  expect(b.contentEl.querySelector('textarea')?.value).toBe('Writing')
  // A stopped run has no agent. Continue the thread with a new prompt first.
  submit(a, 'New')
  await w.pass(500)
  w.processes[1].reply()
  await w.pass(500)
  expect(w.processes.flatMap(agent => agent.messages)).toEqual(['Busy', 'New'])
  expect(messages()).toEqual(['FIRST', 'SECOND'])
  const send = Array.from(rows()[1].querySelectorAll('button')).find(button => button.textContent === 'Send now')
  expect(send?.disabled).toBe(false)
  send!.click()
  await w.pass(500)
  expect(w.processes.flatMap(agent => agent.messages)).toEqual(['Busy', 'New', 'SECOND'])
  w.processes[1].reply()
  await w.pass(500)
  expect(w.processes.flatMap(agent => agent.messages)).toEqual(['Busy', 'New', 'SECOND'])
  expect(messages()).toEqual(['FIRST'])
})

test.each(['reply', 'tool', 'none'])('stop-ai after a resumed thread prompt with %s keeps only an unanswered warning', async progress => {
  const { run, chat } = await prepare('handed', false, false, false)
  const agent = w.processes[0]
  if (progress === 'reply') agent.say('Working on it')
  if (progress === 'tool') agent.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'read', title: 'Read' })
  await w.pass(300)
  expect(chat.items.at(-1)?.kind).toBe(progress === 'none' ? 'user' : progress)
  expect(chat.deliveries[0]).toMatchObject({ text: 'FIRST', handed: true, evidence: 'unknown' })
  w.manager!.stopRun(run)
  await w.pass(400)
  expect(agent.messages).toEqual(['FIRST'])
  expect(savedWords().unconfirmed).toEqual(progress === 'none' ? ['FIRST'] : [])
})
