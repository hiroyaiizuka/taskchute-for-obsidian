import { TFile } from 'obsidian'
import { AiRequestHandler } from '@/features/ai-task/uri/AiRequestHandler'
import { AiTaskLinkSync } from '@/features/ai-task/services/AiTaskLinkSync'
import { createAiRequestHost } from '@/features/ai-task/uri/aiRequestHost'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { RunningTasksService, taskFromRunningRecord } from '@/features/core/services/RunningTasksService'
import { TaskExecutionService } from '@/features/core/services/TaskExecutionService'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import type { TaskChutePluginLike, TaskInstance } from '@/types'
import { watchSessionTaskEnds } from '@/features/goal/sessionTaskEnd'
import { Device, flush, TASK_ID, taskFile } from '../aiRunTurnsHarness'

const path = 'TaskChute/Task/Report.md'
const storage = 'Logs/running-task.json'
const note = { ai_task: true, taskId: TASK_ID }
const timer = {
  taskPath: path, taskTitle: 'Report', taskId: TASK_ID, date: '2026-12-16',
  instanceId: 'row', startTime: '2026-12-16T00:00:00.000Z',
}
const later = { ...timer, startTime: '2026-12-16T00:01:00.000Z' }

async function setup(visible = true) {
  const device = new Device(Date.parse(timer.startTime) + 100)
  device.frontmatter.set(path, note)
  const window = device.openWindow()
  const { manager } = window
  const options = { mode: 'headless' as const, instanceId: timer.instanceId, timerStartedAt: Date.parse(timer.startTime) }
  const run = await manager.startRun(taskFile(path), options)
  const files = new Map([[storage, JSON.stringify([timer])]])
  const adapter = {
    exists: async (key: string) => files.has(key),
    read: jest.fn(async (key: string) => files.get(key) ?? ''),
    write: jest.fn(async (key: string, value: string) => { files.set(key, value) }),
    append: jest.fn(async (key: string, value: string) => { files.set(key, (files.get(key) ?? '') + value) }),
    list: async () => ({ files: [], folders: [] }),
  }
  const app = device.taskNotes()
  const notes = new Map<string, TFile>()
  const fileAt = (key: string) => {
    if (!device.frontmatter.has(key)) return null
    if (!notes.has(key)) notes.set(key, taskFile(key))
    return notes.get(key)
  }
  Object.assign(app.vault, {
    adapter,
    getAbstractFileByPath: (key: string) => {
      if (key === 'TaskChute/Task') return { path: key, children: [...device.frontmatter.keys()].map(fileAt) }
      return files.has(key) ? Object.assign(new TFile(), { path: key }) : fileAt(key)
    },
    read: async (file: TFile) => files.get(file.path) ?? '---\nai_task: true\ntaskId: tc-task-1\n---\n',
  })
  const plugin = {
    aiTaskManager: manager, app, settings: { deviceId: 'test-device' },
    pathManager: {
      getTaskFolderPath: () => 'TaskChute/Task', getLogDataPath: () => 'Logs',
      ensureFolderExists: async () => undefined,
    },
  } as unknown as TaskChutePluginLike
  const service = new RunningTasksService(plugin)
  const row: TaskInstance = {
    task: taskFromRunningRecord(timer), instanceId: timer.instanceId, slotKey: 'none',
    state: 'running', startTime: new Date(timer.startTime),
  }
  row.task.frontmatter = { ...note }
  const linked = jest.fn()
  const reload = jest.fn(async () => undefined)
  const view = Object.create(TaskChuteView.prototype) as TaskChuteView
  Object.assign(view, {
    app, plugin, taskInstances: [row], currentDate: row.startTime, aiStartGenerations: new WeakMap(),
    runningTasksService: service, taskExecutionService: new TaskExecutionService(view),
    executionLogService: new ExecutionLogService(plugin), tv: (_key: string, fallback: string) => fallback,
    renderTaskList: jest.fn(), sortTaskInstancesByTimeOrder: jest.fn(), saveTaskOrders: jest.fn(),
    aiTaskObsidianLinkCoordinator: { handleSourceStopped: linked },
    aiTaskLinkSync: new AiTaskLinkSync({
      getTaskInstances: () => view.taskInstances, getAiManager: () => manager,
      stopInstance: jest.fn(), startInstance: jest.fn(), resetToIdle: jest.fn(), deleteInstance: jest.fn(), moveToDate: jest.fn(),
    }),
    reloadTasksAndRestore: reload,
  })
  const views = visible ? [view] : []
  const host = createAiRequestHost(plugin, {
    getViews: () => views,
    createBackgroundView: async () => ({ view, close: jest.fn() }),
  })
  const handler = new AiRequestHandler({ ...host, unavailableReason: () => null })
  const request = {
    op: 'stop-run-timer', requestId: 'request', taskId: TASK_ID, runId: run.id,
    instanceId: timer.instanceId, timerStartedAt: timer.startTime,
  }
  const ask = (params: Record<string, string | undefined> = {}) => handler.handle({ ...request, ...params })
  const legacy = () => handler.handle({ op: 'stop-timer', requestId: 'old', taskId: TASK_ID, runId: run.id })
  const logs = () => [...files].filter(([key]) => key.endsWith('.jsonl')).flatMap(([, text]) =>
    text.trim().split('\n').filter(Boolean).map((line) => (JSON.parse(line) as { payload: unknown }).payload))
  const save = (...records: typeof timer[]) => files.set(storage, JSON.stringify(records))
  const read = () => new RunningTasksService(plugin).loadAll()
  const reserve = jest.spyOn(manager, 'requestStopForTask')
  return { window, run, row, handler, ask, legacy, save, read, logs, reload, reserve, adapter, linked, device, view, views }
}

