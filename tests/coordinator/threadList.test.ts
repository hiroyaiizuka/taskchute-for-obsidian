import { createHash } from 'node:crypto'
import { stringify } from 'yaml'
import { ThreadListStore, type ThreadSaveResult } from '@/features/coordinator/threadList'
import type { ThreadInput, ThreadRun } from '@/features/coordinator/threadSources'
import { ThreadMarkStore } from '@/features/coordinator/threadMarks'
import { BotVault } from '@tests/features/bot/botVault'

const project = 'A/Note.md'
const id = 'ai-run-1-1'
const runId = 'ai-run-2-2'
const taskId = 'tc-task-1'
const host = 'codex'
const sessionId = 'session'
const task = 'Tasks/A.md'
const chat = { id, project, host, task, startedAt: 10, updatedAt: 20, name: 'Task', outputs: [] } as const
const plain = { ...chat, id: 'ai-run-3-3', task: undefined }
const record: ThreadRun['record'] = { id, mode: 'chat', host, startedAt: 10, sessionId, taskPath: task, taskName: 'Task', taskId,
  turns: { runId, startedAt: 40, earlierRunIds: [id] } }
const live = { host, sessionId, phase: { kind: 'working' }, needsUser: false, items: [
  { kind: 'reply', id: 1, text: 'Earlier' }, { kind: 'reply', id: 2, text: '  Latest\n  reply' },
  { kind: 'thought', id: 3, text: 'Hidden' },
] } as const
const input: ThreadInput = { project, shared: [chat, plain], local: [{ ...chat, sessionId }],
  runs: [{ chatId: id, record, live }] }
const logs = 'TaskChute/AI/Logs'
const chats = 'TaskChute/AI/Chats'

function setup() {
  const files = new BotVault()
  const vault = files.app.vault
  vault.readBinary = jest.fn(async file => new TextEncoder().encode(files.text(file.path)).buffer)
  const paths = { ...files.paths, getAiLogsPath: () => logs }
  const source = { input }
  const reader = new ThreadListStore(vault, paths, () => source.input)
  const marks = new ThreadMarkStore(vault, () => chats, paths.ensureFolderExists)
  return { files, vault, source, reader, marks, paths }
}

function addQuestion(files: BotVault, runId: string, owner = taskId) {
  const question = 'Question ' + runId
  const dedupeKey = JSON.stringify(['question', 'task', owner, runId, question])
  const itemId = 'q-' + createHash('sha256').update(dedupeKey).digest('hex')
  const yaml = stringify({ schemaVersion: 1, kind: 'question', status: 'needs_you', itemId, dedupeKey,
    createdAt: '2026-12-10T03:04:05Z', runId, taskId: owner, question, options: ['A', 'B'] })
  files.add(`TaskChute/AI/Items/${itemId}.md`, `---\n${yaml}---\n`)
}

function addReport(files: BotVault, runId: string, summary: string) {
  files.add(`${logs}/${runId}.report.json`, JSON.stringify({ schemaVersion: 1, runId, taskId,
    outcome: 'succeeded', summary, reportedAt: '2026-12-10T03:04:05.000Z' }))
}

test('reads questions once across turns and counts chats, reading only the current report', async () => {
  const { reader, files, vault, marks } = setup()
  await marks.setPinned(id, 30)
  addQuestion(files, id)
  addQuestion(files, runId)
  addQuestion(files, runId, 'tc-task-2')
  addQuestion(files, plain.id)
  addReport(files, id, 'Old')
  addReport(files, runId, 'Current\nreport')
  const read = jest.spyOn(vault, 'read')
  const list = await reader.read()
  expect(list?.waiting).toBe(1)
  expect(list?.groups.waiting[0]).toMatchObject({ chat: { id, updatedAt: 40 }, questions: 2, pinnedAt: 30,
    activity: 'working', summary: 'Current report' })
  expect(list?.groups.waiting[0].pendingQuestions.map(q => q.runId)).toEqual([id, runId])
  expect(list?.groups.resting[0].summary).toBeUndefined()
  expect(read.mock.calls.filter(([file]) => file.path.includes('/Items/'))).toHaveLength(4)
  expect(vault.readBinary).toHaveBeenCalledTimes(1)
})

test('falls back to the last reply, never to an earlier report, a thought or another session', async () => {
  const { reader, files, source } = setup()
  addReport(files, id, 'Old')
  expect((await reader.read())?.groups.working[0].summary).toBe('Latest reply')
  source.input = { ...input, runs: [{ chatId: id, record, live: { ...live, sessionId: 'other' } }] }
  expect((await reader.read())?.groups.resting[0].summary).toBeUndefined()
})

