import * as confirm from '@/ui/modals/ConfirmModal'
import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import { claudeSessions } from '@/features/ai-task/sessions/claudeSessions'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import type { ChatComposer } from '@/features/ai-task/ui/chat/ChatComposer'
import { ChatView, type ChatViewHost } from '@/features/ai-task/ui/chat/ChatView'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'
import { resumeChatTask } from '@/features/goal/resumeSessionTask'
import { VIEW_TYPE_AI_CHAT } from '@/types'
import { flush, type Window } from '../aiRunTurnsHarness'
import { EarlierChat, REPORT } from '../earlierChatHarness'
import { jsonl, memorySessionFs } from '../sessions/memorySessionFs'
import { ChatPane, list } from './chatPane'
import { FakeAcpClient } from './fakeAcpClient'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeObsidian(jest.requireActual<Record<string, unknown>>('../../../../__mocks__/obsidian.js')),
)
jest.mock('@/features/ai-task/ui/chat/ChatList', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeChatList())
jest.mock('@/features/ai-task/ui/TerminalViewAdapter', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeTerminalScreen())

const id = '11111111-1111-4111-8111-000000000001'
const path = `/home/u/.claude/projects/-vault/${id}.jsonl`
const content = jsonl(
  { type: 'user', uuid: 'a', parentUuid: null, cwd: '/vault', message: { role: 'user', content: 'Asked' } },
  { type: 'assistant', uuid: 'b', parentUuid: 'a', cwd: '/vault', message: { role: 'assistant', content: [{ type: 'text', text: 'Answered' }] } },
)
let days: EarlierChat
let pane: ChatPane
let history: AgentSessionHistory
let reveal: jest.Mock

async function openPast() {
  await history.refresh()
  const { items } = await history.page({ folder: '/vault' })
  expect(items.map((item) => item.id)).toEqual([id])
  list().openPast(items[0])
  await flush()
  expect(pane.talk).toContain('Asked')
}

beforeEach(async () => {
  days = new EarlierChat()
  const { app } = days
  const { deps } = (app as unknown as { window: Window }).window
  const { fs } = memorySessionFs('/home/u', { [path]: { content, mtimeMs: 1 } }, ['/vault'])
  history = new AgentSessionHistory(fs, new Map([['claude', claudeSessions]]), new SessionArchiveStore({}))
  deps.sessionHistory = history
  // As in the plugin: what is known of a chat is where its messages are kept.
  deps.chatThreads = new ChatThreadStore((deps.sessionState as AiRunSessionStateStore)['storage'])
  deps.listTaskNotes = () => app.vault.app.vault.getMarkdownFiles()
  app.vault.onRename((file, from) => deps.chatThreads?.rename(from, file.path))
  jest.spyOn(FakeAcpClient.prototype, 'newSession').mockResolvedValueOnce(id)
  app.aiTask('Report', 'tc-report', days.daily())
  pane = new ChatPane()
  // The task list and chat share one Obsidian app, even after the chat pane closes.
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
  reveal = jest.fn().mockResolvedValue(undefined)
  Object.assign(workspace, {
    getLeavesOfType: (type: string) => type === VIEW_TYPE_AI_CHAT ? (pane.isOpen ? [{ view: pane.view }] : []) : leaves(type),
    revealLeaf: reveal,
  })
  const run = await days.startAndLeave()
  await app.stop(REPORT)
  await flush()
  expect(app.manager.getRun(run.id)).toBeUndefined()
  expect(deps.chatThreads.find('claude', id)?.task).toBe(REPORT)
  await app.reset(REPORT)
  await openPast()
  days.forget()
  reveal.mockClear()
})

afterEach(async () => {
  if (pane.isOpen) await pane.close()
  days.end()
})

async function resume() {
  await pane.send('Go on')
  await flush()
  expect(days.live().map((run) => run.taskPath)).toEqual([''])
  expect(days.prompts()).toEqual([1, 1])
}

async function refused(reason: string, task = REPORT) {
  const live = days.live().map((run) => run.id)
  const prompts = days.prompts()
  await days.app.play(task)
  expect(days.live().map((run) => run.id)).toEqual(live)
  expect(days.timers()).toEqual([])
  expect(days.prompts()).toEqual(prompts)
  expect(days.notices()).toContainEqual(expect.stringContaining(reason))
  expect(reveal).toHaveBeenCalledWith({ view: pane.view })
  expect(pane.screen).toBe('chat Report')
}