afterEach(() => { jest.restoreAllMocks() })

function watchSession(h: Awaited<ReturnType<typeof setup>>) {
  const { app, pathManager } = h.view.plugin
  h.run.endsWithProcess = true
  watchSessionTaskEnds({
    app, pathManager, aiTaskManager: h.window.manager,
    taskChuteViews: { getViews: () => h.views, createBackgroundView: async () => null },
  })
}

describe.each(['ask', 'legacy'] as const)('%s with a run id', (operation) => {
  describe.each(['rebuilt row', 'failed delete'])('session exits during a stop (%s)', (interruption) => {
    async function interrupted(replace = false) {
      const h = await setup()
      watchSession(h)
      const endedAt = Date.parse(timer.startTime) + 25_000
      const endCli = async () => {
        h.run.cliEndedAt = endedAt
        h.device.clock.advance(60_000)
        h.window.last.exit()
        if (replace) {
          await h.window.manager.startRun(taskFile(path), {
            mode: 'headless', instanceId: later.instanceId, timerStartedAt: Date.parse(later.startTime),
          })
          h.view.taskInstances = [{ ...h.row, startTime: new Date(later.startTime) }]
          h.save(later)
        }
      }
      if (interruption === 'rebuilt row') {
        const read = h.adapter.read.getMockImplementation()!
        h.adapter.read.mockImplementationOnce(read).mockImplementationOnce(async (key) => {
          h.view.taskInstances = [{ ...h.row }]
          await endCli()
          return read(key)
        })
      } else {
        h.adapter.write.mockImplementationOnce(async () => {
          await endCli()
          throw new Error('temporary delete failure')
        })
      }
      const reason = interruption === 'rebuilt row' ? 'run_replaced' : 'internal_error'
      expect(await h[operation]()).toMatchObject({ ok: false, reason })
      await flush()
      return { h, endedAt }
    }

    test('the same timer ends once at the CLI exit time even when the request fails', async () => {
      const { h, endedAt } = await interrupted()
      expect(h.window.last.killed).toEqual([])
      const [row] = h.view.taskInstances
      expect({
        state: row.state, end: row.stopTime?.getTime(), timers: await h.read(), logs: h.logs(),
      }).toEqual({
        state: 'done', end: endedAt, timers: [],
        logs: [expect.objectContaining({ instanceId: timer.instanceId, taskPath: path, durationSec: 25 })],
      })
      expect(h.reserve).not.toHaveBeenCalled()
    })

    test('a successor starting before the deferred exit is applied keeps its timer', async () => {
      const { h } = await interrupted(true)
      expect(h.window.children).toHaveLength(2)
      expect(h.window.manager.getActiveRunForTask(path)?.status).toBe('running')
      expect(h.window.last.killed).toEqual([])
      expect(h.reserve).not.toHaveBeenCalled()
      expect(h.view.taskInstances[0].state).toBe('running')
      expect(await h.read()).toEqual([later])
      expect(h.logs()).toEqual([])
    })
  })

  test('a deferred CLI exit completes before the shell closes and is not logged again', async () => {
    const h = await setup()
    watchSession(h)
    const endedAt = Date.parse(timer.startTime) + 25_000
    h.adapter.write.mockImplementationOnce(async () => {
      h.device.clock.advance(60_000)
      h.run.cliEndedAt = endedAt
      h.window.last.say({})
      throw new Error('temporary delete failure')
    })
    expect(await h[operation]()).toMatchObject({ ok: false, reason: 'internal_error' })
    expect(h.window.last.killed).toEqual([])
    expect(h.row.stopTime?.getTime()).toBe(endedAt)
    expect(await h.read()).toEqual([])
    h.window.last.exit()
    await flush()
    expect(h.logs()).toHaveLength(1)
    expect(h.reserve).not.toHaveBeenCalled()
  })

  test('a start reserved during the deferred delete keeps the timer for the new run', async () => {
    const h = await setup()
    watchSession(h)
    const { manager } = h.window
    let start: (() => ReturnType<typeof manager.startPreparedRun>) | undefined
    const write = h.adapter.write.getMockImplementation()!
    h.adapter.write.mockImplementationOnce(async () => {
      h.window.last.exit()
      throw new Error('temporary delete failure')
    }).mockImplementationOnce(async (key, value) => {
      await write(key, value)
      const prepared = await manager.prepareRun(taskFile(path), { mode: 'headless' })
      const reservation = manager.reserveTaskStart(path, TASK_ID)
      start = () => manager.startPreparedRun(prepared, {
        instanceId: timer.instanceId, timerStartedAt: Date.parse(timer.startTime),
      }, reservation)
    })
    expect(await h[operation]()).toMatchObject({ ok: false })
    if (!start) throw new Error('The deferred delete did not run')
    const next = await start()
    expect(next.status).toBe('running')
    expect(h.window.last.killed).toEqual([])
    expect(h.reserve).not.toHaveBeenCalled()
    expect(h.row.state).toBe('running')
    expect(await h.read()).toEqual([timer])
    expect(h.logs()).toEqual([])
  })

  test('a follow-up during the deletion write keeps the inherited timer', async () => {
    const h = await setup()
    const write = h.adapter.write.getMockImplementation()!
    h.adapter.write.mockImplementationOnce(async (key, value) => {
      await write(key, value)
      await h.window.finish()
      await h.window.followUp(h.run, 'Next')
    })
    expect(await h[operation]()).toMatchObject({ ok: false, reason: 'run_replaced' })
    expect(h.window.children).toHaveLength(2)
    expect(h.window.last.killed).toEqual([])
    expect(h.row.state).toBe('running')
    expect(h.logs()).toEqual([])
    expect(await h.read()).toEqual([timer])
  })

  test('a save queued during a lost claim follows the rollback and keeps the newer timer', async () => {
    const h = await setup()
    const other = new RunningTasksService(h.view.plugin)
    const write = h.adapter.write.getMockImplementation()!
    let queued: Promise<void> | undefined
    h.adapter.write.mockImplementationOnce(async (key, value) => {
      await write(key, value)
      await h.window.finish()
      await h.window.followUp(h.run, 'Next')
      queued = other.save([{ ...h.row, startTime: new Date(later.startTime) }], timer.date, 'upsert')
    })
    expect(await h[operation]()).toMatchObject({ ok: false, reason: 'run_replaced' })
    await queued
    expect(await h.read()).toMatchObject([later])
    expect(h.window.last.killed).toEqual([])
    expect(h.logs()).toEqual([])
  })

  test.each(['running', 'reserved', 'exit during write', 'duplicate'])('late session exit cannot stop a successor (%s)', async (state) => {
    const h = await setup()
    const { manager } = h.window
    const { app } = h.view.plugin
    watchSession(h)
    let resume!: () => void
    const paused = new Promise<void>((resolve) => { resume = resolve })
    const read = app.vault.read.bind(app.vault)
    jest.spyOn(app.vault, 'read').mockImplementation(async (file) => {
      if (file.path === storage) await paused
      return read(file)
    })
    if (state === 'exit during write') {
      const write = h.adapter.write.getMockImplementation()!
      h.adapter.write.mockImplementationOnce(async (key, value) => {
        h.window.last.exit()
        await write(key, value)
      })
      expect(await h[operation]()).toMatchObject({ ok: true, runs: [{ runId: h.run.id, status: 'succeeded' }] })
      expect(h.window.last.killed).toEqual([])
    } else {
      const requests = state === 'duplicate' ? [h[operation](), h[operation]()] : [h[operation]()]
      const results = await Promise.all(requests)
      expect(results.filter((result) => result?.ok)).toMatchObject([{ runs: [{ runId: h.run.id }] }])
      if (state === 'duplicate') {
        expect(results.filter((result) => !result?.ok)).toMatchObject([{ reason: 'run_replaced' }])
      }
      expect(h.window.last.killed).toEqual(['SIGTERM'])
      h.window.last.exit(null, 'SIGTERM')
    }
    h.device.clock.advance(60_000)
    const prepared = await manager.prepareRun(taskFile(path), { mode: 'headless' })
    const reservation = manager.reserveTaskStart(path, TASK_ID)
    const start = () => manager.startPreparedRun(prepared, {
      instanceId: later.instanceId, timerStartedAt: Date.parse(later.startTime),
    }, reservation)
    const next: TaskInstance = { ...h.row, state: 'running', startTime: new Date(later.startTime), stopTime: undefined }
    h.view.taskInstances = [next]
    h.save(later)
    const started = state === 'reserved' ? undefined : await start()
    resume()
    await flush()
    const successor = started ?? await start()
    expect({
      status: successor.status, killed: h.window.last.killed, stopRequests: h.reserve.mock.calls.length,
      row: next.state, logs: h.logs().length, timers: await h.read(),
    }).toEqual({ status: 'running', killed: [], stopRequests: 0, row: 'running', logs: 1, timers: [later] })
  })
})

