import { Notice } from 'obsidian'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { lateIds } from '@/services/observedRename'
import type { TaskInstance } from '@/types'
import { flush } from './aiRunTurnsHarness'
import { Obsidian } from './renamedNoteHarness'

let app: Obsidian
let path: string
let view: TaskChuteView
let old: TaskInstance
let actions: jest.SpyInstance

beforeEach(async () => {
  app = new Obsidian()
  path = app.humanTask('Write', 'tc-write')
  view = await app.openView()
  old = app.row(path)
  actions = jest.spyOn(view as unknown as { runTaskActions(row: TaskInstance): Promise<void> }, 'runTaskActions')
  jest.mocked(Notice).mockClear()
})

afterEach(() => {
  app.closeViews()
  jest.useRealTimers()
  jest.restoreAllMocks()
})

function notices() {
  return jest.mocked(Notice).mock.calls.map(([message]) => message)
}

async function expectOneRun() {
  await flush()
  expect({ state: app.row(path).state, timers: app.timers().length, notices: notices() })
    .toEqual({ state: 'running', timers: 1, notices: ['Started Write'] })
  expect(actions).toHaveBeenCalledTimes(1)
  const start = app.row(path).startTime!.toISOString()
  const timer = { instanceId: old.instanceId, taskPath: path, startTime: start }
  expect(app.timers()).toEqual([expect.objectContaining(timer)])
  await view.reloadTasksAndRestore()
  expect(app.row(path).state).toBe('running')
  expect(app.row(path).startTime!.toISOString()).toBe(start)
  app.wait(5)
  await app.stop(path)
  expect(app.timers()).toEqual([])
  expect(app.log()).toEqual([{ taskPath: path, taskTitle: 'Write', durationSec: 300 }])
}

test.each(['before', 'loading', 'restoring', 'before render', 'after render'])(
  'one human start and one log entry when pressed %s', async phase => {
    let start: Promise<void> | undefined
    let pressed: string | undefined
    function press() {
      pressed = new Date().toISOString()
      start = view.startInstance(old)
    }
    const load = view.loadTasks.bind(view)
    const restore = view.restoreRunningTaskState.bind(view)
    jest.spyOn(view, 'loadTasks').mockImplementationOnce(async options => {
      if (phase === 'loading') press()
      await load(options)
    })
    jest.spyOn(view, 'restoreRunningTaskState').mockImplementationOnce(async () => {
      if (phase === 'restoring') press()
      await restore()
      if (phase === 'before render') press()
    })
    if (phase === 'before') press()
    await view.reloadTasksAndRestore()
    if (phase === 'after render') press()
    expect(start).toBeDefined()
    await start
    expect(app.timers().map(timer => timer.startTime)).toEqual([pressed])
    await expectOneRun()
  },
)

test('a reload that reads before the timer write completes cannot undo the start', async () => {
  const adapter = app.vault.adapter
  const write = adapter.write
  let reloaded = false
  jest.spyOn(adapter, 'write').mockImplementation(async (file, text) => {
    if (!reloaded && file.endsWith('/running-task.json')) {
      reloaded = true
      await view.reloadTasksAndRestore()
      expect(app.row(path)).not.toBe(old)
    }
    await write(file, text)
  })
  await view.startInstance(old)
  expect(reloaded).toBe(true)
  await expectOneRun()
})

function pauseReload() {
  let restored!: () => void
  const ready = new Promise<void>(resolve => { restored = resolve })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const restore = view.restoreRunningTaskState.bind(view)
  jest.spyOn(view, 'restoreRunningTaskState').mockImplementationOnce(async () => {
    await restore()
    restored()
    await gate
  })
  const reload = view.reloadTasksAndRestore()
  async function finish() {
    release()
    await reload
  }
  return { ready, finish }
}

test.each(['removed', 'duplicate', 'other id', 'other file', 'other day', 'done', 'another run'])(
  'no start or actions after the row changes (%s)', async change => {
    const { ready, finish } = pauseReload()
    const start = view.startInstance(old)
    await ready
    const row = app.row(path)
    expect(row).not.toBe(old)
    switch (change) {
      case 'removed': view.taskInstances = []; break
      case 'duplicate': row.instanceId += '_copy'; row.isDuplicate = true; break
      case 'other id': row.task.taskId = 'tc-other'; break
      case 'other file':
        app.vault.renameOutside(path, 'Moved.md')
        row.task.file = app.vault.note(path, { taskId: 'tc-write' })
        break
      case 'other day': row.date = '2026-12-17'; break
      case 'done': row.state = 'done'; break
      case 'another run': row.state = 'running'; row.startTime = new Date(Date.now() + 1000); break
    }
    const state = row.state
    await finish()
    await start
    expect(row.state).toBe(state)
    expect(app.timers()).toEqual([])
    expect(notices()).toEqual(['Failed to start task'])
    expect(actions).not.toHaveBeenCalled()
  },
)

