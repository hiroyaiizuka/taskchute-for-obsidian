import { ChatView } from '@/features/ai-task/ui/chat/ChatView'
import { TFile } from 'obsidian'
import { BotView } from '@/features/bot/ui/BotView'
import { projectConversation } from '@/features/coordinator/projectConversation'
import { ThreadMarkStore } from '@/features/coordinator/threadMarks'
import * as modal from '@/ui/modals/ConfirmModal'
import type { TaskChutePluginLike } from '@/types'
import { World } from '@tests/features/ai-task/chatTabs/chatTabsWorld'
import { resized } from '@tests/features/ai-task/chatTabs/fakeObsidian'
import { BotVault } from '@tests/features/bot/botVault'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeObsidian')>('@tests/features/ai-task/chatTabs/fakeObsidian')
    .fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@/features/project/ui/ProjectView', () => ({
  ProjectView: class {
    containerEl = createDiv('project-screen-frame')
    load() {}
    unload() {}
    onOpen() { return Promise.resolve() }
    onClose() { return Promise.resolve() }
    show() { return Promise.resolve() }
    onAiTaskSettingsChanged() {}
  },
}))

const SIDE_CLOSED = 'taskchute-plus.bot-side-closed.v1'
const project = 'Projects/Plan.md'
const other = 'Projects/Other/Plan.md'
let world: World

beforeEach(() => {
  jest.useFakeTimers()
  world = new World()
  world.canRead = true
  Object.assign(Element.prototype, {
    removeClasses(this: Element, names: string[]) { this.classList.remove(...names) },
  })
})

afterEach(() => {
  jest.restoreAllMocks()
  world.turnOff()
  jest.useRealTimers()
  document.body.empty()
})

async function openCenter() {
  const files = new BotVault()
  const { app } = files
  const storage = new Map<string, unknown>()
  files.add(project, '')
  files.add(other, '')
  world.manager!.getChatThreads()!.keep({
    id: 'ai-run-1-1', project, name: 'Check release', startedAt: Date.now(),
    host: 'claude', sessionId: 'past-a',
  })
  Object.assign(app, {
    workspace: { onLayoutReady: jest.fn(), requestSaveLayout: jest.fn() },
    metadataCache: { on: jest.fn(), getFileCache: () => ({ frontmatter: {} }) },
    loadLocalStorage: (key: string) => storage.get(key),
    saveLocalStorage: (key: string, data: unknown) => storage.set(key, data),
  })
  app.vault.getFileByPath = path => {
    const file = app.vault.getAbstractFileByPath(path)
    return file instanceof TFile ? file : null
  }
  const plugin = {
    app, aiTaskManager: world.manager, licenseManager: { isActive: () => true },
    settings: { aiTaskEnabled: true, pinnedProjects: [] },
    pathManager: { ...files.paths, getProjectFolderPath: () => 'Projects',
      getAiLogsPath: () => 'AI/Logs', getAiLogsMonthPath: () => 'AI/Logs/month' },
  } as unknown as TaskChutePluginLike
  const service = {
    store: { loaded: true, bots: [], waiting: () => 0, onChange: () => () => undefined },
    runner: { waitingCount: () => 0 },
    chats: { canOpen: true },
  }
  const view = new BotView({ app } as never, plugin, service as never, jest.fn(),
    selection => projectConversation(plugin, selection, jest.fn()),
    (leaf, thread) => Object.assign(new ChatView(leaf, { ...world['host'](), app }, undefined, thread), { load: jest.fn() }))
  view.registerInterval = jest.fn()
  await view.onOpen()
  const root = view.contentEl
  const main = root.querySelector<HTMLElement>('.bot-view__main')!
  const select = async (path: string) => {
    root.querySelector<HTMLElement>(`[data-project="${path}"] .bot-view__open`)!.click()
    await world.pass(300)
  }
  const on = jest.spyOn(app.vault, 'on')
  const off = jest.spyOn(app.vault, 'offref')
  const subscribe = world.manager!.onChange.bind(world.manager!)
  const stops: jest.Mock[] = []
  jest.spyOn(world.manager!, 'onChange').mockImplementation(listener => {
    const stop = jest.fn(subscribe(listener))
    stops.push(stop)
    return stop
  })
  function checkRelease() {
    const refs = on.mock.results.map(result => result.value)
    const stop = stops.at(-1)!
    expect(refs.length).toBeGreaterThan(0)
    expect(stop).not.toHaveBeenCalled()
    on.mockClear()
    return () => {
      for (const ref of refs) expect(off).toHaveBeenCalledWith(ref)
      expect(stop).toHaveBeenCalledTimes(1)
    }
  }
  await select(project)
  return { app, view, main, select, plugin, checkRelease }
}