test('legacy stop-timer with runId never kills the next turn or completes its row', async () => {
  const h = await setup()
  await h.window.finish()
  const next = await h.window.followUp(h.run, 'Next')
  const result = await h.legacy()
  expect(next.killed).toEqual([])
  expect(h.reserve).not.toHaveBeenCalled()
  expect(await h.read()).toEqual([timer])
  expect(h.logs()).toEqual([])
  expect(result).toMatchObject({ ok: false, reason: 'run_replaced' })
})

test('a matching stop completes only the specified timer and preserves another same-day write', async () => {
  const h = await setup()
  const other = { ...timer, instanceId: 'other', taskId: 'tc-other', taskPath: 'TaskChute/Task/Other.md' }
  h.save(timer, other)
  const result = await h.ask()
  expect(h.window.last.killed).toEqual(['SIGTERM'])
  expect(h.reserve).not.toHaveBeenCalled()
  expect(h.row.state).toBe('done')
  expect(h.linked).toHaveBeenCalledTimes(1)
  expect(await h.read()).toEqual([other])
  expect(h.logs()).toEqual([expect.objectContaining({ instanceId: timer.instanceId, taskPath: path, stopTime: expect.any(String) })])
  expect(result).toMatchObject({
    schemaVersion: 1, requestId: 'request', op: 'stop-run-timer', ok: true, task: { taskId: TASK_ID },
    runs: [{ runId: h.run.id, status: 'stopping' }], timers: [{ instanceId: timer.instanceId, startedAt: timer.startTime }],
  })
})

