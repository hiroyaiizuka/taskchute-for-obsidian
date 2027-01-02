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

test.each(['before load', 'loading', 'before restore', 'restored'])(
  'switching to another day while %s keeps the saved timer running on its day', async phase => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const load = view.loadTasks.bind(view)
    const restore = view.restoreRunningTaskState.bind(view)
    if (phase === 'before load') {
      jest.spyOn(view, 'loadTasks').mockImplementationOnce(async options => {
        await gate
        await load(options)
      })
    } else if (phase === 'loading') {
      const { vault } = app.vault.app
      const read = vault.read.bind(vault)
      let held = false
      jest.spyOn(vault, 'read').mockImplementation(async file => {
        if (!held && file.path === path) {
          held = true
          await gate
        }
        return read(file)
      })
    } else if (phase === 'before restore') {
      jest.spyOn(view, 'restoreRunningTaskState').mockImplementationOnce(async () => {
        await gate
        await restore()
      })
    } else {
      jest.spyOn(view, 'restoreRunningTaskState').mockImplementationOnce(async () => {
        await restore()
        await gate
      })
    }
    const reload = view.reloadTasksAndRestore()
    await flush()
    const pressed = new Date().toISOString()
    const start = view.startInstance(old)
    await flush()
    view.currentDate = new Date(2026, 11, 17)
    const switched = view.reloadTasksAndRestore({ runBoundaryCheck: true })
    release()
    await Promise.all([reload, switched, start])
    expect(app.timers().map(timer => timer.startTime)).toEqual([pressed])
    expect(notices()).toEqual(['Started Write'])
    expect(actions).toHaveBeenCalledTimes(1)
    view.currentDate = new Date(2026, 11, 16)
    await view.reloadTasksAndRestore()
    await expectOneRun()
  },
)

test.each([
  ['stop ai', 'restored'],
  ['ai exits', 'restored'],
  ['stop human', 'restored'],
  ['stop ai', 'before restore'],
  ['ai exits', 'before restore'],
  ['stop human', 'before restore'],
] as const)(
  'stopping or finishing a linked run (%s) during %s ends both timers with one AI process', async (ending, phase) => {
    const aiPath = app.linkedRoutine('Robot', 'tc-robot', 'Write')
    await view.reloadTasksAndRestore()
    old = app.row(path)
    const aiRow = app.row(aiPath)
    const adapter = app.vault.adapter
    const write = adapter.write
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let reload: Promise<void> | undefined
    const restore = view.restoreRunningTaskState.bind(view)
    jest.spyOn(adapter, 'write').mockImplementation(async (file, text) => {
      await write(file, text)
      if (!reload && file.endsWith('/running-task.json')) {
        jest.spyOn(view, 'restoreRunningTaskState').mockImplementationOnce(async () => {
          if (phase === 'before restore') await gate
          await restore()
          if (phase === 'restored') await gate
        })
        reload = view.reloadTasksAndRestore()
      }
    })
    const start = view.startInstance(aiRow)
    for (let i = 0; i < 4; i++) await flush()
    expect(app.children).toHaveLength(1)
    app.wait(1)
    const runningRow = (targetPath: string, fallback: TaskInstance) =>
      view.taskInstances.find(row => row.task.path === targetPath && row.state === 'running') ?? fallback
    let stop: Promise<void> | undefined
    if (ending === 'stop ai') {
      stop = view.stopInstance(runningRow(aiPath, aiRow))
      await flush()
      app.children[0].exit(null, 'SIGTERM')
    } else if (ending === 'stop human') {
      stop = view.stopInstance(runningRow(path, old))
      await flush()
    } else {
      app.children[0].onExit(0, null)
    }
    await flush()
    release()
    await Promise.all([reload, start, stop])
    if (app.children[0]?.killed.length) app.children[0].exit(null, 'SIGTERM')
    await flush()
    await view.reloadTasksAndRestore()
    expect(app.children).toHaveLength(1)
    expect(app.timers()).toEqual([])
    expect(
      view.taskInstances
        .map(row => `${row.task.name}${row.isDuplicate ? '(copy)' : ''}:${row.state}`)
        .sort(),
    ).toEqual(['Robot:done', 'Write:done'])
    expect(app.log().map(entry => entry.taskTitle).sort()).toEqual(['Robot', 'Write'])
  },
)

