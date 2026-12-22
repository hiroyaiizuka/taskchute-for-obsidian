import { TFile } from 'obsidian'
import type { AiRunExitOutcome } from '@/features/ai-task/services/dispatchers/Dispatcher'
import { RunningTasksService, taskFromRunningRecord } from '@/features/core/services/RunningTasksService'
import { TaskExecutionService } from '@/features/core/services/TaskExecutionService'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { watchSessionTaskEnds } from '@/features/goal/sessionTaskEnd'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import type { TaskChutePluginLike, TaskInstance } from '@/types'
import { harness, type Harness, VAULT } from './sessionTaskHarness'

jest.mock('obsidian', () => ({
  ...jest.requireActual('obsidian'),
  FileSystemAdapter: class {},
}))

/**
 * A session's process ends and its CLI's end was never seen. Its task closes
 * at that end, and what was started while that end was being handled goes on.
 * Read from what is saved: the running timers and the execution log.
 */

const DATE_ONLY = [
  'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
  'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
  'setTimeout', 'clearTimeout',
] as const
const TIMERS = 'Log/running-task.json'
/** 09:00:00 local time, plus seconds. */
const at = (seconds: number) => new Date(2026, 11, 18, 9, 0).getTime() + seconds * 1000
const ENDED = at(40)
const succeeded: AiRunExitOutcome = { status: 'succeeded', exitCode: 0, signal: null }

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

let h: Harness

/** Row iA is timed from 09:00:00 and its session is at work; `shown`: a view shows the row. */
async function runningSession(shown: boolean) {
  jest.useFakeTimers({ now: at(0), doNotFake: [...DATE_ONLY] })
  h = harness()
  const { manager } = h
  const plugin = h.plugin as unknown as TaskChutePluginLike
  Object.assign(plugin.settings, { deviceId: 'device' })
  Object.assign(plugin.pathManager, { getLogDataPath: () => 'Log', ensureFolderExists: async () => undefined })
  const note = await h.plugin.app.vault.create('Tasks/A.md', '---\ntaskId: tc-task-A\nai_task: true\n---\n')
  const saved = new Map([[TIMERS, '[]']])
  /** What the person does while the timers are read, or while a view is made. */
  const meanwhile: { reading?: () => Promise<void>; preparing?: () => Promise<void> } = {}
  const once = async (moment: keyof typeof meanwhile) => {
    const act = meanwhile[moment]
    delete meanwhile[moment]
    await act?.()
  }
  const { vault } = h.plugin.app
  const [noteAt, readNote] = [vault.getAbstractFileByPath, vault.read]
  vault.getAbstractFileByPath = (path) => (saved.has(path) ? Object.assign(new TFile(), { path }) : noteAt(path))
  vault.read = async (file) => {
    if (file.path !== TIMERS) return readNote(file)
    await once('reading')
    return saved.get(TIMERS)!
  }
  Object.assign(vault.adapter, {
    exists: async (path: string) => saved.has(path),
    read: async (path: string) => saved.get(path) ?? '',
    write: async (path: string, text: string) => { saved.set(path, text) },
    append: async (path: string, text: string) => { saved.set(path, (saved.get(path) ?? '') + text) },
  })

  const makeView = () => {
    const view = Object.create(TaskChuteView.prototype) as TaskChuteView
    Object.assign(view, {
      app: plugin.app, plugin, taskInstances: [], currentDate: new Date(), aiStartGenerations: new WeakMap(),
      runningTasksService: new RunningTasksService(plugin), taskExecutionService: new TaskExecutionService(view),
      executionLogService: new ExecutionLogService(plugin), tv: (_key: string, fallback: string) => fallback,
      startGlobalTimer: () => undefined, renderTaskList: () => undefined, sortTaskInstancesByTimeOrder: () => undefined,
      saveTaskOrders: async () => undefined,
      aiTaskObsidianLinkCoordinator: { handleSourceStopped: async () => undefined },
      aiTaskLinkSync: { afterStopped: async () => undefined },
      // A real reload builds every row; only the running ones matter here.
      reloadTasksAndRestore: async () => {
        view.taskInstances = (await new RunningTasksService(plugin).loadAll()).map((timer): TaskInstance => ({
          task: taskFromRunningRecord(timer), instanceId: timer.instanceId!, slotKey: 'none', state: 'running',
          startTime: new Date(timer.startTime), date: timer.date,
        }))
      },
    })
    return view
  }
  /** ▶ on a row of the note: its timer, then its AI. */
  const play = async (view: TaskChuteView, instanceId: string) => {
    const row: TaskInstance = {
      instanceId, state: 'idle', slotKey: 'none',
      task: { file: note, path: note.path, name: 'A', taskId: 'tc-task-A', frontmatter: { ai_task: true, taskId: 'tc-task-A' }, isRoutine: false },
    }
    view.taskInstances.push(row)
    expect(await view.taskExecutionService.startInstance(row)).toBe(true)
    const prepared = await manager.prepareSessionRun(note, {
      host: 'claude', mode: 'brainstorm', effort: 'automatic', modelId: '', session: { cwd: VAULT, prompt: 'Plan' },
    })
    return manager.startPreparedRun(prepared, { instanceId })
  }

  const board = makeView()
  Object.assign(h.plugin.taskChuteViews!, {
    getViews: () => (shown ? [board] : []),
    createBackgroundView: async () => {
      await once('preparing')
      return { view: makeView(), close: () => undefined }
    },
  })
  const run = await play(board, 'iA')
  watchSessionTaskEnds(h.plugin as never)

  const time = (value: string | number) => new Date(value).toTimeString().slice(0, 8)
  return {
    board, play, run, meanwhile,
    /** The session's process ends, at 09:00:40 unless the device's clock says otherwise, and all that follows from it. */
    async end(outcome: AiRunExitOutcome = succeeded, clock = ENDED) {
      jest.setSystemTime(clock)
      h.exit(0, outcome)
      await flush()
    },
    timers: () => (JSON.parse(saved.get(TIMERS)!) as Array<{ instanceId: string; startTime: string }>)
      .map((timer) => `${timer.instanceId} ${time(timer.startTime)}`),
    log: () => [...saved].filter(([path]) => path.endsWith('.jsonl')).flatMap(([, text]) => text.trim().split('\n'))
      .map((line) => (JSON.parse(line) as { payload: { instanceId: string; startTime: string; stopTime: string } }).payload)
      .map((entry) => `${entry.instanceId} ${entry.startTime}-${entry.stopTime}`),
    status: (runId: string) => manager.getRun(runId)?.status,
  }
}