test('a background view finds the same row restarted before it is ready', async () => {
  const h = await setup(false)
  h.reload.mockImplementationOnce(async () => {
    h.row.startTime = new Date(later.startTime)
    h.save(later)
  })
  expect(await h.ask()).toMatchObject({ ok: false, reason: 'run_replaced' })
  expect(await h.read()).toEqual([later])
  expect(h.logs()).toEqual([])
  expect(h.row.state).toBe('running')
  expect(h.window.last.killed).toEqual([])
})

test('a blank runId never selects every timer of the note', async () => {
  const h = await setup()
  expect(await h.ask({ op: 'stop-timer', runId: '' })).toMatchObject({ ok: false, reason: 'invalid_params' })
  expect(h.window.last.killed).toEqual([])
  expect(await h.read()).toEqual([timer])
})

test('legacy stop preserves a timer started off screen while the completion is logged', async () => {
  const h = await setup()
  const otherView = new RunningTasksService(h.view.plugin)
  const append = h.adapter.append.getMockImplementation()!
  h.adapter.append.mockImplementationOnce(async (key, value) => {
    await otherView.save([{ ...h.row, state: 'running', startTime: new Date(later.startTime) }], timer.date, 'upsert')
    await append(key, value)
  })
  const result = await h.legacy()
  expect(h.adapter.append).toHaveBeenCalled()
  expect(await h.read()).toMatchObject([later])
  expect(h.window.last.killed).toEqual([])
  expect(h.reserve).not.toHaveBeenCalled()
  expect(result).toMatchObject({ ok: false, reason: 'run_replaced' })
})