test('stopping a human task linked to an AI while its reload waits launches no AI', async () => {
  app.linkedRoutine('Robot', 'tc-robot', 'Write')
  await view.reloadTasksAndRestore()
  old = app.row(path)
  const { finish } = pauseReload()
  const start = view.startInstance(old)
  await flush()
  app.wait(1)
  const stop = view.stopInstance(old)
  await finish()
  await Promise.all([start, stop])
  await flush()
  expect(app.children).toHaveLength(0)
  expect(app.timers()).toEqual([])
  expect(view.taskInstances.map(row => `${row.task.name}:${row.state}`).sort()).toEqual([
    'Robot:idle',
    'Write:done',
  ])
  expect(app.log()).toEqual([{ taskPath: path, taskTitle: 'Write', durationSec: 60 }])
})

test.each(['vault index lags', 'vault read fails', 'adapter read fails'] as const)(
  'keeps the saved timer when %s during the reload', async failure => {
    const timersPath = 'TaskChute/Log/running-task.json'
    const { vault } = app.vault.app
    const adapter = app.vault.adapter
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const load = view.loadTasks.bind(view)
    jest.spyOn(view, 'loadTasks').mockImplementationOnce(async options => {
      await gate
      await load(options)
    })
    const reload = view.reloadTasksAndRestore()
    await flush()
    const pressed = new Date().toISOString()
    const start = view.startInstance(old)
    await flush()
    let active = true
    const findFile = vault.getAbstractFileByPath.bind(vault)
    const readVault = vault.read.bind(vault)
    const readAdapter = adapter.read
    if (failure === 'vault index lags') {
      jest.spyOn(vault, 'getAbstractFileByPath').mockImplementation(file =>
        active && file === timersPath ? null : findFile(file),
      )
    } else {
      jest.spyOn(vault, 'read').mockImplementation(async file => {
        if (active && file.path === timersPath) throw new Error('EBUSY')
        return readVault(file)
      })
      if (failure === 'adapter read fails') {
        jest.spyOn(adapter, 'read').mockImplementation(async file => {
          if (active && file === timersPath) throw new Error('EBUSY')
          return readAdapter(file)
        })
      }
    }
    release()
    await Promise.all([reload, start])
    active = false
    expect(app.timers().map(timer => timer.startTime)).toEqual([pressed])
    expect(notices()).toEqual(['Started Write'])
    expect(actions).toHaveBeenCalledTimes(1)
    await expectOneRun()
  },
)

test.each(['before load', 'restored'] as const)(
  'editing the start time while waiting (%s) still announces the start and runs actions and linked AI', async phase => {
    app.linkedRoutine('Robot', 'tc-robot', 'Write')
    await view.reloadTasksAndRestore()
    old = app.row(path)
    jest.mocked(Notice).mockClear()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const load = view.loadTasks.bind(view)
    const restore = view.restoreRunningTaskState.bind(view)
    if (phase === 'before load') {
      jest.spyOn(view, 'loadTasks').mockImplementationOnce(async options => {
        await gate
        await load(options)
      })
    } else {
      jest.spyOn(view, 'restoreRunningTaskState').mockImplementationOnce(async () => {
        await restore()
        await gate
      })
    }
    const reload = view.reloadTasksAndRestore()
    await flush()
    const start = view.startInstance(old)
    await flush()
    const shown = view.taskInstances.find(row => row.task.path === path && row.state === 'running') ?? old
    const edit = (view as unknown as {
      taskTimeController: { updateRunningInstanceStartTime(inst: TaskInstance, time: string): Promise<void> }
    }).taskTimeController.updateRunningInstanceStartTime(shown, '08:30')
    await edit
    release()
    await Promise.all([reload, start])
    await flush()
    expect(notices()).not.toContain('Failed to start task')
    expect(notices()).toContain('Started Write')
    expect(notices()).toContain('Updated start time for "Write"')
    expect(actions).toHaveBeenCalledTimes(1)
    expect(app.children).toHaveLength(1)
    const writeTimer = app.timers().find(timer => timer.instanceId === old.instanceId)
    expect(writeTimer?.startTime).toBe(new Date(2026, 11, 16, 8, 30, 0).toISOString())
  },
)

