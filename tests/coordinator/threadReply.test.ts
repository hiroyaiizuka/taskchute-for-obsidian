import { Notice, type WorkspaceLeaf } from 'obsidian'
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

test('opening one project thread keeps its own draft without starting AI or taking the sidebar draft', async () => {
  w.openPane()
  await w.pass(300)
  await w.pane!.view.openShared('old-run')
  await w.pass(300)
  const side = type(w.pane!.view, 'sidebar')
  const first = await openThread()
  expect(first.contentEl.querySelector('.ai-chat__list, .ai-chat__tabs, .ai-chat__terminals')).toBeNull()
  expect(first.contentEl.textContent).toContain('Question of past-b')
  expect(first.contentEl.querySelector('textarea')?.value).toBe('')
  expect(type(first, 'thread').placeholder).toBe('Reply in thread')
  await views.pop()!.onClose()
  const again = await openThread()
  expect(again.contentEl.querySelector('textarea')?.value).toBe('thread')
  expect(side.value).toBe('sidebar')
  expect(w.processes).toHaveLength(0)
})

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

test.each(['connect', 'send'])('simultaneous send and %s start one agent and keep each message once', async other => {
  const right = await sidebar()
  const thread = await openThread()
  const start = jest.spyOn(w.manager!, 'resumeAgentSession')
  const task = jest.spyOn(thread['host'], 'resumeTask')
  submit(thread, 'from project')
  if (other === 'send') submit(right, 'from sidebar')
  else connect(right)
  await w.pass(300)
  expect(start).toHaveBeenCalledTimes(1)
  expect(task).toHaveBeenCalledTimes(1)
  expect(thread['conversation']).toBe(right['conversation'])
  w.processes[0].reply()
  await w.pass(300)
  expect(w.processes[0].messages.sort()).toEqual(other === 'send' ? ['from project', 'from sidebar'] : ['from project'])
  expect(w.processes[0].currentSessionId).toBe('past-b')
  await views.pop()!.onClose()
  expect((await openThread()).contentEl.querySelector('textarea')?.value).toBe('')
})

test('closing the first of two connecting panes leaves the check alive for the other', async () => {
  const right = await sidebar()
  const thread = await openThread()
  w.holding = 'connect'
  connect(thread)
  connect(right)
  await views.pop()!.onClose()
  w.holding = null
  expect(w.waits).toHaveLength(1)
  w.waits[0].answer(true)
  await w.pass(300)
  expect(right['screen']!.composer['options'].connection?.kind).toBe('connected')
  expect(w.processes[0].messages).toEqual([])
})

test('connection sharing compares folders like history does', async () => {
  const right = await sidebar()
  const thread = await openThread()
  const path = (view: ChatView, cwd: string) => {
    const shown = view['shown']
    if (shown?.kind !== 'past') throw Error('Missing history')
    shown.chat.cwd = cwd
  }
  path(thread, 'C:/Project/')
  path(right, 'c:/project')
  const start = jest.spyOn(w.manager!, 'resumeAgentSession')
  connect(thread)
  connect(right)
  await w.pass(300)
  expect(start).toHaveBeenCalledTimes(1)
  expect(right['conversation']).toBe(thread['conversation'])
})