test('opens a local history beside the central draft and returns without starting an agent', async () => {
  const { view, main } = await openCenter()
  const input = main.querySelector<HTMLTextAreaElement>('.project-conversation textarea')!
  input.value = 'Still editing'
  input.dispatchEvent(new Event('input'))
  const panel = main.querySelector<HTMLElement>('.tc-threads')!
  expect(panel).not.toBeNull()
  expect(panel.querySelectorAll('.tc-threads__open')).toHaveLength(1)
  const row = panel.querySelector('button')!
  expect(row.textContent).toContain('npm test')
  row.click()
  await world.pass(100)
  expect(panel.querySelector('.tc-threads__detail')?.textContent).toContain('Question of past-a')
  panel.querySelector<HTMLElement>('.tc-threads__menu summary')!.click()
  const buttons = panel.querySelectorAll<HTMLButtonElement>('.tc-threads__bar button')
  expect(Array.from(buttons, button => button.textContent)).toEqual(['Back to list', 'Pin', 'Resolve'])
  buttons[0].click()
  expect(document.activeElement).toBe(row)
  expect(main.querySelector('.project-conversation textarea')).toBe(input)
  expect(input.value).toBe('Still editing')
  expect(world.processes).toHaveLength(0)
  await view.onClose()
})

test('pins and unpins the selected chat in the vault without losing its history or a central draft', async () => {
  const { app, view, main } = await openCenter()
  const marks = new ThreadMarkStore(app.vault, () => 'TaskChute/AI/Chats', async () => {})
  const draft = main.querySelector<HTMLTextAreaElement>('.project-conversation textarea')!
  draft.value = 'Keep this'
  draft.dispatchEvent(new Event('input'))
  const panel = main.querySelector<HTMLElement>('.tc-threads')!
  panel.querySelector<HTMLButtonElement>('.tc-threads__open')!.click()
  await world.pass(100)
  const history = panel.querySelector('.ai-chat__items')!
  expect(history.textContent).toContain('Question of past-a')
  panel.querySelector<HTMLElement>('.tc-threads__menu summary')!.click()
  const pin = () => panel.querySelector<HTMLButtonElement>('.tc-threads__pin')!
  pin().click()
  await world.pass(300)
  expect((await marks.read('ai-run-1-1')).pinnedAt).toEqual(expect.any(Number))
  expect(pin().textContent).toBe('Unpin')
  expect(panel.querySelector('.ai-chat__items')).toBe(history)
  pin().click()
  await world.pass(300)
  expect((await marks.read('ai-run-1-1')).pinnedAt).toBeUndefined()
  expect(pin().textContent).toBe('Pin')
  expect(panel.querySelector('.ai-chat__items')).toBe(history)
  expect(main.querySelector('.project-conversation textarea')).toBe(draft)
  expect(draft.value).toBe('Keep this')
  expect(world.processes).toHaveLength(0)
  await view.onClose()
})

async function startTwoProjects() {
  const manager = world.manager!
  const start = (path: string) => manager.startAgentSession({
    project: path, host: 'claude', name: 'Review', cwd: '/vault', prompt: 'Check',
  })
  const record = await start(project)
  await world.pass(300)
  await start(other)
  await world.pass(300)
  const [agent, unrelated] = world.processes
  return { manager, record, agent, unrelated }
}

test.each(['unchanged', 'other project', 'new turn', 'permission', 'new subscription'])(
  'rechecks a resolution started from the list: %s', async change => {
    const { app, view, main, select } = await openCenter()
    const { manager, record, agent, unrelated } = await startTwoProjects()
    agent.reply()
    await world.pass(300)
    const panel = main.querySelector<HTMLElement>('.tc-threads')!
    const selector = '.tc-threads__list [aria-label="Resolve · Review"]'
    const resolve = panel.querySelector<HTMLButtonElement>(selector)!
    const stop = jest.spyOn(manager, 'stopRun')
    const answer = jest.spyOn(manager.getConversation(record.id)!, 'answer')
    let accept!: (value: boolean) => void
    const confirm = jest.spyOn(modal, 'showConfirmModal').mockReturnValue(new Promise(resolve => { accept = resolve }))
    resolve.click()
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(panel.querySelector('.tc-threads__detail')).toBeNull()
    const abort = new AbortController()
    const request = change === 'permission' ? agent.events.onPermission({
      sessionId: record.sessionId!, toolCall: { toolCallId: 'write', title: 'Write',
        content: [{ type: 'content', content: { type: 'text', text: 'Update index.md' } }] },
      options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }],
    }, abort.signal) : undefined
    if (change === 'new turn') record.turns = { runId: 'ai-run-9-9', earlierRunIds: [record.id], startedAt: Date.now() }
    if (change === 'new subscription') {
      await select(other)
      await select(project)
      expect(panel.isConnected).toBe(false)
    }
    if (change !== 'unchanged') {
      unrelated.reply()
      await world.pass(300)
      expect(resolve.isConnected).toBe(false)
    }
    if (change === 'other project') expect(panel.querySelector<HTMLButtonElement>(selector)?.disabled).toBe(true)
    if (request) expect(panel.querySelector('.tc-threads__waiting')?.textContent).toContain('Review')
    accept(true)
    await world.pass(300)
    abort.abort()
    if (request) expect((await request).outcome).toBe('cancelled')
    const marks = new ThreadMarkStore(app.vault, () => 'TaskChute/AI/Chats', async () => {})
    const saved = await marks.read(record.id)
    expect(answer).not.toHaveBeenCalled()
    if (change === 'unchanged' || change === 'other project') {
      const feedback = panel.querySelector('.tc-threads__feedback')?.textContent
      expect({ feedback, stops: stop.mock.calls, closedAt: saved.closedAt }).toEqual({
        feedback: '', stops: [[record.id]], closedAt: expect.any(Number),
      })
      expect(panel.querySelector('.tc-threads__closed')?.textContent).toContain('Review')
    } else {
      expect(stop).not.toHaveBeenCalled()
      expect(saved.closedAt).toBeUndefined()
    }
    await view.onClose()
  })