test.each(['before load', 'restored'] as const)(
  'deleting the task while waiting (%s) does not add a failure notice', async phase => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const load = view.loadTasks.bind(view)
    const restore = view.restoreRunningTaskState.bind(view)
    if (phase === 'before load') {
      jest.spyOn(view, 'loadTasks').mockImplementationOnce(async options => {
        await gate
        await load(options)
      })
    } else {
      jest.spyOn(view, 'restoreRunningTaskState').mockImplementationOnce(async () => {
        await restore()
        await gate
      })
    }
    const reload = view.reloadTasksAndRestore()
    await flush()
    const start = view.startInstance(old)
    await flush()
    const shown = view.taskInstances.find(row => row.task.path === path) ?? old
    const deletion = (view as unknown as { deleteTask(inst: TaskInstance): Promise<void> }).deleteTask(shown)
    await deletion
    release()
    await Promise.all([reload, start])
    expect(app.timers()).toEqual([])
    expect(notices()).toEqual(['Permanently deleted the task.'])
    expect(actions).not.toHaveBeenCalled()
  },
)

test.each(['done', 'running'] as const)(
  'pressing an idle duplicate mid-load starts it while its original row is %s', async siblingState => {
    const otherPath = app.humanTask('Other', 'tc-other')
    const copy = await app.duplicate(path)
    await app.play(path)
    if (siblingState === 'done') {
      app.wait(2)
      await app.stop(path)
    }
    await view.reloadTasksAndRestore()
    jest.mocked(Notice).mockClear()
    actions.mockClear()
    const idleCopy = view.taskInstances.find(row => row.instanceId === copy.instanceId)!
    const { vault } = app.vault.app
    const read = vault.read.bind(vault)
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let held = false
    jest.spyOn(vault, 'read').mockImplementation(async file => {
      if (!held && file.path === otherPath) {
        held = true
        await gate
      }
      return read(file)
    })
    const reload = view.reloadTasksAndRestore()
    await flush()
    expect(view.taskInstances.some(row => row.task.path === path)).toBe(true)
    expect(view.taskInstances.some(row => row.instanceId === idleCopy.instanceId)).toBe(true)
    const pressed = new Date().toISOString()
    const start = view.startInstance(idleCopy)
    await flush()
    release()
    await Promise.all([reload, start])
    expect(notices()).toEqual(['Started Write'])
    expect(actions).toHaveBeenCalledTimes(1)
    expect(app.timers().find(timer => timer.instanceId === idleCopy.instanceId)?.startTime).toBe(pressed)
    expect(view.taskInstances.find(row => row.instanceId === idleCopy.instanceId)?.state).toBe('running')
    expect(view.taskInstances.find(row => row.instanceId !== idleCopy.instanceId && row.task.path === path)?.state)
      .toBe(siblingState)
  },
)

test.each(['done', 'running'] as const)(
  'pressing an idle duplicate whose own note is still being read starts it while its original row is %s', async siblingState => {
    const copy = await app.duplicate(path)
    await app.play(path)
    if (siblingState === 'done') {
      app.wait(2)
      await app.stop(path)
    }
    await view.reloadTasksAndRestore()
    jest.mocked(Notice).mockClear()
    actions.mockClear()
    const idleCopy = view.taskInstances.find(row => row.instanceId === copy.instanceId)!
    const { vault } = app.vault.app
    const read = vault.read.bind(vault)
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let held = false
    jest.spyOn(vault, 'read').mockImplementation(async file => {
      if (!held && file.path === path) {
        held = true
        await gate
      }
      return read(file)
    })
    const reload = view.reloadTasksAndRestore()
    await flush()
    expect(held).toBe(true)
    expect(view.taskInstances.some(row => row.instanceId === idleCopy.instanceId)).toBe(false)
    const pressed = new Date().toISOString()
    const start = view.startInstance(idleCopy)
    await flush()
    release()
    await Promise.all([reload, start])
    expect(notices()).toEqual(['Started Write'])
    expect(actions).toHaveBeenCalledTimes(1)
    expect(app.timers().find(timer => timer.instanceId === idleCopy.instanceId)?.startTime).toBe(pressed)
    expect(view.taskInstances.find(row => row.instanceId === idleCopy.instanceId)?.state).toBe('running')
    expect(view.taskInstances.find(row => row.instanceId !== idleCopy.instanceId && row.task.path === path)?.state)
      .toBe(siblingState)
  },
)

