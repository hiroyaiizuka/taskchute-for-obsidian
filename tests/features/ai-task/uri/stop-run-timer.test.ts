/**
 * Outside stops that name a run (stop-run-timer, and stop-timer with runId): only
 * that run and its one timer end, whatever else the note is timed for.
 *
 * Real: the manager, the request handler and host, the view's stop code, the
 * timer file, the execution log, the link to the human task. Fake: the vault (a
 * map), the AI process, and a view's reload, which only reads the timers back.
 */
import { TFile } from 'obsidian'
import { AiTaskLinkSync } from '@/features/ai-task/services/AiTaskLinkSync'
import { CLI_ENDED_AT } from '@/features/ai-task/services/cliExit'
import type { AiRunMode, AiRunRecord } from '@/features/ai-task/types'
import { createAiRequestHost } from '@/features/ai-task/uri/aiRequestHost'
import { AiRequestHandler } from '@/features/ai-task/uri/AiRequestHandler'
import { RunningTasksService, taskFromRunningRecord } from '@/features/core/services/RunningTasksService'
import { TaskExecutionService } from '@/features/core/services/TaskExecutionService'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import type { TaskChutePluginLike, TaskInstance } from '@/types'
import TaskTimeController from '@/ui/time/TaskTimeController'
import { Device, flush, TASK_ID, taskFile, type Child, type Window } from '../aiRunTurnsHarness'

const NOTE = 'TaskChute/Task/Report.md'
const COPY = 'TaskChute/Task/Copy.md'
const TIMERS = 'Logs/running-task.json'
const TODAY = '2026-12-16'
const YESTERDAY = '2026-12-15'
const AI = { ai_task: true, taskId: TASK_ID }

/** 09:00:00 plus seconds. */
const at = (seconds: number, day = TODAY) => new Date(`${day}T09:00:00`).getTime() + seconds * 1000
const iso = (seconds: number) => new Date(at(seconds)).toISOString()
const timer = (instanceId: string, startedAt: number, more = {}) => ({
  date: TODAY, taskTitle: 'Report', taskPath: NOTE, taskId: TASK_ID, instanceId, startTime: new Date(startedAt).toISOString(), ...more,
})
type Timer = ReturnType<typeof timer>
const A = timer('iA', at(0))

let device: Device
let window: Window
let files: Map<string, string>
let views: TaskChuteView[]
let handler: AiRequestHandler
let run: AiRunRecord
let childA: Child
/** Each runs once, at the next append to the log, read or write of the timers, or background view. */
let during: { append?: () => Promise<void>; read?: () => Promise<void>; write?: () => Promise<void>; background?: () => Promise<void> }

function now(seconds: number) {
  device.clock.time = at(seconds)
  jest.setSystemTime(at(seconds))
}

async function setUp(mode: AiRunMode): Promise<void> {
  jest.useFakeTimers({ now: at(0), doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'nextTick', 'queueMicrotask'] })
  device = new Device(at(0))
  device.mode = mode
  device.frontmatter.set(NOTE, AI)
  window = device.openWindow()
  files = new Map([[TIMERS, '[]']])
  views = []
  during = {}
  const once = async (key: keyof typeof during) => {
    const hook = during[key]
    delete during[key]
    await hook?.()
  }
  const { app } = plugin()
  Object.assign(app.vault, {
    adapter: {
      exists: async (key: string) => files.has(key),
      read: async (key: string) => files.get(key) ?? '',
      write: async (key: string, text: string) => {
        if (key === TIMERS) await once('write')
        files.set(key, text)
      },
      append: async (key: string, text: string) => {
        await once('append')
        files.set(key, (files.get(key) ?? '') + text)
      },
      list: async () => ({ files: [], folders: [] }),
    },
    getAbstractFileByPath: (key: string) => {
      const notes = [...device.frontmatter.keys()].map(taskFile)
      if (key === 'TaskChute/Task') return { path: key, children: notes }
      return files.has(key) ? taskFile(key) : (notes.find((file) => file.path === key) ?? null)
    },
    read: async (file: TFile) => {
      if (file.path === TIMERS) await once('read')
      return files.get(file.path) ?? ''
    },
  })
  handler = new AiRequestHandler({
    ...createAiRequestHost(plugin(), {
      getViews: () => views,
      createBackgroundView: async () => {
        const view = board()
        await once('background')
        return { view, close: () => undefined }
      },
    }),
    unavailableReason: () => null,
  })
  now(1)
  run = await window.manager.startRun(taskFile(NOTE), { mode, instanceId: 'iA' })
  childA = window.last
}

