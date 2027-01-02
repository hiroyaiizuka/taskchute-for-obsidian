import { createHash } from 'node:crypto'
import { stringify } from 'yaml'
import { SharedChatStore } from '@/features/ai-task/chat/SharedChatStore'
import type { OnlyTimer } from '@/features/ai-task/uri/AiRequestHandler'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'
import { applyThreadAction, readThreadItems, sameThreadAction, watchProjectThreads } from '@/features/coordinator/threadFeed'
import type { ThreadList } from '@/features/coordinator/threadList'
import { ThreadMarkStore } from '@/features/coordinator/threadMarks'
import { captureThreadTimer } from '@/features/coordinator/threadStops'
import type { TaskChutePluginLike } from '@/types'
import { World } from '@tests/features/ai-task/chatTabs/chatTabsWorld'
import { BotVault } from '@tests/features/bot/botVault'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeObsidian')>('@tests/features/ai-task/chatTabs/fakeObsidian')
    .fakeObsidian(jest.requireActual('obsidian')),
)

const project = 'A/Plan.md'
const other = 'B/Plan.md'
const id = 'ai-run-1-1'
const host = 'claude'
const sessionId = 'past-a'
const chat = { id, host, project, name: 'Plan', startedAt: 10, updatedAt: 20, outputs: [] } as const
const chats = 'TaskChute/AI/Chats'
const logs = 'TaskChute/AI/Logs'
let world: World
let files: BotVault
let shared: SharedChatStore
let plugin: TaskChutePluginLike
let stop: () => void
let lists: ThreadList[]
const error = jest.fn()
const latest = () => lists[lists.length - 1]
const watch = (path = project) => {
  stop = watchProjectThreads(plugin, path, list => lists.push(list), error)
}

beforeEach(() => {
  jest.useFakeTimers()
  world = new World()
  world.canRead = true
  files = new BotVault()
  files.app.loadLocalStorage = () => null
  files.add(project, '')
  files.add(other, '')
  files.app.vault.readBinary = async file => new TextEncoder().encode(files.text(file.path)).buffer
  shared = new SharedChatStore(files.app, () => chats, files.paths.ensureFolderExists)
  plugin = { app: files.app, aiTaskManager: world.manager, sharedChats: shared,
    settings: { aiTaskEnabled: true }, licenseManager: { isActive: () => true },
    pathManager: { ...files.paths, getAiLogsPath: () => logs, getAiLogsMonthPath: () => logs },
  } as unknown as TaskChutePluginLike
  lists = []
  stop = () => undefined
})

afterEach(() => {
  stop()
  jest.restoreAllMocks()
  world.turnOff()
  jest.useRealTimers()
})

test('updates from shared chats and marks, omits the center, Bot and namesake and recovers from failed reads', async () => {
  watch()
  await shared.change(id, () => ({ ...chat, role: 'asked' }))
  await shared.change('ai-run-2-2', () => ({ ...chat, id: 'ai-run-2-2', role: 'coordinator' }))
  await shared.change('ai-run-3-3', () => ({ ...chat, id: 'ai-run-3-3', bot: 'Bots/B' }))
  await shared.change('ai-run-4-4', () => ({ ...chat, id: 'ai-run-4-4', project: other }))
  const marks = new ThreadMarkStore(files.app.vault, () => chats, files.paths.ensureFolderExists)
  await marks.setPinned(id, 30)
  await world.settle()
  const pinned = latest().groups.pinned[0]
  expect(Object.values(latest().groups).flat()).toEqual([pinned])
  expect(pinned.chat.role).toBe('asked')
  expect(await readThreadItems(plugin, project, pinned)).toBeUndefined()
  const before = lists.length
  const path = files.only(chats + '/marks')
  files.write(path, '{')
  await world.settle()
  expect(error).toHaveBeenCalledTimes(1)
  expect(lists).toHaveLength(before)
  files.write(path, JSON.stringify({ version: 1, chatId: id, closedAt: 40 }))
  await world.settle()
  expect(latest().groups.closed[0].chat.id).toBe(id)
  expect(world.processes).toHaveLength(0)
})

test('follows live permission and reply changes without opening a view or starting another agent', async () => {
  watch()
  const manager = world.manager!
  const record = await manager.startAgentSession({ host, name: 'Chat', project, cwd: '/vault', prompt: 'Hello' })
  await world.pass(300)
  expect(latest().groups.working[0].chat.id).toBe(record.id)
  const agent = world.processes[0]
  const abort = new AbortController()
  const answer = agent.events.onPermission({ sessionId: record.sessionId!, toolCall: { toolCallId: 'one', title: 'Publish' },
    options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }] }, abort.signal)
  await world.pass(100)
  expect(latest().waiting).toBe(1)
  const row = latest().groups.waiting[0]
  const items = await readThreadItems(plugin, project, row)
  expect(items?.some(item => item.kind === 'permission')).toBe(true)
  abort.abort()
  await answer
  agent.reply()
  await world.pass(300)
  expect(latest().waiting).toBe(0)
  expect(latest().groups.resting[0].summary).toBe('Reply 1')
  expect(world.processes).toHaveLength(1)
  expect(agent.messages).toEqual(['Hello'])
})