function savedList(result: ThreadSaveResult) {
  if (result.kind !== 'saved') throw new Error(`Expected a refreshed list, got ${result.kind}`)
  return result.list
}

test('reads back pins, unpins and confirmed resolution changes from the same vault', async () => {
  const { reader, marks } = setup()
  const row = (await reader.read())!.groups.resting[0]
  const pinned = savedList(await reader.save(row, { kind: 'pin', at: 41 })).groups.pinned[0]
  expect(pinned.pinnedAt).toBe(41)
  expect(await marks.read(plain.id)).toEqual({ pinnedAt: 41 })
  const closed = savedList(await reader.save(pinned, { kind: 'confirmed-close', at: 42 })).groups.closed[0]
  const unpinned = savedList(await reader.save(closed, { kind: 'pin', at: null })).groups.closed[0]
  expect(await marks.read(plain.id)).toEqual({ closedAt: 42 })
  expect(savedList(await reader.save(unpinned, { kind: 'confirmed-send', at: 43 })).groups.resting[0].chat.id).toBe(plain.id)
  expect(await marks.read(plain.id)).toEqual({})
})

test('refuses a copied, stale, foreign or unconfirmed task target before writing', async () => {
  const { reader, source, files, paths } = setup()
  const list = (await reader.read())!
  const row = list.groups.resting[0]
  const pin = { kind: 'pin', at: 41 } as const
  expect(await reader.save({ ...row }, pin)).toEqual({ kind: 'not-saved' })
  expect(await reader.save(list.groups.working[0], { kind: 'confirmed-close', at: 42 })).toEqual({ kind: 'not-saved' })
  await reader.read()
  expect(await reader.save(row, pin)).toEqual({ kind: 'not-saved' })
  const fresh = (await reader.read())!.groups.resting[0]
  source.input = { ...input, project: 'B/Note.md' }
  expect(await reader.save(fresh, pin)).toEqual({ kind: 'not-saved' })
  source.input = input
  paths.getAiPath = () => 'Other'
  expect(await reader.save(fresh, pin)).toEqual({ kind: 'not-saved' })
  expect(files.texts.size).toBe(0)
})

test('discards a delayed report after a run change and an older read after a refresh', async () => {
  const { reader, source, files, vault } = setup()
  addReport(files, runId, 'Old')
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  let started!: () => void
  const reading = new Promise<void>(resolve => { started = resolve })
  jest.spyOn(vault, 'readBinary').mockImplementationOnce(async file => {
    started()
    await waiting
    return new TextEncoder().encode(files.text(file.path)).buffer
  })
  const old = reader.read()
  await reading
  source.input = { ...input, runs: [] }
  release()
  expect(await old).toBeNull()
  const again = reader.read()
  const latest = reader.read()
  expect(await again).toBeNull()
  expect((await latest)?.groups.resting).toHaveLength(2)
})

test('propagates failed question reads, mark reads and writes, then recovers on refresh', async () => {
  const { reader, files, vault, marks } = setup()
  addQuestion(files, id)
  jest.spyOn(vault, 'read').mockRejectedValueOnce(new Error('failed'))
  await expect(reader.read()).rejects.toThrow('Could not read thread questions')
  const list = (await reader.read())!
  expect(list.waiting).toBe(1)
  jest.spyOn(vault, 'create').mockRejectedValueOnce(new Error('failed'))
  await expect(reader.save(list.groups.resting[0], { kind: 'pin', at: 50 })).rejects.toThrow('failed')
  expect(await marks.read(plain.id)).toEqual({})
  files.add(`${chats}/marks/${id}.json`, '{}')
  await expect(reader.read()).rejects.toThrow('Invalid thread marks')
})

test('rejects stale results if the manager advances the same record while the list is reading', async () => {
  const { reader, source } = setup()
  const turns = { runId, startedAt: 40, earlierRunIds: [id] }
  source.input = { ...input, runs: [{ chatId: id, record: { ...record, turns }, live }] }
  const old = reader.read()
  turns.runId = 'ai-run-4-4'
  expect(await old).toBeNull()
})

test('rechecks the latest owner before saving even when a chat moves in place', async () => {
  const { reader, source, files } = setup()
  const moved = { ...plain, project: String(project) }
  source.input = { ...input, shared: [moved] }
  const row = (await reader.read())!.groups.resting[0]
  moved.project = 'B/Note.md'
  expect(await reader.save(row, { kind: 'pin', at: 50 })).toEqual({ kind: 'not-saved' })
  expect(files.texts.size).toBe(0)
})

