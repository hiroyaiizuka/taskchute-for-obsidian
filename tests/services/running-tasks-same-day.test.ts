import { Notice, type WorkspaceLeaf } from 'obsidian'
import { InvalidRunningTasksDataError, RunningTasksService, timerSelector, type RunningTaskRecord } from '@/features/core/services/RunningTasksService'
import { ExecutionService } from '@/features/core/services/ExecutionService'
import { TaskExecutionService, calculateCrossDayDuration, type TaskExecutionHost } from '@/features/core/services/TaskExecutionService'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import { SectionConfigService } from '@/services/SectionConfigService'
import type { TaskInstance } from '@/types'
import { createPluginStub, seedVaultFile } from '@tests/execution/logTestUtils'

jest.mock('obsidian', () => ({ ...jest.requireActual<object>('obsidian'), Notice: jest.fn() }))
const mockSleep = jest.fn(async () => {})
jest.mock('@/utils/stableTimer', () => ({
  ...jest.requireActual<object>('@/utils/stableTimer'),
  sleepWithStableTimer: () => mockSleep(),
}))

const day = '2026-12-16'
const path = 'LOGS/running-task.json'
const at = (minute: number) => new Date(2026, 11, 16, 9, minute)
const timer = (id: string, minute: number) => [id, at(minute).toISOString()]

beforeEach(() => { jest.useFakeTimers({ now: at(0) }) })
afterEach(() => { jest.useRealTimers() })

function vault() {
  const { plugin, abstractStore, store, deltaStore } = createPluginStub()
  const adapter = plugin.app.vault.adapter
  const records = () => JSON.parse(deltaStore.get(path) ?? '[]') as RunningTaskRecord[]
  const disk = () => records().map(r => [r.instanceId, r.startTime]).sort()
  const writes: ReturnType<typeof disk>[] = []
  const write = adapter.write
  adapter.exists = async file => deltaStore.has(file)
  adapter.write = async (file, data) => {
    await write(file, data)
    if (file.endsWith('.jsonl') || file.endsWith('-tasks.json')) seedVaultFile(store, abstractStore, file, data)
    if (file === path) {
      seedVaultFile(store, abstractStore, file, data)
      writes.push(disk())
    }
  }
  const logs = () => [...deltaStore].filter(([file]) => file.endsWith('.jsonl'))
    .flatMap(([, data]) => data.trim().split('\n').map(line => JSON.parse(line).payload))

  async function open(aPath = 'A.md') {
    const rows = ['A', 'B', 'C'].map((id): TaskInstance => ({
      instanceId: id, date: day, state: 'idle', slotKey: 'none',
      task: { path: id === 'A' ? aPath : id + '.md', name: id, taskId: 'tc-task-' + id, file: null, frontmatter: {} },
    }))
    const runningTasksService = new RunningTasksService(plugin)
    await runningTasksService.restoreForDate({
      instances: rows, dateString: day, deletedPaths: [], hiddenRoutines: [], deletedInstances: [],
      findTaskByPath: file => rows.find(row => row.task.path === file)?.task,
      generateInstanceId: task => task.name + '-extra',
    })
    const active = () => rows.filter(r => r.state === 'running')
      .map(r => [r.instanceId, r.startTime?.toISOString()]).sort()
    const stages: ReturnType<typeof disk>[] = []
    const log = new ExecutionLogService(plugin)
    const host: TaskExecutionHost & { taskInstances: TaskInstance[]; runningTasksService: RunningTasksService } = {
      plugin, app: plugin.app, taskInstances: rows, runningTasksService,
      getCurrentDateString: () => day, getViewDate: () => at(0),
      getSectionConfig: () => new SectionConfigService(), getInstanceDisplayTitle: inst => inst.task.name,
      getCurrentInstance: () => null, setCurrentInstance: jest.fn(), hasRunningInstances: () => active().length > 0,
      startGlobalTimer: jest.fn(), restartTimerService: jest.fn(), stopTimers: jest.fn(),
      renderTaskList: jest.fn(), sortTaskInstancesByTimeOrder: jest.fn(), saveTaskOrders: jest.fn(),
      tv: (_, fallback) => fallback, calculateCrossDayDuration,
      saveRunningTasksState: TaskChuteView.prototype.saveRunningTasksState,
      removeRunningTaskRecord: TaskChuteView.prototype.removeRunningTaskRecord,
      executionLogService: {
        async saveTaskLog(...args) {
          stages.push(disk())
          await log.saveTaskLog(...args)
          stages.push(disk())
        },
      },
    }
    const execution = new TaskExecutionService(host)
    const row = (id: string) => rows.find(r => r.instanceId === id)!
    const change = (previous: TaskInstance, next?: TaskInstance) =>
      TaskChuteView.prototype.saveRunningTasksState.call(host, next, previous)
    return {
      change, runningTasksService, active, stages, row, host, execution, save: () => host.saveRunningTasksState(),
      start(id: string, minute: number) {
        jest.setSystemTime(at(minute))
        return execution.startInstance(row(id))
      },
      async stop(id: string, minute = 5) {
        const stopped = await execution.stopInstance(row(id), at(minute))
        await log.ensureReconciled()
        return stopped
      },
    }
  }
  const monthly = () => new ExecutionService(plugin).loadTodayExecutions(day)
  function seedNote(file: string, taskId: string) {
    seedVaultFile(store, abstractStore, file, '---\ntaskId: ' + taskId + '\n---\n')
    Object.assign(plugin.app, { metadataCache: { getFileCache: () => null } })
  }
  return { plugin, open, records, disk, logs, writes, adapter, monthly, seedNote, deltaStore }
}