afterEach(() => {
  h.manager.dispose()
  jest.useRealTimers()
})

test.each([
  ['the timers are read', true, 'reading'],
  ['a view is prepared to stop it', false, 'preparing'],
] as const)('a row started after the session ended, while %s, goes on with its AI', async (_moment, shown, moment) => {
  const s = await runningSession(shown)
  let later = ''
  s.meanwhile[moment] = async () => {
    jest.setSystemTime(at(45))
    later = (await s.play(s.board, 'iB')).id
  }
  await s.end()
  expect(s.timers()).toEqual(['iB 09:00:45'])
  expect(s.log()).toEqual(['iA 09:00:00-09:00:40'])
  expect(s.status(later)).toBe('running')
})

test('the same row stopped by hand and started again after the session ended goes on with its AI', async () => {
  const s = await runningSession(true)
  let later = ''
  s.meanwhile.reading = async () => {
    await s.board.stopInstance(s.board.taskInstances[0])
    s.board.taskInstances = []
    jest.setSystemTime(at(42))
    later = (await s.play(s.board, 'iA')).id
  }
  await s.end()
  expect(s.timers()).toEqual(['iA 09:00:42'])
  expect(s.log()).toEqual(['iA 09:00:00-09:00:40'])
  expect(s.status(later)).toBe('running')
})

test.each([
  succeeded,
  { status: 'failed', exitCode: 1, signal: null },
  { status: 'stopped', exitCode: null, signal: 'SIGTERM' },
] satisfies AiRunExitOutcome[])('a session that $status closes its task at that time, however long the stop takes', async (outcome) => {
  const s = await runningSession(false)
  s.meanwhile.preparing = async () => { jest.setSystemTime(at(70)) }
  await s.end(outcome)
  expect(s.status(s.run.id)).toBe(outcome.status)
  expect(s.timers()).toEqual([])
  expect(s.log()).toEqual(['iA 09:00:00-09:00:40'])
})

test('a session that ends after the clock went back past its start still closes its task, at that start', async () => {
  const s = await runningSession(true)
  await s.end(succeeded, at(-90))
  expect(s.timers()).toEqual([])
  expect(s.log()).toEqual(['iA 09:00:00-09:00:00'])
})

test.each([
  ['at the moment the session ended is closed with it', 0, [], ['iA 09:00:00-09:00:40', 'iB 09:00:40-09:00:40']],
  ['a millisecond later goes on', 1, ['iB 09:00:40'], ['iA 09:00:00-09:00:40']],
])('a timer started %s', async (_case, after, timers, log) => {
  const s = await runningSession(true)
  s.meanwhile.reading = async () => {
    jest.setSystemTime(ENDED + after)
    await s.play(s.board, 'iB')
    jest.setSystemTime(at(45))
  }
  await s.end()
  expect(s.timers()).toEqual(timers)
  expect(s.log().sort()).toEqual(log)
})
