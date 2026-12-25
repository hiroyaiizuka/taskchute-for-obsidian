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

/** Rows of one execution are ordered by their millisecond. */
const nextMillisecond = () => new Promise(resolve => setTimeout(resolve, 2))

const legacyDelta = 'LOGS/.inbox/two/2026-02.archived.jsonl'
const otherDelta = 'LOGS/inbox/two/2026-02.jsonl'
const goneOnMobile = () => new Error("The folder doesn't exist.")
const goneOnDesktop = () => Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' })

/** Paths missing from the store fail like a real file system instead of reading as empty. */
function useDisk({ adapter, deltaStore, abstractStore }: ReturnType<typeof fixture>, gone: () => Error) {
  const { read } = adapter
  const below = (folder: string) => [...deltaStore.keys()].filter(path => path.startsWith(`${folder}/`))
  const exists = async (path: string) => deltaStore.has(path) || below(path).length > 0
  adapter.exists = exists
  adapter.read = async path => {
    if (!deltaStore.has(path)) throw gone()
    return read(path)
  }
  adapter.list = async folder => {
    const paths = below(folder)
    if (!paths.length) throw gone()
    const isFile = (path: string) => !path.slice(folder.length + 1).includes('/')
    return {
      files: paths.filter(isFile),
      folders: [...new Set(paths.filter(path => !isFile(path))
        .map(path => `${folder}/${path.slice(folder.length + 1).split('/')[0]}`))],
    }
  }
  adapter.trashLocal = async path => {
    if (!deltaStore.delete(path)) throw gone()
  }
  const vanish = (folder: string) => {
    for (const path of below(folder)) {
      deltaStore.delete(path)
      abstractStore.delete(path)
    }
  }
  return { exists, vanish }
}

test.each([
  { inboxes: 'the visible inbox', visible: true, hidden: false },
  { inboxes: 'the hidden inbox', visible: false, hidden: true },
  { inboxes: 'both inboxes', visible: true, hidden: true },
  { inboxes: 'no inbox', visible: false, hidden: false },
])('restore works on mobile with $inboxes', async ({ visible, hidden }) => {
  const context = await prepared()
  const { deltaStore, restore, reread } = context
  const disk = useDisk(context, goneOnMobile)
  if (hidden) deltaStore.set(legacyDelta, deltaStore.get(delta)!)
  if (!visible) disk.vanish('LOGS/inbox')
  await expect(restore()).resolves.toBeUndefined()
  expect([...deltaStore.keys()].filter(path => path.endsWith('.jsonl') && !path.includes('/.restore-quarantine/'))).toEqual([])
  expect(await reread()).toEqual([])
})

test.each([
  { gone: goneOnDesktop, restored: true },
  { gone: goneOnMobile, restored: false },
])('without adapter.exists only a recognised missing folder is skipped, restored=$restored', async ({ gone, restored }) => {
  const context = await prepared()
  const { adapter, records, store, restore } = context
  useDisk(context, gone)
  Object.assign(adapter, { exists: undefined })
  const original = store.get(snapshot)
  if (restored) await restore()
  else await expect(restore()).rejects.toThrow(gone().message)
  expect(records().map(instanceId)).toEqual(restored ? [] : ['old'])
  expect(store.get(snapshot) === original).toBe(!restored)
})