test('uses only confirmed history, discarding a late read after a switch and detaching all subscriptions', async () => {
  const manager = world.manager!
  manager.getChatThreads()!.keep({ ...chat, sessionId })
  watch()
  await world.pass(300)
  const row = latest().groups.resting[0]
  expect(row.summary).toContain('npm test')
  expect(await readThreadItems(plugin, other, row)).toBeUndefined()
  expect((await readThreadItems(plugin, project, row))?.[0]).toMatchObject({ text: 'Question of past-a' })
  world.holding = 'slow'
  const pending = readThreadItems(plugin, project, row)
  await world.pass(100)
  expect(world.waits[0].what).toBe('file')
  stop()
  watch(other)
  world.holding = null
  world.waits[0].answer(true)
  expect(await pending).toBeUndefined()
  await world.pass(100)
  expect(Object.values(latest().groups).flat()).toEqual([])
  stop()
  const count = lists.length
  await shared.change(id, () => ({ ...chat, project: other }))
  files.add(chats + '/marks/' + id + '.json', '{')
  await world.pass(300)
  expect(lists).toHaveLength(count)
  expect(error).not.toHaveBeenCalled()
  expect(world.processes).toHaveLength(0)
})

describe.each(['start', 'list', 'file'])('list refresh at history read stage: %s', stage => {
  test.each(['same owner', 'moved', 'disposed'])('%s', async state => {
    world.manager!.getChatThreads()!.keep({ ...chat, sessionId })
    const pinned = 'ai-run-3-3'
    await shared.change(pinned, () => ({ ...chat, id: pinned }))
    const mark = JSON.stringify({ version: 1, chatId: pinned, pinnedAt: 30 })
    files.add(chats + '/marks/' + pinned + '.json', mark)
    watch()
    await world.pass(100)
    const row = latest().groups.resting[0]
    const open = () => readThreadItems(plugin, project, row)
    let pending: ReturnType<typeof open> | undefined
    if (stage !== 'start') {
      world.holding = stage === 'list' ? 'disk:no' : 'slow'
      pending = open()
      await world.pass(100)
      expect(world.waits[0].what).toBe(stage)
    }

    // Hold the new list at another row's mark while the old row is still on screen.
    let release!: (text: string) => void
    const blocked = new Promise<string>(resolve => { release = resolve })
    const read = jest.spyOn(files.app.vault, 'read').mockReturnValueOnce(blocked)
    const changed = state === 'moved' ? id : 'ai-run-2-2'
    await shared.change(changed, () => ({ ...chat, id: changed, project: other }))
    await world.settle()
    expect(read).toHaveBeenCalledTimes(1)
    expect(latest().groups.resting[0]).toBe(row)
    if (state === 'disposed') stop()
    world.holding = null
    for (const wait of world.waits) wait.answer(true)
    const result = await (pending ?? open())
    release(mark)
    await world.pass(100)
    if (state !== 'same owner') expect(result).toBeUndefined()
    else {
      expect(result).toBeNull()
      expect((await readThreadItems(plugin, project, latest().groups.resting[0]))?.[0])
        .toMatchObject({ text: 'Question of past-a' })
    }
  })
})

test('an archived session still has a local history and stays archived', async () => {
  const manager = world.manager!
  manager.getChatThreads()!.keep({ ...chat, sessionId })
  const { history } = manager.getSessionHistory()!
  history.archiveSession(host, sessionId)
  watch()
  await world.pass(100)
  const row = latest().groups.resting[0]
  expect(row.summary).toContain('npm test')
  expect((await readThreadItems(plugin, project, row))?.[0]).toMatchObject({ text: 'Question of past-a' })
  expect(history.isArchived(host, sessionId)).toBe(true)
  expect(world.processes).toHaveLength(0)
})

test('sign-in can leave two sessions of the same chat: keep the row but show text only after a verified resume', async () => {
  const manager = world.manager!
  const threads = manager.getChatThreads()!
  threads.keep({ ...chat, sessionId: 'old' })
  threads.keep({ ...chat, sessionId })
  watch()
  await world.pass(100)
  const [unresolved] = latest().groups.resting
  expect(Object.values(latest().groups).flat().map(row => row.chat.id)).toEqual([id])
  expect(unresolved.summary).toBeUndefined()
  expect(await readThreadItems(plugin, project, unresolved)).toBeUndefined()
  const record = await manager.resumeAgentSession({ host, sessionId, name: 'Resumed', cwd: '/vault' })
  await world.pass(300)
  const row = latest().groups.resting[0]
  expect(row.chat.id).toBe(id)
  expect((await readThreadItems(plugin, project, row))?.[0]).toMatchObject({ text: 'Question of past-a' })
  await shared.change(record.id, () => ({ ...chat, id: record.id, project: other }))
  await world.pass(100)
  expect(latest().groups.resting[0].summary).toBeUndefined()
  expect(await readThreadItems(plugin, project, latest().groups.resting[0])).toBeUndefined()
  expect(world.processes).toHaveLength(1)
})

const task = 'Tasks/Test.md'
const taskId = 'tc-task-1'
const original = { id, host, taskPath: task, taskId, taskName: 'Task', instanceId: 'row', startedAt: 10,
  origin: { project, task }, mode: 'chat', status: 'stopped', sessionId } as const

function addQuestion() {
  const question = 'Publish?'
  const dedupeKey = JSON.stringify(['question', 'task', taskId, id, question])
  const itemId = 'q-' + createHash('sha256').update(dedupeKey).digest('hex')
  const yaml = stringify({ schemaVersion: 1, kind: 'question', status: 'needs_you', itemId, dedupeKey,
    createdAt: '2026-12-10T03:04:05Z', runId: id, taskId, question, options: ['A', 'B'] })
  const path = 'TaskChute/AI/Items/' + itemId + '.md'
  const text = '---\n' + yaml + '---\n'
  files.add(path, text)
  return { question, path, text }
}

