import { TFile } from 'obsidian'
import { retirePreviousReleaseAiTaskRuntime } from '@/features/ai-task/registerProcessCleanup'
import { pendingV2TimerHandoff } from '@/features/ai-task/services/AiTaskRuntimeLease'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'
import type { TaskChutePluginLike } from '@/types'
import { loadV2Bundle, makeRuntime } from './managerHandoffHarness'

const group = 'Example/TaskChute'
const folder = group + '/Log'
const path = folder + '/running-task.json'

async function setup(options: {
  inherited?: boolean
  configured?: boolean
  parallel?: boolean
  bothLogs?: boolean
  taskFolder?: string
  oldGroup?: string
} = {}) {
  const bundle = loadV2Bundle()
  const { app, deps, note, start } = makeRuntime('codex')
  if (options.oldGroup) {
    Object.assign(deps.logWriter, { deps: { pathManager: { getAiLogsPath: () => options.oldGroup + '/AI/Logs' } } })
  }
  const manager = new bundle.AiTaskManager(deps)
  async function reserve(name: string) {
    const file = note(`${options.taskFolder ?? group + '/Task'}/${name}`, 'codex')
    const prepared = await manager.prepareRun(file, { mode: 'terminal' })
    const token = manager.reserveTaskStart(file.path)
    const row = {
      taskTitle: name, taskPath: file.path, instanceId: name + '-1',
      date: '2026-07-17', startTime: new Date().toISOString(),
    }
    return {
      row,
      reject: () => expect(manager.startPreparedRun(prepared, { instanceId: row.instanceId }, token))
        .rejects.toMatchObject({ name: 'AiTaskManagerDisposedError' }),
      rejectCopy: () => expect(manager.startPreparedRun(prepared, { instanceId: row.instanceId }, { ...token }))
        .rejects.toMatchObject({ name: 'AiTaskManagerDisposedError' }),
      release: () => manager.releaseTaskStartReservation(token),
    }
  }
  const a = await reserve('A')
  const b = options.parallel ? await reserve('B') : undefined
  const keep = { ...a.row, taskPath: 'Other.md', instanceId: 'other' }
  let raw = JSON.stringify([a.row, ...(b ? [b.row] : [])])
  const original = jest.fn<Promise<string>, [string, ...unknown[]]>(async () => raw)
  const proto = { read: original }
  const adapter = Object.assign(Object.create(proto) as typeof proto, {
    exists: jest.fn(async (file: string) => file === path),
    write: jest.fn(async (_file: string, data: string) => { raw = data }),
  })
  if (!options.inherited) {
    Object.defineProperty(adapter, 'read', { value: original, configurable: true, writable: true })
  }
  const descriptor = Object.getOwnPropertyDescriptor(adapter, 'read')
  const knownFiles = new Set([path])
  if (options.bothLogs) knownFiles.add(group + '/Logs/running-task.json')
  Object.assign(app.vault, {
    adapter,
    getAbstractFileByPath: (file: string) => knownFiles.has(file) ? Object.assign(new TFile(), { path: file }) : null,
  })
  bundle.lease.retainAiTaskManager(app, manager)
  bundle.lease.scheduleAiTaskManagerHotReloadHandoff(manager)
  retirePreviousReleaseAiTaskRuntime(app)
  const plugin = { app, pathManager: { getLogDataPath: () => folder } } as unknown as TaskChutePluginLike
  if (options.configured) pendingV2TimerHandoff(app)?.queued(new RunningTasksService(plugin))
  expect(adapter.read).toBe(original)
  return {
    a, b, app, manager, plugin, start, original, proto, adapter, keep, descriptor, knownFiles,
    store: (rows: unknown[]) => { raw = JSON.stringify(rows) },
    data: () => JSON.parse(raw) as unknown[],
    cleanup() {
      a.release()
      b?.release()
      bundle.lease.forgetRetainedAiTaskManager(manager)
    },
  }
}

