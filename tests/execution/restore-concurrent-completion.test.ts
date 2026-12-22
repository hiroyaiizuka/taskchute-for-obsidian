import { ExecutionService } from '@/features/core/services/ExecutionService'
import { BackupRestoreService } from '@/features/log/services/BackupRestoreService'
import { ExecutionLogDeltaWriter, type ExecutionLogDeltaRecord } from '@/features/log/services/ExecutionLogDeltaWriter'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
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
  if (!enqueue.mock.calls.length) {
    expect(deltaStore.get(delta)).toBe(pause === 'before' ? original : undefined)
  }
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