test('pins a row with a history preview, rereads a failed unpin and rejects detached rows', async () => {
  world.manager!.getChatThreads()!.keep({ ...chat, sessionId })
  watch()
  await world.pass(100)
  const row = latest().groups.resting[0]
  expect(row.summary).toContain('npm test')
  expect(await applyThreadAction(plugin, project, row, { kind: 'pin', pinned: true })).toBe('saved')
  await world.settle()
  const pinned = latest().groups.pinned[0]
  const process = jest.spyOn(files.app.vault, 'process').mockRejectedValueOnce(new Error('No write'))
  const unpin = { kind: 'pin', pinned: false } as const
  expect(await applyThreadAction(plugin, project, pinned, unpin)).toBe('failed')
  await world.settle()
  expect(latest().groups.pinned[0]).not.toBe(pinned)
  expect(await applyThreadAction(plugin, project, latest().groups.pinned[0], unpin)).toBe('saved')
  await world.settle()
  stop()
  expect(await applyThreadAction(plugin, project, latest().groups.resting[0], unpin)).toBe('stale')
  expect(process).toHaveBeenCalledTimes(2)
})

test.each(['saved', 'changed', 'disposed', 'copied'] as const)('answers only the shown question inside Vault.process: %s', async state => {
  const manager = world.manager!
  manager.getChatThreads()!.keep({ ...chat, task, sessionId })
  const record = { ...original, events: [] }
  jest.spyOn(manager, 'getRuns').mockReturnValue([record])
  const { path, text } = addQuestion()
  watch()
  await world.pass(100)
  const row = latest().groups.waiting[0]
  const [question] = row.pendingQuestions
  const process = files.app.vault.process
  jest.spyOn(files.app.vault, 'process').mockImplementationOnce(async (file, change) => {
    if (state === 'disposed') stop()
    if (state === 'changed') manager.getChatThreads()!.rename(project, other)
    return process(file, change)
  })
  const result = await applyThreadAction(plugin, project, row, {
    kind: 'question', question: state === 'copied' ? { ...question } : question, option: 'A',
  })
  expect(result).toBe(state === 'saved' ? 'saved' : 'stale')
  if (state !== 'saved') return expect(files.text(path)).toBe(text)
  expect(files.text(path)).toContain('answer: "A"')
  await world.settle()
  expect(latest().waiting).toBe(0)
  expect(await applyThreadAction(plugin, project, row, { kind: 'question', question, option: 'B' })).toBe('stale')
  expect(files.app.vault.process).toHaveBeenCalledTimes(1)
})

test.each(['allow_once', 'reject_once', 'allow_always', 'changed', 'duplicate', 'old turn', 'empty', 'blank'] as const)(
  'selects only a unique one-time option in the same live permission: %s', async choice => {
    watch()
    const manager = world.manager!
    const record = await manager.startAgentSession({ host, name: 'Chat', project, cwd: '/vault', prompt: 'Hello' })
    await world.pass(300)
    const agent = world.processes[0]
    const abort = new AbortController()
    const option = { optionId: 'ok', name: 'Choice', kind: choice === 'reject_once' || choice === 'allow_always' ? choice : 'allow_once' as const }
    const content = choice === 'empty' || choice === 'reject_once' ? [] : [
      { type: 'content', content: { type: 'text', text: choice === 'blank' ? '  ' : 'Publish report' } } as const,
    ]
    const pending = agent.events.onPermission({ sessionId: record.sessionId!, toolCall: { toolCallId: 'one', title: 'Publish', content },
      options: choice === 'duplicate' ? [option, option] : [option] }, abort.signal)
    await world.pass(100)
    const row = latest().groups.waiting[0]
    const item = (await readThreadItems(plugin, project, row))!.find(i => i.kind === 'permission')!
    const answer = jest.spyOn(manager.getConversation(record.id)!, 'answer')
    if (choice === 'changed') option.name = 'Different choice'
    if (choice === 'old turn') record.turns = { runId: id, startedAt: 50, earlierRunIds: [record.id] }
    const action = { kind: 'permission', item, optionId: 'ok' } as const
    const result = await applyThreadAction(plugin, project, row, action)
    abort.abort()
    const outcome = await pending
    const saved = choice === 'allow_once' || choice === 'reject_once'
    expect(result).toBe(saved ? 'saved' : 'stale')
    expect(outcome.outcome).toBe(saved ? 'selected' : 'cancelled')
    expect(await applyThreadAction(plugin, project, row, action)).toBe('stale')
    expect(answer).toHaveBeenCalledTimes(saved ? 1 : 0)
  })

