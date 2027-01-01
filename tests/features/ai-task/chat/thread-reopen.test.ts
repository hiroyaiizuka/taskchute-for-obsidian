import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import { CHAT_THREADS_STORAGE_KEY, type ChatOrigin, type ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import { ThreadMarkStore } from '@/features/coordinator/threadMarks'
import { BotVault } from '@tests/features/bot/botVault'
import { ACTIONS } from '../chatTabs/chatTabsActions'
import { World } from '../chatTabs/chatTabsWorld'

jest.mock('obsidian', () => jest.requireActual('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')))

const project = 'A/Project.md'
const host = 'claude'
const cwd = '/vault'
const draft = { text: 'follow up', attachments: [] }
let world: World
let marks: ThreadMarkStore
let files: BotVault

beforeEach(() => {
  jest.useFakeTimers()
  world = new World()
  files = new BotVault()
  files.add(project, '')
  marks = new ThreadMarkStore(files.app.vault, () => 'TaskChute/AI/Chats', files.paths.ensureFolderExists)
  world.manager!['deps'].threadMarks = marks
})

afterEach(() => {
  world.turnOff()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

async function resume(origin: ChatOrigin = {}, closed = true) {
  const manager = world.manager!
  const id = 'ai-run-1-1'
  const sessionId = 'past-a'
  const thread: ChatThread = { host, project, id, sessionId, name: 'Past', startedAt: Date.now() - 5000, ...origin }
  manager.getChatThreads()!.keep(thread)
  const closedAt = Date.now() - 100
  if (closed) await marks.close(id, closedAt)
  const record = await manager.resumeAgentSession({ host, sessionId, cwd, name: 'Past' })
  await world.pass(100)
  expect(record.id).not.toBe(id)
  return { record, thread, id, closedAt, agent: world.processes[0], chat: manager.getConversation(record.id)! }
}

async function open() {
  const manager = world.manager!
  const record = await manager.startAgentSession({ host, project, cwd, prompt: 'initial', name: 'Chat' })
  await world.pass(100)
  const agent = world.processes[0]
  const closedAt = Date.now()
  await marks.close(record.id, closedAt)
  agent.reply()
  await world.pass(100)
  expect(await marks.read(record.id)).toEqual({ closedAt })
  return { manager, record, agent, chat: manager.getConversation(record.id)!, closedAt }
}

test('only a confirmed composer follow-up clears the close mark, keeping the pin', async () => {
  const { record, agent, closedAt } = await open()
  await marks.setPinned(record.id, closedAt)
  world.openPane()
  const pane = world.pane!
  pane.view.openRun(record.id)
  await world.pass(100)
  pane.input!.value = 'follow up'
  pane.input!.dispatchEvent(new Event('input'))
  expect(ACTIONS.send(world, pane)).toEqual({ sent: true })
  await world.pass(100)
  expect(agent.messages).toEqual(['initial', 'follow up'])
  agent.say('partial')
  expect(await marks.read(record.id)).toEqual({ closedAt, pinnedAt: closedAt })
  agent.reply()
  await world.pass(100)
  expect(await marks.read(record.id)).toEqual({ pinnedAt: closedAt })
})

test.each([0, 1])('a late receipt cannot undo a close at handoff + %i ms', async delay => {
  const { record, chat, agent } = await open()
  chat.send(draft, 'user')
  await world.settle()
  const closedAt = Date.now() + delay
  await world.pass(100)
  await marks.close(record.id, closedAt)
  agent.reply()
  await world.pass(100)
  expect(await marks.read(record.id)).toEqual({ closedAt })
})

test('a queued message uses its own handoff time, once, on the original chat id', async () => {
  const { id, agent, chat, record } = await resume({ role: 'asked' })
  const reopen = jest.spyOn(marks, 'reopenAfterSend')
  chat.send(draft)
  chat.send(draft, 'user')
  await world.pass(100)
  await marks.close(id, Date.now())
  await world.pass(100)
  agent.reply()
  const sentAt = Date.now()
  await world.pass(100)
  expect(agent.messages).toEqual([draft.text, draft.text])
  expect(reopen).not.toHaveBeenCalled()
  agent.reply()
  await world.pass(100)
  expect(reopen.mock.calls).toEqual([[id, sentAt, { kind: 'chat' }]])
  expect(await marks.read(id)).toEqual({})
  expect(await marks.read(record.id)).toEqual({})
})

test.each(['closed', 'completed', 'both', 'completed later', 'tie'])('a resumed task with a %s mark only changes its own marks', async state => {
  const { id, chat, agent, closedAt } = await resume({ task: 'Tasks/Lesson.md' }, state !== 'completed')
  const sentAt = Date.now()
  const completedAt = state === 'completed later' ? sentAt + 1 : state === 'tie' ? sentAt : sentAt - 1
  if (state !== 'closed') await marks.complete(id, completedAt)
  const before = await marks.read(id)
  const reopen = jest.spyOn(marks, 'reopenAfterSend')
  const other = 'ai-run-2-1'
  await marks.close(other, closedAt)
  const log = 'TaskChute/Log/2026-01-tasks.json'
  files.add(log, 'original')
  chat.send(draft, 'user')
  await world.pass(100)
  agent.reply()
  await world.pass(100)
  if (state === 'closed' || state === 'completed' || state === 'both') {
    expect(reopen.mock.calls).toEqual([[id, sentAt, { kind: 'task', completedAt: state === 'closed' ? closedAt : completedAt }]])
    expect(await marks.read(id)).toEqual({ ...before, reopenedAt: sentAt })
  } else {
    expect(reopen).not.toHaveBeenCalled()
    expect(await marks.read(id)).toEqual(before)
  }
  expect(await marks.read(other)).toEqual({ closedAt })
  expect(files.text(log)).toBe('original')
})

test('answering a permission does not count as a prompt', async () => {
  const { id, chat, agent, closedAt } = await resume()
  chat.send(draft)
  await world.pass(100)
  const request = agent.events.onPermission({ sessionId: chat.sessionId!, toolCall: { toolCallId: 'one', title: 'Read' },
    options: [{ optionId: 'no', name: 'Reject', kind: 'reject_once' }] }, new AbortController().signal)
  const item = chat.items.find(i => i.kind === 'permission')!
  chat.answer(item.id, 'no')
  expect(await request).toEqual({ outcome: 'selected', optionId: 'no' })
  agent.reply()
  await world.pass(100)
  expect(await marks.read(id)).toEqual({ closedAt })
})

test('a matching session whose saved role has changed cannot reopen a center thread', async () => {
  const { id, chat, agent, thread, closedAt } = await resume()
  chat.send(draft, 'user')
  await world.pass(100)
  world['storage'].set(CHAT_THREADS_STORAGE_KEY, { version: 1, threads: [{ ...thread, role: 'coordinator' }] })
  agent.reply()
  await world.pass(100)
  expect(await marks.read(id)).toEqual({ closedAt })
})

test('two live runs for the same session do not prove a unique destination', async () => {
  const { id, chat, agent, thread, closedAt } = await resume()
  chat.send(draft, 'user')
  await world.pass(100)
  await world.manager!.resumeAgentSession({ host, sessionId: thread.sessionId, cwd, name: 'Second' })
  await world.pass(100)
  agent.reply()
  await world.pass(100)
  expect(chat.deliveries[0].evidence).toBe('received')
  expect(await marks.read(id)).toEqual({ closedAt })
})

test('ending the conversation after receipt does not undo an already confirmed send', async () => {
  const { id, chat, agent } = await resume()
  chat.send(draft, 'user')
  await world.pass(100)
  agent.reply()
  chat.end()
  await world.pass(100)
  expect(chat.deliveries[0].evidence).toBe('received')
  expect(await marks.read(id)).toEqual({})
})

test.each([true, false])('a saved send requires verified composer provenance (%s)', async verified => {
  const { id, chat, agent, closedAt } = await resume()
  const row = { text: 'saved', id: 'message', attempt: 1, evidence: 'notDelivered' as const }
  await chat.prepareRestoredResend({ ...row, source: verified ? 'user' : undefined }, () => true)!.send!()
  await world.pass(100)
  expect(agent.messages).toEqual(['saved'])
  agent.reply()
  await world.pass(100)
  expect(await marks.read(id)).toEqual(verified ? {} : { closedAt })
})

test.each(['stop', 'sign-in', 'uncertain', 'other session', 'another run', 'changed thread', 'automatic', 'steer'])(
  '%s does not reopen the thread', async scenario => {
    const { id, record, thread, closedAt, chat, agent } = await resume()
    chat.send(draft, scenario === 'automatic' || scenario === 'steer' ? undefined : 'user')
    await world.pass(100)
    if (scenario === 'stop') chat.stopReply()
    if (scenario === 'sign-in') agent.fail(new AcpAuthRequiredError('expired', []))
    if (scenario === 'uncertain') agent.fail(new Error('disconnected'))
    if (scenario === 'other session') jest.spyOn(agent, 'currentSessionId', 'get').mockReturnValue('different')
    if (scenario === 'another run') record.id = 'ai-run-1-2'
    if (scenario === 'changed thread') thread.project = 'B/Project.md'
    if (scenario === 'steer') {
      chat.send(draft, 'user')
      await chat.sendNow(chat.queue[0].id)
      expect(agent.steered).toHaveLength(1)
    }
    agent.reply()
    await world.pass(100)
    expect(await marks.read(id)).toEqual({ closedAt })
  })

test.each([{ role: 'coordinator' }, { bot: 'Bots/One' }, { goal: 'Goals/One.md' }] as const)(
  'a non-project conversation %j cannot affect a project mark', async origin => {
    const { id, agent, chat, closedAt } = await resume(origin)
    chat.send(draft, 'user')
    await world.pass(100)
    agent.reply()
    await world.pass(100)
    expect(agent.messages).toEqual([draft.text])
    expect(await marks.read(id)).toEqual({ closedAt })
  })

test('an explicit retry uses its new attempt, ignoring the older callback', async () => {
  const { id, chat, agent } = await resume()
  const prompt = jest.spyOn(agent, 'prompt')
  const reopen = jest.spyOn(marks, 'reopenAfterSend')
  chat.send(draft, 'user')
  await world.pass(100)
  agent.fail(new Error('unknown'))
  await world.pass(100)
  const row = chat.deliveries[0]
  expect(row.evidence).toBe('unknown')
  await marks.close(id, Date.now())
  await world.pass(100)
  const sentAt = Date.now()
  await chat.prepareResend(row, chat, () => true)!.confirmDuplicate!()
  expect(prompt).toHaveBeenCalledTimes(2)
  prompt.mock.calls[0][1]!()
  await world.pass(100)
  expect(reopen).not.toHaveBeenCalled()
  agent.reply()
  await world.pass(100)
  expect(reopen.mock.calls).toEqual([[id, sentAt, { kind: 'chat' }]])
})

test.each(['read', 'process'] as const)('a failed mark %s does not change delivery or retry', async method => {
  const { id, agent, chat, closedAt } = await resume()
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  jest.spyOn(files.app.vault, method).mockRejectedValueOnce(new Error('unavailable'))
  chat.send(draft, 'user')
  await world.pass(100)
  agent.reply()
  await world.pass(100)
  expect(warn).toHaveBeenCalledTimes(1)
  expect(chat.deliveries[0].evidence).toBe('received')
  expect(agent.messages).toEqual([draft.text])
  expect(await marks.read(id)).toEqual({ closedAt })
})