test('keeps the saved timer when both note loading and timer restore fail to read during a reload', async () => {
  const timersPath = 'TaskChute/Log/running-task.json'
  const { vault } = app.vault.app
  const readVault = vault.read.bind(vault)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let failReads = false
  jest.spyOn(vault, 'read').mockImplementation(async file => {
    if (file.path === path && !failReads) {
      failReads = true
      await gate
    }
    if (failReads && (file.path === path || file.path === timersPath)) {
      throw new Error('EBUSY')
    }
    return readVault(file)
  })
  const reload = view.reloadTasksAndRestore()
  await flush()
  const pressed = new Date().toISOString()
  const start = view.startInstance(old)
  await flush()
  release()
  await Promise.all([reload, start])
  failReads = false
  expect(app.timers().map(timer => timer.startTime)).toEqual([pressed])
  expect(notices()).toContain('Started Write')
  expect(notices()).not.toContain('Failed to start task')
  expect(actions).toHaveBeenCalledTimes(1)
})

test('closing the view before a missed-write reload retries still keeps the saved timer', async () => {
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
  await view.onClose()
  await reload.finish()
  await start
  expect(app.timers().map(timer => timer.startTime)).toEqual([pressed])
  expect(notices()).toEqual(['Started Write'])
})

test('unlinking or moving the task while waiting preserves one timer without launching an unlinked AI', async () => {
  const aiPath = app.linkedRoutine('Robot', 'tc-robot', 'Write')
  await view.reloadTasksAndRestore()
  old = app.row(path)
  const { finish } = pauseReload()
  const pressed = new Date().toISOString()
  const start = view.startInstance(old)
  await flush()
  await app.vault.app.fileManager.processFrontMatter(app.vault.files.get(aiPath)!.file, frontmatter => {
    delete frontmatter.obsidian_sync
  })
  const queued = view.reloadTasksAndRestore()
  await finish()
  await Promise.all([queued, start])
  await flush()
  expect(app.children).toHaveLength(0)
  expect(app.timers().map(timer => timer.startTime)).toEqual([pressed])
  expect(app.row(aiPath).state).toBe('idle')
  const move = (view as unknown as {
    taskScheduleController: { moveTaskToDate(inst: TaskInstance, date: string): Promise<boolean> }
  }).taskScheduleController
  const nextReload = pauseReload()
  app.wait(1)
  const secondPath = app.humanTask('Plan', 'tc-plan')
  await nextReload.finish()
  await view.reloadTasksAndRestore()
  jest.mocked(Notice).mockClear()
  const planOld = app.row(secondPath)
  const held = pauseReload()
  const planPressed = new Date().toISOString()
  const planStart = view.startInstance(planOld)
  await flush()
  const shownPlan = view.taskInstances.find(row => row.task.path === secondPath && row.state === 'running') ?? planOld
  const moving = move.moveTaskToDate(shownPlan, '2026-12-17')
  await flush()
  await held.finish()
  await Promise.all([moving, planStart])
  expect(notices()).not.toContain('Failed to start task')
  expect(notices()).toContain('Started Plan')
  expect(app.timers().find(timer => timer.taskPath === secondPath)).toEqual(
    expect.objectContaining({ date: '2026-12-17', startTime: planPressed }),
  )
})