test.each(['other project', 'turn', 'option', 'mark', 'subscription'] as const)(
  'rechecks a confirmation against the new publication: %s', async change => {
    watch()
    const manager = world.manager!
    const run = await manager.startAgentSession({ host, name: 'Chat', project, cwd: '/vault', prompt: 'Hello' })
    await world.pass(300)
    const abort = new AbortController()
    const option = { optionId: 'yes', name: 'Approve', kind: 'allow_once' as const }
    const pending = world.processes[0].events.onPermission({ sessionId: run.sessionId!, options: [option],
      toolCall: { toolCallId: 'tool', title: 'Publish', content: [{ type: 'content', content: { type: 'text', text: 'Publish report' } }] },
    }, abort.signal)
    await world.pass(100)
    const before = latest().groups.waiting[0]
    const item = (await readThreadItems(plugin, project, before))!.find(i => i.kind === 'permission')!
    if (change === 'subscription') { stop(); watch() }
    if (change === 'turn') run.turns = { runId: 'ai-run-9-9', earlierRunIds: [run.id], startedAt: Date.now() }
    if (change === 'option') option.name = 'Different'
    if (change === 'mark') await new ThreadMarkStore(files.app.vault, () => chats, files.paths.ensureFolderExists).setPinned(run.id, 1)
    await shared.change(id, () => ({ ...chat, project: other }))
    await world.pass(100)
    const after = latest().groups.waiting[0]
    expect(before).not.toBe(after)
    expect(sameThreadAction(plugin, project, before, after)).toBe(change === 'other project')
    if (change === 'other project') {
      const action = { kind: 'permission', item, optionId: 'yes' } as const
      expect(await applyThreadAction(plugin, project, after, action)).toBe('saved')
      expect(await applyThreadAction(plugin, project, before, action)).toBe('stale')
    }
    abort.abort()
    expect((await pending).outcome).toBe(change === 'other project' ? 'selected' : 'cancelled')
  })

test('a concurrent refusal refreshes the other subscription even when the first write fails', async () => {
  await shared.change(id, () => chat)
  watch()
  const second: ThreadList[] = []
  const off = watchProjectThreads(plugin, project, list => second.push(list), error)
  try {
    await world.pass(100)
    jest.spyOn(files.app.vault, 'create').mockRejectedValueOnce(new Error('Disk full'))
    const pin = { kind: 'pin', pinned: true } as const
    const first = applyThreadAction(plugin, project, latest().groups.resting[0], pin)
    const row = second[0].groups.resting[0]
    expect(await applyThreadAction(plugin, project, row, pin)).toBe('stale')
    expect(await first).toBe('failed')
    await world.settle()
    expect(second[second.length - 1].groups.resting[0]).not.toBe(row)
  } finally { off() }
})

test.each(['copy', 'failed copy', 'missing copy', 'queued'] as const)('resolving during a reply protects the one outstanding message: %s', async state => {
  watch()
  const manager = world.manager!
  const run = await manager.startAgentSession({ host, name: 'Chat', project, cwd: '/vault', prompt: 'Hello' })
  await world.pass(300)
  const live = manager.getConversation(run.id)!
  const [message] = live.deliveries
  expect(message).toMatchObject({ text: 'Hello', handed: true, attempt: 1, evidence: 'unknown' })
  if (state === 'queued') live.send({ text: 'Not yet', attachments: [] }, 'user')
  if (state === 'failed copy') jest.spyOn(manager, 'prepareChatClose').mockReturnValue('unsaved')
  if (state === 'missing copy') jest.spyOn(manager, 'prepareChatClose').mockReturnValue('saved')
  await world.pass(100)
  const halt = jest.spyOn(manager, 'stopRun')
  const result = await applyThreadAction(plugin, project, latest().groups.working[0], { kind: 'resolve' })
  expect(result).toBe(state === 'copy' ? 'saved' : 'unverified')
  expect(halt).toHaveBeenCalledTimes(state === 'copy' ? 1 : 0)
  expect(world.processes[0].messages).toEqual(['Hello'])
  if (state === 'copy') {
    expect(manager.chatRecoveries(true)[0].rows).toMatchObject([
      { id: message.id, text: 'Hello', attempt: 1, evidence: 'unknown', intent: 'stopped' },
    ])
    await world.pass(100)
    expect(latest().groups.closed[0].chat.id).toBe(run.id)
  } else expect(live.deliveries.map(d => d.text)).toEqual(state === 'queued' ? ['Hello', 'Not yet'] : ['Hello'])
})

test.each(['stopped', 'no-op', 'exception'] as const)('requires a confirmed stop before closing a live chat: %s', async state => {
  watch()
  const manager = world.manager!
  const record = await manager.startAgentSession({ host, name: 'Chat', project, cwd: '/vault', prompt: 'Hello' })
  await world.pass(300)
  world.processes[0].reply()
  await world.pass(300)
  const row = latest().groups.resting[0]
  const halt = jest.spyOn(manager, 'stopRun')
  if (state === 'no-op') halt.mockImplementationOnce(() => undefined)
  if (state === 'exception') halt.mockImplementationOnce(() => { throw new Error('Stop failed') })
  const resolve = () => applyThreadAction(plugin, project, row, { kind: 'resolve' })
  const first = resolve()
  expect(await resolve()).toBe('stale')
  expect(await first).toBe(state === 'stopped' ? 'saved' : state === 'exception' ? 'failed' : 'unverified')
  await world.pass(100)
  expect(halt).toHaveBeenCalledTimes(1)
  expect(halt).toHaveBeenCalledWith(record.id)
  expect(latest().groups.closed).toHaveLength(state === 'stopped' ? 1 : 0)
  expect(world.processes[0].messages).toEqual(['Hello'])
})