test.each(['permission', 'resolve', 'changed option'])('rechecks %s after an unrelated project reply', async kind => {
  const { view, main } = await openCenter()
  const { manager, record, agent, unrelated } = await startTwoProjects()
  const abort = new AbortController()
  const option = { optionId: 'once', name: 'Allow', kind: 'allow_once' as const }
  const permission = kind !== 'resolve' ? agent.events.onPermission({
    sessionId: record.sessionId!, toolCall: { toolCallId: 'write', title: 'Write',
      content: [{ type: 'content', content: { type: 'text', text: 'Update index.md' } }] },
    options: [option],
  }, abort.signal) : undefined
  if (!permission) agent.reply()
  await world.pass(300)
  const panel = main.querySelector<HTMLElement>('.tc-threads')!
  const open = Array.from(panel.querySelectorAll<HTMLButtonElement>('.tc-threads__open'))
    .find(el => el.querySelector('.tc-threads__name')?.textContent === 'Review')!
  open.click()
  await world.pass(100)
  const answer = jest.spyOn(manager.getConversation(record.id)!, 'answer')
  const stop = jest.spyOn(manager, 'stopRun')
  let accept!: (value: boolean) => void
  const confirm = jest.spyOn(modal, 'showConfirmModal').mockReturnValue(new Promise(resolve => { accept = resolve }))
  if (!permission) panel.querySelector<HTMLElement>('.tc-threads__menu summary')!.click()
  const action = permission ? '.tc-threads__permission button' : '.tc-threads__bar .tc-threads__resolve'
  panel.querySelector<HTMLButtonElement>(action)!.click()
  expect(confirm).toHaveBeenCalledTimes(1)
  if (kind === 'changed option') option.optionId = 'different'
  unrelated.reply()
  await world.pass(300)
  expect(open.isConnected).toBe(false)
  expect(panel.querySelector<HTMLButtonElement>(action)?.disabled).toBe(true)
  accept(true)
  await world.pass(300)
  const feedback = panel.querySelector('.tc-threads__feedback')?.textContent
  abort.abort()
  if (kind === 'changed option') {
    expect(feedback).toContain('changed')
    expect(answer).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
  } else if (permission) {
    expect(feedback).toBe('')
    expect(await permission).toEqual({ outcome: 'selected', optionId: 'once' })
    expect(answer).toHaveBeenCalledTimes(1)
    expect(stop).not.toHaveBeenCalled()
  } else {
    expect(feedback).toBe('')
    expect(stop).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledWith(record.id)
    expect(panel.querySelector('.tc-threads__status')?.textContent).toBe('Resolved')
  }
  await view.onClose()
})

test('uses a drawer at narrow widths without replacing the central conversation', async () => {
  const { view, main } = await openCenter()
  const center = main.querySelector('.project-conversation')
  expect(main.classList.contains('is-side-open')).toBe(true)
  Object.defineProperty(main, 'clientWidth', { value: 400 })
  resized(main)
  const toggle = main.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!
  toggle.click()
  expect(main.classList.contains('is-side-open')).toBe(true)
  main.querySelector('.tc-threads')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(main.classList.contains('is-side-open')).toBe(false)
  expect(document.activeElement).toBe(toggle)
  expect(main.querySelector('.project-conversation')).toBe(center)
  await view.onClose()
})