test.each(['thread', 'sidebar'])('Send now in the %s submits a held row shared by two connected panes once', async source => {
  const right = await sidebar()
  const thread = await openThread()
  thread['conversation']!.showEvents([], undefined, false, [
    { id: 'one', attempt: 1, intent: 'stopped', evidence: 'queued', text: 'held' },
  ])
  connect(thread)
  connect(right)
  await w.pass(300)
  expect(right['conversation']).toBe(thread['conversation'])
  expect(w.processes[0].messages).toEqual([])
  const buttons = [thread, right].map(view => view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__queued-send')!)
  if (source === 'sidebar') buttons.reverse()
  buttons.forEach(button => button.click())
  await w.pass(300)
  expect(w.processes[0].messages).toEqual(['held'])
  expect(thread['conversation']!.queue).toHaveLength(0)
})

test.each(['thread', 'sidebar'])('closing a sidebar tab stops the shared run with another %s open', async other => {
  const right = await sidebar()
  const thread = other === 'thread' ? await openThread() : await sidebar()
  connect(thread)
  connect(right)
  await w.pass(300)
  const run = right['chatTab']!.runId!
  const confirm = jest.spyOn(right as unknown as { confirmStop(): Promise<boolean> }, 'confirmStop').mockResolvedValue(true)
  await right['closeChat']('title', run, right['chatTab']!)
  await w.pass(300)
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(w.manager!.getRun(run)?.status).not.toBe('running')
  expect(thread['conversation']?.phase.kind).toBe('ended')
  expect(right['chatTab']?.runId).not.toBe(run)
})

test('a solved thread reopens only when its own prompt reaches the agent', async () => {
  const marks = { read: jest.fn(async () => ({ closedAt: Date.now() - 5000 })), reopenAfterSend: jest.fn() }
  Object.assign(w.manager!['deps'], { threadMarks: marks })
  const thread = await openThread()
  expect(marks.reopenAfterSend).not.toHaveBeenCalled()
  submit(thread, 'continue')
  await w.pass(300)
  w.processes[0].reply()
  await w.pass(300)
  expect(marks.reopenAfterSend).toHaveBeenCalledTimes(1)
  expect(marks.reopenAfterSend).toHaveBeenCalledWith('old-run', expect.any(Number), { kind: 'chat' })
})

test('rejected resume keeps the draft without reopening the solved thread', async () => {
  const marks = { read: jest.fn(), reopenAfterSend: jest.fn() }
  Object.assign(w.manager!['deps'], { threadMarks: marks })
  const thread = await openThread()
  jest.spyOn(w.manager!, 'resumeAgentSession').mockRejectedValueOnce(Error('offline'))
  submit(thread, 'retry later')
  await w.pass(300)
  expect(thread.contentEl.querySelector('textarea')?.value).toBe('retry later')
  expect(marks.reopenAfterSend).not.toHaveBeenCalled()
  expect(w.processes).toHaveLength(0)
})

test('a destination changed to another project cannot receive a stale reply', async () => {
  const thread = await openThread()
  w.manager!.getChatThreads()!.find('claude', 'past-b')!.project = 'Elsewhere.md'
  submit(thread, 'private')
  await w.pass(300)
  expect(w.processes).toHaveLength(0)
  expect(thread.contentEl.querySelector('textarea')?.value).toBe('private')
})

test.each(['success', 'write failed', 'before cancel', 'cancel failed', 'changed', 'after cancel', 'startup failed'])(
  'a free answer is saved before cancellation and sent only after it: %s', async state => {
    const thread = await openThread()
    const app = thread['host'].app
    const key = 'taskchute-plus.ai-chat-drafts.v1'
    const saved = () => JSON.stringify(app.loadLocalStorage(key))
    const canceled = jest.fn()
    const cancel = jest.fn(async (owns: () => boolean) => {
      expect(saved()).toContain('project-answer:old-run')
      expect(saved()).toContain('my words')
      expect(w.processes).toHaveLength(0)
      if (state === 'before cancel') await views.pop()!.onClose()
      if (!owns() || state === 'cancel failed' || state === 'changed') return false
      canceled()
      if (state === 'after cancel') await views.pop()!.onClose()
      return true
    })
    Object.assign(thread['thread']!, { pendingQuestion: () => cancel })
    if (state === 'startup failed') jest.spyOn(w.manager!, 'resumeAgentSession').mockRejectedValueOnce(Error('offline'))
    const box = type(thread, 'my words')
    if (state === 'write failed') jest.spyOn(app, 'saveLocalStorage').mockImplementationOnce(() => { throw Error('full') })
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await w.pass(300)
    expect(cancel).toHaveBeenCalledTimes(state === 'write failed' ? 0 : 1)
    expect(canceled).toHaveBeenCalledTimes(['success', 'after cancel', 'startup failed'].includes(state) ? 1 : 0)
    expect(w.processes.flatMap(agent => agent.messages)).toEqual(state === 'success' ? ['my words'] : [])
    if (views.length) await views.pop()!.onClose()
    const again = await openThread()
    const waiting = again.contentEl.querySelector('.ai-chat__queued-text')?.textContent
    const writing = again.contentEl.querySelector('textarea')?.value
    if (state === 'success') expect([waiting, writing]).toEqual([undefined, ''])
    else expect([waiting, writing].filter(text => text === 'my words')).toHaveLength(1)
    if (state === 'after cancel') {
      expect(w.processes).toHaveLength(0)
      const send = again.contentEl.querySelector<HTMLButtonElement>('.ai-chat__queued-send')!
      send.click()
      send.click()
      await w.pass(300)
      expect(w.processes.flatMap(agent => agent.messages)).toEqual(['my words'])
    }
  },
)

test('unreadable history stays disconnected until an explicit action', async () => {
  w.canRead = false
  const thread = await openThread()
  expect(w.processes).toHaveLength(0)
  expect(thread.contentEl.querySelector('textarea')).not.toBeNull()
  expect(thread.contentEl.textContent).not.toContain('Back to the list')
})

test('the pending answer keeps any text written during cancellation and never auto-sends on a second opening', async () => {
  const thread = await openThread()
  let release!: (result: boolean) => void
  const delayed = new Promise<boolean>(done => { release = done })
  Object.assign(thread['thread']!, { pendingQuestion: () => () => delayed })
  submit(thread, 'one')
  type(thread, 'next draft')
  release(true)
  await w.pass(300)
  expect(w.processes.flatMap(agent => agent.messages)).toEqual(['one'])
  await views.pop()!.onClose()
  const again = await openThread()
  expect(again.contentEl.querySelector('textarea')?.value).toBe('next draft')
})

test('a second message waits in the shared queue while the agent is waiting on a question', async () => {
  const right = await sidebar()
  const thread = await openThread()
  connect(thread)
  connect(right)
  await w.pass(300)
  submit(thread, 'begin')
  await w.pass(300)
  submit(thread, 'second')
  await w.pass(300)
  for (const pane of [right, thread]) {
    expect(pane.contentEl.querySelector('.ai-chat__queued-text')?.textContent).toBe('second')
  }
  expect(w.processes[0].messages).toEqual(['begin'])
  await views.pop()!.onClose()
  w.processes[0].reply()
  await w.pass(300)
  expect(w.processes[0].messages).toEqual(['begin', 'second'])
})

test.each(['sidebar', 'thread'])('the open %s follows an agent started by the other view without sending its draft', async source => {
  const right = await sidebar()
  const thread = await openThread()
  const [writer, reader] = source === 'thread' ? [right, thread] : [thread, right]
  type(reader, 'keep writing')
  submit(writer, 'one')
  await w.pass(300)
  submit(writer, 'later')
  await w.pass(300)
  expect(reader['conversation']).toBe(writer['conversation'])
  expect(reader.contentEl.querySelector('textarea')?.value).toBe('keep writing')
  expect(reader.contentEl.querySelector('.ai-chat__queued-text')?.textContent).toBe('later')
  expect(w.processes[0].messages).toEqual(['one'])
})

test('a fixed reply cannot launch or send while its project is replaced during resume', async () => {
  const thread = await openThread()
  w.holding = 'task'
  submit(thread, 'do not redirect')
  expect(w.waits.map(request => request.what)).toEqual(['task start'])
  w.manager!.getChatThreads()!.find('claude', 'past-b')!.project = 'Other.md'
  w.holding = null
  w.waits[0].answer(true)
  await w.pass(300)
  expect(w.processes).toHaveLength(0)
  expect(thread.contentEl.querySelector('textarea')?.value).toBe('do not redirect')
})

test('stopping from the sidebar during note cancellation leaves the answer held for manual send', async () => {
  const thread = await openThread()
  submit(thread, 'ask')
  await w.pass(300)
  const right = await sidebar()
  const chat = right['conversation']!
  let release!: (result: boolean) => void
  const delayed = new Promise<boolean>(done => { release = done })
  Object.assign(thread['thread']!, { pendingQuestion: () => () => delayed })
  submit(thread, 'keep this')
  chat.stopReply()
  release(true)
  await w.pass(300)
  expect(thread.contentEl.querySelector('.ai-chat__queued-text')?.textContent).toBe('keep this')
  expect(w.processes[0].messages).toEqual(['ask'])
})

test('one failed launch gives both drafts back and reports the failure once', async () => {
  const right = await sidebar()
  const thread = await openThread()
  type(right, 'from sidebar')
  const start = jest.spyOn(w.manager!, 'resumeAgentSession').mockRejectedValueOnce(Error('offline'))
  submit(thread, 'from thread')
  connect(right)
  await w.pass(300)
  expect(start).toHaveBeenCalledTimes(1)
  expect(w.processes).toHaveLength(0)
  expect(thread.contentEl.querySelector('textarea')?.value).toBe('from thread')
  expect(right.contentEl.querySelector('textarea')?.value).toBe('from sidebar')
  expect(right['screen']!.composer['options'].connection?.kind).toBe('failed')
  expect(jest.mocked(Notice).mock.calls.filter(([text]) => typeof text === 'string' && text.includes('offline'))).toHaveLength(1)
})

test('failed agent startup after cancel keeps the text in the original thread and leaves it resolved', async () => {
  const marks = { read: jest.fn(), reopenAfterSend: jest.fn() }
  Object.assign(w.manager!['deps'], { threadMarks: marks })
  const thread = await openThread()
  const cancel = jest.fn(async () => true)
  Object.assign(thread['thread']!, { pendingQuestion: () => cancel })
  jest.spyOn(FakeAcpClient.prototype, 'start').mockRejectedValueOnce(Error('offline'))
  submit(thread, 'saved answer')
  await w.pass(300)
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(marks.reopenAfterSend).not.toHaveBeenCalled()
  expect(w.processes.flatMap(agent => agent.messages)).toEqual([])
  await views.pop()!.onClose()
  const again = await openThread()
  const text = [again.contentEl.querySelector('textarea')?.value, again.contentEl.textContent].join(' ')
  expect(text.match(/saved answer/g)).toHaveLength(1)
  expect(w.processes.flatMap(agent => agent.messages)).toEqual([])
})

test('closing the thread during task startup revokes only the newly started timer and keeps the reply', async () => {
  const thread = await openThread()
  const host = thread['host']
  const manager = w.manager!
  let finish!: () => void
  const gate = new Promise<void>(done => { finish = done })
  host.resumeTask = async chat => {
    await gate
    const run = await manager.resumeAgentSession({ host: chat.host, sessionId: chat.sessionId!, cwd: chat.cwd, name: chat.title })
    run.taskPath = 'Tasks/Review.md'
    return run.id
  }
  const cancel = jest.fn(async (run: Parameters<typeof host.stop>[0]) => manager.stopRun(run.id))
  host.cancelStart = cancel
  submit(thread, 'wait for me')
  await views.pop()!.onClose()
  finish()
  await w.pass(300)
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(w.processes.flatMap(agent => agent.messages)).toEqual([])
  const again = await openThread()
  expect(again.contentEl.querySelector('textarea')?.value).toBe('wait for me')
})

function draftsHere() {
  return Object.values((w['app'].loadLocalStorage('taskchute-plus.ai-chat-drafts.v1') ?? {}) as Record<string, string>)
}

function waitingHere() {
  return w.manager!['deps'].sessionState!.load().flatMap(s => s.record.waiting?.map(row => row.text) ?? [])
}

test.each(['resuming', 'opening', 'close', 'queued', 'preparing'])('the fixed thread has one owner for a submitted draft during %s', async stage => {
  const thread = await openThread()
  let ready!: () => void
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(function (this: FakeAcpClient) {
    return new Promise<void>(resolve => { ready = () => { this.isRunning = true; resolve() } })
  })
  if (stage === 'resuming') {
    submit(thread, 'Only once')
    type(thread, 'Next draft')
  } else if (stage === 'opening' || stage === 'close') submit(thread, 'Only once')
  else connect(thread)
  await w.pass(300)
  const chat = thread['conversation']!
  let prepared: (() => void) | undefined
  if (stage === 'preparing') chat['deps'].readNote = () => new Promise(resolve => { prepared = () => resolve('context') })
  if (stage === 'preparing' || stage === 'queued') {
    ready()
    await w.pass(300)
    if (stage === 'queued') {
      submit(thread, 'Busy')
      await w.pass(300)
    }
    if (stage === 'preparing') thread['screen']!.composer.restore({
      text: '', attachments: [{ kind: 'note', path: 'Context.md', name: 'Context.md' }],
    })
    submit(thread, 'Only once')
    await w.pass(300)
    if (stage === 'preparing') expect(prepared).toBeDefined()
  }
  type(thread, 'Next draft')
  await w.pass(300)
  const count = (rows: string[]) => rows.join('\n').split('Only once').length - 1
  const inDraft = stage === 'resuming' || stage === 'opening' || stage === 'close'
  expect([count(draftsHere()), count(waitingHere())]).toEqual(inDraft ? [1, 0] : [0, 1])
  expect(draftsHere().join('\n')).toContain('Next draft')
  if (stage === 'close') await views.pop()!.onClose()
  if (inDraft) ready()
  if (stage === 'preparing') prepared!()
  if (stage === 'queued') w.processes[0].reply()
  await w.pass(300)
  const sent = w.processes.flatMap(agent => agent.messages)
  expect(count(sent)).toBe(stage === 'close' ? 0 : 1)
  expect(count(draftsHere())).toBe(stage === 'close' ? 1 : 0)
  expect(draftsHere().join('\n')).toContain('Next draft')
})

test.each(['same', 'project', 'session'])('a disabled agent still has a guarded stop button in its thread (%s)', async change => {
  const first = await openThread()
  submit(first, 'working')
  await w.pass(300)
  submit(first, 'queued')
  type(first, 'draft')
  await w.pass(300)
  await views.pop()!.onClose()
  Object.assign(w, { hosts: ['codex'] })
  const next = await openThread()
  const input = next.contentEl.querySelector('textarea')!
  expect(input.value).toBe('draft')
  expect(input.readOnly).toBe(true)
  expect(next.contentEl.querySelector('.ai-chat__send:disabled')).not.toBeNull()
  const stop = next.contentEl.querySelector<HTMLButtonElement>('button[aria-label="Stop"]:enabled')!
  expect(stop).not.toBeNull()
  const target = w.manager!.getChatThreads()!.find('claude', 'past-b')!
  if (change === 'project') target.project = 'Other.md'
  if (change === 'session') target.sessionId = 'different'
  stop.click()
  await w.pass(300)
  expect(w.processes[0].cancelled).toBe(change === 'same' ? 1 : 0)
  expect(w.processes).toHaveLength(1)
  expect(w.processes[0].messages).toEqual(['working'])
  expect(input.value).toBe('draft')
  expect(next.contentEl.textContent).toContain('queued')
})

test('a delayed terminal capability check cannot add terminal actions to a fixed thread', async () => {
  let ready!: () => void
  const pending = new Promise<void>(resolve => { ready = resolve })
  const supports = jest.spyOn(w.manager!, 'supportsShellSessions').mockReturnValue(false)
  jest.spyOn(w.manager!, 'settleShellSessionSupport').mockReturnValue(pending)
  const thread = await openThread()
  supports.mockReturnValue(true)
  ready()
  await w.pass(300)
  expect(thread['screen']!.messages['toTerminal']).toBeUndefined()
})

function pauseStartup() {
  let ready!: () => void
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(function (this: FakeAcpClient) {
    return new Promise<void>(resolve => { ready = () => { this.isRunning = true; resolve() } })
  })
  return () => ready()
}

test.each([2, 3].flatMap(count => [0, 2000].flatMap(gap =>
  [false, true].map(check => ({ count, gap, check })),
)))('each of $count project panes delivers once during startup (gap $gap ms, connect first $check)', async ({ count, gap, check }) => {
  const start = pauseStartup()
  const panes = []
  for (let i = 0; i < count; i++) panes.push(await openThread())
  if (check) {
    connect(panes[0])
    await w.pass(300)
  }
  const messages = panes.map((_, i) => 'message ' + i)
  for (const [i, pane] of panes.entries()) {
    if (i && gap) await w.pass(gap)
    submit(pane, messages[i])
  }
  await w.pass(300)
  expect(w.processes).toHaveLength(1)
  const [agent] = w.processes
  expect(agent.messages).toEqual([])
  start()
  for (let i = 0; i <= count; i++) {
    await w.pass(300)
    agent.reply()
  }
  await w.pass(300)
  expect(w.processes).toHaveLength(1)
  expect(agent.currentSessionId).toBe('past-b')
  expect(agent.messages).toEqual(messages)
  expect(panes[0]['conversation']!.queue).toHaveLength(0)
  expect(draftsHere()).toEqual([])
})

test('closing the second project pane during the first handoff keeps its draft without sending it', async () => {
  const start = pauseStartup()
  const first = await openThread()
  const second = await openThread()
  submit(first, 'first')
  await w.pass(300)
  const chat = first['conversation']!
  let closing: Promise<void> | undefined
  const off = chat.onChange(() => {
    if (!chat.deliveries.length) return
    off()
    closing = views.pop()!.onClose()
  })
  submit(second, 'second')
  await w.pass(300)
  start()
  await w.pass(300)
  expect(closing).toBeDefined()
  await closing
  w.processes[0].reply()
  await w.pass(300)
  expect(w.processes[0].messages).toEqual(['first'])
  expect(draftsHere()).toEqual(['second'])
  expect((await openThread()).contentEl.querySelector('textarea')?.value).toBe('second')
})

test.each(['opening', 'queued'])('sidebar close keeps the %s project message exactly once without sending it', async stage => {
  const right = await sidebar()
  const thread = await openThread()
  let ready: (() => void) | undefined
  if (stage === 'opening') jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(function (this: FakeAcpClient) {
    return new Promise<void>(resolve => { ready = () => { this.isRunning = true; resolve() } })
  })
  submit(thread, stage === 'opening' ? 'Later' : 'Busy')
  await w.pass(300)
  if (stage === 'queued') submit(thread, 'Later')
  type(thread, 'Draft')
  await w.pass(300)
  const tab = right['chatTab']!
  expect(tab.runId).toBe(thread['chatTab']!.runId)
  jest.spyOn(right as unknown as { confirmStop(): Promise<boolean> }, 'confirmStop').mockResolvedValue(true)
  await right['closeChat']('title', tab.runId, tab)
  ready?.()
  await w.pass(300)
  expect(thread['conversation']!.phase.kind).toBe('ended')
  const remaining = [thread.contentEl.querySelector('textarea')?.value, thread.contentEl.textContent].join(' ')
  expect(remaining.match(/Later/g)).toHaveLength(1)
  expect(remaining).toContain('Draft')
  expect(w.processes.flatMap(agent => agent.messages)).toEqual(stage === 'opening' ? [] : ['Busy'])
})

test('sharing a non-task connection after the first pane closes does not start a task', async () => {
  const first = await openThread()
  const second = await openThread()
  const task = jest.spyOn(second['host'], 'resumeTask')
  const manager = w.manager!
  const resume = manager.resumeAgentSession.bind(manager)
  let go!: () => void
  const gate = new Promise<void>(resolve => { go = resolve })
  jest.spyOn(manager, 'resumeAgentSession').mockImplementation(async options => { await gate; return resume(options) })
  connect(first)
  connect(second)
  await views.shift()!.onClose()
  go()
  await w.pass(300)
  submit(second, 'plain reply')
  await w.pass(300)
  expect(task).not.toHaveBeenCalled()
  expect(manager.getRun(second['chatTab']!.runId!)?.taskPath).toBe('')
  expect(w.processes.flatMap(agent => agent.messages)).toEqual(['plain reply'])
})

test.each(['other project', 'bot', 'goal', 'coordinator'])('a fresh run for %s cannot open as the fixed project thread', async kind => {
  let ready!: () => void
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(function (this: FakeAcpClient) {
    return new Promise<void>(resolve => { ready = () => { this.isRunning = true; resolve() } })
  })
  const project = 'Projects/Test.md'
  const run = await w.manager!.startAgentSession({ project, host: 'claude', name: 'Fresh', cwd: '/vault', prompt: 'Private' })
  await w.pass(300)
  Object.assign(run.origin!, kind === 'other project' ? { project: 'Other.md' }
    : kind === 'coordinator' ? { role: 'coordinator' } : { [kind]: 'Elsewhere' })
  const host = w['host']()
  const view = new ChatView({ app: host.app } as unknown as WorkspaceLeaf, host, undefined, {
    id: run.id, project, permission: jest.fn(),
  })
  views.push(view)
  document.body.append(view.containerEl)
  await view.onOpen()
  await w.pass(300)
  expect(run.sessionId).toBeUndefined()
  expect(view.contentEl.textContent).not.toContain('Private')
  expect(view.contentEl.querySelector('textarea')).toBeNull()
  ready()
})

test.each([true, false].flatMap(sideFirst => [true, false].map(check => ({ sideFirst, check }))))(
  'a shared startup delivers in order (sidebar first=$sideFirst, connect=$check)', async ({ sideFirst, check }) => {
    const a = await openThread()
    const b = await sidebar()
    const ready = pauseStartup()
    if (check) {
      connect(a)
      connect(b)
      await w.pass(300)
    }
    submit(sideFirst ? b : a, 'FIRST')
    await w.pass(300)
    submit(sideFirst ? a : b, 'SECOND')
    await w.pass(300)
    ready()
    await w.pass(300)
    w.processes[0].reply()
    await w.pass(300)
    expect(w.processes).toHaveLength(1)
    expect(w.processes[0].messages).toEqual(['FIRST', 'SECOND'])
  })

test.each(['same project', 'other project', 'bot', 'goal', 'coordinator', 'different session'])(
  'opening a thread after session assignment but before registration: %s', async kind => {
    const { ChatConversation } = await import('@/features/ai-task/chat/ChatConversation')
    const prototype = ChatConversation.prototype as unknown as { applySettings(opening: boolean): Promise<void> }
    const apply = prototype.applySettings
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const setup = jest.spyOn(prototype, 'applySettings').mockImplementationOnce(async function (this: typeof prototype, opening) {
      await gate
      await apply.call(this, opening)
    })
    const project = 'Projects/Test.md'
    const manager = w.manager!
    const run = await manager.startAgentSession({ project, host: 'claude', name: 'Fresh', cwd: '/vault', prompt: 'Begin' })
    await w.pass(300)
    setup.mockRestore()
    expect(run.sessionId).toBeTruthy()
    expect(manager.getChatThreads()!.find(run.host, run.sessionId)).toBeUndefined()
    if (kind === 'different session') run.sessionId = 'another'
    else if (kind !== 'same project') {
      Object.assign(run.origin!, kind === 'other project' ? { project: 'Other.md' }
        : kind === 'coordinator' ? { role: 'coordinator' } : { [kind]: 'Elsewhere' })
    }
    const host = w['host']()
    const view = new ChatView({ app: host.app } as unknown as WorkspaceLeaf, host, undefined, {
      id: run.id, project, permission: jest.fn(),
    })
    views.push(view)
    document.body.append(view.containerEl)
    await view.onOpen()
    await w.pass(300)
    const input = view.contentEl.querySelector('textarea')
    expect(w.processes[0].messages).toEqual([])
    release()
    if (kind !== 'same project') {
      expect(view.contentEl.textContent).not.toContain('Begin')
      expect(input).toBeNull()
      return
    }
    expect(view.contentEl.textContent).toContain('Begin')
    expect(input).not.toBeNull()
    expect(input!.readOnly).toBe(true)
    await w.pass(500)
    w.processes[0].reply()
    await w.pass(500)
    expect(view.contentEl.querySelector('textarea')).toBe(input)
    expect(input!.readOnly).toBe(false)
    expect(view.contentEl.textContent).toContain('Reply 1')
    expect(w.processes).toHaveLength(1)
    expect(w.processes[0].messages).toEqual(['Begin'])
  })