test.each(['refresh before start', 'stale start', 'refresh before stop', 'stale stop'])('keeps B through every write and both reopens (%s)', async order => {
  const { open, disk, logs, writes } = vault()
  let a = await open()
  const aFirst = order.endsWith('stop')
  if (aFirst) {
    expect(await a.start('A', 1)).toBe(true)
    const b = await open()
    expect(b.active()).toEqual([timer('A', 1)])
    expect(await b.start('B', 2)).toBe(true)
    if (order === 'refresh before stop') a = await open()
    expect(a.active()).toEqual(order === 'stale stop' ? [timer('A', 1)] : disk())
  } else {
    const b = await open()
    expect(await b.start('B', 1)).toBe(true)
    if (order === 'refresh before start') a = await open()
    expect(a.active()).toEqual(order === 'stale start' ? [] : [timer('B', 1)])
    expect(await a.start('A', 2)).toBe(true)
  }
  const during = disk()
  expect(await a.stop('A')).toBe(true)
  const retained = [timer('B', aFirst ? 2 : 1)]
  const both = [timer('A', aFirst ? 1 : 2), ...retained]
  expect({ during, stages: a.stages, after: disk(), views: [(await open()).active(), (await open()).active()] })
    .toEqual({ during: both, stages: [retained, retained], after: retained, views: [retained, retained] })
  expect(logs()).toEqual([expect.objectContaining({
    instanceId: 'A', startTime: aFirst ? '09:01:00' : '09:02:00', stopTime: '09:05:00',
  })])
  expect(writes[0]).toEqual([timer(aFirst ? 'A' : 'B', 1)])
  expect(writes[1]).toEqual(both)
  for (const write of writes.slice(2)) expect(write).toEqual(retained)
})

test('a stale view cannot revive a stopped timer when starting or stopping another', async () => {
  const { open, writes } = vault()
  const a = await open()
  await a.start('A', 1)
  const stale = await open()
  await stale.start('B', 2)
  await (await open()).stop('A')
  expect(stale.active()).toEqual([timer('A', 1), timer('B', 2)])
  await stale.start('C', 6)
  await stale.stop('B', 7)
  expect(writes).toEqual([
    [timer('A', 1)], [timer('A', 1), timer('B', 2)], [timer('B', 2)],
    [timer('B', 2), timer('C', 6)], [timer('C', 6)],
  ])
  expect((await open()).active()).toEqual([timer('C', 6)])
})

const legacy = { taskPath: 'A.md', taskTitle: 'A', date: day, startTime: at(1).toISOString() }
const yesterday = { ...legacy, date: '2026-12-15' }

test.each([1, 2])('only removes an unambiguous legacy timer (%i matches)', async count => {
  const { adapter, records, open } = vault()
  const matches = Array.from({ length: count }, () => legacy)
  const others = [yesterday, { ...legacy, startTime: at(2).toISOString() }, { ...legacy, instanceId: 'sibling' }]
  await adapter.write(path, JSON.stringify([...matches, ...others]))
  const view = await open()
  expect(await view.stop('A')).toBe(count === 1)
  expect(records()).toEqual(count === 1 ? others : [...matches, ...others])
})

const renamed = 'Tasks/A.md'
const old = { ...legacy, taskPath: 'Tasks/Old.md', taskId: 'tc-task-A' }
test.each([
  { name: 'unique', candidates: [old], remove: true },
  { name: 'ambiguous', candidates: [old, { ...old, taskPath: 'Tasks/Other.md' }], remove: false },
  { name: 'different ID', candidates: [{ ...old, taskId: 'tc-other' }], remove: false },
  { name: 'reused path', candidates: [{ ...old, taskId: 'tc-other', taskPath: renamed }], remove: false },
  { name: 'different instance', candidates: [{ ...old, instanceId: 'sibling' }], remove: false },
])(
  'stops only the renamed legacy timer identified by task and start ($name)', async ({ candidates, remove }) => {
    const { adapter, open, records, seedNote, monthly } = vault()
    seedNote(renamed, 'tc-task-A')
    await adapter.write(path, JSON.stringify([old]))
    const view = await open(renamed)
    expect(view.row('A').task.path).toBe(renamed)
    expect(view.active()).toEqual([timer('A', 1)])
    await view.start('B', 2)
    const b = records()[1]
    await adapter.write(path, JSON.stringify([...candidates, b]))
    expect(await view.stop('A')).toBe(remove)
    expect(await monthly()).toEqual(remove ? [expect.objectContaining({ instanceId: 'A', startTime: '09:01:00', stopTime: '09:05:00' })] : [])
    expect(records()).toEqual(remove ? [b] : [...candidates, b])
    if (remove) expect((await open(renamed)).active()).toEqual([timer('B', 2)])
  },
)