test.each([
  { fault: 'permission', at: 'LOGS/.inbox', visible: true, error: Object.assign(new Error('denied'), { code: 'EACCES' }) },
  { fault: 'masked permission', at: 'LOGS/.inbox', visible: false, error: Object.assign(new Error('denied'), { code: 'EACCES' }) },
  { fault: 'masked mobile permission', at: 'LOGS/.inbox', visible: false, error: new Error('open failed: EACCES (Permission denied)') },
  { fault: 'temporary', at: 'LOGS/.inbox', visible: true, error: new Error('Try again later.') },
  { fault: 'temporary device', at: 'LOGS/.inbox/two', visible: true, error: new Error('Try again later.') },
  { fault: 'masked permission without a code', at: 'LOGS/.inbox', visible: false, error: new Error('Permission denied') },
  { fault: 'masked temporary', at: 'LOGS/.inbox', visible: false, error: new Error('Try again later.') },
  { fault: 'masked cancelled', at: 'LOGS/.inbox', visible: false, error: Object.assign(new Error('Operation cancelled'), { code: 'ECANCELED' }) },
  { fault: 'masked stale handle', at: 'LOGS/.inbox', visible: false, error: new Error('ESTALE: stale file handle') },
  { fault: 'masked device', at: 'LOGS/.inbox/two', visible: false, error: new Error('Permission denied') },
  { fault: 'masked file', at: legacyDelta, visible: false, error: new Error('Permission denied') },
  {
    fault: 'masked permission under an unreadable parent', at: 'LOGS/.inbox', visible: false, error: new Error('Permission denied'),
    listParent: () => Promise.reject(new Error('Permission denied')),
  },
  {
    fault: 'masked permission below an unreadable inbox', at: 'LOGS/.inbox/two', visible: false,
    error: Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }),
    listParent: () => Promise.reject(new Error('EACCES: permission denied')),
  },
  {
    fault: 'masked permission with a differently cased name', at: 'LOGS/.inbox', visible: false, error: new Error('Permission denied'),
    listParent: () => Promise.resolve({ files: [], folders: ['LOGS/.Inbox'] }),
  },
  {
    fault: 'masked permission code that the parent listing omits', at: 'LOGS/.inbox', visible: false, error: Object.assign(new Error('denied'), { code: 'EACCES' }),
    listParent: () => Promise.resolve({ files: [], folders: ['LOGS/inbox'] }),
  },
  {
    fault: 'masked permission text that the parent listing omits', at: 'LOGS/.inbox', visible: false, error: new Error('open failed: EACCES (Permission denied)'),
    listParent: () => Promise.resolve({ files: [], folders: ['LOGS/inbox'] }),
  },
  { fault: 'contradicted ENOENT', at: 'LOGS/.inbox', visible: true, error: goneOnDesktop() },
])('a $fault failure at $at keeps every record and permits a retry', async ({ at, visible, error, listParent }) => {
  const context = await prepared()
  const { adapter, deltaStore, store, records, restore, reread } = context
  const { exists } = useDisk(context, goneOnMobile)
  deltaStore.set(legacyDelta, deltaStore.get(delta)!)
  const original = store.get(snapshot)
  const { list, read } = adapter
  adapter.read = async path => {
    if (path === at) throw error
    return read(path)
  }
  let failed = false
  adapter.list = async folder => {
    if (folder === at) {
      failed = true
      throw error
    }
    if (failed && listParent && at === `${folder}/${at.split('/').pop()}`) return listParent()
    return list(folder)
  }
  adapter.exists = async path => (path !== at || visible) && exists(path)
  await expect(restore()).rejects.toBe(error)
  expect(store.get(snapshot)).toBe(original)
  expect(records().map(instanceId)).toEqual(['old'])
  expect(records(legacyDelta).map(instanceId)).toEqual(['old'])
  Object.assign(adapter, { list, read, exists })
  expect(await reread()).toEqual(['old'])
  await restore()
  expect(await reread()).toEqual([])
})

test('an ENOENT folder is missing even when the log folder cannot be listed', async () => {
  const context = await prepared()
  const { adapter, restore, reread } = context
  useDisk(context, goneOnDesktop)
  const { list } = adapter
  adapter.list = async folder => {
    if (folder === 'LOGS') throw new Error('Permission denied')
    return list(folder)
  }
  await restore()
  expect(await reread()).toEqual([])
})