test.each(['pin', 'confirmed-close'] as const)('rejects %s on B during the refresh after closing A', async kind => {
  const { reader, source, vault, files, marks } = setup()
  const other = { ...plain, id: 'ai-run-4-4' }
  source.input = { project, shared: [plain, other], local: [], runs: [] }
  const [a, b] = (await reader.read())!.groups.resting
  let resultB: ThreadSaveResult | undefined
  jest.spyOn(vault, 'read').mockImplementationOnce(async file => {
    resultB = await reader.save(b, { kind, at: 43 })
    return files.text(file.path)
  })
  const resultA = await reader.save(a, { kind: 'confirmed-close', at: 42 })
  expect(await marks.read(plain.id)).toEqual({ closedAt: 42 })
  expect(await marks.read(other.id)).toEqual({})
  expect(resultB).toEqual({ kind: 'not-saved' })
  expect(resultA).toMatchObject({ kind: 'saved', list: { groups: { closed: [{ chat: { id: plain.id } }] } } })
})

test('reapplies only the confirmed marks to fresh rows after a stop and a new turn', async () => {
  const { reader, source, marks } = setup()
  const turns = { runId, startedAt: 40, earlierRunIds: [plain.id] }
  const run = { ...record, id: plain.id, turns, taskPath: '', taskId: undefined }
  source.input = { project, shared: [plain], local: [], runs: [{ chatId: plain.id, record: run, live }] }
  const working = (await reader.read())!.groups.working[0]
  source.input = { ...source.input, runs: [{ chatId: plain.id, record: run }] }
  const close = { kind: 'confirmed-close', at: 42 } as const
  expect(await reader.save(working, close)).toEqual({ kind: 'not-saved' })
  expect(await marks.read(plain.id)).toEqual({})
  const stopped = (await reader.read())!.groups.resting[0]
  expect(stopped.chat.id).toBe(working.chat.id)
  expect(await reader.save(stopped, close)).toMatchObject({ kind: 'saved' })
  const closed = (await reader.read())!.groups.closed[0]
  turns.runId = 'ai-run-5-5'
  const send = { kind: 'confirmed-send', at: 43 } as const
  expect(await reader.save(closed, send)).toEqual({ kind: 'not-saved' })
  expect(await marks.read(plain.id)).toEqual({ closedAt: 42 })
  const resumed = (await reader.read())!.groups.closed[0]
  expect(resumed.chat.id).toBe(working.chat.id)
  expect(await reader.save(resumed, send)).toMatchObject({ kind: 'saved' })
  expect(await marks.read(plain.id)).toEqual({})
})

test.each(['before', 'during'])('reports a committed mark when switching projects %s refresh', async when => {
  const { reader, source, files, vault, marks } = setup()
  const row = (await reader.read())!.groups.resting[0]
  const changeProject = () => { source.input = { ...input, project: 'B/Note.md' } }
  if (when === 'before') vault.on('create', changeProject)
  else jest.spyOn(vault, 'read').mockImplementationOnce(async file => {
    changeProject()
    return files.text(file.path)
  })
  const result = await reader.save(row, { kind: 'confirmed-close', at: 42 })
  expect(await marks.read(plain.id)).toEqual({ closedAt: 42 })
  expect(result).toEqual({ kind: 'saved-needs-refresh' })
  expect((await reader.read())?.groups.closed).toEqual([])
})

test('keeps a committed mark distinct from a failed refresh and recovers by reading only', async () => {
  const { reader, vault, marks } = setup()
  const row = (await reader.read())!.groups.resting[0]
  const error = new Error('Read failed after commit')
  jest.spyOn(vault, 'read').mockRejectedValueOnce(error)
  const create = jest.spyOn(vault, 'create')
  const result = reader.save(row, { kind: 'confirmed-close', at: 42 })
  await expect(result).resolves.toEqual({ kind: 'saved-needs-refresh', error })
  expect(await marks.read(plain.id)).toEqual({ closedAt: 42 })
  expect((await reader.read())?.groups.closed[0].closedAt).toBe(42)
  expect(create).toHaveBeenCalledTimes(1)
})

test('a resolved thread stays resolved while its agent is only opening', async () => {
  const { reader, source, marks } = setup()
  await marks.close(id, 50)
  source.input = { ...input, runs: [{ chatId: id, record, live: { ...live, phase: { kind: 'opening' } } }] }
  expect((await reader.read())?.groups.closed.map(row => row.chat.id)).toEqual([id])
  source.input = input
  expect((await reader.read())?.groups.working.map(row => row.chat.id)).toEqual([id])
  expect((await marks.read(id)).closedAt).toBe(50)
})