test('releases each feed on a namesake switch, rename, board, AI disable and close', async () => {
  const { view, main, select, plugin, app, checkRelease } = await openCenter()
  const first = main.querySelector('.tc-threads')!
  const switched = checkRelease()
  await select(other)
  expect(first.isConnected).toBe(false)
  expect(main.querySelector('.tc-threads')?.textContent).toContain('no threads')
  switched()
  const renamed = 'Projects/Other/Renamed.md'
  const moved = checkRelease()
  await app.fileManager.renameFile(app.vault.getFileByPath(other)!, renamed)
  await world.pass(400)
  moved()
  expect(main.querySelectorAll('.tc-threads')).toHaveLength(1)
  const board = checkRelease()
  view.showProject(renamed)
  await world.settle()
  expect(main.querySelector('.project-screen-frame')).not.toBeNull()
  expect(main.querySelector('.tc-threads')).toBeNull()
  board()
  await select(project)
  const disabled = checkRelease()
  plugin.settings.aiTaskEnabled = false
  view.onAiTaskSettingsChanged()
  await world.settle()
  expect(main.querySelector('.tc-threads')).toBeNull()
  disabled()
  plugin.settings.aiTaskEnabled = true
  view.onAiTaskSettingsChanged()
  await world.pass(300)
  const closed = checkRelease()
  await view.onClose()
  closed()
  expect(world.processes).toHaveLength(0)
})

