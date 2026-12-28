import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import { claudeSessions } from '@/features/ai-task/sessions/claudeSessions'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import type { ChatComposer } from '@/features/ai-task/ui/chat/ChatComposer'
import type { ChatViewHost } from '@/features/ai-task/ui/chat/ChatView'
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
  deps.chatThreads = new ChatThreadStore({})
  app.vault.onRename((file, from) => deps.chatThreads?.rename(from, file.path))
  jest.spyOn(FakeAcpClient.prototype, 'newSession').mockResolvedValueOnce(id)
  app.aiTask('Report', 'tc-report', days.daily())
  pane = new ChatPane()
  pane.manager = app.manager
  await pane.open()
  const { host } = pane.view as unknown as { host: ChatViewHost }
  host.resumeTask = (chat) => resumeChatTask(app.plugin, chat)
  const { workspace } = app.vault.app
  const leaves = workspace.getLeavesOfType.bind(workspace)
  reveal = jest.fn()
  Object.assign(workspace, {
    getLeavesOfType: (type: string) => type === VIEW_TYPE_AI_CHAT ? [{ view: pane.view }] : leaves(type),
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
  await pane.close()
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
  expect(pane.talk).toContain(live.length ? 'Go on' : 'Asked')
}

test('▶ refuses a working reply resumed from history after ■', async () => {
  await resume()
  await refused('still working')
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
  expect(days.chat().queue.map((draft) => draft.text)).toEqual(['Next'])
})

test('▶ brings back the draft in a background history tab', async () => {
  pane.write('Unsent')
  await pane.showList()
  await refused('not sent')
  expect(pane.input.value).toBe('Unsent')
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

test('▶ on a different task leaves the resumed chat alone', async () => {
  await resume()
  const other = days.app.aiTask('Other', 'tc-other')
  await days.app.views[0].reloadTasksAndRestore()
  await days.app.play(other)
  expect(days.live().map((run) => run.taskPath)).toEqual(['', other])
  expect(days.timers()).toEqual(['Other 16 09:00'])
})

test.each(['working', 'idle'])('▶ on another row when the %s history chat has its own timer', async (state) => {
  const { app } = days
  const resumed = await resumeChatTask(app.plugin, { host: 'claude', sessionId: id, cwd: '/vault', title: 'Report', taskPath: REPORT })
  await flush()
  expect(days.live().map((run) => run.id)).toEqual([resumed])
  days.chat().send({ text: 'Go on', attachments: [] })
  await flush()
  if (state === 'idle') await days.leave('after the reply')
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
    expect(days.prompts()).toEqual([1, 1, 1])
    expect(pane.tabs).toHaveLength(1)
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