test('two presses during a reload start only once', async () => {
  const { finish } = pauseReload()
  const first = view.startInstance(old)
  const second = view.startInstance(old)
  await finish()
  await Promise.all([first, second])
  await expectOneRun()
})

test('stop while waiting keeps the execution and cancels the start actions', async () => {
  const { finish } = pauseReload()
  const start = view.startInstance(old)
  await flush()
  app.wait(2)
  const stop = view.stopInstance(old)
  await finish()
  await Promise.all([start, stop])
  expect(app.row(path).state).toBe('done')
  expect(app.timers()).toEqual([])
  expect(app.log()).toEqual([{ taskPath: path, taskTitle: 'Write', durationSec: 120 }])
  expect(actions).not.toHaveBeenCalled()
  expect(notices()).not.toContain('Started Write')
})

test('after five seconds a stalled restore leaves the saved timer running even after release', async () => {
  jest.useFakeTimers({ now: new Date() })
  const { ready, finish } = pauseReload()
  await ready
  const pressed = new Date().toISOString()
  const start = view.startInstance(old)
  await jest.advanceTimersByTimeAsync(4999)
  expect(app.timers().map(timer => timer.startTime)).toEqual([pressed])
  expect(notices()).toEqual([])
  await jest.advanceTimersByTimeAsync(1)
  await start
  expect(notices()).toEqual(['Started Write'])
  await finish()
  expect(app.row(path).state).toBe('running')
  expect(app.timers().map(timer => timer.startTime)).toEqual([pressed])
  expect(actions).toHaveBeenCalledTimes(1)
})

test.each(['eight seconds', 'never', 'error'])('the timer starts at the press when loading takes %s', async delay => {
  jest.useFakeTimers({ now: new Date() })
  const load = view.loadTasks.bind(view)
  jest.spyOn(view, 'loadTasks').mockImplementationOnce(async options => {
    if (delay === 'never') return new Promise<void>(() => undefined)
    await new Promise(resolve => setTimeout(resolve, delay === 'error' ? 2000 : 8000))
    if (delay === 'error') throw new Error('read failed')
    await load(options)
  })
  const reload = view.reloadTasksAndRestore().catch((error: Error) => error.message)
  const pressed = new Date().toISOString()
  const start = view.startInstance(old)
  await jest.advanceTimersByTimeAsync(0)
  expect(app.timers().map(timer => timer.startTime)).toEqual([pressed])
  expect(notices()).toEqual([])
  await jest.advanceTimersByTimeAsync(5000)
  await start
  expect(notices()).toEqual(['Started Write'])
  if (delay !== 'never') {
    await jest.advanceTimersByTimeAsync(3000)
    expect(await reload).toBe(delay === 'error' ? 'read failed' : undefined)
    await view.reloadTasksAndRestore()
  }
  expect(app.timers().map(timer => timer.startTime)).toEqual([pressed])
  expect(app.row(path).state).toBe('running')
  expect(actions).toHaveBeenCalledTimes(1)
})

test('a stale button cannot write a timer for a row already gone', async () => {
  await view.reloadTasksAndRestore()
  view.taskInstances = []
  const save = jest.spyOn(view, 'saveRunningTasksState')
  await view.startInstance(old)
  expect(save).not.toHaveBeenCalled()
  expect(notices()).toEqual(['Failed to start task'])
  expect(actions).not.toHaveBeenCalled()
})

test.each(['stop', 'start'])('a newer %s on the replacement row wins while waiting', async operation => {
  const { ready, finish } = pauseReload()
  const first = view.startInstance(old)
  await ready
  const current = app.row(path)
  expect(current).not.toBe(old)
  const next = operation === 'stop' ? view.stopInstance(current) : view.startInstance(current)
  await finish()
  await Promise.all([first, next])
  if (operation === 'start') await expectOneRun()
  else {
    expect(app.timers()).toEqual([])
    expect(notices()).not.toContain('Started Write')
    expect(actions).not.toHaveBeenCalled()
  }
})