describe('an AI that ends during a reload leaves the next round of its note alone', () => {
  let aiPath: string

  /** Robot and Write are at work; a reload then waits before it reads the timers. */
  async function endDuringReload(ended?: (run: { instanceId?: string }) => void) {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const restore = view.restoreRunningTaskState.bind(view)
    jest.spyOn(view, 'restoreRunningTaskState').mockImplementationOnce(async () => {
      await gate
      await restore()
    })
    const reload = view.reloadTasksAndRestore()
    await flush()
    ended?.(app.manager.getActiveRunForTask(aiPath)!)
    app.children[0].exit(0, null)
    await flush()
    app.wait(1)
    return async () => {
      release()
      await reload
      await flush()
    }
  }

  beforeEach(async () => {
    aiPath = app.linkedRoutine('Robot', 'tc-robot', 'Write')
    await view.reloadTasksAndRestore()
  })

  function expectSecondRoundAtWork(instanceId: string) {
    expect(app.ais().map(([, status]) => status).sort()).toEqual(['running', 'succeeded'])
    expect(app.children.map(child => child.killed)).toEqual([[], []])
    expect(app.timers().map(timer => timer.instanceId)).toContain(instanceId)
    expect(app.log().filter(entry => entry.taskPath === aiPath)).toEqual([
      expect.objectContaining({ durationSec: 60 }),
    ])
  }

  test('played again in the other list', async () => {
    const other = await app.openView()
    await app.play(aiPath)
    await other.reloadTasksAndRestore()
    app.wait(1)
    const finish = await endDuringReload()
    expect(app.row(aiPath, other).state).toBe('done')
    await (other as unknown as {
      duplicateAndStartInstance(row: TaskInstance): Promise<void>
    }).duplicateAndStartInstance(app.row(aiPath, other))
    await flush()
    const second = other.taskInstances.find(row => row.task.path === aiPath && row.state === 'running')!
    await finish()
    expectSecondRoundAtWork(second.instanceId)
  })

  test('the first row is stopped and its copy played', async () => {
    const copy = await app.duplicate(aiPath)
    await app.play(aiPath)
    const first = view.taskInstances.find(row => row.task.path === aiPath && row.state === 'running')!
    const finish = await endDuringReload()
    const stop = view.stopInstance(first)
    await flush()
    const play = view.startInstance(view.taskInstances.find(row => row.instanceId === copy.instanceId)!)
    await flush()
    await finish()
    await Promise.all([stop, play])
    await flush()
    expectSecondRoundAtWork(copy.instanceId)
  })

  test('a run saved without its row number ends no timer after the wait', async () => {
    await app.play(aiPath)
    const finish = await endDuringReload(run => { delete run.instanceId })
    await finish()
    expect(app.ais()).toEqual([['Robot', 'succeeded']])
    expect(app.timers().map(timer => timer.taskPath).sort()).toEqual([aiPath, path])
    expect(app.log()).toEqual([])
  })
})

describe('the start time is edited after the reload has read the timers', () => {
  const timersPath = 'TaskChute/Log/running-task.json'
  const editStart = (row: TaskInstance, time: string) => (view as unknown as {
    taskTimeController: { updateRunningInstanceStartTime(inst: TaskInstance, time: string): Promise<void> }
  }).taskTimeController.updateRunningInstanceStartTime(row, time)

  /** A start pressed while the reload has emptied the list, and that reload held once it has read the timers. */
  async function startAndReadTimers(beforeRead?: () => Promise<void>) {
    const log = 'TaskChute/Log/2026-12-tasks.json'
    app.vault.put(log, '{}')
    const { vault } = app.vault.app
    const readFile = vault.read.bind(vault)
    let read!: () => void
    const reading = new Promise<void>(resolve => { read = resolve })
    jest.spyOn(vault, 'read').mockImplementation(async file => {
      if (file.path === log && !view.taskInstances.length) await reading
      return readFile(file)
    })
    const { ready, finish } = pauseReload()
    await flush()
    expect(view.taskInstances).toHaveLength(0)
    const start = view.startInstance(old)
    await flush()
    await beforeRead?.()
    read()
    await ready
    return async () => {
      await finish()
      await start
      await flush()
    }
  }

  test('the timer goes on from the edited time and counts as started', async () => {
    const finish = await startAndReadTimers()
    expect(app.row(path)).not.toBe(old)
    await editStart(old, '08:30')
    await editStart(old, '08:20')
    await finish()
    const edited = new Date(2026, 11, 16, 8, 20).toISOString()
    expect(app.timers().map(timer => timer.startTime)).toEqual([edited])
    expect(notices()).not.toContain('Failed to start task')
    expect(notices()).toContain('Started Write')
    expect(actions).toHaveBeenCalledTimes(1)
    expect(app.row(path).state).toBe('running')
    expect(app.row(path).startTime!.toISOString()).toBe(edited)
    await app.stop(path)
    expect(app.timers()).toEqual([])
    expect(app.log()).toEqual([expect.objectContaining({ taskPath: path, durationSec: 2400 })])
  })

  test('a timer another device put in its place is neither taken over nor removed', async () => {
    const elsewhere = new Date(2026, 11, 16, 7, 0).toISOString()
    const finish = await startAndReadTimers(async () => {
      await editStart(old, '08:30')
      app.vault.put(timersPath, JSON.stringify([{ ...app.timers()[0], startTime: elsewhere }]))
    })
    await finish()
    expect(app.timers().map(timer => timer.startTime)).toEqual([elsewhere])
    expect(notices()).not.toContain('Started Write')
    expect(actions).not.toHaveBeenCalled()
  })
})