test.each([
  { step: 'listing the device', gone: goneOnMobile },
  { step: 'reading the file', gone: goneOnMobile },
  { step: 'reading the file', gone: goneOnDesktop },
  { step: 'removing the file', gone: goneOnMobile },
])('restore skips a delta that disappears before $step', async ({ step, gone }) => {
  const context = await prepared()
  const { adapter, deltaStore, plugin, writer, records, restore, reread } = context
  await adapter.write(otherDelta, deltaStore.get(delta)!)
  const { vanish } = useDisk(context, gone)
  const { list, read } = adapter
  const { fileManager } = plugin.app
  const trash = fileManager.trashFile
  adapter.list = async folder => {
    if (step === 'listing the device' && folder === 'LOGS/inbox/two') vanish(folder)
    return list(folder)
  }
  adapter.read = async path => {
    if (step === 'reading the file' && path === otherDelta) vanish('LOGS/inbox/two')
    return read(path)
  }
  fileManager.trashFile = async file => {
    if (step !== 'removing the file' || file.path !== otherDelta) return trash(file)
    vanish('LOGS/inbox/two')
    throw gone()
  }
  const restoring = restore()
  const saved = writer.appendEntry({ monthKey, dateKey, entry: entry('new') })
  await expect(restoring).resolves.toBeUndefined()
  await saved
  expect(records().map(instanceId)).toEqual(['new'])
  expect(deltaStore.has(otherDelta)).toBe(false)
  expect(await reread()).toEqual(['new'])
})

test.each([
  { state: 'readable', readable: true, found: true, kept: ['old', 'new'], copies: [] },
  { state: 'readable but reported missing', readable: true, found: false, kept: ['old', 'new'], copies: [] },
  { state: 'unreadable', readable: false, found: true, kept: ['new'], copies: ['old'] },
])('a rejected restore keeps a completion saved meanwhile when its delta is $state', async ({ readable, found, kept, copies }) => {
  const context = await prepared()
  const { plugin, adapter, deltaStore, writer, records, restore, reread } = context
  const { exists } = useDisk(context, goneOnMobile)
  const { read } = adapter
  const failure = new Error('commit failed')
  jest.spyOn(plugin.app.vault, 'modify').mockImplementationOnce(async () => {
    await writer.appendEntry({ monthKey, dateKey, entry: entry('new') })
    adapter.exists = async path => (path === delta ? found : exists(path))
    adapter.read = async path => {
      if (path === delta && !readable) throw new Error('Try again later.')
      return read(path)
    }
    throw failure
  })
  await expect(restore()).rejects.toBe(failure)
  Object.assign(adapter, { read, exists })
  expect(records().map(instanceId)).toEqual(kept)
  const quarantined = [...deltaStore.keys()].filter(path => path.includes('/.restore-quarantine/'))
  expect(quarantined.flatMap(path => records(path).map(instanceId))).toEqual(copies)
  expect(await reread()).toEqual([...kept].sort())
})