beforeEach(() => setUp('headless'))

afterEach(() => {
  jest.restoreAllMocks()
  jest.useRealTimers()
})

let pluginOf: { device: Device; plugin: TaskChutePluginLike } | undefined
function plugin(): TaskChutePluginLike {
  if (pluginOf?.device !== device) {
    pluginOf = {
      device,
      plugin: {
        aiTaskManager: window.manager, app: device.taskNotes(), settings: { deviceId: 'device' },
        pathManager: { getTaskFolderPath: () => 'TaskChute/Task', getLogDataPath: () => 'Logs', ensureFolderExists: async () => undefined },
      } as unknown as TaskChutePluginLike,
    }
  }
  return pluginOf.plugin
}

const saved = () => JSON.parse(files.get(TIMERS)!) as Timer[]
const save = (...timers: Timer[]) => files.set(TIMERS, JSON.stringify(timers))

function row(record: Timer, frontmatter: Record<string, unknown> = AI): TaskInstance {
  return {
    task: { ...taskFromRunningRecord(record), frontmatter }, instanceId: record.instanceId, slotKey: 'none',
    state: 'running', startTime: new Date(record.startTime), date: record.date,
  }
}

function board(...rows: TaskInstance[]): TaskChuteView {
  const view = Object.create(TaskChuteView.prototype) as TaskChuteView
  Object.assign(view, {
    app: plugin().app, plugin: plugin(), taskInstances: rows, currentDate: new Date(at(0)), aiStartGenerations: new WeakMap(),
    runningTasksService: new RunningTasksService(plugin()), taskExecutionService: new TaskExecutionService(view),
    executionLogService: new ExecutionLogService(plugin()), tv: (_key: string, fallback: string) => fallback,
    startGlobalTimer: () => undefined, renderTaskList: () => undefined, sortTaskInstancesByTimeOrder: () => undefined,
    saveTaskOrders: async () => undefined, aiTaskObsidianLinkCoordinator: { handleSourceStopped: async () => undefined },
    aiTaskLinkSync: new AiTaskLinkSync({
      getTaskInstances: () => view.taskInstances, getAiManager: () => window.manager, stopInstance: (inst) => view.stopInstance(inst),
      startInstance: jest.fn(), resetToIdle: jest.fn(), deleteInstance: jest.fn(), moveToDate: jest.fn(),
    }),
    reloadTasksAndRestore: async () => {
      view.taskInstances = [
        ...view.taskInstances.filter((inst) => inst.state !== 'running'),
        ...saved().filter((record) => record.date === TODAY).map((record) => row(record)),
      ]
    },
  })
  return view
}

/** Saves the timers and shows today's on one view. */
function show(...timers: Timer[]): TaskChuteView {
  save(...timers)
  const view = board(...timers.filter((record) => record.date === TODAY).map((record) => row(record)))
  views.push(view)
  return view
}

/** ▶ on a new row, as another view would. */
async function play(instanceId: string): Promise<void> {
  const inst: TaskInstance = { ...row(timer(instanceId, 0)), state: 'idle', startTime: undefined, date: undefined }
  expect(await board(inst).taskExecutionService.startInstance(inst)).toBe(true)
}

async function playAi(instanceId: string): Promise<Child> {
  await play(instanceId)
  await window.manager.startRun(taskFile(NOTE), { mode: 'headless', instanceId })
  return window.last
}

/** A's AI is done, and ■ was pressed on its row. */
async function finishA(view: TaskChuteView): Promise<void> {
  childA.exit(0)
  await flush()
  await view.stopInstance(view.taskInstances.find((inst) => inst.instanceId === 'iA')!)
}

async function ask(params: Record<string, string | undefined>) {
  const answer = await handler.handle({ requestId: 'request', taskId: TASK_ID, runId: run.id, ...params })
  await flush()
  return answer
}
const stopTimer = () => ask({ op: 'stop-timer' })
const stopRunTimer = (more: Record<string, string | undefined> = {}) =>
  ask({ op: 'stop-run-timer', instanceId: 'iA', timerStartedAt: iso(0), ...more })

