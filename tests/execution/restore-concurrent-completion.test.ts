import { ExecutionService } from '@/features/core/services/ExecutionService'
import { BackupRestoreService } from '@/features/log/services/BackupRestoreService'
import { ExecutionLogDeltaWriter, type ExecutionLogDeltaRecord } from '@/features/log/services/ExecutionLogDeltaWriter'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import { MonthSyncCoordinator } from '@/features/log/services/MonthSyncCoordinator'
import { LogReconciler } from '@/features/log/services/LogReconciler'
import { DEVICE_ID_STORAGE_KEY, DeviceIdentityService } from '@/services/DeviceIdentityService'
import type { TaskLogSnapshot } from '@/types/ExecutionLog'
import { createPluginStub, seedSnapshot, seedVaultFile } from './logTestUtils'

const monthKey = '2026-02'
const dateKey = '2026-02-26'
const delta = 'LOGS/inbox/one/2026-02.jsonl'
const snapshot = 'LOGS/2026-02-tasks.json'
const backup = 'LOGS/backups/2026-02/snapshot.json'

function entry(id: string) {
  return {
    instanceId: id, taskId: `tc-${id}`, taskTitle: id, taskPath: `${id}.md`,
    startTime: '08:00:00', stopTime: '08:05:00', durationSec: 300, deviceId: 'one',
  }
}

function signal() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

function instanceId({ payload }: ExecutionLogDeltaRecord) {
  return 'instanceId' in payload ? payload.instanceId : undefined
}

function fixture() {
  localStorage.setItem(DEVICE_ID_STORAGE_KEY, 'one')
  const { plugin, store, abstractStore, deltaStore } = createPluginStub()
  const { adapter } = plugin.app.vault
  adapter.exists = async path => abstractStore.has(path)
  adapter.write = async (path, text) => {
    seedVaultFile(deltaStore, abstractStore, path, text)
    abstractStore.get(path)!.name = path.split('/').pop()!
  }
  plugin.app.fileManager = {
    async trashFile(file) {
      if (file.parent) file.parent.children = file.parent.children.filter(child => child !== file)
      abstractStore.delete(file.path)
      deltaStore.delete(file.path)
    },
  } as typeof plugin.app.fileManager
  const writer = new ExecutionLogDeltaWriter(plugin, new DeviceIdentityService(plugin))
  const records = (path = delta) => (deltaStore.get(path) ?? '').split('\n').filter(Boolean)
    .map(line => JSON.parse(line) as ExecutionLogDeltaRecord)
  return { plugin, store, deltaStore, adapter, writer, records, abstractStore }
}

afterEach(() => {
  jest.restoreAllMocks()
  localStorage.removeItem(DEVICE_ID_STORAGE_KEY)
})