test('explicit edits and resets still replace the board and preserve other days', async () => {
  const { open, adapter, records } = vault()
  await adapter.write(path, JSON.stringify([yesterday]))
  const view = await open()
  await view.start('B', 1)
  view.row('B').startTime = at(2)
  await view.save()
  expect(records()).toEqual([yesterday, expect.objectContaining({ instanceId: 'B', startTime: at(2).toISOString() })])
  view.row('B').state = 'idle'
  await view.save()
  expect(records()).toEqual([yesterday])
})

test.each(['start', 'stop', 'save'])('does not overwrite an unreadable file on %s', async action => {
  const { open, adapter, writes, logs } = vault()
  const view = await open()
  await view.start('B', 1)
  const read = adapter.read
  adapter.read = async file => {
    if (file === path) throw new Error('read failed')
    return read(file)
  }
  if (action === 'start') {
    expect(await view.start('A', 2)).toBe(false)
    expect(view.row('A').state).toBe('idle')
  } else if (action === 'stop') {
    expect(await view.stop('B')).toBe(false)
    expect(view.row('B').state).toBe('running')
    expect(logs()).toEqual([])
  } else {
    await view.save()
  }
  expect(writes).toEqual([[timer('B', 1)]])
})

test('a failed start rolls back and a retry preserves the other timer', async () => {
  const { open, adapter, disk } = vault()
  const a = await open()
  await (await open()).start('B', 1)
  const write = adapter.write
  adapter.write = async () => { throw new Error('disk full') }
  expect(await a.start('A', 2)).toBe(false)
  expect(a.active()).toEqual([])
  expect(disk()).toEqual([timer('B', 1)])
  adapter.write = write
  expect(await a.start('A', 3)).toBe(true)
  expect(disk()).toEqual([timer('A', 3), timer('B', 1)])
})

describe('the notice of a failed timer save', () => {
  const lastNotice = () => jest.mocked(Notice).mock.lastCall?.[0]
  const failed = 'Failed to save.'
  const failedAgain = 'Failed to save. Restart Obsidian.'

  test('asks for a restart only when saving keeps failing', async () => {
    const { open, adapter } = vault()
    const view = await open()
    const { write } = adapter
    const fail = async () => { throw new Error('disk full') }
    adapter.write = fail
    expect(await view.start('A', 1)).toBe(false)
    expect(lastNotice()).toBe(failed)
    expect(await view.start('A', 2)).toBe(false)
    expect(lastNotice()).toBe(failedAgain)
    adapter.write = write
    expect(await view.start('A', 3)).toBe(true)
    adapter.write = fail
    expect(await view.start('B', 4)).toBe(false)
    expect(lastNotice()).toBe(failed)
  })

  test('stays away when a second look finds the timer saved', async () => {
    const { open, adapter, disk } = vault()
    const view = await open()
    const { read, write } = adapter
    adapter.write = async (file, data) => {
      await write(file, data)
      adapter.read = async () => { throw new Error('in use') }
      throw new Error('late failure')
    }
    mockSleep.mockImplementationOnce(async () => { adapter.read = read })
    expect(await view.start('A', 1)).toBe(true)
    expect(disk()).toEqual([timer('A', 1)])
    expect(lastNotice()).not.toContain('Failed')
  })

  test('says a save is unconfirmed, not failed, when the file cannot be read back', async () => {
    const { open, adapter, disk } = vault()
    const view = await open()
    const { read, write } = adapter
    adapter.write = async (file, data) => {
      await write(file, data)
      adapter.read = async () => { throw new Error('in use') }
      throw new Error('late failure')
    }
    expect(await view.start('A', 1)).toBe(false)
    expect(lastNotice()).toBe('Could not confirm the timer change. Reload before retrying.')
    expect(disk()).toEqual([timer('A', 1)])
    adapter.read = read
    adapter.write = async () => { throw new Error('disk full') }
    expect(await view.start('B', 2)).toBe(false)
    expect(lastNotice()).toBe(failed)
  })

  test.each([false, true])('is not used for a timer another view already runs (after a failure: %s)', async failedBefore => {
    const { open, adapter } = vault()
    const view = await open()
    const { write } = adapter
    if (failedBefore) {
      adapter.write = async () => { throw new Error('disk full') }
      expect(await view.start('A', 1)).toBe(false)
      adapter.write = write
    }
    await (await open()).start('B', 2)
    expect(await view.start('B', 3)).toBe(false)
    expect(lastNotice()).toBe('Failed to start task')
  })

  test('starts counting again after a stop is saved', async () => {
    const { open, adapter } = vault()
    const view = await open()
    const { write } = adapter
    const fail = async () => { throw new Error('disk full') }
    await view.start('A', 1)
    adapter.write = fail
    expect(await view.start('B', 2)).toBe(false)
    adapter.write = write
    expect(await view.stop('A')).toBe(true)
    adapter.write = fail
    expect(await view.start('B', 6)).toBe(false)
    expect(lastNotice()).toBe(failed)
  })

  test.each(['[broken', '{}'])('does not count a time edit refused by an invalid file (%s)', async raw => {
    const { open, deltaStore } = vault()
    const view = await open()
    await view.start('A', 1)
    deltaStore.set(path, raw)
    const row = view.row('A')
    for (const minute of [2, 3]) {
      await expect(view.change(row, { ...row, startTime: at(minute) })).rejects.toThrow(InvalidRunningTasksDataError)
    }
    expect(deltaStore.get(path)).toBe(raw)
  })
})

