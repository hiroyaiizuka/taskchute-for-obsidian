import { RunningTasksService, type RunningTaskRecord } from '@/features/core/services/RunningTasksService'
import { TaskExecutionService, calculateCrossDayDuration, type TaskExecutionHost } from '@/features/core/services/TaskExecutionService'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import { SectionConfigService } from '@/services/SectionConfigService'
import type { TaskInstance } from '@/types'
import { createPluginStub, seedVaultFile } from '@tests/execution/logTestUtils'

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
    if (file === path) {
      seedVaultFile(store, abstractStore, file, data)
      writes.push(disk())
    }
  }
  const logs = () => [...deltaStore].filter(([file]) => file.endsWith('.jsonl'))
    .flatMap(([, data]) => data.trim().split('\n').map(line => JSON.parse(line).payload))

  async function open() {
    const rows = ['A', 'B', 'C'].map((id): TaskInstance => ({
      instanceId: id, date: day, state: 'idle', slotKey: 'none',
      task: { path: id + '.md', name: id, taskId: 'tc-task-' + id, file: null, frontmatter: {} },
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
        async saveTaskLog(inst, duration) {
          stages.push(disk())
          await log.saveTaskLog(inst, duration)
          stages.push(disk())
        },
      },
    }
    const execution = new TaskExecutionService(host)
    const row = (id: string) => rows.find(r => r.instanceId === id)!
    return {
      active, stages, row, save: () => host.saveRunningTasksState(),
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
  return { open, records, disk, logs, writes, adapter }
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
  expect(await view.stop('A')).toBe(true)
  expect(records()).toEqual(count === 1 ? others : [...matches, ...others])
})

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
    expect(await view.stop('B')).toBe(true)
    expect(view.row('B').state).toBe('done')
    expect(logs()).toEqual([expect.objectContaining({ instanceId: 'B' })])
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
    expect(await view.stop('A')).toBe(true)
    expect(view.row('A').state).toBe('done')
    expect(logs()).toEqual([expect.objectContaining({ instanceId: 'A' })])
    const expected = [timer('B', 2)]
    if (failure === 'other timer') expected.push(timer('C', 6))
    if (failure === 'new start') expected.unshift(timer('A', 6))
    if (failure === 'permanent' || failure === 'unreadable') expected.unshift(timer('A', 1))
    expect(disk()).toEqual(expected)
    expect((await open()).active()).toEqual(expected)
    expect(attempts).toBe(failure === 'new start' || failure === 'unreadable' ? 1 : 2)
  },
)