test.each([
  { pause: 'before', reject: false, restored: [] },
  { pause: 'before', reject: true, restored: [] },
  { pause: 'after', reject: false, restored: [] },
  { pause: 'after', reject: true, restored: [] },
  { pause: 'after', reject: false, restored: ['backup'] },
])('save $pause removal, rejected=$reject, backup=$restored', async ({ pause, reject, restored }) => {
  const { plugin, store, deltaStore, adapter, writer, records, abstractStore } = fixture()
  const { vault, fileManager } = plugin.app
  if (!reject) {
    adapter.append = async (path, line) => adapter.write(path, (await adapter.read(path)) + line)
  }
  const service = new ExecutionLogService(plugin)
  await service.ensureReconciled()
  const queue = service as unknown as { enqueueReconcile(): void; reconcilePromise: Promise<void> | null }
  const enqueue = jest.spyOn(queue, 'enqueueReconcile')
  const empty = { taskExecutions: {}, dailySummary: {}, meta: { revision: 1 } }
  seedSnapshot(store, abstractStore, monthKey, empty)
  await adapter.write(backup, JSON.stringify(restored.length
    ? { ...empty, taskExecutions: { [dateKey]: restored.map(entry) } }
    : empty))
  await writer.appendEntry({ monthKey, dateKey, entry: entry('old') })
  const original = deltaStore.get(delta)
  expect(records()).toMatchObject([{ payload: entry('old') }])
  const paused = signal()
  const resume = signal()
  const trash = fileManager.trashFile
  fileManager.trashFile = async file => {
    if (file.path !== delta) return trash(file)
    if (pause === 'after') await trash(file)
    paused.resolve()
    await resume.promise
    if (pause === 'before') await trash(file)
  }
  const failure = new Error('snapshot rejected')
  if (reject) jest.spyOn(vault, 'modify').mockRejectedValueOnce(failure)
  const restore = new BackupRestoreService(plugin).restoreFromBackup(monthKey, backup)
  await paused.promise
  const copy = [...deltaStore].find(([path]) => path.includes('/.restore-quarantine/'))
  expect(copy?.[1]).toBe(original)
  expect(deltaStore.has(delta)).toBe(pause === 'before')

  const append = jest.spyOn(ExecutionLogDeltaWriter.prototype, 'appendEntry')
  const save = service.saveTaskLog({
    instanceId: 'new', state: 'done', slotKey: '8:00-12:00',
    task: { name: 'new', taskId: 'tc-new', path: 'new.md', frontmatter: {}, file: null },
    startTime: new Date(`${dateKey}T08:00:00`), stopTime: new Date(`${dateKey}T08:05:00`),
  }, 300).then(() => records().map(instanceId))
  // All stub I/O resolves in microtasks. Let an unblocked save finish before resuming restore.
  await new Promise(resolve => setTimeout(resolve, 0))
  const attempts = append.mock.calls.length
  const during = { enqueued: enqueue.mock.calls.length, contents: deltaStore.get(delta) }
  resume.resolve()
  const outcome = reject ? expect(restore).rejects.toBe(failure) : expect(restore).resolves.toBeUndefined()
  const [accepted] = await Promise.all([save, outcome])
  expect(attempts).toBe(1)
  expect(accepted).toContain('new')
  expect(queue.reconcilePromise).not.toBeNull()
  await queue.reconcilePromise
  expect(enqueue).toHaveBeenCalledTimes(1)

  const pending = records()
  const file = JSON.parse(store.get(snapshot)!) as TaskLogSnapshot
  const saved = file.taskExecutions[dateKey] ?? []
  const loaded = await new ExecutionService(plugin).loadTodayExecutions(dateKey)
  const wanted = reject ? ['new', 'old'] : ['new']
  const visible = [...wanted, ...restored].sort()
  expect({
    inbox: pending.map(instanceId).sort(),
    monthly: saved.map(item => item.instanceId).sort(),
    reopened: loaded.map(item => item.instanceId).sort(),
  }).toEqual({ inbox: wanted, monthly: visible, reopened: visible })
  for (const id of visible) {
    const { instanceId, taskTitle, taskPath, startTime, stopTime } = entry(id)
    expect(loaded.find(item => item.instanceId === id)).toMatchObject({ instanceId, taskTitle, taskPath, startTime, stopTime })
    expect(saved.find(item => item.instanceId === id)).toMatchObject(entry(id))
  }
  for (const record of pending) {
    expect(record).toMatchObject({ monthKey, dateKey, entryId: expect.any(String) })
    expect(saved.find(item => item.entryId === record.entryId)).toMatchObject(record.payload)
  }
  expect(during).toEqual({ enqueued: 0, contents: pause === 'before' ? original : undefined })
})

async function prepared() {
  const context = fixture()
  const { store, abstractStore, adapter, writer, plugin } = context
  const empty = { taskExecutions: {}, dailySummary: {}, meta: { revision: 1 } }
  seedSnapshot(store, abstractStore, monthKey, empty)
  await adapter.write(backup, JSON.stringify(empty))
  await writer.appendEntry({ monthKey, dateKey, entry: entry('old') })
  const restore = () => new BackupRestoreService(plugin).restoreFromBackup(monthKey, backup)
  const reread = async () => {
    await new LogReconciler(plugin).reconcilePendingDeltas()
    const file = JSON.parse(store.get(snapshot)!) as TaskLogSnapshot
    return (file.taskExecutions[dateKey] ?? []).map(item => item.instanceId).sort()
  }
  return { ...context, restore, reread }
}