test.each(['committed', 'duplicate', 'different start', 'different task', 'unreadable'])(
  'a rejected start succeeds only with one confirmed timer (%s)', async outcome => {
    const { open, adapter, disk } = vault()
    const view = await open()
    await view.start('B', 1)
    const write = adapter.write
    adapter.write = async (file, data) => {
      const [b, a] = JSON.parse(data) as RunningTaskRecord[]
      if (outcome === 'different start') a.startTime = at(3).toISOString()
      if (outcome === 'different task') a.taskId = 'another-task'
      await write(file, JSON.stringify(outcome === 'duplicate' ? [b, a, a] : [b, a]))
      if (outcome === 'unreadable') adapter.read = async () => { throw new Error('read failed') }
      throw new Error('late failure')
    }
    const committed = outcome === 'committed'
    expect(await view.start('A', 2)).toBe(committed)
    expect(view.active()).toEqual(committed ? [timer('A', 2), timer('B', 1)] : [timer('B', 1)])
    if (committed) {
      expect(disk()).toEqual(view.active())
      expect((await open()).active()).toEqual(view.active())
    }
  },
)

test.each(['[broken', '{}'])('AI can start without overwriting invalid timer data (%s)', async raw => {
  const { open, deltaStore, writes } = vault()
  const view = await open()
  view.row('A').task.frontmatter = { ai_task: true }
  deltaStore.set(path, raw)
  expect(await view.start('A', 1)).toBe(true)
  expect(view.active()).toEqual([timer('A', 1)])
  expect(await view.stop('A')).toBe(true)
  expect(deltaStore.get(path)).toBe(raw)
  expect(writes).toEqual([])
})

test('a task starts and stops when the timer file is empty', async () => {
  const { open, deltaStore, disk } = vault()
  const view = await open()
  deltaStore.set(path, '')
  expect(await view.start('A', 1)).toBe(true)
  expect(disk()).toEqual([timer('A', 1)])
  expect(await view.stop('A')).toBe(true)
  expect(disk()).toEqual([])
})

test('AI still refuses a start on a storage error', async () => {
  const { open, adapter, writes } = vault()
  const view = await open()
  view.row('A').task.frontmatter = { ai_task: true }
  adapter.write = async () => { throw new TypeError('write failed') }
  expect(await view.start('A', 1)).toBe(false)
  expect(view.active()).toEqual([])
  expect(writes).toEqual([])
})

test.each(['exists', 'read'] as const)('retries a single %s failure when stopping', async operation => {
  const { open, adapter, disk, monthly } = vault()
  const view = await open()
  await view.start('A', 1)
  await view.start('B', 2)
  const original = adapter[operation]
  let failed = false
  const failOnce = (file: string) => {
    if (!failed && file === path) {
      failed = true
      throw new Error('transient ' + operation)
    }
    return original(file)
  }
  Object.assign(adapter, { [operation]: failOnce })
  expect(await view.stop('A')).toBe(true)
  expect(failed).toBe(true)
  expect(await monthly()).toEqual([expect.objectContaining({ instanceId: 'A', startTime: '09:01:00', stopTime: '09:05:00' })])
  expect(disk()).toEqual([timer('B', 2)])
  expect((await open()).active()).toEqual([timer('B', 2)])
})