test('stopping a linked human task also preserves an off-screen timer of the same day', async () => {
  const h = await setup()
  const partner = { ...timer, taskTitle: 'Write', instanceId: 'human', taskId: 'tc-human', taskPath: 'TaskChute/Task/Write.md' }
  const other = { ...timer, instanceId: 'other', taskId: 'tc-other', taskPath: 'TaskChute/Task/Other.md' }
  h.row.task.frontmatter = {
    ...note, isRoutine: true, obsidian_sync: { enabled: true, taskTitle: 'Write', matchType: 'exact' },
  }
  const human = { ...h.row, task: taskFromRunningRecord(partner), instanceId: partner.instanceId }
  h.view.taskInstances.push(human)
  h.save(timer, partner, other)
  const result = await h.ask()
  expect(human.state).toBe('done')
  expect(await h.read()).toEqual([other])
  expect(h.logs()).toEqual([expect.objectContaining({ taskPath: path }), expect.objectContaining({ taskPath: partner.taskPath })])
  expect(h.reserve).not.toHaveBeenCalled()
  expect(h.window.last.killed).toEqual(['SIGTERM'])
  expect(result).toMatchObject({ ok: true })
})

test.each([
  { runId: '   ' }, { taskId: '' }, { instanceId: undefined }, { timerStartedAt: undefined },
  { timerStartedAt: '2026-02-29T00:00:00Z' }, { timerStartedAt: '2026-12-16' }, { timerStartedAt: '0' },
])('rejects invalid identity before opening a view (%j)', async (params) => {
  const h = await setup(false)
  expect(await h.ask(params)).toMatchObject({ ok: false, reason: 'invalid_params' })
  expect(h.reload).not.toHaveBeenCalled()
  expect(h.window.last.killed).toEqual([])
})

test('a timer start in a different time zone can identify the same instant off screen', async () => {
  const h = await setup(false)
  h.view.taskInstances = []
  expect(await h.ask({ timerStartedAt: '2026-12-16T09:00:00+09:00' })).toMatchObject({ ok: true })
  expect(h.window.last.killed).toEqual(['SIGTERM'])
  expect(await h.read()).toEqual([])
  expect(h.logs()).toHaveLength(1)
})

