import { threadSources, type ThreadInput, type ThreadRun } from '@/features/coordinator/threadSources'
import type { ThreadExecution } from '@/features/coordinator/threadCompletion'
import { parseTaskLogSnapshot } from '@/utils/executionLogUtils'

const project = 'A/Plan.md'
const id = 'ai-run-1-1'
const host = 'cursor'
const task = 'Tasks/Note.md'
const taskId = 'tc-task-1'
const instanceId = 'row'
const sessionId = 'session'
const startTime = new Date(2026, 11, 15, 9, 0)
const startedAt = startTime.getTime() + 500
const chat = { id, project, host, task, startedAt, updatedAt: startedAt, name: 'Chat', outputs: [] } as const
const local = { ...chat, sessionId }
const record = { id, host, mode: 'chat', taskPath: task, taskId, instanceId, taskName: 'Task',
  sessionId, startedAt, origin: { project, task } } as const
const live = { host, sessionId, items: [{ id: 1, kind: 'reply', text: 'Reply' }], needsUser: true,
  phase: { kind: 'working' } } as const
const current: ThreadRun = { chatId: id, record, live }
const input: ThreadInput = { project, shared: [chat], local: [local], runs: [current] }

test('selects the newest shared copy before filtering and never revives a moved or excluded chat', () => {
  const newer = { ...chat, updatedAt: startedAt + 1, name: 'New' }
  const other = { ...chat, id: 'ai-run-2-2', role: 'asked' as const }
  expect(threadSources({ ...input, shared: [other, chat, newer] }).map(s => s.chat)).toEqual([newer, other])
  for (const hidden of [{ project: 'B/Plan.md' }, { role: 'coordinator' as const }, { bot: 'Bots/B' }]) {
    expect(threadSources({ ...input, shared: [chat, { ...newer, ...hidden }] })).toEqual([])
    expect(threadSources({ ...input, shared: [{ ...chat, ...hidden }, chat] })).toEqual([])
  }
})

test('keeps local and not-yet-shared live conversations, including a first run without a session', () => {
  const first = { ...current, record: { ...record, sessionId: undefined }, live: { ...live, sessionId: undefined } }
  const [row] = threadSources({ project, shared: [], local: [], runs: [first] })
  expect(row).toMatchObject({ chat: { id, project, host, name: 'Task' }, activity: 'waiting', summary: 'Reply' })
  expect(row.chat).not.toHaveProperty('sessionId')
  expect(threadSources({ ...input, shared: [], runs: [] })[0].chat).toEqual(chat)
  expect(threadSources({ project, shared: [], local: [], runs: [{ ...first, role: 'coordinator' }] })).toEqual([])
})

test('rejects conflicting host, local origin and duplicate session ownership', () => {
  for (const change of [{ host: 'claude' as const }, { project: 'B/Plan.md' }, { task: 'Other' },
    { startedAt: 42 }, { role: 'coordinator' as const }]) {
    expect(threadSources({ ...input, local: [{ ...local, ...change }] })).toEqual([])
  }
  expect(threadSources({ ...input, local: [local, { ...local, sessionId: 'other' }] })).toEqual([])
  const other = { ...local, id: 'ai-run-2-2', project: 'B/Plan.md' }
  const [row] = threadSources({ ...input, local: [local, other] })
  expect(row.questions).toEqual([])
  expect(row.summary).toBeUndefined()
})

test.each<Partial<ThreadRun['record']>>([
  { host: 'claude' }, { mode: 'terminal' }, { origin: { project: 'B/Plan.md', task } },
  { sessionId: 'other' }, { taskPath: 'Other' }, { startedAt: startedAt - 1 },
])('does not borrow evidence from an incompatible run %j', change => {
  const [row] = threadSources({ ...input, runs: [{ ...current, record: { ...record, ...change } }] })
  expect(row.questions).toEqual([])
  expect(row.report).toBeUndefined()
  expect(row.summary).toBeUndefined()
  expect(row.activity).toBeUndefined()
})