test.each(['append first', 'restore first'])('%s during a reconciliation wait', async order => {
  const { writer, restore, reread, records, adapter } = await prepared()
  const resume = signal()
  const blocked = MonthSyncCoordinator.withMonthLock(monthKey, () => resume.promise)
  const start = signal()
  const entered = signal()
  adapter.append = async (path, line) => {
    entered.resolve()
    await start.promise
    await adapter.write(path, (await adapter.read(path)) + line)
  }
  const append = () => writer.appendEntry({ monthKey, dateKey, entry: entry('new') })
  const work = order === 'append first' ? [append()] : [restore(), append()]
  if (order === 'append first') {
    await Promise.race([entered.promise, new Promise(resolve => setTimeout(resolve, 0))])
    work.push(restore())
  }
  start.resolve()
  await new Promise(resolve => setTimeout(resolve, 0))
  const during = records().map(instanceId)
  resume.resolve()
  await Promise.all([blocked, ...work])
  expect(during).toEqual(['old', 'new'])
  expect(records().map(instanceId)).toEqual(['new'])
  expect(await reread()).toEqual(['new'])
})

test.each([true, false])('saves on both sides of quarantine, rejected=%s', async reject => {
  const { plugin, adapter, writer, records, restore, reread } = await prepared()
  await adapter.write(backup, JSON.stringify({
    taskExecutions: {}, dailySummary: {},
    meta: { revision: 2, processedCursor: { one: 1 }, cursorSnapshotRevision: { one: 2 } },
  }))
  const entered = signal()
  const resume = signal()
  const failure = new Error('commit failed')
  const modify = plugin.app.vault.modify
  jest.spyOn(plugin.app.vault, 'modify').mockImplementationOnce(async (file, text) => {
    entered.resolve()
    await resume.promise
    if (reject) throw failure
    await modify(file, text)
  })
  const release = signal()
  const busy = MonthSyncCoordinator.withMonthLock(monthKey, () => release.promise)
  const restoring = restore()
  const first = writer.appendEntry({ monthKey, dateKey, entry: entry('first') })
  await new Promise(resolve => setTimeout(resolve, 0))
  release.resolve()
  await busy
  await entered.promise
  const saved = writer.appendEntry({ monthKey, dateKey, entry: entry('new') })
  await new Promise(resolve => setTimeout(resolve, 0))
  const during = records().map(instanceId)
  resume.resolve()
  if (reject) await expect(restoring).rejects.toBe(failure)
  else await restoring
  await Promise.all([first, saved])
  const expected = reject ? ['old', 'first', 'new'] : ['first', 'new']
  expect(records().map(instanceId)).toEqual(expected)
  expect(await reread()).toEqual([...expected].sort())
  expect(during).toEqual(['first', 'new'])
})

test('the comment timestamp precedes the wait for another append', async () => {
  const { adapter, writer, records } = fixture()
  const start = new Date('2026-02-26T08:00:00Z')
  const entered = signal()
  const release = signal()
  const write = adapter.write
  adapter.append = async (path, line) => {
    entered.resolve()
    await release.promise
    await write(path, (await adapter.read(path)) + line)
  }
  jest.useFakeTimers({ now: start })
  try {
    const pending = writer.appendEntry({ monthKey, dateKey, entry: entry('other') })
    await entered.promise
    const edit = writer.appendEntry({ monthKey, dateKey, entry: { ...entry('row'), executionComment: 'A' } })
    jest.advanceTimersByTime(6000)
    release.resolve()
    await Promise.all([pending, edit])
    expect(records()[1]).toMatchObject({ recordedAt: start.toISOString(), payload: { executionComment: 'A' } })
  } finally {
    jest.useRealTimers()
  }
})