test.each(['restarted', 'write failed'])('a stop gets one retry across reads and writes (%s)', async outcome => {
  const { open, adapter, records, disk } = vault()
  const view = await open()
  await view.start('A', 1)
  const read = adapter.read
  const write = adapter.write
  let reads = 0
  let writes = 0
  adapter.read = async file => {
    if (file === path && ++reads === 1) {
      if (outcome === 'restarted') await write(path, JSON.stringify([{ ...records()[0], startTime: at(6).toISOString() }]))
      throw new Error('first read failed')
    }
    return read(file)
  }
  adapter.write = async (file, data) => {
    if (file !== path) return write(file, data)
    writes++
    throw new Error('write failed')
  }
  expect(await view.stop('A')).toBe(false)
  expect(reads).toBe(2)
  expect(writes).toBe(outcome === 'restarted' ? 0 : 1)
  expect(disk()).toEqual([timer('A', outcome === 'restarted' ? 6 : 1)])
})

test.each(['once', 'other timer', 'new start', 'permanent', 'unreadable'])(
  'a rejected stop write cannot revive A or erase a later start (%s)', async failure => {
    const { open, adapter, records, disk, logs } = vault()
    const view = await open()
    await view.start('A', 1)
    await view.start('B', 2)
    const write = adapter.write
    const read = adapter.read
    let attempts = 0
    adapter.write = async (file, data) => {
      if (file !== path) return write(file, data)
      attempts++
      if (attempts > 1 && failure !== 'permanent') return write(file, data)
      const [a, b] = records()
      if (failure === 'other timer') {
        const c = { ...a, instanceId: 'C', taskPath: 'C.md', taskTitle: 'C', taskId: 'tc-task-C', startTime: at(6).toISOString() }
        await write(path, JSON.stringify([a, b, c]))
      } else if (failure === 'new start') {
        await write(path, JSON.stringify([{ ...a, startTime: at(6).toISOString() }, b]))
      } else if (failure === 'unreadable') {
        adapter.read = async name => {
          if (name === path) throw new Error('read failed')
          return read(name)
        }
      }
      throw new Error('stop write failed')
    }
    const success = failure === 'once' || failure === 'other timer'
    expect(await view.stop('A')).toBe(success)
    expect(view.row('A').state).toBe(success ? 'done' : 'running')
    expect(logs()).toEqual(success ? [expect.objectContaining({ instanceId: 'A' })] : [])
    const expected = [timer('B', 2)]
    if (failure === 'other timer') expected.push(timer('C', 6))
    if (failure === 'new start') expected.unshift(timer('A', 6))
    if (failure === 'permanent' || failure === 'unreadable') expected.unshift(timer('A', 1))
    expect(disk()).toEqual(expected)
    expect((await open()).active()).toEqual(expected)
    expect(attempts).toBe(failure === 'new start' || failure === 'unreadable' ? 1 : 2)
  },
)

test('stopping today’s A keeps yesterday’s A, even with the same start time', async () => {
  const { adapter, open, records, logs } = vault()
  const other = { ...yesterday, instanceId: 'A' }
  await adapter.write(path, JSON.stringify([other, { ...legacy, instanceId: 'A' }]))
  const view = await open()
  expect(await view.stop('A')).toBe(true)
  expect(records()).toEqual([other])
  expect(logs()).toHaveLength(1)
})

test.each([false, true])('a stale stop cannot log twice or remove a restart (restart %s)', async restart => {
  const { open, disk, logs } = vault()
  const first = await open()
  await first.start('A', 1)
  const stale = await open()
  await first.stop('A')
  if (restart) await (await open()).start('A', 6)
  expect(await stale.stop('A', 7)).toBe(false)
  expect(disk()).toEqual(restart ? [timer('A', 6)] : [])
  expect((await open()).active()).toEqual(disk())
  expect(logs()).toHaveLength(1)
})

test('only one of two simultaneous stops can log the same timer', async () => {
  const { open, logs } = vault()
  const first = await open()
  await first.start('A', 1)
  const other = await open()
  expect((await Promise.all([first.stop('A'), other.stop('A')])).sort()).toEqual([false, true])
  expect(logs()).toHaveLength(1)
})

test('a transient confirmation read failure after a committed start does not undo it', async () => {
  const { open, adapter, disk } = vault()
  const view = await open()
  const { write, read } = adapter
  adapter.write = async (file, data) => {
    await write(file, data)
    adapter.read = async name => {
      adapter.read = read
      if (name === path) throw new Error('transient read failure')
      return read(name)
    }
    throw new Error('late failure')
  }
  expect(await view.start('A', 1)).toBe(true)
  expect(view.active()).toEqual([timer('A', 1)])
  expect((await open()).active()).toEqual(disk())
})

test('an edit keeps an unseen start, and only the edited timer can stop', async () => {
  const { open, disk, logs } = vault()
  const a = await open()
  await a.start('A', 1)
  const stale = await open()
  await stale.start('B', 2)
  const original = a.row('A')
  await a.change(original, { ...original, startTime: at(3) })
  expect(await stale.stop('A')).toBe(false)
  const edited = await open()
  expect(edited.active()).toEqual([timer('A', 3), timer('B', 2)])
  expect(await edited.stop('A')).toBe(true)
  expect(disk()).toEqual([timer('B', 2)])
  expect(logs()).toEqual([expect.objectContaining({ startTime: '09:03:00' })])
})