async function recoverAfterReload() {
  const { app } = days
  await app.play(REPORT)
  const [run] = days.live()
  await days.reopen(5)
  const cut = app.manager.getRun(run.id)
  expect(cut?.status).toBe('interrupted')
  pane.manager = app.manager
  pane.view.onAiTaskSettingsChanged()
  const { workspace } = app.vault.app
  const leaves = workspace.getLeavesOfType.bind(workspace)
  Object.assign(workspace, { getLeavesOfType: (type: string) => type === VIEW_TYPE_AI_CHAT ? [{ view: pane.view }] : leaves(type) })
  await pane.openRun(run.id)
  const sent = jest.spyOn((pane.view as unknown as { host: ChatViewHost }).host, 'resumeTask')
  await pane.send('Recover')
  await sent.mock.results[0].value
  await flush()
  expect(days.notices()).toEqual([])
  expect(days.live().map((record) => record.instanceId)).toEqual([run.instanceId])
  expect(days.timers()).toEqual(['Report 16 09:00'])
  expect(pane.input.value).toBe('')
  return run
}

test('sending after a reload before the session id arrives recovers the original timer', async () => {
  jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementationOnce(() => new Promise(() => undefined))
  const run = await recoverAfterReload()
  expect(run.sessionId).toBeUndefined()
  expect(days.chat().queue.map((draft) => draft.text)).toContain('Recover')
})

test.each(['working', 'idle'])('▶ shares the %s AI recovered with today’s original timer', async (state) => {
  const original = await recoverAfterReload()
  const [recovered] = days.live()
  expect(original.sessionId).toBeDefined()
  expect(recovered.sessionId).toBe(original.sessionId)
  expect(days.prompts()).toEqual([1])
  if (state === 'idle') await days.leave('after the reply')
  expect(days.chat().phase.kind).toBe(state)
  const { app } = days
  const other = await app.duplicate(REPORT)
  days.forget()
  await app.views[0].startInstance(other)
  await flush()
  expect({
    timers: days.timers(), live: days.live().map((run) => run.id), prompts: days.prompts(),
  }).toEqual({
    timers: ['Report 16 09:00', 'Report 16 09:05'], live: [recovered.id], prompts: [1],
  })
  expect(days.notices().join()).not.toContain('past chat')
  expect(days.logged()).toEqual([])
})

test('▶ keeps yesterday’s ordinary draft while starting today’s AI', async () => {
  await days.app.play(REPORT)
  await days.leave('after the reply')
  const [old] = days.live()
  pane.write('Yesterday')
  await days.nextDay()
  await days.app.play(REPORT)
  expect(days.timers()).toEqual(['Report 17 09:00'])
  expect(days.logged()).toContain('Report 16 09:00-09:00')
  expect(days.prompts()).toEqual([1, 1, 1])
  expect(pane.view.openChatTabs().find((tab) => tab.record?.id === old.id)?.draft?.text).toBe('Yesterday')
})

test('▶ only times a second row while today’s AI runs beside a past draft', async () => {
  const { app } = days
  await app.play(REPORT)
  const [running] = days.live()
  await openPast()
  pane.write('Still here')
  const other = await app.duplicate(REPORT)
  await app.views[0].startInstance(other)
  await flush()
  expect(days.timers()).toHaveLength(2)
  expect(days.live().map((run) => run.id)).toEqual([running.id])
  expect(pane.input.value).toBe('Still here')
})

test('▶ leaves yesterday’s AI and timer alone if a past draft appears during preparation', async () => {
  const { app } = days
  await app.play(REPORT)
  await days.leave('after the reply')
  const [running] = days.live()
  await days.nextDay()
  await openPast()
  const prepare = app.manager.prepareRun.bind(app.manager)
  jest.spyOn(app.manager, 'prepareRun').mockImplementationOnce(async (...args) => {
    const prepared = await prepare(...args)
    pane.write('Late')
    return prepared
  })
  await app.play(REPORT)
  expect(days.notices()).toContainEqual(expect.stringContaining('not sent'))
  expect(days.timers()).toEqual(['Report 16 09:00'])
  expect(days.live().map((run) => run.id)).toEqual([running.id])
  expect(days.logged()).toEqual([])
  expect(pane.input.value).toBe('Late')
})