test('legacy stop can use the run’s original timer after a unique rename', async () => {
  const h = await setup()
  const renamed = 'TaskChute/Task/Renamed.md'
  h.device.frontmatter.delete(path)
  h.device.frontmatter.set(renamed, note)
  h.row.task.path = renamed
  h.save({ ...timer, taskPath: renamed })
  expect(await h.legacy()).toMatchObject({
    op: 'stop-timer', ok: true, runs: [{ runId: h.run.id }], timers: [{ path: renamed }],
  })
  expect(h.window.last.killed).toEqual(['SIGTERM'])
  expect(await h.read()).toEqual([])
})

test('a copy sharing the taskId prevents a stop even if the original is listed first', async () => {
  const h = await setup()
  h.device.frontmatter.set('TaskChute/Task/Copy.md', note)
  expect(await h.ask()).toMatchObject({ ok: false, reason: 'run_replaced' })
  expect(h.window.last.killed).toEqual([])
  expect(await h.read()).toEqual([timer])
})

test('a restart already visible in another view wins even before its timer is saved', async () => {
  const h = await setup()
  const second = Object.create(TaskChuteView.prototype) as TaskChuteView
  second.taskInstances = [{ ...h.row, startTime: new Date(later.startTime) }]
  h.views.push(second)
  expect(await h.ask()).toMatchObject({ ok: false, reason: 'run_replaced' })
  expect(h.window.last.killed).toEqual([])
  expect(second.taskInstances[0].state).toBe('running')
  expect(await h.read()).toEqual([timer])
  expect(h.logs()).toEqual([])
})

test('two timers of the note are ambiguous even if only one row is visible', async () => {
  const h = await setup()
  const duplicate = { ...timer, instanceId: 'duplicate' }
  h.save(timer, duplicate)
  expect(await h.ask()).toMatchObject({ ok: false, reason: 'run_replaced' })
  expect(h.window.last.killed).toEqual([])
  expect(await h.read()).toEqual([timer, duplicate])
  expect(h.logs()).toEqual([])
})

test('a restarted timer cannot be claimed by the old run even with fresh status fields', async () => {
  const h = await setup(false)
  h.save(later)
  h.row.startTime = new Date(later.startTime)
  expect(await h.ask({ timerStartedAt: later.startTime })).toMatchObject({ ok: false, reason: 'run_replaced' })
  expect(await h.legacy()).toMatchObject({ ok: false, reason: 'run_replaced' })
  expect(h.reload).not.toHaveBeenCalled()
  expect(h.window.last.killed).toEqual([])
  expect(await h.read()).toEqual([later])
})

test('an unbound run cannot claim a timer', async () => {
  const h = await setup()
  delete h.run.instanceId
  expect(await h.ask()).toMatchObject({ ok: false, reason: 'run_replaced' })
  expect(h.window.last.killed).toEqual([])
  expect(await h.read()).toEqual([timer])
})

test('a finished A with no timer is idle, a pending start on that path is protected', async () => {
  const h = await setup()
  await h.window.finish()
  h.save()
  h.row.state = 'done'
  expect(await h.ask()).toMatchObject({ ok: true, reason: 'not_running' })
  const starting = h.window.start(path)
  const result = await h.ask()
  expect((await starting).status).toBe('running')
  expect(result).toMatchObject({ ok: false, reason: 'run_replaced' })
  expect(h.reserve).not.toHaveBeenCalled()
  expect(h.window.last.killed).toEqual([])
})

test('the shell left after a session CLI exited is never signalled', async () => {
  const h = await setup()
  h.run.endsWithProcess = true
  h.run.cliEndedAt = h.run.startedAt + 1
  expect(await h.ask()).toMatchObject({ ok: false, reason: 'run_replaced' })
  expect(h.window.last.killed).toEqual([])
  expect(await h.read()).toEqual([timer])
})