test('a resumed run must match the original task and instance before supplying questions or a report', () => {
  const previous = { chatId: id, record, previous: true }
  const next = { ...record, id: 'ai-run-2-2', startedAt: startedAt + 1 }
  for (const change of [{ taskId: 'tc-task-2' }, { instanceId: 'other' },
    { taskPath: '', taskId: undefined, instanceId: undefined }]) {
    const runs = [previous, { ...current, record: { ...next, ...change } }]
    const [row] = threadSources({ ...input, runs })
    expect(row.report).toBeUndefined()
    expect(row.questions).toEqual([{ runId: id, taskId }])
  }
  const runs = [previous, { ...current, record: next }]
  expect(threadSources({ ...input, runs, local: [] })[0].report).toBeUndefined()
  expect(threadSources({ ...input, runs })[0].report).toEqual({ runId: next.id, taskId })
})

test('a run id claimed by another project cannot supply its report or question', () => {
  const other = { ...chat, id: 'ai-run-2-2', project: 'B/Plan.md' }
  const turns = { runId: other.id, earlierRunIds: [id], startedAt: startedAt + 1 }
  const runs = [{ ...current, record: { ...record, turns } }]
  const [row] = threadSources({ ...input, runs, shared: [chat, other] })
  expect(row.report).toBeUndefined()
  expect(row.questions).toEqual([{ runId: id, taskId }])
})

test('requires the stopped timer and matching monthly entry even when the chat succeeded', () => {
  const date = '2026-12-15'
  const stopTime = new Date(2026, 11, 15, 9, 5)
  const execution: ThreadExecution = {
    run: record, target: { runId: id, taskId, timer: { instanceId, startedAt: startTime.getTime() } },
    stopped: { task: { path: task, taskId }, instanceId, date, state: 'done', startTime, stopTime },
  }
  const entry = { taskPath: task, taskId, taskTitle: 'Task', instanceId, startTime: '09:00:00',
    stopTime: '09:05:00', durationSec: 300 }
  const month = parseTaskLogSnapshot(JSON.stringify({ taskExecutions: { [date]: [entry] }, dailySummary: {} }))
  const stops = new Map([[id, { execution, month }]])
  expect(threadSources({ ...input, stops, runs: [] })[0].completion?.endedAt).toBe(stopTime.getTime())
  execution.stopped.instanceId = 'duplicate'
  expect(threadSources({ ...input, stops, shared: [{ ...chat, status: 'succeeded' }] })[0].completion).toBeUndefined()
})

test('a different task instance cannot supply live text or a permission request on resume', () => {
  const previous = { chatId: id, record, previous: true }
  const resumed = { ...record, id: 'ai-run-2-2', startedAt: startedAt + 1, instanceId: 'copy' }
  const [row] = threadSources({ ...input, runs: [previous, { ...current, record: resumed }] })
  expect(row.summary).toBeUndefined()
  expect(row.activity).toBeUndefined()
  expect(row.questions).toEqual([{ runId: id, taskId }])
})

test('the role on the run itself excludes the center even before it has a local or shared row', () => {
  const origin = { ...record.origin, role: 'coordinator' as const }
  const runs = [{ ...current, record: { ...record, origin } }]
  expect(threadSources({ ...input, runs, shared: [], local: [] })).toEqual([])
})

test('a resumed run cannot borrow live text from a run id reserved by another chat', () => {
  const next = { ...record, id: 'ai-run-2-2', startedAt: startedAt + 1 }
  const other = { ...chat, id: next.id, project: 'B/Plan.md' }
  const runs = [{ ...current, previous: true }, { ...current, record: next }]
  const [row] = threadSources({ ...input, shared: [chat, other], runs })
  expect(row.summary).toBeUndefined()
  expect(row.activity).toBeUndefined()
})