test('▶ does not call today’s resumed chat an earlier day when the timer cannot be checked', async () => {
  const { app } = days
  await resumeChatTask(app.plugin, { host: 'claude', sessionId: id, cwd: '/vault', title: 'Report', taskPath: REPORT })
  await flush()
  const other = await app.duplicate(REPORT)
  days.forget()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(RunningTasksService.prototype, 'findByInstanceOrPathStrict').mockRejectedValueOnce(new Error('offline'))
  await app.views[0].startInstance(other)
  expect(days.notices()).toContainEqual(expect.stringContaining('was not started'))
  expect(days.notices().join()).not.toContain('earlier day')
  expect(days.timers()).toEqual(['Report 16 09:00'])
})

test('▶ names today’s linked timer without directing the user to an earlier day', async () => {
  const { app } = days
  const human = app.humanTask('Write', 'tc-write')
  await app.views[0].reloadTasksAndRestore()
  await app.play(human)
  const resumed = await resumeChatTask(app.plugin, { host: 'claude', sessionId: id, cwd: '/vault', title: 'Report', taskPath: REPORT })
  await flush()
  app.manager.linkTimer(resumed!, app.row(human).instanceId)
  const other = await app.duplicate(REPORT)
  days.forget()
  await app.views[0].startInstance(other)
  await flush()
  expect(days.notices()).toContainEqual(expect.stringContaining('Write'))
  expect(days.notices().join()).not.toContain('earlier day')
  expect(days.timers()).toEqual(['Report 16 09:00', 'Write 16 09:00'])
})

test('▶ refuses a working reply resumed from history after ■', async () => {
  await resume()
  await refused('still working')
})

test('▶ waits while the agent opens the history chat', async () => {
  const started = pane.waits.hold('opening')
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(async function (this: FakeAcpClient) {
    await pane.waits.of('opening')
    this.isRunning = true
  })
  await pane.send('Go on')
  await flush()
  try {
    expect(days.chat().phase.kind).toBe('opening')
    await refused('still working')
  } finally {
    await started()
  }
})

test('▶ after a rename and a day change brings the question forward', async () => {
  await resume()
  await days.leave('waiting for a permission')
  const renamed = REPORT.replace('Report', 'Review')
  await days.app.vault.rename(REPORT, renamed)
  await days.nextDay()
  await refused('waiting for your answer', renamed)
})

test('▶ preserves the queue when a reply was stopped', async () => {
  await resume()
  days.chat().send({ text: 'Next', attachments: [] })
  days.chat().stopReply()
  await flush()
  await refused('not sent')
  expect(days.chat().queue.map((draft) => [draft.text, !!draft.deliveryWarning])).toEqual([['Go on', true], ['Next', false]])
})

test('▶ brings back the draft in a background history tab', async () => {
  pane.write('Unsent')
  pane.view.openNew({ host: 'claude' })
  await flush()
  expect(pane.input.value).toBe('')
  await refused('not sent')
  expect(pane.input.value).toBe('Unsent')
})

test('▶ protects a message the restarting agent never received', async () => {
  await resume()
  await days.leave('after the reply')
  days.app.agents[1].die()
  await flush()
  jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(() => new Promise(() => undefined))
  const chat = days.chat()
  chat.goOn('Continue')
  await flush()
  chat.send({ text: 'Not delivered', attachments: [] })
  chat.stopReply()
  await flush()
  expect(chat.queue).toMatchObject([{ text: 'Not delivered', isHeld: true }])
  await refused('not sent')
  expect(chat.undelivered?.text).toBe('Not delivered')
})

test('▶ finds the working chat even without a pane', async () => {
  await resume()
  const { workspace } = days.app.vault.app
  const leaves = workspace.getLeavesOfType.bind(workspace)
  const openRun = jest.fn()
  const view = { getViewType: () => VIEW_TYPE_AI_CHAT, openRun }
  Object.assign(workspace, {
    getLeavesOfType: (type: string) => type === VIEW_TYPE_AI_CHAT ? [] : leaves(type),
    getRightLeaf: () => ({ view, setViewState: async () => undefined }),
  })
  const [resumed] = days.live()
  await days.app.play(REPORT)
  expect(openRun).toHaveBeenCalledWith(resumed.id)
  expect(days.timers()).toEqual([])
  expect(days.prompts()).toEqual([1, 1])
})