test('question cards follow the messages inside the scrolling history above the thread composer', async () => {
  const feed = jest.spyOn(await import('@/features/coordinator/threadFeed'), 'watchProjectThreads')
  const { ThreadListStore } = await import('@/features/coordinator/threadList')
  const lists = jest.spyOn(ThreadListStore.prototype, 'read')
  const { view, main } = await openCenter()
  const panel = main.querySelector<HTMLElement>('.tc-threads')!
  panel.querySelector<HTMLElement>('.tc-threads__open')!.click()
  await world.pass(300)
  const input = panel.querySelector('textarea')!
  const pendingQuestions = ['First?', 'Long question '.repeat(50)].map((question, i) => ({
    runId: 'run', taskId: 'task', itemId: 'q' + i, question, options: ['Yes', 'No'],
  }))
  const result = lists.mock.results.at(-1)!
  if (result.type !== 'return') throw Error('Missing thread list')
  const row = (await result.value)!.groups.resting[0]
  const update = feed.mock.calls.at(-1)![2]
  update({ waiting: 1, groups: {
    waiting: [{ ...row, questions: pendingQuestions.length, pendingQuestions }],
    pinned: [], working: [], resting: [], closed: [],
  } })
  const history = panel.querySelector('.ai-chat__messages')!
  const cards = history.querySelectorAll('.ai-chat__card')
  expect(cards).toHaveLength(2)
  for (const [i, question] of pendingQuestions.entries()) {
    expect(cards[i].textContent).toContain(question.question)
    expect(cards[i].querySelectorAll('button')).toHaveLength(2)
  }
  expect(history.querySelector('.ai-chat__items')!.compareDocumentPosition(cards[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(cards[1].compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(cards[1].compareDocumentPosition(history.querySelector('.ai-chat__end')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(history.contains(input)).toBe(false)
  expect(panel.querySelector('textarea')).toBe(input)
  await view.onClose()
})

test('the empty thread composer stops only the project reply on screen', async () => {
  const { view, main } = await openCenter()
  const { agent, unrelated } = await startTwoProjects()
  const panel = main.querySelector<HTMLElement>('.tc-threads')!
  Array.from(panel.querySelectorAll<HTMLButtonElement>('.tc-threads__open'))
    .find(el => el.querySelector('.tc-threads__name')?.textContent === 'Review')!.click()
  await world.pass(300)
  expect(panel.querySelector('textarea')?.value).toBe('')
  panel.querySelector<HTMLButtonElement>('.ai-chat__send[aria-label="Stop"]:enabled')!.click()
  await world.pass(300)
  expect(agent.cancelled).toBe(1)
  expect(unrelated.cancelled).toBe(0)
  await view.onClose()
})

async function workingThread(aiOff = false) {
  const feed = jest.spyOn(await import('@/features/coordinator/threadFeed'), 'watchProjectThreads')
  const { ThreadListStore } = await import('@/features/coordinator/threadList')
  const lists = jest.spyOn(ThreadListStore.prototype, 'read')
  const { view, main } = await openCenter()
  const { agent } = await startTwoProjects()
  if (aiOff) Object.assign(world, { hosts: ['codex'] })
  const panel = main.querySelector<HTMLElement>('.tc-threads')!
  Array.from(panel.querySelectorAll<HTMLButtonElement>('.tc-threads__open'))
    .find(el => el.querySelector('.tc-threads__name')?.textContent === 'Review')!.click()
  await world.pass(300)
  const result = lists.mock.results.at(-1)!
  if (result.type !== 'return') throw Error('Missing thread list')
  const row = (await result.value)!.groups.working.find(entry => entry.chat.name === 'Review')!
  const update = feed.mock.calls.at(-1)![2]
  const questions = (count: number) => {
    const pendingQuestions = Array.from({ length: count }, (_, i) => ({
      runId: 'run', taskId: 'task', itemId: 'q' + i, question: 'Question ' + i, options: ['Yes', 'No'],
    }))
    update({ waiting: count ? 1 : 0, groups: {
      waiting: count ? [{ ...row, questions: count, pendingQuestions }] : [],
      working: count ? [] : [row], pinned: [], resting: [], closed: [],
    } })
  }
  return { view, panel, input: panel.querySelector('textarea')!, questions, agent }
}

test('only one pending question invites a free reply while the thread is working', async () => {
  const { view, input, questions, agent } = await workingThread()
  expect(input.placeholder).toBe('Sent when Claude is done')
  questions(1)
  expect(input.placeholder).toBe('Reply in thread')
  input.dispatchEvent(new Event('input'))
  expect(input.placeholder).toBe('Reply in thread')
  questions(2)
  expect(input.placeholder).toBe('Sent when Claude is done')
  questions(1)
  expect(input.placeholder).toBe('Reply in thread')
  questions(0)
  expect(input.placeholder).toBe('Sent when Claude is done')
  agent.reply()
  await world.pass(300)
  expect(input.placeholder).toBe('Reply in thread')
  await view.onClose()
})

test('a disabled agent does not invite a free reply to a question', async () => {
  const { view, input, questions } = await workingThread(true)
  questions(1)
  expect(input.readOnly).toBe(true)
  expect(input.placeholder).toBe('Sent when Claude is done')
  await view.onClose()
})

test.each(['answer', 'cancel'])('the thread shows progress again after question %s and keeps Stop available', async action => {
  const apply = jest.spyOn(await import('@/features/coordinator/threadFeed'), 'applyThreadAction').mockResolvedValue('saved')
  const { panel, input, questions, view } = await workingThread()
  const working = () => panel.querySelector('.ai-chat__working')
  expect(working()).not.toBeNull()
  questions(2)
  expect(working()).toBeNull()
  questions(1)
  expect(working()).toBeNull()
  expect(panel.querySelector('.ai-chat__send[aria-label="Stop"]:enabled')).not.toBeNull()
  if (action === 'answer') panel.querySelector<HTMLButtonElement>('.ai-chat__card .tc-threads__choice')!.click()
  else {
    input.value = 'Use another option'
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  }
  await world.pass(300)
  expect(apply.mock.calls[0][3].kind).toBe(action === 'answer' ? 'question' : 'cancelQuestion')
  questions(0)
  expect(working()).not.toBeNull()
  expect(input.placeholder).toBe('Sent when Claude is done')
  await view.onClose()
})

test.each(['read', 'draft', 'send'])('a fresh project thread stays open before and after session assignment: %s', async action => {
  const { FakeAcpClient } = await import('@tests/features/ai-task/chat/fakeAcpClient')
  const { view, main } = await openCenter()
  let ready!: () => void
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(function (this: InstanceType<typeof FakeAcpClient>) {
    return new Promise<void>(resolve => { ready = () => { this.isRunning = true; resolve() } })
  })
  const record = await world.manager!.startAgentSession({
    project, host: 'claude', name: 'Fresh', cwd: '/vault', prompt: 'Begin',
  })
  await world.pass(300)
  const row = Array.from(main.querySelectorAll<HTMLButtonElement>('.tc-threads__open'))
    .find(button => button.textContent?.includes('Fresh'))!
  row.click()
  await world.pass(500)
  const slot = main.querySelector('.tc-threads__slot')!
  expect(record.sessionId).toBeUndefined()
  expect(slot.textContent).toContain('Begin')
  const input = slot.querySelector('textarea')!
  expect(input.disabled).toBe(false)
  if (action !== 'read') {
    input.value = 'Follow up'
    input.dispatchEvent(new Event('input'))
    if (action === 'send') input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  }
  expect(world.processes[0].messages).toEqual([])
  ready()
  await world.pass(600)
  expect(record.sessionId).toBeTruthy()
  expect(world.processes[0].messages).toEqual(['Begin'])
  world.processes[0].reply()
  await world.pass(1000)
  expect(main.querySelector('.tc-threads__slot textarea')).toBe(input)
  expect(input.value).toBe(action === 'draft' ? 'Follow up' : '')
  expect(slot.textContent).toContain('Reply 1')
  expect(world.processes).toHaveLength(1)
  expect(world.processes[0].messages).toEqual(action === 'send' ? ['Begin', 'Follow up'] : ['Begin'])
  await view.onClose()
})

test('browsing the list, another thread and another project leaves the original run, queue and drafts alone', async () => {
  const { app, view, main, select } = await openCenter()
  // The thread reads back what its manager wrote on the very same device.
  Object.assign(app, {
    loadLocalStorage: world['app'].loadLocalStorage,
    saveLocalStorage: world['app'].saveLocalStorage,
  })
  const { manager, record, agent, unrelated } = await startTwoProjects()
  const write = (input: HTMLTextAreaElement, text: string) => {
    input.value = text
    input.dispatchEvent(new Event('input'))
  }
  const center = () => main.querySelector<HTMLTextAreaElement>('.project-conversation textarea')!
  const open = async (name: string) => {
    const buttons = main.querySelectorAll<HTMLButtonElement>('.tc-threads__open')
    Array.from(buttons).find(el => el.querySelector('.tc-threads__name')?.textContent === name)!.click()
    await world.pass(300)
    return main.querySelector<HTMLTextAreaElement>('.tc-threads__slot textarea')!
  }
  write(center(), 'Center draft')
  const box = await open('Review')
  write(box, 'Follow up')
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await world.pass(300)
  write(box, 'Thread draft')
  main.querySelector<HTMLButtonElement>('.tc-threads__bar button')!.click()
  await world.pass(300)
  expect(center().value).toBe('Center draft')
  expect((await open('Check release')).value).toBe('')
  await select(other)
  expect(center().value).toBe('')
  expect((await open('Review')).value).toBe('')
  expect(manager.getConversation(record.id)?.queue.map(row => row.text)).toEqual(['Follow up'])
  expect(agent.isAlive).toBe(true)
  agent.reply()
  await world.pass(500)
  await select(project)
  expect(center().value).toBe('Center draft')
  expect((await open('Review')).value).toBe('Thread draft')
  expect(agent.messages).toEqual(['Check', 'Follow up'])
  expect(unrelated.messages).toEqual(['Check'])
  expect(world.processes).toHaveLength(2)
  await view.onClose()
})

test('new thread questions follow the end without moving a reader further up', async () => {
  const { panel, questions, view } = await workingThread()
  const log = panel.querySelector<HTMLElement>('.ai-chat__messages')!
  let top = 600
  Object.defineProperties(log, {
    clientHeight: { value: 400 },
    scrollHeight: { get: () => 1000 + 200 * log.querySelectorAll('.tc-threads__requests .ai-chat__card').length },
    scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, log.scrollHeight - log.clientHeight) } },
  })
  log.dispatchEvent(new Event('scroll'))
  questions(1)
  expect(log.scrollHeight).toBe(1200)
  expect(log.scrollTop).toBe(800)
  questions(2)
  expect(log.scrollTop).toBe(1000)
  log.scrollTop = 250
  log.dispatchEvent(new Event('scroll'))
  for (const count of [3, 3, 1, 0]) {
    questions(count)
    expect(log.scrollTop).toBe(250)
  }
  await view.onClose()
})

test('a thread keeps the answer to a pending question visible and the product outside a trailing fold', async () => {
  const { panel, questions, agent, view } = await workingThread()
  Object.assign(view.app.vault, { adapter: {} })
  agent.say('Check the result.')
  agent.events.onUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Check' } })
  agent.events.onUpdate({ sessionUpdate: 'plan', entries: [{ content: 'Plan draft', status: 'pending', priority: 'high' }] })
  agent.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'write', title: 'Write', kind: 'edit',
    status: 'completed', content: [{ type: 'diff', path: 'Docs/Review.md', newText: 'Done' }] })
  await world.pass(300)
  agent.events.onUpdate({ sessionUpdate: 'plan', entries: [{ content: 'Plan revised', status: 'completed', priority: 'high' }] })
  await world.pass(300)
  expect(panel.querySelectorAll('.ai-chat__work')).toHaveLength(1)
  expect(panel.textContent).not.toContain('Plan revised')
  expect(panel.querySelector('.ai-chat__work .ai-chat__working')).not.toBeNull()
  expect(panel.querySelector('.ai-chat__reply')).toBeNull()
  questions(1)
  await world.pass(50)
  expect(panel.querySelector('.ai-chat__reply')?.textContent).toBe('Check the result.')
  expect(panel.querySelector('.ai-chat__working')).toBeNull()
  questions(0)
  agent.finish()
  await world.pass(300)
  expect(panel.querySelector('.ai-chat__reply')?.textContent).toBe('Check the result.')
  expect(panel.querySelector('.ai-chat__items > .ai-chat__products')?.textContent).toContain('Review')
  await view.onClose()
})

test.each([
  ['question', false],
  ['permission', false],
  ['plan', false],
  ['question', true],
  ['permission', true],
  ['plan', true],
] as const)('a project thread follows %s when an open fold splits (reading=%s)', async (kind, reading) => {
  const { panel, questions, agent, view } = await workingThread()
  for (const [index, note] of ['確認します。', '次にテストを見ます。'].entries()) {
    agent.say(note)
    agent.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: `t${index}`, title: 'Read', kind: 'read', status: 'completed' })
  }
  await world.pass(300)
  const log = panel.querySelector<HTMLElement>('.ai-chat__messages')!
  let height = 800
  let top = reading ? 80 : 400
  Object.defineProperties(log, {
    clientHeight: { value: 400 },
    scrollHeight: { get: () => height },
    scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, height - 400) } },
  })
  const rectSpy = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return (this === log ? { top: 0, bottom: 400, height: 400 } : { top: 100, bottom: 350, height: 250 }) as DOMRect
  })
  try {
    log.dispatchEvent(new Event('scroll'))
    const group = log.querySelector<HTMLDetailsElement>('.ai-chat__work')!
    group.open = true
    group.dispatchEvent(new Event('toggle'))
    height = 1200
    await world.pass(100)
    expect(top).toBe(reading ? 80 : 400)

    height = 1500
    if (kind === 'question') {
      questions(1)
    } else {
      const title = kind === 'plan' ? 'Approve Plan' : 'Edit Review.md'
      const options = kind === 'plan'
        ? [
            { optionId: 'exit-plan-default', name: 'Manual', kind: 'allow_once' as const },
            { optionId: 'exit-plan-auto', name: 'Auto', kind: 'allow_always' as const },
            { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
          ]
        : [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' as const }]
      void agent.events.onPermission({
        sessionId: 'session-1',
        toolCall: { toolCallId: 'q', title, content: [{ type: 'content', content: { type: 'text', text: '# Plan' } }] },
        options,
      }, new AbortController().signal)
    }
    await world.pass(300)
    const folds = Array.from(log.querySelectorAll<HTMLDetailsElement>('.ai-chat__work'))
    expect(folds).toHaveLength(2)
    expect(folds.every(fold => fold.open)).toBe(true)
    expect(top).toBe(reading ? 80 : 1100)
  } finally {
    rectSpy.mockRestore()
    await view.onClose()
  }
})