test.each([
  { reject: false, saved: true, during: 'the wait' },
  { reject: false, saved: true, during: 'the write' },
  { reject: false, saved: false, during: 'the write' },
  { reject: true, saved: true, during: 'the wait' },
  { reject: true, saved: true, during: 'the write' },
])('a comment on an execution missing from the backup, rejected=$reject, saved=$saved in $during', async ({ reject, saved, during }) => {
  const { plugin, store, writer, restore } = await prepared()
  await nextMillisecond()
  await writer.appendEntry({ monthKey, dateKey, entry: { ...entry('old'), executionComment: 'before' } })
  const service = new ExecutionLogService(plugin)
  await service.ensureReconciled()
  const rows = async () => {
    await service.ensureReconciled()
    await new LogReconciler(plugin).reconcilePendingDeltas()
    const file = JSON.parse(store.get(snapshot)!) as TaskLogSnapshot
    const reopened = await new ExecutionService(plugin).loadTodayExecutions(dateKey)
    return {
      monthly: (file.taskExecutions[dateKey] ?? []).map(item => [item.instanceId, item.executionComment, item.taskPath]),
      reopened: reopened.map(item => [item.instanceId, item.startTime, item.stopTime]),
    }
  }
  expect((await rows()).monthly).toEqual([['old', 'before', 'old.md']])
  const comment = async () => {
    await nextMillisecond()
    await service.appendCommentDelta(dateKey, {
      instanceId: 'old', taskId: 'tc-old', taskPath: 'old.md', taskName: 'old', executionComment: 'after',
      startTime: '08:00:00', stopTime: '08:05:00', duration: 300, isCompleted: true,
    })
  }
  const { vault } = plugin.app
  const modify = vault.modify
  const entered = signal()
  const resume = signal()
  jest.spyOn(vault, 'modify').mockImplementationOnce(async (file, text) => {
    entered.resolve()
    await resume.promise
    if (reject) throw new Error('commit failed')
    await modify(file, text)
  })
  const release = signal()
  const busy = MonthSyncCoordinator.withMonthLock(monthKey, () => release.promise)
  const restoring = restore()
  const outcome = reject ? expect(restoring).rejects.toThrow('commit failed') : expect(restoring).resolves.toBeUndefined()
  if (saved && during === 'the wait') await comment()
  release.resolve()
  await busy
  await entered.promise
  if (saved && during === 'the write') await comment()
  resume.resolve()
  await outcome
  const kept = saved || reject
  const reopened = kept ? [['old', '08:00:00', '08:05:00']] : []
  for (let pass = 0; pass < 2; pass += 1) {
    expect(await rows()).toEqual({ monthly: kept ? [['old', 'after', 'old.md']] : [], reopened })
  }
  await nextMillisecond()
  await service.renameTaskPath('old.md', 'renamed.md')
  expect(await rows()).toEqual({ monthly: kept ? [['old', 'after', 'renamed.md']] : [], reopened })
})

test.each([
  { save: 'a completion read by the rename', before: true, id: 'new', monthly: [['new', undefined, 'renamed.md']] },
  { save: 'a comment read by the rename', before: true, id: 'old', monthly: [['old', 'after', 'renamed.md']] },
  { save: 'a comment the rename did not read', before: false, id: 'old', monthly: [['old', 'after', 'renamed.md']] },
  { save: 'no save', before: true, id: undefined, monthly: [] },
])('restore requested during a rename with $save', async ({ before, id, monthly }) => {
  const { plugin, store, writer, restore, reread, adapter } = await prepared()
  const row = (instance: string) => ({ ...entry(instance), taskPath: 'task.md' })
  await nextMillisecond()
  await writer.appendEntry({ monthKey, dateKey, entry: { ...row('old'), executionComment: 'before' } })
  const service = new ExecutionLogService(plugin)
  await service.ensureReconciled()
  const entered = signal()
  const resume = signal()
  const { vault } = plugin.app
  const { read } = adapter
  const pause = async () => {
    entered.resolve()
    await resume.promise
  }
  if (before) {
    const readFile = vault.read
    jest.spyOn(vault, 'read').mockImplementationOnce(async file => {
      const text = await readFile(file)
      await pause()
      return text
    })
  } else {
    adapter.read = async path => {
      const text = await read(path)
      adapter.read = read
      await pause()
      return text
    }
  }
  const rename = service.renameTaskPath('task.md', 'renamed.md')
  await entered.promise
  const restoring = restore()
  await nextMillisecond()
  if (id) await writer.appendEntry({ monthKey, dateKey, entry: { ...row(id), ...(id === 'old' ? { executionComment: 'after' } : {}) } })
  await nextMillisecond()
  resume.resolve()
  await Promise.all([rename, restoring])
  await service.ensureReconciled()
  await reread()
  const file = JSON.parse(store.get(snapshot)!) as TaskLogSnapshot
  expect((file.taskExecutions[dateKey] ?? []).map(item => [item.instanceId, item.executionComment, item.taskPath])).toEqual(monthly)
})

const otherMonth = 'LOGS/inbox/one/2026-01.jsonl'
const moments = [
  'the save is already on its way',
  'the month files are read',
  'the delta files are read',
  'another month was just renamed',
  'the month is checked again',
  'the rename is being written',
  'the rename was just written',
  'the rename has finished',
] as const
type Moment = typeof moments[number]
type Save = 'after' | '' | 'delete' | 'none'