test.each(['completedAt', 'closedAt'] as const)('reopens only after a later confirmed send and recloses without a second stop: %s', async field => {
  const manager = world.manager!
  manager.getChatThreads()!.keep({ ...chat, task, sessionId })
  const path = chats + '/marks/' + id + '.json'
  const mark = { version: 1, chatId: id, [field]: 30 }
  files.add(path, JSON.stringify({ ...mark, reopenedAt: 30 }))
  watch()
  await world.pass(100)
  expect(latest().groups.closed[0].chat.id).toBe(id)
  files.write(path, JSON.stringify({ ...mark, reopenedAt: 31 }))
  await world.pass(100)
  const halt = jest.spyOn(manager, 'stopRun')
  const row = latest().groups.resting[0]
  expect(await applyThreadAction(plugin, project, row, { kind: 'resolve' })).toBe('saved')
  await world.pass(100)
  expect(latest().groups.closed[0]).toMatchObject({ [field]: field === 'completedAt' ? 30 : expect.any(Number), reopenedAt: 31 })
  expect(halt).not.toHaveBeenCalled()
  expect(world.processes).toHaveLength(0)
})

test('reclosing a resumed task stops its new conversation only, even if the original record is retained', async () => {
  const manager = world.manager!
  manager.getChatThreads()!.keep({ ...chat, task, sessionId })
  const resumed = await manager.resumeAgentSession({ host, sessionId, name: 'Resumed', cwd: '/vault' })
  const records = manager.getRuns()
  const first = { ...original, events: [] }
  jest.spyOn(manager, 'getRuns').mockReturnValue([first, ...records])
  const path = chats + '/marks/' + id + '.json'
  files.add(path, JSON.stringify({ version: 1, chatId: id, completedAt: 30, reopenedAt: 31 }))
  watch()
  await world.pass(300)
  const halt = jest.spyOn(manager, 'stopRun')
  const timers = jest.spyOn(RunningTasksService.prototype, 'loadAll')
  const row = latest().groups.resting[0]
  expect(await applyThreadAction(plugin, project, row, { kind: 'resolve' })).toBe('saved')
  await world.pass(100)
  expect(latest().groups.closed[0].chat.id).toBe(id)
  expect(halt).toHaveBeenCalledTimes(1)
  expect(halt).toHaveBeenCalledWith(resumed.id)
  expect(timers).not.toHaveBeenCalled()
})

test.each(['stopped', 'timer', 'unknown end', 'pending', 'interrupted', 'reply only', 'unreadable'] as const)(
  'manual resolution without a completion mark requires a verified ended task run: %s', async state => {
    const manager = world.manager!
    manager.getChatThreads()!.keep({ ...chat, task, sessionId })
    const record = { ...original, events: [], endedAt: state === 'unknown end' ? undefined : 50,
      status: state === 'interrupted' ? 'interrupted' as const : 'stopped' as const }
    if (state !== 'reply only') {
      jest.spyOn(manager, 'getRuns').mockReturnValue([record])
      jest.spyOn(manager, 'getRun').mockReturnValue(record)
    }
    await shared.change(id, () => ({ ...chat, task, status: 'succeeded' }))
    const timer = { taskPath: task, taskId, taskTitle: 'Task', date: '2026-12-31',
      instanceId: record.instanceId, startTime: new Date(0).toISOString() }
    const probe = jest.spyOn(RunningTasksService.prototype, 'findByInstanceOrPathStrict')
      .mockResolvedValue(state === 'timer' ? timer : undefined)
    if (state === 'unreadable') probe.mockRejectedValueOnce(new Error('Cannot read timers'))
    if (state === 'pending') files.app.loadLocalStorage = () => ({ [host + ':' + sessionId]: 'pending' })
    const halt = jest.spyOn(manager, 'stopRun')
    watch()
    await world.pass(100)
    const result = await applyThreadAction(plugin, project, latest().groups.resting[0], { kind: 'resolve' })
    expect(result).toBe(state === 'stopped' ? 'saved' : 'unverified')
    expect(halt).not.toHaveBeenCalled()
    const marks = await new ThreadMarkStore(files.app.vault, () => chats, files.paths.ensureFolderExists).read(id)
    expect(marks).toEqual(state === 'stopped' ? { closedAt: expect.any(Number) } : {})
  })

test.each(['released', 'retained', 'foreign', 'replacement'] as const)('a resumed task has its own timer and keeps only its chat: %s', async state => {
  const manager = world.manager!
  manager.getChatThreads()!.keep({ ...chat, task, sessionId })
  const run = await manager.resumeAgentSession({ host, sessionId, name: 'Resumed', cwd: '/vault' })
  Object.assign(run, { taskPath: task, taskId, instanceId: 'new row', origin: { project: state === 'foreign' ? other : project, task } })
  if (state === 'replacement') jest.spyOn(manager.getChatThreads()!, 'find').mockReturnValue({ ...chat, task, sessionId })
  if (state === 'retained') jest.spyOn(manager, 'getRuns').mockReturnValue([{ ...original, events: [] }, run])
  files.add(chats + '/marks/' + id + '.json', JSON.stringify({ version: 1, chatId: id, completedAt: 30, reopenedAt: 31 }))
  watch()
  await world.pass(300)
  const row = latest().groups.resting[0]
  const items = await readThreadItems(plugin, project, row)
  if (state === 'foreign' || state === 'replacement') return expect(items).toBeUndefined()
  expect(items?.[0]).toMatchObject({ text: 'Question of past-a' })
  expect(await applyThreadAction(plugin, project, row, { kind: 'pin', pinned: true })).toBe('saved')
  await world.pass(100)
  const halt = jest.spyOn(manager, 'stopRun')
  expect(await applyThreadAction(plugin, project, latest().groups.pinned[0], { kind: 'resolve' })).toBe('unverified')
  expect(halt).not.toHaveBeenCalled()
  expect(JSON.parse(files.text(files.only(chats + '/marks')))).not.toHaveProperty('closedAt')
  manager.getConversation(run.id)!.send({ text: 'Next', attachments: [] }, 'user')
  await world.pass(200)
  const abort = new AbortController()
  const answer = world.processes[0].events.onPermission({ sessionId, toolCall: { toolCallId: 'one', title: 'Publish' },
    options: [{ optionId: 'no', kind: 'reject_once', name: 'Reject' }] }, abort.signal)
  await world.pass(100)
  const waiting = latest().groups.waiting[0]
  const item = (await readThreadItems(plugin, project, waiting))!.find(i => i.kind === 'permission')!
  expect(await applyThreadAction(plugin, project, waiting, { kind: 'permission', item, optionId: 'no' })).toBe('saved')
  abort.abort()
  expect((await answer).outcome).toBe('selected')
})