test('▶ checks again if a draft appeared during preparation', async () => {
  const { manager } = days.app
  const prepare = manager.prepareRun.bind(manager)
  jest.spyOn(manager, 'prepareRun').mockImplementationOnce(async (...args) => {
    const prepared = await prepare(...args)
    pane.write('Late draft')
    return prepared
  })
  await refused('not sent')
  expect(pane.input.value).toBe('Late draft')
})

test('▶ refuses even an attachment without text', async () => {
  const { screen } = pane.view as unknown as { screen: { composer: ChatComposer } }
  screen.composer.restore({ text: '', attachments: [{ kind: 'note', path: REPORT, name: 'Report' }] })
  await refused('not sent')
  expect(screen.composer.draft.attachments).toHaveLength(1)
})

test('▶ while the history send is still resolving the task', async () => {
  const finish = pane.waits.hold('task')
  const { host } = pane.view as unknown as { host: ChatViewHost }
  host.resumeTask = async () => {
    await pane.waits.of('task')
    return undefined
  }
  await pane.send('Go on')
  try {
    await refused('still working')
  } finally {
    await finish()
  }
  expect(days.prompts()).toEqual([1, 1])
})

async function closeDuringLookup() {
  const finish = pane.waits.hold('history')
  const read = history.firstMessageOf.bind(history)
  const lookup = jest.spyOn(history, 'firstMessageOf').mockImplementationOnce(async (item) => {
    await pane.waits.of('history')
    return read(item)
  })
  await pane.send('Go on')
  expect(lookup).toHaveBeenCalled()
  await pane.close()
  return finish
}

test('▶ waits for a history send after the whole pane closes, then starts once after the reply', async () => {
  const finish = await closeDuringLookup()
  const leaf = {
    get view() { return pane.view },
    setViewState: () => pane.open(),
  }
  Object.assign(days.app.vault.app.workspace, { getRightLeaf: () => leaf })
  await days.app.play(REPORT)
  expect(reveal).toHaveBeenCalledWith(leaf)
  expect(pane.screen).toBe('chat Report')
  await finish()
  await flush()
  expect(days.live().map((run) => run.taskPath)).toEqual([''])
  expect(days.prompts()).toEqual([1, 1])
  expect(days.timers()).toEqual([])
  expect(days.notices()).toContainEqual(expect.stringContaining('still working'))
  await days.leave('after the reply')
  await days.app.play(REPORT)
  expect(days.live().map((run) => run.taskPath)).toEqual([REPORT])
  expect(days.timers()).toEqual(['Report 16 09:00'])
})

test('a failed lookup in a closed pane returns the draft and releases ▶', async () => {
  const finish = await closeDuringLookup()
  await finish(new Error('offline'))
  await flush()
  expect(days.live()).toEqual([])
  await days.app.play(REPORT)
  expect(days.timers()).toEqual(['Report 16 09:00'])
  await pane.open()
  await openPast()
  expect(pane.input.value).toBe('Go on')
})

test('▶ on a different task leaves the resumed chat alone', async () => {
  await resume()
  const other = days.app.aiTask('Other', 'tc-other')
  await days.app.views[0].reloadTasksAndRestore()
  await days.app.play(other)
  expect(days.live().map((run) => run.taskPath)).toEqual(['', other])
  expect(days.timers()).toEqual(['Other 16 09:00'])
})

test('▶ on a future day cannot close the idle chat', async () => {
  await resume()
  await days.leave('after the reply')
  const [resumed] = days.live()
  const tomorrow = await days.app.openView(new Date(2026, 11, 17))
  await days.app.play(REPORT, tomorrow)
  expect(days.live().map((run) => run.id)).toEqual([resumed.id])
  expect(days.notices()).toContain('Cannot start a future task.')
  expect(pane.tabs).toHaveLength(1)
})