test('the button for the closed list is in the row with the name, and keeps its focus', async () => {
  const { view, main, select } = await openCenter()
  const root = view.contentEl
  const name = () => main.querySelector<HTMLElement>('.project-conversation__header')!
  const open = () => main.querySelector<HTMLElement>('.bot-view__open-list')!
  root.querySelector<HTMLElement>('.bot-view__close-list')!.click()
  expect(document.activeElement).toBe(open())
  expect(name().firstElementChild?.contains(open())).toBe(true)
  expect(main.firstElementChild?.className).toBe('bot-view__columns')
  // The row is made again for another project.
  await select(other)
  expect(name().firstElementChild?.contains(open())).toBe(true)
  open().focus()
  view.onAiTaskSettingsChanged()
  await world.pass(300)
  expect(document.activeElement).toBe(open())
  open().click()
  expect(document.activeElement).toBe(root.querySelector('.bot-view__close-list'))
  await view.onClose()
})

test('the focus stays on the button for the closed list while a project opens', async () => {
  const { view, main } = await openCenter()
  view.contentEl.querySelector<HTMLElement>('.bot-view__close-list')!.click()
  view.contentEl.querySelector<HTMLElement>(`[data-project="${other}"] .bot-view__open`)!.click()
  const waiting = main.querySelector<HTMLElement>('.bot-view__open-list')!
  expect(document.activeElement).toBe(waiting)
  await world.pass(300)
  expect(waiting.closest('.project-conversation__header')).not.toBeNull()
  expect(document.activeElement).toBe(waiting)
  await view.onClose()
})