test.each(['recover timer', 'during follow-up', 'after reply', 'different task', 'different task id',
  'no saved run', 'no saved thread', 'other run', 'replaced card', 'missing note', 'replaced live task'] as const)(
  'a restarted task keeps the original chat without granting control over its timer: %s', async state => {
    const file = files.add(task, '')
    const marks = new ThreadMarkStore(files.app.vault, () => chats, files.paths.ensureFolderExists)
    function connect() {
      const manager = world.manager!
      plugin.aiTaskManager = manager
      const deps = manager['deps']
      deps.threadMarks = marks
      deps.chatOriginProvider!.getOrigin = () => ({ project })
      Object.assign(deps.app.vault, { getAbstractFileByPath: files.app.vault.getAbstractFileByPath })
      deps.app.metadataCache.getFileCache = note => note === file
        ? { frontmatter: { taskId, ai_task: true, ai_task_host: host } } : null
      return manager
    }
    let manager = connect()
    const choice = { host, modelId: '', effort: 'automatic', mode: 'brainstorm' } as const
    const cwd = '/vault'
    const first = await manager.startPreparedRun(await manager.prepareSessionRun(file, {
      ...choice, session: { cwd, prompt: 'First' },
    }), { instanceId: 'first' })
    await world.pass(300)
    world.processes[0].reply()
    await world.pass(300)
    const session = first.sessionId!
    const recoveringTimer = state === 'recover timer' || state === 'replaced card' || state === 'replaced live task'
    if (recoveringTimer) {
      world.reload()
      manager = connect()
      expect(manager.getRun(first.id)?.status).toBe('interrupted')
    } else {
      manager.stopRun(first.id)
      await world.pass(100)
      await marks.complete(first.id, Date.now())
      await world.pass(100)
    }
    const run = await manager.startPreparedRun(await manager.prepareSessionRun(file, {
      ...choice, session: { cwd, prompt: '', resumeSessionId: session },
    }), { instanceId: recoveringTimer ? 'first' : 'second', recoveringTimer })
    const live = manager.getConversation(run.id)!
    if (recoveringTimer) live.takeQueue(manager.getConversation(first.id)!)
    live.send({ text: 'Follow-up', attachments: [] }, 'user')
    if (recoveringTimer) manager.releaseRun(first.id)
    await world.pass(300)
    expect(manager.getRun(first.id)).toBeUndefined()
    expect(manager.isResumedChat(run.id)).toBe(!recoveringTimer)
    expect(manager.liveRunOf(first.id, session)).toBe(run)
    expect(manager.getChatThreads()!.find(host, session)).toMatchObject({ id: first.id, project, task })
    const agent = world.processes[1]
    expect(agent.messages).toEqual(['Follow-up'])
    if (!recoveringTimer) {
      if (state === 'during follow-up') {
        expect(live.phase.kind).toBe('working')
        expect((await marks.read(first.id)).reopenedAt).toBeUndefined()
      } else {
        agent.reply()
        await world.pass(300)
        expect((await marks.read(first.id)).reopenedAt).toBeGreaterThan(first.startedAt)
      }
      world.reload()
      manager = connect()
      expect(manager.getRuns()).toMatchObject([{ id: run.id, status: 'interrupted', sessionId: session, taskPath: task, taskId }])
      expect(manager.liveRunOf(first.id)).toBeUndefined()
      expect(manager.getConversation(run.id)!.items).toContainEqual(expect.objectContaining({ kind: 'user', text: 'Follow-up' }))
      if (state === 'different task') manager.getRun(run.id)!.taskPath = 'Tasks/Other.md'
      if (state === 'different task id') manager.getRun(run.id)!.taskId = 'tc-task-2'
      if (state === 'no saved run') manager['deps'].sessionState!.matchesRun = undefined
      if (state === 'no saved thread') manager['deps'].sessionState!.matchesThread = () => false
      if (state === 'missing note') await files.app.fileManager.trashFile(file)
      if (state === 'other run') {
        const [restored] = manager.getRuns()
        jest.spyOn(manager, 'getRuns').mockReturnValue([restored, { ...restored, id: 'ai-run-2-2' }])
      }
    } else if (state === 'replaced card') {
      const threads = manager.getChatThreads()!
      jest.spyOn(threads, 'find').mockReturnValue({ ...threads.find(host, session)! })
    } else if (state === 'replaced live task') {
      await files.app.fileManager.trashFile(file)
      files.add(task, '')
    }
    const halt = jest.spyOn(manager, 'stopRun')
    const stopTimer = jest.fn()
    Object.assign(plugin, { taskChuteViews: { getViews: () => [{
      hasRunningTimerOnScreen: () => true, stopTaskTimersForRequest: stopTimer, stopTaskOfRun: stopTimer,
    }] } })
    watch()
    await world.pass(300)
    const row = () => Object.values(latest().groups).flat().find(r => r.chat.id === first.id)!
    const resolution = await applyThreadAction(plugin, project, row(), { kind: 'resolve' })
    if (state === 'during follow-up') expect(['unverified', 'stale']).toContain(resolution)
    else expect(resolution).toBe('unverified')
    await world.pass(100)
    expect(halt).not.toHaveBeenCalled()
    expect(stopTimer).not.toHaveBeenCalled()
    expect((await marks.read(first.id)).closedAt).toBeUndefined()
    const items = await readThreadItems(plugin, project, row())
    const pin = await applyThreadAction(plugin, project, row(), { kind: 'pin', pinned: true })
    await world.pass(100)
    const pinned = (await marks.read(first.id)).pinnedAt !== undefined
    const text = items?.some(item => item.kind === 'user' && item.text === 'Follow-up')
    expect(world.processes).toHaveLength(2)
    expect(agent.messages).toEqual(['Follow-up'])
    if (state !== 'recover timer' && state !== 'during follow-up' && state !== 'after reply') {
      expect(items).toBeUndefined()
      expect(pin).toBe('unverified')
      expect(pinned).toBe(false)
      return
    }
    if (recoveringTimer) {
      const abort = new AbortController()
      const pending = agent.events.onPermission({ sessionId: session, toolCall: { toolCallId: 'one', title: 'Publish' },
        options: [{ optionId: 'no', kind: 'reject_once', name: 'Reject' }] }, abort.signal)
      await world.pass(100)
      expect(live.needsUser).toBe(true)
      const waiting = latest().groups.waiting[0]
      const item = (await readThreadItems(plugin, project, row()))?.find(i => i.kind === 'permission')
      const result = item && await applyThreadAction(plugin, project, row(), { kind: 'permission', item, optionId: 'no' })
      abort.abort()
      expect({ text, pin, pinned, waiting: waiting?.chat.id, result, outcome: (await pending).outcome }).toEqual({
        text: true, pin: 'saved', pinned: true, waiting: first.id, result: 'saved', outcome: 'selected',
      })
    } else {
      expect({ text, pin, pinned }).toEqual({ text: true, pin: 'saved', pinned: true })
    }
  })