test.each(['working', 'idle', 'interrupted'])('▶ on another row when the %s history chat has its own timer', async (state) => {
  const { app } = days
  const resumed = await resumeChatTask(app.plugin, { host: 'claude', sessionId: id, cwd: '/vault', title: 'Report', taskPath: REPORT })
  await flush()
  expect(days.live().map((run) => run.id)).toEqual([resumed])
  days.chat().send({ text: 'Go on', attachments: [] })
  await flush()
  if (state === 'idle') {
    app.wait(5)
    await days.leave('after the reply')
    app.wait(55)
  }
  if (state === 'interrupted') {
    app.agents[1].die()
    await flush()
    expect(days.chat().undelivered).toBeUndefined()
  }
  const other = await app.duplicate(REPORT)
  days.forget()
  reveal.mockClear()
  await app.views[0].startInstance(other)
  await flush()
  expect(days.timers()).toHaveLength(1)
  expect(days.live()).toHaveLength(1)
  if (state === 'working') {
    expect(days.live()[0].id).toBe(resumed)
    expect(days.notices()).toContainEqual(expect.stringContaining('still working'))
    expect(reveal).toHaveBeenCalled()
  } else {
    expect(days.live()[0].id).not.toBe(resumed)
    if (state === 'idle') {
      expect(days.logged()).toEqual(['Report 16 09:00-10:00'])
      expect(days.timers()).toEqual(['Report 16 10:00'])
    }
    expect(days.prompts()).toEqual([1, 1, 1])
    expect(pane.tabs).toHaveLength(1)
    // It may have arrived: a row in the list leads to it.
    if (state === 'interrupted') {
      const rows = pane.manager!.chatRecoveries().flatMap((copy) => copy.rows)
      expect(rows.filter(({ text }) => text === 'Go on').map(({ evidence }) => evidence)).toEqual(['unknown'])
    }
  }
})

test.each(['reading', 'idle', 'interrupted'])('▶ closes the %s chat, starts just one AI and leaves the history readable', async (state) => {
  if (state !== 'reading') {
    await resume()
    await days.leave('after the reply')
    if (state === 'interrupted') days.app.agents[1].die()
    await flush()
  }
  const old = days.live()[0]
  await days.app.play(REPORT)
  expect(days.live().map((run) => run.taskPath)).toEqual([REPORT])
  expect(days.live()[0].id).not.toBe(old?.id)
  expect(days.timers()).toEqual(['Report 16 09:00'])
  if (state === 'idle') expect(days.app.agents[1].stopped).toBe(true)
  expect(pane.tabs).toHaveLength(1)
  await openPast()
  expect(pane.tabs).toHaveLength(2)
})