test.each(['read', 'copy', 'trash'])('a failed %s rolls back earlier files and permits a retry', async fault => {
  const { plugin, adapter, restore, records, writer, store, reread, deltaStore } = await prepared()
  const second = 'LOGS/inbox/two/2026-02.jsonl'
  await adapter.write(second, deltaStore.get(delta)!)
  const original = store.get(snapshot)
  const error = new Error(fault)
  const { fileManager } = plugin.app
  const { read, write } = adapter
  const trash = fileManager.trashFile
  adapter.read = async path => {
    if (fault === 'read' && path === second) throw error
    return read(path)
  }
  adapter.write = async (path, text) => {
    if (fault === 'copy' && path.endsWith('/inbox/two/2026-02.jsonl')) throw error
    await write(path, text)
  }
  fileManager.trashFile = async file => {
    if (fault === 'trash' && file.path === second) throw error
    await trash(file)
  }
  const failed = restore()
  const saved = writer.appendEntry({ monthKey, dateKey, entry: entry('new') })
  await expect(failed).rejects.toBe(error)
  await saved
  expect(store.get(snapshot)).toBe(original)
  expect(records().map(instanceId)).toEqual(['old', 'new'])
  expect(records(second).map(instanceId)).toEqual(['old'])
  expect(await reread()).toEqual(['new', 'old'])
  Object.assign(adapter, { read, write })
  fileManager.trashFile = trash
  await Promise.all([restore(), writer.appendEntry({ monthKey, dateKey, entry: entry('later') })])
  expect(records().map(instanceId)).toEqual(['later'])
  expect(records(second)).toEqual([])
  expect(await reread()).toEqual(['later'])
  expect(await reread()).toEqual(['later'])
})

test('restore clears legacy deltas and quarantine copies outside the vault index', async () => {
  const { adapter, deltaStore, abstractStore, restore, reread } = await prepared()
  const legacy = 'LOGS/.inbox/two'
  const path = legacy + '/2026-02.archived.jsonl'
  deltaStore.set(path, deltaStore.get(delta)!)
  adapter.list = async folder => ({
    folders: folder === 'LOGS/.inbox' ? [legacy] : [],
    files: folder === legacy && deltaStore.has(path) ? [path] : [],
  })
  adapter.exists = async key => deltaStore.has(key) || key === legacy || key === 'LOGS/.inbox' || abstractStore.has(key)
  adapter.trashLocal = async key => { deltaStore.delete(key) }
  const write = adapter.write
  adapter.write = async (key, text) => {
    if (key.includes('/.restore-quarantine/')) deltaStore.set(key, text)
    else await write(key, text)
  }
  await restore()
  expect(await reread()).toEqual([])
  expect([...deltaStore.keys()].filter(key => key.includes('/.restore-quarantine/') || key === path)).toEqual([])
})

test('a rename during restore cannot re-append a removed execution', async () => {
  const { plugin, restore, reread, records } = await prepared()
  const service = new ExecutionLogService(plugin)
  await service.ensureReconciled()
  const entered = signal()
  const resume = signal()
  const { vault } = plugin.app
  const modify = vault.modify
  vault.modify = async (file, text) => {
    entered.resolve()
    await resume.promise
    await modify(file, text)
  }
  const restoring = restore()
  await entered.promise
  const rename = service.renameTaskPath('old.md', 'renamed.md')
  await new Promise(resolve => setTimeout(resolve, 0))
  resume.resolve()
  await Promise.all([restoring, rename])
  await service.ensureReconciled()
  expect(records()).toEqual([])
  expect(await reread()).toEqual([])
})

test('a rejected append releases the month for the next writer and never blocks another month', async () => {
  const { adapter, writer, records } = fixture()
  const entered = signal()
  const resume = signal()
  const failure = new Error('append rejected')
  adapter.append = jest.fn(async (path: string, line: string) => {
    await adapter.write(path, (await adapter.read(path)) + line)
  }).mockImplementationOnce(async () => {
    entered.resolve()
    await resume.promise
    throw failure
  })
  const first = writer.appendEntry({ monthKey, dateKey, entry: entry('failed') })
  await entered.promise
  const next = writer.appendEntry({ monthKey, dateKey, entry: entry('next') })
  await writer.appendEntry({ monthKey: '2026-03', dateKey: '2026-03-01', entry: entry('march') })
  expect(records('LOGS/inbox/one/2026-03.jsonl')).toMatchObject([{ payload: entry('march') }])
  expect(records()).toEqual([])
  resume.resolve()
  await expect(first).rejects.toBe(failure)
  await next
  expect(records()).toMatchObject([{ payload: entry('next') }])
})