const left = () => saved().map((record) => [record.date, record.instanceId, record.startTime])
const logged = () => [...files].filter(([key]) => key.endsWith('.jsonl')).flatMap(([, text]) =>
  text.trim().split('\n').map((line) => {
    const { payload } = JSON.parse(line) as { payload: { instanceId: string; durationSec: number } }
    return [payload.instanceId, payload.durationSec]
  }))
const idOf = (record: Timer) => [record.date, record.instanceId, record.startTime]
const REPLACED = { ok: false, reason: 'run_replaced', runs: [] }

describe('stop-run-timer', () => {
  test('stops the run and the timer it names', async () => {
    show(A)
    now(90)
    expect(await stopRunTimer()).toMatchObject({
      op: 'stop-run-timer', ok: true, task: { taskId: TASK_ID, path: NOTE },
      runs: [{ runId: run.id, status: 'stopping' }], timers: [{ instanceId: 'iA', startedAt: iso(0) }],
    })
    expect(childA.killed).toEqual(['SIGTERM'])
    expect(left()).toEqual([])
    expect(logged()).toEqual([['iA', 90]])
  })

  test.each([
    ['start', { timerStartedAt: new Date(at(0) + 1).toISOString() }],
    ['row', { instanceId: 'iB' }],
  ])('refuses when the %s is not that of the run’s timer', async (_part, more) => {
    show(A)
    expect(await stopRunTimer(more)).toMatchObject(REPLACED)
    expect(childA.killed).toEqual([])
    expect(left()).toEqual([idOf(A)])
    expect(logged()).toEqual([])
  })

  test('takes the start as edited while the AI works', async () => {
    show(timer('iA', at(-600)))
    now(90)
    expect(await stopRunTimer()).toMatchObject(REPLACED)
    expect(await stopRunTimer({ timerStartedAt: iso(-600) })).toMatchObject({ ok: true })
    expect(childA.killed).toEqual(['SIGTERM'])
    expect(logged()).toEqual([['iA', 690]])
  })

  test.each([
    { op: 'stop-timer', runId: ' ' }, { op: 'stop-timer', taskId: undefined },
    { runId: undefined }, { taskId: undefined }, { instanceId: undefined }, { timerStartedAt: undefined }, { timerStartedAt: 'now' },
  ])('stops nothing when the request is incomplete (%j)', async (more) => {
    show(A)
    expect(await stopRunTimer(more)).toMatchObject({ ok: false, reason: 'invalid_params' })
    expect(childA.killed).toEqual([])
    expect(left()).toEqual([idOf(A)])
  })
})