describe('☑️ on a completed AI task', () => {
  function savedCopies() {
    const { app } = days
    const file = app.vault.files.get(`TaskChute/Log/${app.today.slice(0, 7)}-state.json`)
    if (!file) return []
    const month = JSON.parse(file.text) as { days: Record<string, { duplicatedInstances: { originalPath: string; instanceId: string }[] }> }
    return month.days[app.today]?.duplicatedInstances.filter((x) => x.originalPath === REPORT).map((x) => x.instanceId) ?? []
  }

  function buttons() {
    return Array.from(days.app.views[0].taskList.querySelectorAll<HTMLButtonElement>('.task-item .play-stop-button'))
  }

  beforeEach(async () => {
    const { app } = days
    await app.play(REPORT)
    await days.leave('after the reply')
    await app.stop(REPORT)
    await openPast()
    const view = app.views[0]
    view.taskList = view.containerEl.createDiv()
    view.renderTaskList = () => view.taskListRenderer.render()
    view.setAiTaskBoardView('ai')
    expect(buttons().map((button) => button.textContent)).toEqual(['☑️'])
  })

  async function press() {
    days.app.wait(1)
    days.forget()
    const view = days.app.views[0]
    const start = jest.spyOn(view as unknown as { duplicateAndStartInstance(inst: unknown): Promise<void> }, 'duplicateAndStartInstance')
    buttons().find((button) => button.textContent === '☑️')!.click()
    await start.mock.results.at(-1)!.value
    await flush()
  }

  async function timedHistory() {
    const { app } = days
    const resumed = await resumeChatTask(app.plugin, { host: 'claude', sessionId: id, cwd: '/vault', title: 'Report', taskPath: REPORT })
    await flush()
    expect(days.live().map((run) => run.id)).toEqual([resumed])
    days.chat().send({ text: 'Continue', attachments: [] })
    await flush()
    expect(days.timers()).toContain('Report 16 09:00')
    return days.live()[0]
  }

  test.each(['preparation', 'confirmation', 'idle timed chat'])('☑ after a list reload during %s starts the same completed task once', async (when) => {
    const { app } = days
    const view = app.views[0]
    const old = when === 'idle timed chat' ? await timedHistory() : undefined
    if (old) await days.leave('after the reply')
    const done = view.taskInstances.find((row) => row.state === 'done')!
    const reload = () => view.reloadTasksAndRestore()
    if (when === 'confirmation') {
      await app.vault.app.fileManager.processFrontMatter(done.task.file!, (fm) => { fm.ai_task_cwd = '/outside' })
      jest.spyOn(confirm, 'showConfirmModal').mockImplementationOnce(async () => {
        await reload()
        return true
      })
    } else {
      const prepare = app.manager.prepareRun.bind(app.manager)
      jest.spyOn(app.manager, 'prepareRun').mockImplementationOnce(async (...args) => {
        const prepared = await prepare(...args)
        await reload()
        return prepared
      })
    }
    const copies = savedCopies().length
    const prompts = days.prompts().length
    await press()
    expect(view.taskInstances).not.toContain(done)
    expect(view.taskInstances.find((item) => item.instanceId === done.instanceId)).toMatchObject({ state: 'done', date: done.date })
    expect(days.timers()).toEqual(['Report 16 09:01'])
    expect(days.live()).toHaveLength(1)
    expect(days.live()[0].id).not.toBe(old?.id)
    expect(days.prompts()).toHaveLength(prompts + 1)
    expect(savedCopies()).toHaveLength(copies + 1)
    expect(app.timers()[0].instanceId).toBe(days.live()[0].instanceId)
  })

  test.each(['removed', 'reset', 'other row', 'other day', 'closed'])('☑ invalid source (%s) leaves the resumed timer and AI running', async (change) => {
    const { app } = days
    const view = app.views[0]
    const resumed = await timedHistory()
    await days.leave('after the reply')
    const copies = savedCopies()
    const prepare = app.manager.prepareRun.bind(app.manager)
    jest.spyOn(app.manager, 'prepareRun').mockImplementationOnce(async (...args) => {
      const prepared = await prepare(...args)
      await view.reloadTasksAndRestore()
      const row = view.taskInstances.find((item) => item.state === 'done')!
      if (change === 'removed') view.taskInstances.splice(view.taskInstances.indexOf(row), 1)
      if (change === 'reset') row.state = 'idle'
      if (change === 'other row') row.instanceId += '-other'
      if (change === 'other day') row.date = '2026-12-15'
      if (change === 'closed') await view.onClose()
      return prepared
    })
    await press()
    expect(days.timers()).toEqual(['Report 16 09:00'])
    expect(days.live().map((run) => run.id)).toEqual([resumed.id])
    expect(savedCopies()).toEqual(copies)
  })

  test.each(['linked timer', 'permission'])('☑ twice leaves no extra copies when timed history needs a %s', async (reason) => {
    const { app } = days
    const view = app.views[0]
    const human = app.humanTask('Write', 'tc-write')
    await view.reloadTasksAndRestore()
    if (reason === 'linked timer') await app.play(human)
    const resumed = await timedHistory()
    if (reason === 'linked timer') {
      await days.leave('after the reply')
      app.manager.linkTimer(resumed.id, app.row(human).instanceId)
    } else await days.leave('waiting for a permission')
    const copies = savedCopies()
    const timers = app.timers()
    const prompts = days.prompts()
    const steps = []
    for (let i = 0; i < 2; i++) {
      await press()
      steps.push({ saved: savedCopies().length - copies.length, notices: days.notices().join() })
    }
    await view.reloadTasksAndRestore()
    await flush()
    expect(days.live().map((run) => run.id)).toEqual([resumed.id])
    expect(days.prompts()).toEqual(prompts)
    expect(app.timers()).toEqual(timers)
    for (const step of steps) expect(step.notices).toContain(reason === 'linked timer' ? 'Write' : 'waiting for your answer')
    expect([...steps.map((step) => step.saved), savedCopies().length - copies.length]).toEqual([0, 0, 0])
    expect(savedCopies()).toEqual(copies)
  })

  test.each(['working', 'draft', 'late draft'])('☑ twice leaves no unstarted duplicate when a past chat blocks play (%s)', async (scenario) => {
    if (scenario === 'working') {
      await pane.send('Go on')
      await flush()
      expect(days.live().map((run) => run.taskPath)).toEqual([''])
    } else if (scenario === 'draft') pane.write('Unsent')
    else {
      const prepare = days.app.manager.prepareRun.bind(days.app.manager)
      jest.spyOn(days.app.manager, 'prepareRun').mockImplementationOnce(async (...args) => {
        const prepared = await prepare(...args)
        pane.write('Unsent')
        return prepared
      })
    }
    const live = days.live().map((run) => run.id)
    const prompts = days.prompts()
    const log = days.logged()
    const counts = []
    for (let i = 0; i < 2; i++) {
      await press()
      expect(days.timers()).toEqual([])
      expect(days.live().map((run) => run.id)).toEqual(live)
      expect(days.prompts()).toEqual(prompts)
      expect(days.notices().join()).toContain(scenario === 'working' ? 'still working' : 'not sent')
      counts.push(savedCopies().length)
    }
    await days.app.views[0].reloadTasksAndRestore()
    await flush()
    if (scenario !== 'working') expect(pane.input.value).toBe('Unsent')
    expect(days.logged()).toEqual(log)
    expect([...counts, savedCopies().length]).toEqual([0, 0, 0])
    expect(buttons().map((button) => button.textContent)).toEqual(['☑️'])
  })

  test('☑ starts once and shares the AI for the second timer beside a draft', async () => {
    await press()
    const [run] = days.live()
    await openPast()
    pane.write('Unsent')
    await press()
    await days.app.views[0].reloadTasksAndRestore()
    expect(savedCopies()).toHaveLength(2)
    expect(days.timers()).toHaveLength(2)
    expect(days.live().map((record) => record.id)).toEqual([run.id])
    expect(pane.input.value).toBe('Unsent')
  })

  test('☑ refused after preparation leaves a concurrent start and a separately edited copy intact', async () => {
    const { app } = days
    const view = app.views[0]
    const prepare = app.manager.prepareRun.bind(app.manager)
    jest.spyOn(app.manager, 'prepareRun').mockImplementationOnce(async (...args) => {
      const prepared = await prepare(...args)
      await view.taskExecutionService.startInstance(await app.duplicate(REPORT))
      const other = await app.duplicate(REPORT)
      await view.taskMutationService.moveInstanceToSlot(other, 'none')
      await openPast()
      pane.write('Unsent')
      return prepared
    })
    await press()
    await view.reloadTasksAndRestore()
    await flush()
    expect(days.timers()).toHaveLength(1)
    expect(days.live()).toEqual([])
    expect(pane.input.value).toBe('Unsent')
    expect(days.notices().join()).toContain('not sent')
    expect(view.taskInstances).toContainEqual(expect.objectContaining({ isDuplicate: true, state: 'idle', slotKey: 'none' }))
    expect(savedCopies()).toHaveLength(2)
  })

  test('☑ keeps the original reservation conflict behavior when another start wins', async () => {
    const { app } = days
    const prepare = app.manager.prepareRun.bind(app.manager)
    jest.spyOn(app.manager, 'prepareRun').mockImplementationOnce(async (...args) => {
      const prepared = await prepare(...args)
      await press()
      return prepared
    })
    await press()
    expect(days.notices().join()).toContain('already in progress')
    expect(days.live()).toHaveLength(1)
    expect(days.timers()).toHaveLength(1)
    expect(savedCopies()).toHaveLength(2)
  })

  test('☑ keeps its duplicate when folder approval is declined', async () => {
    const { app } = days
    await app.vault.app.fileManager.processFrontMatter(app.row(REPORT).task.file!, (fm) => { fm.ai_task_cwd = '/outside' })
    const consent = jest.spyOn(confirm, 'showConfirmModal').mockResolvedValue(false)
    await press()
    expect(consent).toHaveBeenCalledTimes(1)
    expect(savedCopies()).toHaveLength(1)
    expect(days.timers()).toEqual([])
    expect(days.live()).toEqual([])
  })
})