test('the way to the threads is at the end of the row with the name', async () => {
  const { view, main } = await openCenter()
  const toggle = main.querySelector('.bot-view__open-side')!
  expect(main.querySelector('.project-conversation__header')!.lastElementChild).toBe(toggle)
  await view.onClose()
})

test('the column of threads closes on a wide screen, and comes back with the same thread, draft and run', async () => {
  const { app, view, main } = await openCenter()
  const { agent } = await startTwoProjects()
  const panel = main.querySelector<HTMLElement>('.tc-threads')!
  Array.from(panel.querySelectorAll<HTMLButtonElement>('.tc-threads__open'))
    .find(el => el.querySelector('.tc-threads__name')?.textContent === 'Review')!.click()
  await world.pass(300)
  const input = panel.querySelector('textarea')!
  input.value = 'Half written'
  input.dispatchEvent(new Event('input'))
  const isOpen = () => main.classList.contains('is-side-open')
  const close = main.querySelector<HTMLElement>('.bot-view__close-side')!
  const open = main.querySelector<HTMLElement>('.bot-view__open-side')!
  expect([close, open].map(el => el.getAttribute('aria-label'))).toEqual(['Close the right column', 'Open the right column'])
  expect(isOpen()).toBe(true)

  close.click()
  expect(isOpen()).toBe(false)
  expect(document.activeElement).toBe(open)
  agent.reply()
  await world.pass(500)
  expect(agent.isAlive).toBe(true)

  open.click()
  expect(isOpen()).toBe(true)
  expect(document.activeElement).toBe(close)
  expect(main.querySelector('.tc-threads__slot textarea')).toBe(input)
  expect(input.value).toBe('Half written')
  expect(panel.querySelector('.tc-threads__status')?.textContent).not.toBe('Working')
  expect(app.loadLocalStorage(SIDE_CLOSED)).toBeUndefined()
  await view.onClose()
})