test('reset and resume keep other dates and cannot revive another stopped task', async () => {
  const { open, records, adapter } = vault()
  const a = await open()
  await a.start('A', 1)
  await a.start('B', 2)
  const otherDate = { ...yesterday, instanceId: 'A' }
  await adapter.write(path, JSON.stringify([...records(), otherDate]))
  const b = await open()
  await b.stop('B')
  await b.start('C', 3)
  const row = a.row('A')
  await a.change(row)
  expect(records()).toEqual([otherDate, expect.objectContaining({ instanceId: 'C' })])
  await a.change({ ...row, state: 'done' }, { ...row, startTime: at(4) })
  expect((await open()).active()).toEqual([timer('A', 4), timer('C', 3)])
  expect(records()).toContainEqual(otherDate)
  await expect(a.change(row)).rejects.toThrow()
  expect((await open()).active()).toEqual([timer('A', 4), timer('C', 3)])
})

test('slot and board moves keep the other A, and compensation targets the moved board', async () => {
  const { open, adapter, records } = vault()
  const other = { ...yesterday, instanceId: 'A' }
  await adapter.write(path, JSON.stringify([other, { ...legacy, instanceId: 'A' }]))
  const a = await open()
  const row = a.row('A')
  const service = a.runningTasksService
  await service.updateTimer(row, day, { slotKey: '12:00-16:00' })
  expect((await open()).row('A').slotKey).toBe('12:00-16:00')
  const move = (source: string, targetDate: string) =>
    service.moveRunningTaskToDateStrict({ ...timerSelector({ ...row, date: source }, source), targetDate })
  expect(await move(day, other.date)).toBe(0)
  const tomorrow = '2026-12-17'
  expect(await move(day, tomorrow)).toBe(1)
  expect(await a.stop('A')).toBe(false)
  expect(records()).toEqual([other, expect.objectContaining({ date: tomorrow, slotKey: '12:00-16:00' })])
  expect(await move(tomorrow, day)).toBe(1)
  expect(await (await open()).stop('A')).toBe(true)
  expect(records()).toEqual([other])
})

test('a stop whose write committed before rejection logs exactly once', async () => {
  const { open, adapter, logs, disk } = vault()
  const view = await open()
  await view.start('A', 1)
  const write = adapter.write
  adapter.write = async (file, data) => {
    await write(file, data)
    if (file === path) throw new Error('late failure')
  }
  expect(await view.stop('A')).toBe(true)
  expect(disk()).toEqual([])
  expect(logs()).toHaveLength(1)
})

test('a stale start cannot replace an active timer on the same board', async () => {
  const { open, disk } = vault()
  const stale = await open()
  await (await open()).start('A', 1)
  expect(await stale.start('A', 3)).toBe(false)
  expect(disk()).toEqual([timer('A', 1)])
  expect((await open()).active()).toEqual(disk())
})

test('an unconfirmed duplicate start removes only its exact timer once reads recover', async () => {
  const { open, adapter, records } = vault()
  const view = await open()
  const other = { ...yesterday, instanceId: 'A' }
  await adapter.write(path, JSON.stringify([other]))
  view.row('A').isDuplicate = true
  const { read, write } = adapter
  let failures = 0
  adapter.read = async file => {
    if (failures > 0) {
      failures--
      throw new Error('not yet readable')
    }
    return read(file)
  }
  adapter.write = async (file, data) => {
    await write(file, data)
    if (records().length > 1) {
      failures = 2
      throw new Error('late failure')
    }
  }
  expect(await view.start('A', 2)).toBe(false)
  expect(records()).toEqual([other])
})

test('an idle delete refuses a live timer on its own board and ignores another day', async () => {
  const { open, adapter, records } = vault()
  const view = await open()
  const other = { ...yesterday, instanceId: 'A' }
  const changed = { ...legacy, instanceId: 'A' }
  const selector = { ...timerSelector(view.row('A'), day), rejectChanged: true }
  await adapter.write(path, JSON.stringify([other]))
  await expect(view.runningTasksService.deleteByInstanceOrPathStrict(selector)).resolves.toBe(0)
  await adapter.write(path, JSON.stringify([changed, other]))
  await expect(view.runningTasksService.deleteByInstanceOrPathStrict(selector)).rejects.toThrow()
  expect(records()).toEqual([changed, other])
})