test('a new turn during the running-task read cannot be completed or signalled', async () => {
  const h = await setup()
  const read = h.adapter.read.getMockImplementation()!
  h.adapter.read.mockImplementationOnce(read).mockImplementationOnce(async (key) => {
    await h.window.finish()
    await h.window.followUp(h.run, 'Next')
    return read(key)
  })
  expect(await h.ask()).toMatchObject({ ok: false, reason: 'run_replaced' })
  expect(h.window.last.killed).toEqual([])
  expect(h.row.state).toBe('running')
  expect(await h.read()).toEqual([timer])
  expect(h.logs()).toEqual([])
})

test('a new turn while logging A is left running and the reply reports the conflict', async () => {
  const h = await setup()
  const append = h.adapter.append.getMockImplementation()!
  h.adapter.append.mockImplementationOnce(async (key, value) => {
    await h.window.finish()
    await h.window.followUp(h.run, 'Next')
    h.save(later)
    await append(key, value)
  })
  expect(await h.ask()).toMatchObject({ ok: false, reason: 'run_replaced', runs: [] })
  expect(h.window.last.killed).toEqual([])
  expect(h.reserve).not.toHaveBeenCalled()
  expect(await h.read()).toEqual([later])
  expect(h.logs()).toHaveLength(1)
})

test('only the current turn’s id can stop its conversation and original timer', async () => {
  const h = await setup()
  await h.window.finish()
  const next = await h.window.followUp(h.run, 'Next')
  expect(await h.ask()).toMatchObject({ ok: false, reason: 'run_replaced' })
  expect(next.killed).toEqual([])
  expect(await h.ask({ runId: next.runId })).toMatchObject({ ok: true, runs: [{ runId: next.runId }] })
  expect(next.killed).toEqual(['SIGTERM'])
  expect(await h.read()).toEqual([])
})

test('a no-op process stop cannot report success after the timer completed', async () => {
  const h = await setup()
  jest.spyOn(h.window.manager, 'stopRun').mockImplementation(() => undefined)
  expect(await h.ask()).toMatchObject({ ok: false, reason: 'stop_failed' })
  expect(h.window.last.killed).toEqual([])
  expect(await h.read()).toEqual([])
  expect(h.logs()).toHaveLength(1)
})

test('a failed deletion leaves no session stop claim in memory or in a concurrent session save', async () => {
  const h = await setup()
  h.run.endsWithProcess = true
  h.adapter.write.mockImplementationOnce(async () => {
    h.window.manager.linkTimer(h.run.id, 'linked')
    throw new Error('disk full')
  })
  expect(await h.ask()).toMatchObject({ ok: false })
  expect(h.device.storedRecord()).toMatchObject({ linkedInstanceId: 'linked' })
  expect(h.device.storedRecord()).not.toHaveProperty('timerStopRunId')
  expect(h.device.storedRecord()).not.toHaveProperty('pendingTimerStopRunId')
  expect(await h.read()).toEqual([timer])
  expect(await h.legacy()).toMatchObject({ ok: true })
})

test.each(['write', 'append'] as const)('a failed %s cannot be acknowledged as a successful stop', async (operation) => {
  const h = await setup()
  h.adapter[operation].mockRejectedValueOnce(new Error('disk full'))
  expect(await h.ask()).toMatchObject({ ok: false })
  expect(await h.read()).toEqual(operation === 'write' ? [timer] : [])
  expect(h.logs()).toEqual([])
  expect(h.window.last.killed).toEqual([])
})

test('unqualified stop-timer still stops the whole task through normal coupling', async () => {
  const h = await setup()
  expect(await h.ask({ op: 'stop-timer', runId: undefined })).toMatchObject({ ok: false, reason: 'invalid_params' })
  expect(await h.handler.handle({ op: 'stop-timer', taskId: TASK_ID, requestId: 'ordinary' })).toMatchObject({ ok: true })
  expect(h.reserve).toHaveBeenCalledWith(path, { evenIfRenamed: true })
  expect(h.window.last.killed).toEqual(['SIGTERM'])
  expect(await h.read()).toEqual([])
})