describe('a released v2 view reading its rollback file', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    jest.setSystemTime(new Date(2026, 6, 17, 10))
  })
  afterEach(() => { jest.useRealTimers() })

  test('a second bundle shares the pending repair queue with a stop before licensing', async () => {
    const fixture = await setup({ configured: true, oldGroup: group })
    const { a, app, plugin, adapter, keep } = fixture
    let finish!: () => void
    const writing = new Promise<void>((resolve) => { finish = resolve })
    try {
      await jest.advanceTimersByTimeAsync(2000)
      let service!: RunningTasksService
      jest.isolateModules(() => {
        const lease = jest.requireActual<typeof import('@/features/ai-task/services/AiTaskRuntimeLease')>(
          '@/features/ai-task/services/AiTaskRuntimeLease',
        )
        const next = jest.requireActual<typeof import('@/features/core/services/RunningTasksService')>(
          '@/features/core/services/RunningTasksService',
        )
        expect(lease.pendingV2TimerHandoff).not.toBe(pendingV2TimerHandoff)
        expect(next.RunningTasksService).not.toBe(RunningTasksService)
        expect(lease.retireLegacyRetainedAiTaskManager(app)).toBe(false)
        expect(lease.pendingV2TimerHandoff(app)).toBe(pendingV2TimerHandoff(app))
        service = new next.RunningTasksService(plugin, () => lease.pendingV2TimerHandoff(app))
      })
      fixture.store([a.row, keep])
      await a.reject()
      await adapter.read(path)
      fixture.store([])
      const write = adapter.write.getMockImplementation()!
      adapter.write.mockImplementationOnce(async (...args) => { await writing; await write(...args) })
      a.release()
      await jest.advanceTimersByTimeAsync(0)
      expect(adapter.write).toHaveBeenCalledTimes(1)
      const stopped = service.deleteByInstanceOrPathStrict({ instanceId: keep.instanceId })
      await jest.advanceTimersByTimeAsync(0)
      finish()
      expect(await stopped).toBe(1)
      await jest.advanceTimersByTimeAsync(0)
      expect(fixture.data()).toEqual([])
    } finally { finish(); fixture.cleanup() }
  })

  test.each(['move', 'rename', 'stop'])('does not undo an external %s on another day', async (action) => {
    const fixture = await setup({ configured: true, oldGroup: group })
    const { a, adapter, keep } = fixture
    try {
      const b = { ...keep, startTime: '2026-07-15T12:00:00.000Z', date: '2026-07-15' }
      fixture.store([a.row, b])
      await a.reject()
      await adapter.read(path)
      // Another process commits after v2 deletes A but before it saves today.
      const latest = action === 'stop' ? [] : [action === 'move'
        ? { ...b, date: '2026-07-14' } : { ...b, taskPath: 'Renamed.md' }]
      fixture.store(latest)
      await adapter.read(path)
      a.release()
      await jest.advanceTimersByTimeAsync(0)
      expect(fixture.data()).toEqual(latest)
      expect(adapter.write).not.toHaveBeenCalled()
    } finally { fixture.cleanup() }
  })

  test.each([true, false])('keeps the later B generation when A was stopped before midnight (restart first=%s)', async (restartFirst) => {
    jest.setSystemTime(new Date(2026, 6, 17, 23, 59, 57))
    const fixture = await setup({ oldGroup: group })
    const { a, app, adapter, original, keep } = fixture
    try {
      const earlier = { ...keep, startTime: new Date(Date.now() - 2000).toISOString() }
      const later = { ...keep, startTime: new Date(Date.now() - 1000).toISOString() }
      const tomorrow = { ...keep, instanceId: 'other-day', date: '2026-07-18' }
      fixture.store([restartFirst ? later : earlier])
      pendingV2TimerHandoff(app)?.beginStorageSetup(10_000)
      const refusal = a.reject()
      await jest.advanceTimersByTimeAsync(10_600)
      await refusal
      expect(adapter.read).toBe(original)
      // An old view can return the previous generation. A different writer
      // can also have already committed the later one under that same ID.
      fixture.store([restartFirst ? earlier : later, tomorrow])
      a.release()
      await jest.advanceTimersByTimeAsync(0)
      expect(fixture.data()).toEqual(expect.arrayContaining([later, tomorrow]))
      expect(fixture.data()).toHaveLength(2)
    } finally { fixture.cleanup() }
  })

  test('the stale board must not remove a different generation of the reserved ID', async () => {
    const fixture = await setup({ configured: true, oldGroup: group })
    const { a, adapter } = fixture
    try {
      await a.reject()
      await adapter.read(path)
      const other = { ...a.row, startTime: new Date(Date.now() - 1000).toISOString() }
      fixture.store([other])
      a.release()
      await jest.advanceTimersByTimeAsync(0)
      expect(fixture.data()).toEqual([other])
      expect(adapter.write).not.toHaveBeenCalled()
    } finally { fixture.cleanup() }
  })

  test('a queued stop commits before rollback even if settings outlive the lease', async () => {
    const fixture = await setup({ oldGroup: group })
    const { a, app, adapter, original, keep } = fixture
    let stop!: () => void
    const stopping = new Promise<void>((resolve) => { stop = resolve })
    try {
      fixture.store([keep])
      pendingV2TimerHandoff(app)?.beginStorageSetup(10_000)
      const oldView = a.reject().then(async () => {
        // The old bundle queues both reads after the already accepted stop.
        await stopping
        await adapter.read(path)
        await adapter.read(path)
        fixture.store([keep])
        a.release()
      })
      await jest.advanceTimersByTimeAsync(500)
      fixture.store([])
      stop()
      await jest.advanceTimersByTimeAsync(10_100)
      await oldView
      expect(adapter.read).toBe(original)
      expect(fixture.data()).toEqual([])
    } finally { stop(); fixture.cleanup() }
  })

  test('a timer moved off the replaced day is not copied back by its stale row', async () => {
    const fixture = await setup({ configured: true, oldGroup: group })
    const { a, adapter, keep } = fixture
    try {
      const moved = { ...keep, date: '2026-07-18' }
      fixture.store([a.row, keep])
      await a.reject()
      await adapter.read(path)
      fixture.store([moved])
      await adapter.read(path)
      fixture.store([moved, keep])
      a.release()
      await jest.advanceTimersByTimeAsync(0)
      expect(fixture.data()).toEqual([moved])
    } finally { fixture.cleanup() }
  })

  test.each([group, undefined])('the new Log setting cannot identify v2 when both Log and Logs have a board (writer=%s)', async (oldGroup) => {
    const fixture = await setup({ configured: true, oldGroup, bothLogs: true })
    const { a, adapter, original } = fixture
    try {
      const earlier = { ...a.row, startTime: new Date(Date.now() - 120_000).toISOString() }
      fixture.store([earlier])
      await a.reject()
      a.release()
      await jest.advanceTimersByTimeAsync(0)
      expect(fixture.data()).toEqual([earlier])
      expect(original).not.toHaveBeenCalled()
      expect(adapter.write).not.toHaveBeenCalled()
    } finally { fixture.cleanup() }
  })

  test.each(['settings', 'pending read'])('cannot reinstall a reader past the original deadline (%s)', async (phase) => {
    const fixture = await setup({ configured: phase === 'pending read', oldGroup: group })
    const { a, app, manager, adapter, original, start } = fixture
    let finish!: () => void
    const read = new Promise<void>((resolve) => { finish = resolve })
    try {
      if (phase === 'settings') pendingV2TimerHandoff(app)?.beginStorageSetup(10_000)
      else original.mockImplementationOnce(async () => { await read; return JSON.stringify([a.row]) })
      const refusal = a.reject()
      await jest.advanceTimersByTimeAsync(10_000)
      expect(manager.isDisposed()).toBe(true)
      finish()
      await refusal
      await jest.advanceTimersByTimeAsync(12_000)
      const probe = Promise.resolve(JSON.stringify([a.row]))
      const then = jest.spyOn(probe, 'then')
      original.mockReturnValueOnce(probe)
      expect(adapter.read(path)).toBe(probe)
      expect(then).not.toHaveBeenCalled()
      expect(adapter.read).toBe(original)
      expect(start).not.toHaveBeenCalled()
    } finally { finish(); fixture.cleanup() }
  })

  test('a copied token or release before refusal cannot install an observer', async () => {
    const fixture = await setup({ configured: true })
    const { a, adapter, original } = fixture
    try {
      await a.rejectCopy()
      expect(adapter.read).toBe(original)
      const pending = a.reject()
      a.release()
      await pending
      expect(adapter.read).toBe(original)
    } finally { fixture.cleanup() }
  })

  test('a different generation of the same instance cannot supply the board', async () => {
    const fixture = await setup({ configured: true })
    const { a, adapter, keep } = fixture
    try {
      await a.reject()
      fixture.store([{ ...a.row, startTime: new Date(Date.now() - 1).toISOString() }, keep])
      await adapter.read(path)
      fixture.store([])
      a.release()
      await jest.advanceTimersByTimeAsync(0)
      expect(adapter.write).not.toHaveBeenCalled()
    } finally { fixture.cleanup() }
  })

  test.each(['Elsewhere/TaskChute', 'Other/TaskChute/Tasks/Archive/TaskChute'])(
    'uses the old log root even when the task belongs to %s', async (other) => {
      const fixture = await setup({ oldGroup: group, taskFolder: other + '/Tasks' })
      const { a, adapter, original, knownFiles, keep } = fixture
      try {
        const decoy = other.split('/Tasks/')[0] + '/Log/running-task.json'
        knownFiles.add(decoy)
        await a.reject()
        const unrelated = Promise.resolve(JSON.stringify([a.row]))
        const then = jest.spyOn(unrelated, 'then')
        original.mockReturnValueOnce(unrelated)
        expect(adapter.read(decoy)).toBe(unrelated)
        expect(then).not.toHaveBeenCalled()
        fixture.store([a.row, keep])
        await adapter.read(path)
        fixture.store([])
        a.release()
        await jest.advanceTimersByTimeAsync(0)
        expect(adapter.write).toHaveBeenCalledTimes(1)
        expect(adapter.write).toHaveBeenCalledWith(path, expect.any(String))
        expect(fixture.data()).toEqual([keep])
      } finally { fixture.cleanup() }
    },
  )

  test.each([
    { taskFolder: group + '/Tasks/Archive/TaskChute/Tasks' },
    { oldGroup: 'Unknown/Logs' },
    { oldGroup: 'Another/TaskChute', configured: true },
  ])('does not guess an ambiguous or conflicting old log group (%j)', async (options) => {
    const fixture = await setup(options)
    const { a, adapter, original, keep } = fixture
    try {
      await a.reject()
      expect(original).not.toHaveBeenCalled()
      expect(adapter.read).toBe(original)
      fixture.store([a.row, keep])
      await adapter.read(path)
      fixture.store([])
      a.release()
      await jest.advanceTimersByTimeAsync(0)
      expect(original).toHaveBeenCalledTimes(1)
      expect(adapter.write).not.toHaveBeenCalled()
    } finally { fixture.cleanup() }
  })

  test.each([true, false])('preserves the read contract and restores the descriptor (inherited=%s)', async (inherited) => {
    const fixture = await setup({ inherited })
    const { a, adapter, original, proto, descriptor, keep, start } = fixture
    try {
      const write = adapter.write
      await a.reject()
      expect(adapter.read).not.toBe(original)
      expect(proto.read).toBe(original)
      expect(adapter.write).toBe(write)
      const unrelated = Promise.resolve('unrelated')
      const then = jest.spyOn(unrelated, 'then')
      original.mockReturnValueOnce(unrelated)
      const receiver = {}
      expect(adapter.read.call(receiver, 'Notes/text.md', 1, receiver)).toBe(unrelated)
      expect(original.mock.contexts[0]).toBe(receiver)
      expect(original).toHaveBeenCalledWith('Notes/text.md', 1, receiver)
      expect(then).not.toHaveBeenCalled()
      const failure = new Error('read failed')
      original.mockImplementationOnce(() => { throw failure })
      expect(() => adapter.read(path)).toThrow(failure)
      const failed = Promise.reject<string>(failure)
      original.mockReturnValueOnce(failed)
      expect(adapter.read(path)).toBe(failed)
      await expect(failed).rejects.toBe(failure)
      const committed = Promise.resolve(JSON.stringify([a.row, keep]))
      original.mockReturnValueOnce(committed)
      expect(adapter.read(path)).toBe(committed)
      await committed
      fixture.store([])
      a.release()
      expect(Object.getOwnPropertyDescriptor(adapter, 'read')).toEqual(descriptor)
      expect(adapter.read).toBe(original)
      await jest.advanceTimersByTimeAsync(0)
      expect(fixture.data()).toEqual([keep])
      expect(start).not.toHaveBeenCalled()
    } finally { fixture.cleanup() }
  })

  test('keeps one observer until the last overlapping rollback ends', async () => {
    const fixture = await setup({ parallel: true, configured: true })
    const { a, b, original, adapter, keep } = fixture
    try {
      if (!b) throw new Error('Expected second reservation')
      await a.reject()
      const read = adapter.read
      expect(read).not.toBe(original)
      await b.reject()
      expect(adapter.read).toBe(read)
      a.release()
      await jest.advanceTimersByTimeAsync(0)
      expect(adapter.read).toBe(read)
      fixture.store([b.row, keep])
      await adapter.read(path)
      fixture.store([])
      b.release()
      await jest.advanceTimersByTimeAsync(0)
      expect(adapter.read).toBe(original)
      expect(fixture.data()).toEqual([keep])
    } finally { fixture.cleanup() }
  })

  test.each(['late read', 'replaced', 'expired'])('detaches without affecting another reader (%s)', async (event) => {
    const fixture = await setup()
    const { a, adapter, original, keep } = fixture
    try {
      await a.reject()
      const read = adapter.read
      expect(read).not.toBe(original)
      let finish!: (value: string) => void
      const pending = new Promise<string>((resolve) => { finish = resolve })
      original.mockReturnValueOnce(pending)
      expect(adapter.read(path)).toBe(pending)
      const replacement = jest.fn((file: string) => read.call(adapter, file))
      if (event === 'replaced') {
        adapter.read = replacement
        const bypass = Promise.resolve('ignored')
        const then = jest.spyOn(bypass, 'then')
        original.mockReturnValueOnce(bypass)
        expect(adapter.read(path)).toBe(bypass)
        expect(then).not.toHaveBeenCalled()
      }
      if (event === 'expired') {
        await jest.advanceTimersByTimeAsync(10_000)
        expect(adapter.read).toBe(original)
      }
      a.release()
      expect(adapter.read).toBe(event === 'replaced' ? replacement : original)
      const later = Promise.resolve(JSON.stringify([a.row, keep]))
      const then = jest.spyOn(later, 'then')
      original.mockReturnValueOnce(later)
      expect(read.call(adapter, path)).toBe(later)
      expect(then).not.toHaveBeenCalled()
      finish(JSON.stringify([a.row, keep]))
      await jest.advanceTimersByTimeAsync(0)
      expect(adapter.write).not.toHaveBeenCalled()
    } finally { fixture.cleanup() }
  })

  test.each(['wrong path', 'wrong task', 'wrong ID', 'newer', 'invalid', 'ambiguous', 'unreadable'])(
    'never adopts an unverified rollback file (%s)', async (kind) => {
      const fixture = await setup()
      const { a, adapter, original, knownFiles, keep } = fixture
      try {
        if (kind === 'ambiguous') knownFiles.add(group + '/Logs/running-task.json')
        await a.reject()
        const row = { ...a.row }
        if (kind === 'wrong task') row.taskPath = 'Another.md'
        if (kind === 'wrong ID') row.instanceId = 'sibling'
        if (kind === 'newer') row.startTime = new Date(Date.now() + 1).toISOString()
        const value = Promise.resolve(kind === 'invalid' ? '{' : JSON.stringify([row, keep]))
        const then = jest.spyOn(value, 'then')
        original.mockReturnValueOnce(value)
        const result = adapter.read(kind === 'wrong path' ? 'Elsewhere/TaskChute/Log/running-task.json' : path)
        if (kind === 'wrong path' || kind === 'ambiguous') expect(then).not.toHaveBeenCalled()
        await result
        fixture.store(kind === 'unreadable' ? [{}] : [])
        a.release()
        await jest.advanceTimersByTimeAsync(0)
        expect(adapter.read).toBe(original)
        expect(adapter.write).not.toHaveBeenCalled()
      } finally { fixture.cleanup() }
    },
  )
})