describe('stop-timer with runId', () => {
  test.each([['another row', 'iB'], ['the same row', 'iA']])('a later run on %s goes on', async (_row, instanceId) => {
    const view = show(A)
    now(30)
    await finishA(view)
    now(60)
    const childB = await playAi(instanceId)
    now(90)
    expect(await stopTimer()).toMatchObject(REPLACED)
    expect(childB.killed).toEqual([])
    expect(left()).toEqual([[TODAY, instanceId, iso(60)]])
    expect(logged()).toEqual([['iA', 30]])
  })

  test('the next turn of the conversation goes on, and stops by its own id', async () => {
    show(A)
    await window.finish()
    const next = await window.followUp(run, 'Next')
    expect(await stopTimer()).toMatchObject(REPLACED)
    expect(next.killed).toEqual([])
    expect(left()).toEqual([idOf(A)])

    expect(await ask({ op: 'stop-timer', runId: next.runId })).toMatchObject({ ok: true, runs: [{ runId: next.runId }] })
    expect(next.killed).toEqual(['SIGTERM'])
    expect(left()).toEqual([])
  })

  test('a turn that starts while A is logged goes on', async () => {
    show(A)
    during.append = async () => {
      await window.finish()
      await window.followUp(run, 'Next')
    }
    expect(await stopTimer()).toMatchObject(REPLACED)
    expect(window.children).toHaveLength(2)
    expect(window.last.killed).toEqual([])
  })

  test('a run whose AI is still on its way goes on', async () => {
    const view = show(A)
    await finishA(view)
    const { manager } = window
    const prepared = await manager.prepareRun(taskFile(NOTE), { mode: 'headless' })
    const reservation = manager.reserveTaskStart(NOTE, TASK_ID, 'iB')
    expect(await stopTimer()).toMatchObject(REPLACED)
    await play('iB')
    const [timerB] = left()
    expect(await stopTimer()).toMatchObject(REPLACED)
    const next = await manager.startPreparedRun(prepared, { instanceId: 'iB' }, reservation)
    await flush()
    expect(next.status).toBe('running')
    expect(left()).toEqual([timerB])
  })

  test.each([
    ['yesterday, another row', timer('iY', at(0, YESTERDAY), { date: YESTERDAY })],
    ['yesterday, the same row id', timer('iA', at(0, YESTERDAY), { date: YESTERDAY })],
    ['yesterday’s board, the same row id and start', timer('iA', at(0), { date: YESTERDAY })],
    ['the same day, another row', timer('iD', at(0))],
  ])('another timer of the note is left alone (%s)', async (_which, other) => {
    show(other, A)
    now(90)
    expect(await stopTimer()).toMatchObject({ ok: true, runs: [{ runId: run.id }], timers: [{ instanceId: 'iA', startedAt: iso(0) }] })
    expect(childA.killed).toEqual(['SIGTERM'])
    expect(left()).toEqual([idOf(other)])
    expect(logged()).toEqual([['iA', 90]])
  })

  test('timers of the note are left alone when the view that stops A shows another row', async () => {
    const other = timer('iD', at(-60))
    const sameId = timer('iA', at(0), { date: YESTERDAY })
    const viewD = show(other)
    show(A)
    save(sameId, other, A)
    now(90)
    expect(await stopTimer()).toMatchObject({ ok: true, timers: [{ instanceId: 'iA' }] })
    expect(childA.killed).toEqual(['SIGTERM'])
    expect(left()).toEqual([idOf(sameId), idOf(other)])
    expect(viewD.taskInstances).toMatchObject([{ instanceId: 'iD', state: 'running' }])
    expect(logged()).toEqual([['iA', 90]])
  })

  test('a timer started while A is logged is left alone', async () => {
    show(A)
    now(90)
    during.append = () => play('iB')
    expect(await stopTimer()).toMatchObject({ ok: true, runs: [{ runId: run.id, status: 'stopping' }], timers: [{ instanceId: 'iA' }] })
    expect(childA.killed).toEqual(['SIGTERM'])
    expect(left()).toEqual([[TODAY, 'iB', iso(90)]])
  })

  test('the same row played again while A is logged is left alone', async () => {
    show(A)
    now(90)
    during.append = () => play('iA')
    expect(await stopTimer()).toMatchObject({
      ok: true, runs: [{ runId: run.id, status: 'stopping' }], timers: [{ instanceId: 'iA', startedAt: iso(0) }],
    })
    expect(childA.killed).toEqual(['SIGTERM'])
    expect(left()).toEqual([[TODAY, 'iA', iso(90)]])
    expect(logged()).toEqual([['iA', 90]])
  })

  test('a run that takes over while a view is prepared goes on', async () => {
    save(A)
    now(90)
    let childB: Child | undefined
    during.background = async () => {
      await finishA(board(row(A)))
      now(95)
      childB = await playAi('iB')
    }
    expect(await stopTimer()).toMatchObject(REPLACED)
    expect(childB?.killed).toEqual([])
    expect(left()).toEqual([[TODAY, 'iB', iso(95)]])
    expect(logged()).toEqual([['iA', 90]])
  })

  test('a turn that starts while a view is prepared goes on', async () => {
    save(A)
    during.background = async () => {
      await window.finish()
      await window.followUp(run, 'Next')
    }
    expect(await stopTimer()).toMatchObject(REPLACED)
    expect(window.children).toHaveLength(2)
    expect(window.last.killed).toEqual([])
    expect(left()).toEqual([idOf(A)])
    expect(logged()).toEqual([])
  })

  test('the AI goes on when its start was edited while a view is prepared', async () => {
    save(A)
    during.background = async () => { save(timer('iA', at(-600))) }
    expect(await stopTimer()).toMatchObject({ ok: false, reason: 'stop_failed' })
    expect(childA.killed).toEqual([])
    expect(left()).toEqual([[TODAY, 'iA', iso(-600)]])
    expect(await stopTimer()).toMatchObject({ ok: true })
    expect(childA.killed).toEqual(['SIGTERM'])
  })

  test.each([['before', -600, 690], ['after', 20, 70]])('the timer is still the run’s with its start edited to %s the AI’s', async (_side, start, seconds) => {
    const yesterday = timer('iA', at(0, YESTERDAY), { date: YESTERDAY })
    show(yesterday, timer('iA', at(start)))
    now(90)
    expect(await stopTimer()).toMatchObject({ ok: true, timers: [{ instanceId: 'iA', startedAt: iso(start) }] })
    expect(childA.killed).toEqual(['SIGTERM'])
    expect(left()).toEqual([idOf(yesterday)])
    expect(logged()).toEqual([['iA', seconds]])
  })

  test('the timer of a copied note with the same taskId is left alone', async () => {
    device.frontmatter = new Map([[COPY, AI], [NOTE, AI]])
    const copy = timer('iC', at(-30), { taskPath: COPY, taskTitle: 'Copy' })
    show(copy, A)
    expect(await stopTimer()).toMatchObject({ ok: true, task: { path: NOTE }, timers: [{ instanceId: 'iA' }] })
    expect(childA.killed).toEqual(['SIGTERM'])
    expect(left()).toEqual([idOf(copy)])
  })

  test('the linked human task ends with it, and a timer of another task does not', async () => {
    const human = timer('iH', at(0), { taskTitle: 'Write', taskPath: 'TaskChute/Task/Write.md', taskId: 'tc-human' })
    const other = timer('iO', at(0), { taskTitle: 'Other', taskPath: 'TaskChute/Task/Other.md', taskId: 'tc-other' })
    save(A, human, other)
    const link = { ...AI, isRoutine: true, obsidian_sync: { enabled: true, taskTitle: 'Write', matchType: 'exact' } }
    views.push(board(row(A, link), row(human, {})))
    now(90)
    expect(await stopTimer()).toMatchObject({ ok: true, timers: [{ instanceId: 'iA' }] })
    expect(childA.killed).toEqual(['SIGTERM'])
    expect(left()).toEqual([idOf(other)])
    expect(logged()).toEqual([['iA', 90], ['iH', 90]])
  })

  test('says so when the timer could not be removed, and the AI goes on', async () => {
    show(A)
    const fail = async () => { throw new Error('disk full') }
    during.write = async () => {
      during.write = fail
      await fail()
    }
    expect(await stopTimer()).toMatchObject({ ok: false, reason: 'stop_failed' })
    expect(childA.killed).toEqual([])
    expect(left()).toEqual([idOf(A)])
    expect(logged()).toEqual([])
  })

  test('asked again, it has nothing left to stop', async () => {
    show(A)
    now(90)
    await stopTimer()
    expect(await stopTimer()).toMatchObject({ ok: true, reason: 'not_running', runs: [], timers: [] })
    expect(childA.killed).toEqual(['SIGTERM'])
    childA.exit(null, 'SIGTERM')
    await flush()
    expect(await stopTimer()).toMatchObject({ ok: true, reason: 'not_running' })
    expect(logged()).toEqual([['iA', 90]])
  })

  describe('while the AI of the run is stopping', () => {
    const stopAi = () => ask({ op: 'stop-ai', taskId: undefined })
    const OK = { ok: true, timers: [{ instanceId: 'iA', startedAt: iso(0) }] }

    test('its timer stops, and the AI is not told again', async () => {
      show(timer('iD', at(0)), A)
      now(80)
      expect(await stopAi()).toMatchObject({ ok: true, runs: [{ status: 'stopping' }] })
      now(90)
      const stopRun = jest.spyOn(window.manager, 'stopRun')
      expect(await stopTimer()).toMatchObject({ ...OK, runs: [{ runId: run.id, status: 'stopping' }] })
      expect(stopRun).not.toHaveBeenCalled()
      expect(childA.killed).toEqual(['SIGTERM'])
      expect(left()).toEqual([[TODAY, 'iD', iso(0)]])
      expect(logged()).toEqual([['iA', 90]])
    })

    test.each([
      ['before', 'a view is prepared', 'background'], ['before', 'the timers are read', 'read'], ['while', 'a view is prepared', 'background'],
    ] as const)('its timer stops when the AI is told to stop %s %s, and is gone by then', async (when, _what, wait) => {
      save(A)
      if (when === 'before') await stopAi()
      now(90)
      during[wait] = async () => {
        if (when === 'while') await stopAi()
        childA.exit(null, 'SIGTERM')
        await flush()
      }
      expect(await stopTimer()).toMatchObject({ ...OK, runs: [{ runId: run.id, status: 'stopped' }] })
      // What is left of the process is swept once it exited.
      expect(childA.killed.filter((signal) => signal === 'SIGTERM')).toHaveLength(1)
      expect(left()).toEqual([])
      expect(logged()).toEqual([['iA', 90]])
    })

    test('it is not called a failed stop when ■ stops its row while a view is prepared', async () => {
      save(A)
      await stopAi()
      now(90)
      during.background = async () => {
        const view = board(row(A))
        await view.stopInstance(view.taskInstances[0])
      }
      expect(await stopTimer()).toMatchObject(REPLACED)
      expect(left()).toEqual([])
      expect(logged()).toEqual([['iA', 90]])
    })

    test('the next turn goes on when it starts while a view is prepared', async () => {
      save(A)
      childA.say({})
      await stopAi()
      during.background = async () => {
        childA.exit(null, 'SIGTERM')
        await flush()
        await window.followUp(run, 'Next')
      }
      expect(await stopTimer()).toMatchObject(REPLACED)
      expect(window.children).toHaveLength(2)
      expect(window.last.killed).toEqual([])
      expect(left()).toEqual([idOf(A)])
      expect(logged()).toEqual([])
    })

    test('a run that takes over while a view is prepared goes on', async () => {
      save(A)
      await stopAi()
      now(90)
      during.background = async () => {
        childA.exit(null, 'SIGTERM')
        await finishA(board(row(A)))
        now(95)
        await playAi('iB')
      }
      expect(await stopTimer()).toMatchObject(REPLACED)
      expect(window.children).toHaveLength(2)
      expect(window.last.killed).toEqual([])
      expect(left()).toEqual([[TODAY, 'iB', iso(95)]])
      expect(logged()).toEqual([['iA', 90]])
    })

    /** The row went back to idle, which stops its AI, and is played again before that AI is gone. */
    async function replayA(): Promise<void> {
      save()
      window.manager.stopRun(run.id)
      now(32)
      await play('iA')
      now(34)
    }

    test('the same row played again is left alone', async () => {
      save(A)
      now(30)
      await replayA()
      expect(await stopTimer()).toMatchObject(REPLACED)
      expect(await stopRunTimer({ timerStartedAt: iso(32) })).toMatchObject(REPLACED)
      expect(left()).toEqual([[TODAY, 'iA', iso(32)]])
      expect(logged()).toEqual([])
    })

    test('the same row played again while the timers are read is left alone', async () => {
      save(A)
      now(30)
      during.read = replayA
      expect(await stopTimer()).toMatchObject(REPLACED)
      expect(left()).toEqual([[TODAY, 'iA', iso(32)]])
      expect(logged()).toEqual([])
    })

    test('the same row reset and played again on its board is left alone', async () => {
      const view = show(A)
      const [inst] = view.taskInstances
      inst.task.file = taskFile(NOTE)
      const coordinator = { handleSourceStarted: async () => undefined, handleSourceStopped: async () => undefined }
      Object.assign(view, {
        aiTaskObsidianLinkCoordinator: coordinator, linkedAiTaskCandidates: [], taskReloadCoordinator: { settled: async () => undefined },
      })
      const controller = new TaskTimeController({
        tv: (_key: string, fallback: string) => fallback, getInstanceDisplayTitle: () => 'Report', renderTaskList: () => undefined,
        captureAiStop: (row: TaskInstance) => view['captureAiStop'](row),
        saveRunningTasksState: (next?: TaskInstance, previous?: TaskInstance) => view.saveRunningTasksState(next, previous),
        removeTaskLogForInstanceOnCurrentDate: async () => undefined,
      } as unknown as ConstructorParameters<typeof TaskTimeController>[0])
      now(30)
      await controller.resetTaskToIdle(inst)
      expect([left(), run.status]).toEqual([[], 'stopping'])
      now(32)
      await view.startInstance(inst)
      await flush()
      expect(window.children).toHaveLength(1)
      now(34)
      expect(await stopTimer()).toMatchObject(REPLACED)
      expect(inst.state).toBe('running')
      expect(left()).toEqual([[TODAY, 'iA', iso(32)]])
      expect(logged()).toEqual([])
    })

    test('a run that took over its row goes on while the shell it left is closing', async () => {
      run[CLI_ENDED_AT] = at(20)
      now(30)
      const childB = await playAi('iA')
      window.manager.stopRun(run.id)
      now(40)
      during.background = async () => {
        childA.exit(null, 'SIGTERM')
        await flush()
      }
      expect(await stopTimer()).toMatchObject(REPLACED)
      expect(childB.killed).toEqual([])
      expect(left()).toEqual([[TODAY, 'iA', iso(30)]])
      expect(logged()).toEqual([])
    })

    test('the same row played again while its timer is logged is left alone', async () => {
      show(A)
      await stopAi()
      now(90)
      during.append = () => play('iA')
      expect(await stopTimer()).toMatchObject({ ...OK, runs: [{ runId: run.id, status: 'stopping' }] })
      expect(childA.killed).toEqual(['SIGTERM'])
      expect(left()).toEqual([[TODAY, 'iA', iso(90)]])
      expect(logged()).toEqual([['iA', 90]])
    })

    // Nothing saved tells an edited start from a row played again.
    test('its timer is left to the user with its start edited to after the AI’s', async () => {
      show(timer('iA', at(20)))
      await stopAi()
      now(90)
      expect(await stopTimer()).toMatchObject(REPLACED)
      expect(left()).toEqual([[TODAY, 'iA', iso(20)]])
      expect(logged()).toEqual([])
    })

    test('says so when its timer could not be removed', async () => {
      show(A)
      await stopAi()
      const fail = async () => { throw new Error('disk full') }
      during.write = async () => {
        during.write = fail
        await fail()
      }
      expect(await stopTimer()).toMatchObject({ ok: false, reason: 'stop_failed' })
      expect(left()).toEqual([idOf(A)])
      expect(logged()).toEqual([])
    })
  })

  test('a timer whose AI ended by itself is left to the user', async () => {
    save(A)
    during.background = async () => {
      childA.exit(0)
      await flush()
    }
    expect(await stopTimer()).toMatchObject(REPLACED)
    expect(left()).toEqual([idOf(A)])
    expect(logged()).toEqual([])
  })

  test('without runId it still stops every timer of the note', async () => {
    show(timer('iY', at(0, YESTERDAY), { date: YESTERDAY }), A)
    now(90)
    expect(await handler.handle({ requestId: 'request', op: 'stop-timer', taskId: TASK_ID })).toMatchObject({ ok: true })
    expect(childA.killed).toEqual(['SIGTERM'])
    expect(left()).toEqual([])
    expect(logged()).toEqual([['iA', 90], ['iY', 86490]])
  })
})