test.each(['dispose', 'read after removal', 'unreadable before removal', 'edited start'])(
  'stopping a restored timer in the chosen log folder (%s)', async mode => {
    const { plugin, adapter, open, disk, logs, monthly, seedNote } = vault()
    let disposed = false
    Object.assign(plugin.pathManager, {
      peekGroupFolderPath: () => 'LOGS',
      canVerify: () => !disposed,
      requireGroupFolderPath: async () => {
        if (disposed) throw new Error('Disposed')
        return 'LOGS'
      },
    })
    seedNote('Tasks/A.md', 'tc-task-A')
    const first = await open('Tasks/A.md')
    await first.start('A', 1)
    await first.start('B', 2)
    const view = await open('Tasks/A.md')
    const month = 'LOGS/2026-12-tasks.json'
    await adapter.write(month, JSON.stringify({ taskExecutions: {}, dailySummary: {} }))
    if (mode === 'edited start') {
      const row = view.row('A')
      await view.runningTasksService.updateTimer(row, day, { startTime: at(3).toISOString(), slotKey: row.slotKey })
      row.startTime = at(3)
    }
    const { read, write } = adapter
    let removed = false
    let faults = 0
    adapter.write = async (file, body) => {
      await write(file, body)
      if (file === path) {
        removed = true
        disposed = mode === 'dispose'
      }
    }
    adapter.read = async file => {
      if (file === month && (mode === 'unreadable before removal' || (removed && mode === 'read after removal'))) {
        faults++
        throw new Error('Cannot read monthly log')
      }
      return read(file)
    }
    const stopped = await view.stop('A')
    disposed = false
    adapter.read = read
    if (mode === 'unreadable before removal') {
      expect(faults).toBeGreaterThan(0)
      expect(stopped).toBe(false)
      expect(disk()).toEqual([timer('A', 1), timer('B', 2)])
      expect(logs()).toEqual([])
      return
    }
    expect(faults).toBe(0)
    expect(stopped).toBe(true)
    expect(disk()).toEqual([timer('B', 2)])
    expect(logs()).toHaveLength(1)
    await new ExecutionLogService(plugin).ensureReconciled()
    expect(await monthly()).toEqual([expect.objectContaining({ instanceId: 'A', stopTime: '09:05:00' })])
  },
)

test.each(['added ID', 'reused path', 'ambiguous', 'replaced', 'stale'])(
  'only the restored row can finish a timer without a matching note (%s)', async mode => {
    const { plugin, adapter, open, records, logs, seedNote, monthly } = vault()
    Object.assign(plugin.pathManager, {
      peekGroupFolderPath: () => 'LOGS',
      requireGroupFolderPath: async () => 'LOGS',
    })
    const file = 'Tasks/A.md'
    seedNote(file, 'tc-task-A')
    const saved: RunningTaskRecord = { ...legacy, taskPath: file, taskTitle: 'Original' }
    if (mode === 'reused path') Object.assign(saved, { taskId: 'tc-old', instanceId: 'A' })
    const others: RunningTaskRecord[] = [yesterday, { ...saved, instanceId: 'sibling', startTime: at(2).toISOString() }]
    if (mode === 'ambiguous') others.push(saved)
    await adapter.write(path, JSON.stringify([saved, ...others]))
    const { host, execution, row } = await open(file)
    const selected = row('A')
    const view = Object.assign(Object.create(TaskChuteView.prototype) as object, host, {
      taskExecutionService: execution,
      invalidateAiStartAttempt: jest.fn(),
      captureAiStop: () => jest.fn(),
      aiTaskLinkSync: { afterStopped: jest.fn() },
      aiTaskObsidianLinkCoordinator: { handleSourceStopped: jest.fn() },
    }) as unknown as TaskChuteView
    jest.setSystemTime(at(5))
    // A request for the note is not a click on this timer.
    await view.stopTaskTimersForRequest(file, undefined, undefined)
    expect(records()).toEqual([saved, ...others])
    if (mode === 'stale') host.taskInstances.splice(host.taskInstances.indexOf(selected), 1)
    if (mode === 'replaced') await adapter.write(path, JSON.stringify([{ ...saved, taskId: 'tc-task-A' }, ...others]))
    const before = records()
    await view['createTaskListRendererHost']().stopInstance(selected)
    if (mode !== 'added ID' && mode !== 'reused path') {
      expect(records()).toEqual(before)
      expect(logs()).toEqual([])
      return
    }
    expect(selected.task.file).toBeNull()
    expect(records()).toEqual(others)
    expect(logs()).toHaveLength(1)
    expect(logs()[0].taskId).toBe(saved.taskId)
    expect(logs()[0].taskTitle).toBe('Original')
    expect(host.saveTaskOrders).not.toHaveBeenCalled()
    await new ExecutionLogService(plugin).ensureReconciled()
    expect(await monthly()).toEqual([expect.objectContaining({ instanceId: 'A', startTime: '09:01:00', stopTime: '09:05:00' })])
  },
)