test('a closed column of threads stays closed for every project, apart from that of a bot', async () => {
  const { app, view, main, select } = await openCenter()
  const isOpen = () => main.classList.contains('is-side-open')
  app.saveLocalStorage(SIDE_CLOSED, true)
  await select(other)
  expect(isOpen()).toBe(true)
  app.saveLocalStorage(SIDE_CLOSED, null)
  main.querySelector<HTMLElement>('.bot-view__close-side')!.click()
  expect(app.loadLocalStorage(SIDE_CLOSED)).toBeNull()
  await select(project)
  expect(isOpen()).toBe(false)

  // The screen opened again.
  await view.onClose()
  await view.onOpen()
  await world.pass(300)
  view.contentEl.querySelector<HTMLElement>(`[data-project="${project}"] .bot-view__open`)!.click()
  await world.pass(300)
  const again = view.contentEl.querySelector<HTMLElement>('.bot-view__main')!
  expect(again.querySelector('.tc-threads')).not.toBeNull()
  expect(again.classList.contains('is-side-open')).toBe(false)
  await view.onClose()
})

test('the focus goes along when the width hides the button it was on', async () => {
  const { view, main } = await openCenter()
  const close = main.querySelector<HTMLElement>('.bot-view__close-side')!
  close.focus()
  Object.defineProperty(main, 'clientWidth', { value: 400 })
  resized(main)
  expect(main.classList.contains('is-side-open')).toBe(false)
  expect(document.activeElement).toBe(main.querySelector('.bot-view__open-side'))
  await view.onClose()
})

test('the button that closes the list is in the corner, before the search', async () => {
  const { view } = await openCenter()
  const top = view.contentEl.querySelector('.bot-view__top')!
  expect(Array.from(top.children).map(el => el.classList.contains('bot-view__close-list'))).toEqual([true, false])
  await view.onClose()
})

test('the column of threads is made wider and narrower, and its width is kept apart from that of a bot', async () => {
  const { app, view, main } = await openCenter()
  const key = 'taskchute-plus.bot-widths.v1'
  app.saveLocalStorage(key, { list: 200, side: 500 })
  const width = (column: string) => view.contentEl.style.getPropertyValue(`--bot-${column}-width`)
  const side = main.querySelector<HTMLElement>('.bot-view__side')!
  const center = main.querySelector<HTMLElement>('.project-conversation')!
  const handle = main.querySelector<HTMLElement>('.bot-view__columns > .taskchute-resize-handle')!
  expect(handle?.nextElementSibling).toBe(side)
  expect(width('threads')).toBe('350px')
  const usual = width('side')
  const room = 955
  const sideWidth = () => parseInt(width('threads'))
  Object.defineProperty(side, 'offsetWidth', { get: sideWidth })
  Object.defineProperty(center, 'offsetWidth', { get: () => room - sideWidth() })
  const press = (arrow: string, times = 1) => {
    for (let i = 0; i < times; i++) handle.dispatchEvent(new KeyboardEvent('keydown', { key: arrow }))
  }
  press('ArrowLeft')
  expect(width('threads')).toBe('366px')
  expect(app.loadLocalStorage(key)).toEqual({ list: 200, side: 500, threads: 366 })
  press('ArrowLeft', 40)
  expect(width('threads')).toBe(`${room - 320}px`)
  press('ArrowRight', 40)
  expect(width('threads')).toBe('280px')
  expect(width('side')).toBe(usual)

  // The screen opened again.
  await view.onClose()
  await view.onOpen()
  expect(width('threads')).toBe('280px')
  expect(width('side')).toBe('500px')
  await view.onClose()
})