describe('a chat, stopped by its runId', () => {
  const chat = () => window.manager.getConversation(run.id)!
  const agentA = () => window.agents[0]
  const stopAi = () => ask({ op: 'stop-ai', taskId: undefined })

  beforeEach(async () => {
    await setUp('chat')
    await flush()
  })

  async function answered(): Promise<void> {
    agentA().finish()
    await flush()
  }

  /** What the chat is at when it is stopped, and what shows that it got there. */
  const STATES: Array<[string, () => Promise<void> | void, () => unknown, unknown]> = [
    ['while it answers', () => undefined, () => [chat().phase.kind, chat().needsUser], ['working', false]],
    ['while it waits for the next message', answered, () => [chat().phase.kind, chat().needsUser], ['idle', false]],
    ['while it asks for a permission', async () => {
      void agentA().events.onPermission({
        sessionId: 'session-1', toolCall: { toolCallId: 'write', title: 'Write' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
      }, new AbortController().signal)
      await flush()
    }, () => [chat().phase.kind, chat().needsUser], ['working', true]],
    ['after another message was sent to it', async () => {
      await answered()
      now(60)
      chat().send({ text: 'Next', attachments: [] })
      await flush()
    }, () => [chat().phase.kind, agentA().prompts.length], ['working', 2]],
    ['after its agent ended by itself', async () => {
      agentA().die()
      await flush()
    }, () => [chat().phase.kind, agentA().isRunning], ['interrupted', false]],
  ]

  test.each(STATES)('%s, ends with its one timer', async (_when, reach, seen, expected) => {
    const others = [
      timer('iD', at(0)), timer('iY', at(0, YESTERDAY), { date: YESTERDAY }), timer('iA', at(0, YESTERDAY), { date: YESTERDAY }),
    ]
    show(...others, A)
    await reach()
    expect(seen()).toEqual(expected)
    expect(run.status).toBe('running')
    now(90)
    expect(await stopTimer()).toMatchObject({
      ok: true, runs: [{ runId: run.id, status: 'stopped', mode: 'chat' }], timers: [{ instanceId: 'iA', startedAt: iso(0) }],
    })
    expect(agentA().stopped).toBe(true)
    expect(window.manager.getRuns()).toHaveLength(0)
    expect(left()).toEqual(others.map(idOf))
    expect(logged()).toEqual([['iA', 90]])
    expect(await stopTimer()).toMatchObject(REPLACED)
    expect(left()).toEqual(others.map(idOf))
  })

  test('stop-run-timer refuses another start, and stops the one it names', async () => {
    show(A)
    await answered()
    now(90)
    expect(await stopRunTimer({ timerStartedAt: iso(1) })).toMatchObject(REPLACED)
    expect([run.status, agentA().stopped, left()]).toEqual(['running', false, [idOf(A)]])
    expect(await stopRunTimer()).toMatchObject({ ok: true, runs: [{ runId: run.id }], timers: [{ instanceId: 'iA' }] })
    expect([agentA().stopped, left(), logged()]).toEqual([true, [], [['iA', 90]]])
  })

  // It is over at once, unlike a process told to stop.
  test('stopped by stop-ai before, its timer is left to the user', async () => {
    show(A)
    expect(await stopAi()).toMatchObject({ ok: true, runs: [{ status: 'stopped' }] })
    now(90)
    expect(await stopTimer()).toMatchObject(REPLACED)
    expect([left(), logged()]).toEqual([[idOf(A)], []])
    expect(await handler.handle({ requestId: 'request', op: 'stop-timer', taskId: TASK_ID })).toMatchObject({ ok: true, timers: [{ instanceId: 'iA' }] })
    expect([left(), logged()]).toEqual([[], [['iA', 90]]])
  })

  test('closed before with its timer, it has nothing left to stop', async () => {
    const other = timer('iD', at(0))
    const view = show(A)
    now(30)
    await view.stopTaskOfRun(run)
    window.manager.stopRun(run.id)
    await flush()
    expect(window.manager.getRuns()).toHaveLength(0)
    expect(await stopTimer()).toMatchObject({ ok: true, reason: 'not_running', runs: [], timers: [] })
    save(other)
    expect(await stopTimer()).toMatchObject(REPLACED)
    expect([left(), logged()]).toEqual([[idOf(other)], [['iA', 30]]])
  })

  test.each([['another row', 'iB'], ['the same row', 'iA']])('the chat started after it on %s goes on', async (_row, instanceId) => {
    const view = show(A)
    now(30)
    await view.stopInstance(view.taskInstances[0])
    await flush()
    now(60)
    await play(instanceId)
    const next = await window.manager.startRun(taskFile(NOTE), { mode: 'chat', instanceId })
    await flush()
    now(90)
    expect(await stopTimer()).toMatchObject(REPLACED)
    expect([next.status, window.agents.map((agent) => agent.stopped)]).toEqual(['running', [true, false]])
    expect(left()).toEqual([[TODAY, instanceId, iso(60)]])
    expect(logged()).toEqual([['iA', 30]])
  })

  test.each([['another row', 'iB'], ['the same row', 'iA']])('%s played while its timer is logged is left alone', async (_row, instanceId) => {
    show(A)
    now(90)
    during.append = () => play(instanceId)
    expect(await stopTimer()).toMatchObject({ ok: true, timers: [{ instanceId: 'iA', startedAt: iso(0) }] })
    expect(agentA().stopped).toBe(true)
    expect(left()).toEqual([[TODAY, instanceId, iso(90)]])
    expect(logged()).toEqual([['iA', 90]])
  })
})