test.each(['exact', 'sibling', 'later', 'changed', 'not stopped', 'no evidence', 'draft', 'uncaptured',
  'old completion', 'unknown start', 'unverified copy'] as const)(
  'resolves only the timer of the shown run: %s', async state => {
    const manager = world.manager!
    const run = await manager.startAgentSession({ host, name: 'Chat', project, cwd: '/vault', prompt: 'Hello' })
    await world.pass(300)
    if (state !== 'unverified copy') world.processes[0].reply()
    await world.pass(300)
    const thread = manager.getChatThreads()!.find(host, run.sessionId)!
    const instanceId = 'instance'
    thread.task = task
    if (state === 'unknown start') delete thread.startedAt
    Object.assign(run, { taskPath: task, taskId, instanceId, origin: { project, task } })
    const file = files.add(task, '')
    const timer = { taskPath: task, taskId, taskTitle: 'Task', date: '2026-12-31',
      instanceId: state === 'sibling' ? 'other' : instanceId,
      startTime: new Date(run.startedAt + (state === 'later' ? 100 : -100)).toISOString() }
    if (state !== 'uncaptured') captureThreadTimer({
      state: 'running', date: timer.date, instanceId, startTime: new Date(run.startedAt - 100), slotKey: 'none',
      task: { taskId, path: task, file, name: 'Task', frontmatter: {} },
    })!(run)
    if (state === 'old completion') files.add(chats + '/marks/' + run.id + '.json', JSON.stringify({
      version: 1, chatId: run.id, completedAt: run.startedAt + 10, reopenedAt: run.startedAt + 20,
    }))
    await world.pass(1000)
    jest.spyOn(RunningTasksService.prototype, 'loadAll').mockResolvedValue([timer])
    const halt = jest.spyOn(manager, 'stopRun')
    const marks = new ThreadMarkStore(files.app.vault, () => chats, files.paths.ensureFolderExists)
    const stopTimer = jest.fn(async (_path: string, _end: Date | undefined, only: OnlyTimer) => {
      if (state === 'changed') run.turns = { runId: id, startedAt: Date.now(), earlierRunIds: [run.id] }
      if (!only.atWork() || state === 'not stopped') return
      if (state !== 'no evidence') await marks.complete(run.id, Date.now())
      only.stopped()
    })
    const fallback = jest.fn()
    const view = { hasRunningTimerOnScreen: () => true, stopTaskTimersForRequest: stopTimer, stopTaskOfRun: fallback }
    Object.assign(plugin, { taskChuteViews: { getViews: () => [view] } })
    if (state === 'draft') files.app.loadLocalStorage = () => ({ ['run:' + run.id]: 'unsent' })
    watch()
    await world.pass(100)
    const group = state === 'unverified copy' ? 'working' : 'resting'
    const result = await applyThreadAction(plugin, project, latest().groups[group][0], { kind: 'resolve' })
    expect(fallback).not.toHaveBeenCalled()
    const unsafe = ['sibling', 'later', 'draft', 'uncaptured', 'old completion', 'unknown start', 'unverified copy']
    expect(stopTimer).toHaveBeenCalledTimes(unsafe.includes(state) ? 0 : 1)
    if (stopTimer.mock.calls.length) expect(stopTimer.mock.calls[0][2].timer).toEqual(timer)
    expect(result).toBe(state === 'exact' ? 'saved' : state === 'changed' ? 'stale' : 'unverified')
    expect(halt).toHaveBeenCalledTimes(state === 'exact' ? 1 : 0)
    await world.pass(100)
    expect(latest().groups.closed).toHaveLength(state === 'exact' ? 1 : 0)
  })