/** Renames task.md while one execution of it is commented on or deleted, then reads everything again. */
async function renameWithSave(moment: Moment, save: Save, restored: 'none' | 'failed' | 'done') {
  const { plugin, store, adapter, writer, abstractStore } = fixture()
  const { vault } = plugin.app
  const { read } = adapter
  const append = async (path: string, line: string) => adapter.write(path, (await read(path)) + line)
  adapter.append = append
  const row = (id: string, more = {}) => ({ ...entry(id), taskPath: 'task.md', slotKey: '8:00-12:00', ...more })
  const commented = row('old', { executionComment: 'before' })
  const neighbour = row('neighbour', { taskTitle: 'old', taskPath: 'other.md' })
  const empty = { taskExecutions: {}, dailySummary: {}, meta: { revision: 1 } }
  seedSnapshot(store, abstractStore, '2026-01', empty)
  seedSnapshot(store, abstractStore, monthKey, empty)
  await adapter.write(backup, JSON.stringify({ ...empty, taskExecutions: { [dateKey]: [commented, neighbour] } }))
  await writer.appendEntry({ monthKey: '2026-01', dateKey: '2026-01-05', entry: row('january') })
  for (const item of [commented, neighbour, row('not in backup'), row('deleted')]) {
    await writer.appendEntry({ monthKey, dateKey, entry: item })
  }
  await nextMillisecond()
  await writer.appendEntry({ monthKey, dateKey, entry: { instanceId: 'deleted' }, operation: 'delete' })
  const service = new ExecutionLogService(plugin)
  await service.ensureReconciled()
  await nextMillisecond()

  const work: Promise<unknown>[] = []
  const { modify } = vault
  let fired = false
  const fire = async () => {
    fired = true
    await nextMillisecond()
    if (restored !== 'none') {
      if (restored === 'failed') vault.modify = async () => { throw new Error('commit failed') }
      const restoring = new BackupRestoreService(plugin).restoreFromBackup(monthKey, backup)
      work.push(restored === 'failed' ? expect(restoring).rejects.toThrow('commit failed') : restoring)
    }
    const saved = save === 'none' ? Promise.resolve() : writer.appendEntry(save === 'delete'
      ? { monthKey, dateKey, entry: { instanceId: 'old', taskPath: 'task.md' }, operation: 'delete' }
      : { monthKey, dateKey, entry: {
        instanceId: 'old', taskId: 'tc-old', taskPath: 'task.md', taskName: 'task', executionComment: save,
        startTime: '08:00:00', stopTime: '08:05:00', duration: 300, isCompleted: true,
      } })
    work.push(saved)
    await nextMillisecond()
    return saved
  }
  let reads = 0
  jest.spyOn(vault, 'read').mockImplementationOnce(async file => {
    const text = store.get(file.path)!
    if (moment === 'the month files are read') await fire()
    return text
  })
  adapter.read = async path => {
    const text = await read(path)
    if (path !== delta) return text
    reads += 1
    if (reads === 1 && moment === 'the delta files are read') await fire()
    // The rename may hold the month here, so its saves are not waited for.
    if (reads === 2 && moment === 'the month is checked again') void await Promise.race([fire(), nextMillisecond()])
    return text
  }
  adapter.append = async (path, line) => {
    adapter.append = path === otherMonth ? adapter.append : append
    if (path === delta && moment === 'the rename is being written') void await Promise.race([fire(), nextMillisecond()])
    await append(path, line)
    if (path === otherMonth && moment === 'another month was just renamed') await fire()
    if (path === delta && moment === 'the rename was just written') void await Promise.race([fire(), nextMillisecond()])
  }
  if (moment === 'the save is already on its way') {
    const { pathManager } = plugin
    jest.spyOn(pathManager, 'ensureFolderExists').mockImplementationOnce(() => new Promise(resolve => setTimeout(resolve, 30)))
    void fire()
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  await service.renameTaskPath('task.md', 'renamed.md')
  if (moment === 'the rename has finished') await fire()
  expect(fired).toBe(true)
  await Promise.all(work)
  Object.assign(adapter, { read, append })
  vault.modify = modify

  await service.ensureReconciled()
  await new ExecutionLogService(plugin).ensureReconciled()
  const day = (month: string, date: string) =>
    (JSON.parse(store.get(`LOGS/${month}-tasks.json`)!) as TaskLogSnapshot).taskExecutions[date] ?? []
  const reopened = await new ExecutionService(plugin).loadTodayExecutions(dateKey)
  return {
    february: day(monthKey, dateKey),
    january: day('2026-01', '2026-01-05'),
    reopened: reopened.map(item => [item.instanceId, item.taskPath]).sort(),
  }
}

const races = moments.flatMap(moment => (['none', 'failed', 'done'] as const).flatMap(restored =>
  (['after', '', 'delete'] as const).map(save => ({ moment, restored, save }))))

test.each(races)('a rename keeps the save "$save" made when $moment, restore=$restored', async ({ moment, restored, save }) => {
  const { february, january, reopened } = await renameWithSave(moment, save, restored)
  const full = (id: string, more = {}) => ({
    ...entry(id), taskPath: 'renamed.md', slotKey: '8:00-12:00', ...more,
  })
  const kept = [
    ...(save === 'delete' ? [] : [full('old', { executionComment: save })]),
    full('neighbour', { taskTitle: 'old', taskPath: 'other.md' }),
    ...(restored === 'done' ? [] : [full('not in backup')]),
  ]
  expect(february).toHaveLength(kept.length)
  expect(february).toEqual(expect.arrayContaining(kept.map(item => expect.objectContaining(item) as unknown)))
  expect(january).toEqual([expect.objectContaining(full('january'))])
  expect(reopened).toEqual(kept.map(item => [item.instanceId, item.taskPath]).sort())
})

test.each(['none', 'failed'] as const)('a rename without a save changes only the path, restore=%s', async restored => {
  const { february, january } = await renameWithSave('the delta files are read', 'none', restored)
  expect(february.map(item => [item.instanceId, item.executionComment, item.taskPath]).sort()).toEqual([
    ['neighbour', undefined, 'other.md'],
    ['not in backup', undefined, 'renamed.md'],
    ['old', 'before', 'renamed.md'],
  ])
  expect(january.map(item => item.taskPath)).toEqual(['renamed.md'])
})

/** Runs `during` once the rename has read the delta file for the first time. */
async function renameAround(context: Awaited<ReturnType<typeof prepared>>, during: () => Promise<void> | void) {
  const { plugin, adapter, writer } = context
  await nextMillisecond()
  await writer.appendEntry({ monthKey, dateKey, entry: { ...entry('old'), executionComment: 'before' } })
  const service = new ExecutionLogService(plugin)
  await service.ensureReconciled()
  const { read } = adapter
  let reads = 0
  adapter.read = async path => {
    const text = await read(path)
    if (path === delta && ++reads === 1) await during()
    return text
  }
  await nextMillisecond()
  await service.renameTaskPath('old.md', 'renamed.md')
  adapter.read = read
  return service
}

const rowsOf = ({ store }: { store: Map<string, string> }) =>
  (JSON.parse(store.get(snapshot)!) as TaskLogSnapshot).taskExecutions[dateKey]
    .map(item => [item.instanceId, item.executionComment, item.taskPath])

test.each([
  { arrival: 'a newer comment', op: 'upsert' as const, late: 0, rows: [['old', 'synced', 'renamed.md']] },
  { arrival: 'an older comment', op: 'upsert' as const, late: -60_000, rows: [['old', 'before', 'renamed.md']] },
  { arrival: 'a newer deletion', op: 'delete' as const, late: 0, rows: [] },
])('a rename keeps $arrival synced from another device meanwhile', async ({ op, late, rows }) => {
  const context = await prepared()
  const service = await renameAround(context, async () => {
    await context.adapter.write(otherDelta, JSON.stringify({
      schemaVersion: 1, op, entryId: 'two:1', deviceId: 'two', monthKey, dateKey,
      recordedAt: new Date(Date.now() + late).toISOString(),
      payload: { instanceId: 'old', taskPath: 'old.md', executionComment: 'synced' },
    }) + '\n')
    await nextMillisecond()
  })
  await service.ensureReconciled()
  expect(rowsOf(context)).toEqual(rows)
})

const busy = () => new Error('Try again later.')

test.each([
  { state: 'the delta of another device is gone', path: otherDelta, error: goneOnDesktop, times: Infinity, name: 'renamed.md' },
  { state: 'the month file is gone', path: snapshot, error: goneOnDesktop, times: Infinity, name: 'renamed.md' },
  { state: 'the delta fails once', path: delta, error: busy, times: 1, name: 'renamed.md' },
  { state: 'the month file fails once', path: snapshot, error: busy, times: 1, name: 'renamed.md' },
  { state: 'the delta keeps failing', path: delta, error: busy, times: Infinity, name: 'old.md' },
  { state: 'the month file keeps failing', path: snapshot, error: busy, times: Infinity, name: 'old.md' },
])('a comment saved during a rename ends up under $name when $state', async ({ path, error, times, name }) => {
  const context = await prepared()
  const { plugin, adapter, deltaStore, writer, reread, records } = context
  const { vault } = plugin.app
  const { read } = adapter
  const readFile = vault.read
  adapter.append = async (at, line) => adapter.write(at, (await read(at)) + line)
  await adapter.write(otherDelta, deltaStore.get(delta)!)
  let failures = 0
  const attempt = (at: string) => {
    if (at !== path || failures >= times) return
    failures += 1
    throw error()
  }
  await renameAround(context, async () => {
    await writer.appendEntry({ monthKey, dateKey, entry: { ...entry('old'), executionComment: 'after' } })
    await nextMillisecond()
    vault.read = async file => {
      attempt(file.path)
      return readFile(file)
    }
    adapter.read = async at => {
      attempt(at)
      return read(at)
    }
  })
  adapter.read = read
  vault.read = readFile
  expect(failures).toBeGreaterThan(0)
  expect(records()).toHaveLength(name === 'old.md' ? 3 : 4)
  await reread()
  expect(rowsOf(context)).toEqual([['old', 'after', name]])
})

test.each([
  { reads: ['read', 'gone', 'read'], row: ['old', 'synced', 'renamed.md'] },
  { reads: ['read', 'gone', 'gone'], row: ['old', 'synced', 'old.md'] },
  { reads: ['read, then removed', 'gone', 'gone'], row: ['old', 'synced', 'old.md'] },
  { reads: ['busy', 'gone', 'gone'], row: ['old', 'synced', 'old.md'] },
  { reads: ['gone', 'busy', 'busy'], row: ['old', 'synced', 'old.md'] },
  { reads: ['gone', 'busy', 'gone'], row: ['old', 'synced', 'old.md'] },
  { reads: ['gone', 'gone'], row: ['old', 'before', 'renamed.md'] },
])('a rename that finds the delta of another device $reads leaves $row', async ({ reads, row }) => {
  const context = await prepared()
  const { plugin, abstractStore, adapter, deltaStore, reread } = context
  const { read } = adapter
  const outcomes = [...reads]
  let synced = ''
  await adapter.write(otherDelta, deltaStore.get(delta)!)
  await renameAround(context, async () => {
    synced = deltaStore.get(otherDelta)! + JSON.stringify({
      schemaVersion: 1, op: 'upsert', entryId: 'two:1', deviceId: 'two', monthKey, dateKey,
      recordedAt: new Date().toISOString(),
      payload: { instanceId: 'old', taskPath: 'old.md', executionComment: 'synced' },
    }) + '\n'
    await adapter.write(otherDelta, synced)
    await nextMillisecond()
    adapter.read = async path => {
      const outcome = path === otherDelta ? outcomes.shift() : undefined
      if (outcome === 'gone') throw goneOnDesktop()
      if (outcome === 'busy') throw busy()
      const text = await read(path)
      if (outcome === 'read, then removed') await plugin.app.fileManager.trashFile(abstractStore.get(path)!)
      return text
    }
  })
  adapter.read = read
  await adapter.write(otherDelta, synced)
  await reread()
  expect(rowsOf(context)).toEqual([row])
  expect(outcomes).toEqual([])
})

test('a rename written only in part is finished without a second row', async () => {
  const context = await prepared()
  const { adapter, deltaStore, writer } = context
  await writer.appendEntry({ monthKey, dateKey, entry: { ...entry('second'), taskPath: 'old.md' } })
  const append = async (path: string, text: string) => { deltaStore.set(path, deltaStore.get(path)! + text) }
  const service = await renameAround(context, () => {
    adapter.append = async (path, text) => {
      adapter.append = append
      await append(path, text.slice(0, text.indexOf('\n') + 1))
      throw new Error('Disk full.')
    }
  })
  await service.ensureReconciled()
  expect(rowsOf(context).sort()).toEqual([['old', 'before', 'renamed.md'], ['second', undefined, 'renamed.md']])
})

test.each([
  { renames: ['b.md', 'c.md'], used: 'none', from: 'old.md', name: 'c.md' },
  { renames: ['b.md', 'c.md'], used: 'b.md', from: 'old.md', name: 'c.md' },
  { renames: ['b.md', 'c.md', 'old.md'], used: 'none', from: 'old.md', name: 'old.md' },
  { renames: ['b.md', 'c.md', 'old.md'], used: 'none', from: 'b.md', name: 'old.md' },
])('a late comment from $from follows the renames to $renames, name used by another note: $used', async ({ renames, used, from, name }) => {
  const context = await prepared()
  const { plugin, abstractStore, writer, reread } = context
  const service = new ExecutionLogService(plugin)
  for (const [index, next] of renames.entries()) {
    await nextMillisecond()
    await service.renameTaskPath(renames[index - 1] ?? 'old.md', next)
  }
  if (used !== 'none') abstractStore.set(used, abstractStore.get(delta)!)
  await nextMillisecond()
  await writer.appendEntry({ monthKey, dateKey, entry: { ...entry('old'), taskPath: from, executionComment: 'after' } })
  await reread()
  expect(rowsOf(context)).toEqual([['old', 'after', name]])
})

test.each([
  { state: 'renamed back in the log', back: true, exists: false },
  { state: 'renamed back while no view was open', back: false, exists: true },
])('a comment keeps the old name of a note $state', async ({ back, exists }) => {
  const context = await prepared()
  const { abstractStore, writer, reread } = context
  const service = await renameAround(context, () => undefined)
  await nextMillisecond()
  if (back) await service.renameTaskPath('renamed.md', 'old.md')
  if (exists) abstractStore.set('old.md', abstractStore.get(delta)!)
  await nextMillisecond()
  await writer.appendEntry({ monthKey, dateKey, entry: { ...entry('old'), executionComment: 'after' } })
  await reread()
  expect(rowsOf(context)).toEqual([['old', 'after', 'old.md']])
})

test('saves in other months do not wait while a rename reads one month', async () => {
  const context = await prepared()
  const { adapter, writer, records } = context
  const { read } = adapter
  const entered = signal()
  const resume = signal()
  const renaming = renameAround(context, () => {
    adapter.read = async path => {
      const text = await read(path)
      if (path === delta) {
        entered.resolve()
        await resume.promise
      }
      return text
    }
  })
  await entered.promise
  await writer.appendEntry({ monthKey: '2026-01', dateKey: '2026-01-05', entry: entry('january') })
  expect(records(otherMonth).map(instanceId)).toEqual(['january'])
  resume.resolve()
  await renaming
})