test('a replacement during the timer write gets neither the timer nor the success notice', async () => {
  const adapter = app.vault.adapter
  const write = adapter.write
  jest.spyOn(adapter, 'write').mockImplementationOnce(async (file, text) => {
    expect(file).toMatch(/running-task\.json$/)
    app.vault.renameOutside(path, 'Moved.md')
    app.humanTask('Write', 'tc-other')
    await view.reloadTasksAndRestore()
    await write(file, text)
  })
  await view.startInstance(old)
  expect(app.row(path).task.taskId).toBe('tc-other')
  expect(app.row(path).state).toBe('idle')
  expect(app.timers()).toEqual([])
  expect(notices()).toEqual(['Failed to start task'])
  expect(actions).not.toHaveBeenCalled()
})

test.each([true, false])('an initially unnumbered note acquired its ID here: %s', async assigned => {
  app.vault.note(path, { tags: ['task'], target_date: app.today })
  await view.reloadTasksAndRestore()
  old = app.row(path)
  expect(old.task.taskId).toBeUndefined()
  const file = app.vault.note(path, { tags: ['task'], target_date: app.today, taskId: 'tc-write' })
  if (assigned) lateIds.set(file, 'tc-write')
  await view.reloadTasksAndRestore()
  expect(app.row(path).task.taskId).toBe('tc-write')
  await view.startInstance(old)
  if (assigned) await expectOneRun()
  else {
    expect(app.timers()).toEqual([])
    expect(notices()).toEqual(['Failed to start task'])
    expect(actions).not.toHaveBeenCalled()
  }
})

test.each([0, 8000])('a reload that missed the write restores the saved timer after %i ms', async delay => {
  jest.useFakeTimers({ now: new Date() })
  const adapter = app.vault.adapter
  const write = adapter.write
  let written!: () => void
  const saved = new Promise<void>(resolve => { written = resolve })
  let reload!: ReturnType<typeof pauseReload>
  jest.spyOn(adapter, 'write').mockImplementationOnce(async (file, text) => {
    reload = pauseReload()
    await reload.ready
    await write(file, text)
    written()
  })
  const pressed = new Date().toISOString()
  const start = view.startInstance(old)
  await saved
  expect(app.row(path)).not.toBe(old)
  expect(app.row(path).state).toBe('idle')
  await jest.advanceTimersByTimeAsync(delay)
  expect(app.timers().map(timer => timer.startTime)).toEqual([pressed])
  expect(notices()).toEqual(delay ? ['Started Write'] : [])
  await reload.finish()
  await start
  await jest.advanceTimersByTimeAsync(0)
  expect(notices()).toEqual(['Started Write'])
  expect(app.row(path).state).toBe('running')
  expect(app.timers().map(timer => timer.startTime)).toEqual([pressed])
  expect(actions).toHaveBeenCalledTimes(1)
})

test('the visible button starts while the loader has emptied the list to read the log', async () => {
  const log = 'TaskChute/Log/2026-12-tasks.json'
  app.vault.put(log, '{}')
  const { vault } = app.vault.app
  const read = vault.read.bind(vault)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  jest.spyOn(vault, 'read').mockImplementation(async file => {
    if (file.path === log && !view.taskInstances.length) await gate
    return read(file)
  })
  const reload = view.reloadTasksAndRestore()
  await flush()
  expect(view.taskInstances).toHaveLength(0)
  const pressed = new Date().toISOString()
  const start = view.startInstance(old)
  await flush()
  expect(app.timers().map(timer => timer.startTime)).toEqual([pressed])
  release()
  await reload
  await start
  await expectOneRun()
})

test('a stop followed by a new start on the reloaded row keeps both the stop record and the new timer', async () => {
  const { ready, finish } = pauseReload()
  const first = view.startInstance(old)
  await ready
  const current = app.row(path)
  expect(current.state).toBe('running')
  app.wait(3)
  await view.stopInstance(current)
  app.wait(1)
  const pressed = new Date().toISOString()
  const next = view.startInstance(current)
  await finish()
  await Promise.all([first, next])
  expect(app.log()).toEqual([{ taskPath: path, taskTitle: 'Write', durationSec: 180 }])
  expect(app.timers().map(timer => timer.startTime)).toEqual([pressed])
  expect(actions).toHaveBeenCalledTimes(1)
  expect(notices().filter(text => text === 'Started Write')).toHaveLength(1)
})