test.each(['copy while running', 'time again'])(
  'a copy of a restored timer stops independently (%s)', async mode => {
    const { plugin, adapter, open, records, logs, seedNote, monthly } = vault()
    Object.assign(plugin.pathManager, {
      peekGroupFolderPath: () => 'LOGS',
      requireGroupFolderPath: async () => 'LOGS',
    })
    seedNote(renamed, 'tc-new')
    const taskId = mode === 'time again' ? 'tc-old' : undefined
    const original = { ...legacy, taskPath: renamed, instanceId: 'A', taskId }
    await adapter.write(path, JSON.stringify([original, yesterday]))
    const { host, row, execution, start } = await open(renamed)
    const view = new TaskChuteView({ containerEl: document.createElement('div') } as unknown as WorkspaceLeaf, plugin)
    Object.assign(view, host, {
      taskExecutionService: execution, currentDate: at(0), generateInstanceId: () => 'copy',
      getCurrentDayState: () => ({ duplicatedInstances: [] }),
      ensureDayStateForCurrentDate: jest.fn(), persistDayState: jest.fn(),
    })
    const button = view['createTaskListRendererHost']()
    jest.setSystemTime(at(3))
    if (mode === 'time again') await button.stopInstance(row('A'))
    const remaining = mode === 'time again' ? [yesterday] : [original, yesterday]
    expect(records()).toEqual(remaining)
    await view['duplicateInstance'](row('A'), true)
    expect(await start('copy', 4)).toBe(true)
    expect(records()).toContainEqual(expect.objectContaining({ instanceId: 'copy', startTime: at(4).toISOString() }))
    jest.setSystemTime(at(6))
    await button.stopInstance(row('copy'))
    expect(records()).toEqual(remaining)
    const saved = logs().filter(entry => entry.instanceId === 'copy')
    expect(saved).toHaveLength(1)
    expect(saved[0].taskTitle).toBe('A')
    expect(saved[0].taskId).toBe(taskId)
    await new ExecutionLogService(plugin).ensureReconciled()
    expect((await monthly()).map(entry => entry.instanceId).sort()).toEqual(mode === 'time again' ? ['A', 'copy'] : ['copy'])
  },
)

test.each(['added ID', 'reused path', 'reset', 'resumed', 'other edit', 'same time restart'])(
  'only a confirmed edit on the restored timer changes the start it can stop (%s)', async mode => {
    const { plugin, adapter, open, records, monthly, seedNote } = vault()
    Object.assign(plugin.pathManager, {
      peekGroupFolderPath: () => 'LOGS',
      requireGroupFolderPath: async () => 'LOGS',
    })
    seedNote(renamed, 'tc-new')
    const saved = { ...legacy, taskPath: renamed, instanceId: 'A', taskId: mode === 'reused path' ? 'tc-old' : undefined }
    await adapter.write(path, JSON.stringify([saved, yesterday]))
    const { host, row, execution } = await open(renamed)
    const view = new TaskChuteView({ containerEl: document.createElement('div') } as unknown as WorkspaceLeaf, plugin)
    Object.assign(view, host, { taskExecutionService: execution, currentDate: at(0) })
    const selected = row('A')
    const stop = () => view['createTaskListRendererHost']().stopInstance(selected)
    const times = view.taskTimeController
    jest.setSystemTime(at(5))
    if (mode === 'reset') {
      expect(await times.resetTaskToIdle(selected)).toBe(true)
      await times.restoreTimer(selected, at(2))
    }
    if (mode === 'resumed') {
      await stop()
      await new ExecutionLogService(plugin).ensureReconciled()
      jest.setSystemTime(at(6))
      await times.resumeDone(selected)
      await new ExecutionLogService(plugin).ensureReconciled()
    }
    await times['updateRunningInstanceStartTime'](selected, '09:03')
    expect(records()).toContainEqual(expect.objectContaining({ instanceId: 'A', startTime: at(3).toISOString() }))
    if (mode === 'same time restart' || mode === 'other edit') {
      const peer = await open(renamed)
      const active = peer.row('A')
      if (mode === 'same time restart') {
        expect(await peer.runningTasksService.deleteByInstanceOrPathStrict(timerSelector(active, day))).toBe(1)
        await peer.runningTasksService.save([active], day, 'start')
      } else {
        await peer.runningTasksService.updateTimer(active, day, { startTime: at(4).toISOString(), slotKey: active.slotKey })
      }
      const before = records()
      await stop()
      expect(records()).toEqual(before)
      expect(await monthly()).toEqual([])
      return
    }
    jest.setSystemTime(at(7))
    await stop()
    expect(records()).toEqual([yesterday])
    await new ExecutionLogService(plugin).ensureReconciled()
    expect(await monthly()).toEqual([expect.objectContaining({ instanceId: 'A', startTime: '09:03:00', stopTime: '09:07:00' })])
    expect(host.saveTaskOrders).not.toHaveBeenCalled()
  },
)