test('the question survives a reload with both sign-in sessions and a stopped task run', async () => {
  const threads = world.manager!.getChatThreads()!
  threads.keep({ ...chat, task, sessionId: 'before' })
  threads.keep({ ...chat, task, sessionId })
  await shared.change(id, () => ({ ...chat, task }))
  const { question } = addQuestion()
  world.reload()
  plugin.aiTaskManager = world.manager
  jest.spyOn(world.manager!, 'getRuns').mockReturnValue([{ ...original, events: [] }])
  const read = jest.spyOn(world.manager!, 'readPastChat')
  watch()
  await world.pass(100)
  expect(latest().waiting).toBe(1)
  const row = latest().groups.waiting[0]
  expect(row.pendingQuestions.map(q => q.question)).toEqual([question])
  expect(row.summary).toBeUndefined()
  expect(await readThreadItems(plugin, project, row)).toBeUndefined()
  expect(read).not.toHaveBeenCalled()
})

test.each([{ project: other }, { host: 'codex' as const }, { role: 'asked' as const }, { task },
  { bot: 'Bots/B' }, { goal: 'Goals/G.md' }, { startedAt: 11 }])('refuses conflicting sign-in rows %j', async change => {
  const threads = world.manager!.getChatThreads()!
  threads.keep({ ...chat, sessionId })
  threads.keep({ ...chat, sessionId: 'other', ...change })
  await shared.change(id, () => chat)
  watch()
  await world.pass(100)
  expect(Object.values(latest().groups).flat()).toEqual([])
})

test('reads earlier questions and the resumed report, and refreshes when a question changes during a read', async () => {
  const runId = 'ai-run-2-2'
  const manager = world.manager!
  manager.getChatThreads()!.keep({ ...chat, task, sessionId })
  const resumed = { ...original, id: runId, startedAt: 20, status: 'running' as const, events: [] }
  jest.spyOn(manager, 'getRuns').mockReturnValue([{ ...original, events: [] }, resumed])
  jest.spyOn(manager, 'liveRunOf').mockReturnValue(resumed)
  watch()
  const { question, path, text } = addQuestion()
  await world.pass(100)
  expect(latest().groups.waiting[0].pendingQuestions[0].question).toBe(question)
  files.add(logs + '/' + runId + '.report.json', JSON.stringify({ schemaVersion: 1, runId, taskId,
    outcome: 'succeeded', summary: 'Resumed', reportedAt: '2026-12-10T03:04:05.000Z' }))
  await world.pass(100)
  expect(latest().groups.waiting[0].summary).toBe('Resumed')
  files.write(path, text.replace('needs_you', 'done'))
  files.write(path, text)
  await world.pass(100)
  expect(latest().waiting).toBe(1)
  files.rename(path, 'Archive.md')
  await world.pass(100)
  expect(latest().waiting).toBe(0)
})

test('an old list failure cannot replace an update, and a reused project path cannot finish the old read', async () => {
  await shared.change(id, () => chat)
  const marks = new ThreadMarkStore(files.app.vault, () => chats, files.paths.ensureFolderExists)
  await marks.setPinned(id, 30)
  let reject!: (reason: Error) => void
  const blocked = new Promise<string>((_, fail) => { reject = fail })
  const read = jest.spyOn(files.app.vault, 'read').mockReturnValueOnce(blocked)
  watch()
  await world.settle()
  expect(read).toHaveBeenCalledTimes(1)
  files.write(files.only(chats + '/marks'), JSON.stringify({ version: 1, chatId: id, closedAt: 40 }))
  await world.settle()
  expect(latest().groups.closed[0].chat.id).toBe(id)
  reject(new Error('Old read failed'))
  await world.settle()
  expect(error).not.toHaveBeenCalled()
  expect(lists).toHaveLength(1)
  files.rename(project, 'Moved.md')
  files.add(project, '')
  await world.settle()
  expect(lists).toHaveLength(1)
  expect(error).toHaveBeenCalledTimes(1)
})

test.each(['saved', 'changed', 'detached', 'failed'])('cancels only the same pending note for a saved free reply: %s', async state => {
  const manager = world.manager!
  manager.getChatThreads()!.keep({ ...chat, task, sessionId })
  jest.spyOn(manager, 'getRuns').mockReturnValue([{ ...original, events: [] }])
  const { path, text } = addQuestion()
  watch()
  await world.pass(100)
  const row = latest().groups.waiting[0]
  const process = files.app.vault.process
  jest.spyOn(files.app.vault, 'process').mockImplementationOnce(async (file, change) => {
    if (state === 'failed') throw Error('offline')
    return process(file, current => change(state === 'changed' ? current + 'updated' : current))
  })
  const result = await applyThreadAction(plugin, project, row, {
    kind: 'cancelQuestion', question: row.pendingQuestions[0], owns: () => state !== 'detached',
  })
  expect(result).toBe(state === 'saved' || state === 'failed' ? state : 'stale')
  expect(files.text(path)).toBe(state === 'saved' ? text.replace('status: needs_you', 'status: canceled') : text)
})
