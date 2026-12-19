import { Notice, TFile, type WorkspaceLeaf } from 'obsidian'
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { CLI_EXIT_MARKER } from '@/features/ai-task/services/cliExit'
import type { TerminalRunCallbacks, TerminalRunHandle } from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { AiRequestHandler, type AiRequestRunningTimer, type AiRequestTaskNote } from '@/features/ai-task/uri/AiRequestHandler'
import { startGoalSession } from '@/features/goal/goalSession'
import { resumeSessionTask } from '@/features/goal/resumeSessionTask'
import { watchSessionTaskEnds } from '@/features/goal/sessionTaskEnd'
import type { AiSessionLaunchChoice } from '@/features/ai-task/config/aiLaunchChoice'
import type { AiRunRecord } from '@/features/ai-task/types'
import { TaskChuteViewController } from '@/app/taskchute/TaskChuteViewController'
import { VIEW_TYPE_TASKCHUTE, type TaskChutePluginLike, type TaskInstance } from '@/types'
import { getToday } from '@/utils/date'
import { frontmatterOf, harness, type Harness } from './sessionTaskHarness'

jest.mock('obsidian', () => ({
  ...jest.requireActual('obsidian'),
  FileSystemAdapter: class {},
}))

/**
 * LEV-607: a goal or project session's task ends when its CLI ends (/exit or
 * failing), not when its terminal, which goes on as a shell, is closed. The
 * terminal's bootstrap writes the CLI's exit code and end time to the file
 * named in TASKCHUTE_AI_CLI_EXIT_FILE, then prints a marker.
 */

const DATE_ONLY = [
  'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
  'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
  'setTimeout', 'clearTimeout',
] as const
// Local times, so the day of each is 2026-12-18 (and 12-19) in any time zone.
const STARTED = new Date(2026, 11, 18, 9, 0).getTime()
const CLI_ENDED = new Date(2026, 11, 18, 9, 20).getTime()
const LATER = new Date(2026, 11, 18, 9, 30).getTime()
const NEXT_DAY = new Date(2026, 11, 19, 8, 0).getTime()
const LEDGER = 'Log/running-task.json'
const picked = { host: 'claude', modelId: '', effort: 'automatic' } as const

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

/** A session's task running in TaskChute: its note, its timer, a view that stops it, and ai-status. */
async function runningSession(options: { persistent?: boolean; conversation?: () => string | null } = {}) {
  jest.useFakeTimers({ now: STARTED, doNotFake: [...DATE_ONLY] })
  const h = harness({ cliExit: true, ...options })
  const runId = (await startGoalSession(h.plugin as never, h.goal, 'brainstorm', { choice: { ...picked, mode: 'brainstorm' } }))!
  const { file, content } = h.taskNotes()[0]
  const note: AiRequestTaskNote = {
    taskId: String(frontmatterOf(content).taskId), path: file.path, name: file.basename, isAiTask: true,
  }
  const ledgerFile = Object.assign(new TFile(), { path: LEDGER, basename: 'running-task', extension: 'json' })
  const setLedger = (timers: AiRequestRunningTimer[]) => h.files.set(LEDGER, { file: ledgerFile, content: JSON.stringify(timers) })
  const ledger = () => JSON.parse(h.files.get(LEDGER)!.content) as AiRequestRunningTimer[]
  setLedger([{ taskPath: note.path, taskTitle: note.name, taskId: note.taskId!, instanceId: 'row-1', startTime: new Date(STARTED).toISOString(), date: '2026-12-18' } as AiRequestRunningTimer])
  const stops: Array<Date | undefined> = []
  const view = {
    hasRunningTimerOnScreen: (path: string) => ledger().some((timer) => timer.taskPath === path),
    stopTaskTimersForRequest: async (path: string, at?: Date) => {
      stops.push(at)
      setLedger(ledger().filter((timer) => timer.taskPath !== path || (at !== undefined && Date.parse(timer.startTime) > at.getTime())))
    },
    reloadTasksAndRestore: async () => undefined,
  }
  Object.assign(h.plugin, { pathManager: { ...h.plugin.pathManager, getLogDataPath: () => 'Log' } })
  Object.assign(h.plugin.taskChuteViews!, { getViews: () => [view] })
  watchSessionTaskEnds(h.plugin as never)
  const startAiTask = jest.fn(async () => 'started' as const)
  const requests = new AiRequestHandler({
    unavailableReason: () => null,
    // The plugin's runtime of the moment: another one once Obsidian opens again.
    getManager: () => h.plugin.aiTaskManager,
    findTask: (taskId) => (taskId === note.taskId ? note : null),
    taskAtPath: (path) => (path === note.path ? note : null),
    isRunOfTask: (run, path) => run.taskPath === path,
    loadRunningTimers: async () => ledger(),
    startAiTask,
    reconcileInterruptedRuns: async () => undefined,
    stopTaskTimers: async (path) => {
      setLedger(ledger().filter((timer) => timer.taskPath !== path))
      return 'done'
    },
    closeRunTabs: () => undefined,
  })
  const ask = (params: Record<string, string>) => requests.handle({ requestId: 'req-1', taskId: note.taskId!, ...params })
  const exitFile = (h.start.mock.calls[0][0].envPatch as Record<string, string>).TASKCHUTE_AI_CLI_EXIT_FILE
  /** What the bootstrap does when the CLI exits with `code` at `endedAt`. */
  const cliExits = (code: number, endedAt = CLI_ENDED) => {
    h.cliExitFiles.set(exitFile, `${code} ${endedAt / 1000}\n`)
    h.print(0, `bye\r\n${CLI_EXIT_MARKER.slice(0, 9)}`)
    h.print(0, `${CLI_EXIT_MARKER.slice(9)}$ `)
  }
  return { h, runId, note, ledger, setLedger, stops, ask, startAiTask, exitFile, cliExits }
}

type Session = Awaited<ReturnType<typeof runningSession>>
let session: Session | undefined

afterEach(() => {
  session?.h.manager.dispose()
  // The runtime of Obsidian opened again.
  const current = session?.h.plugin.aiTaskManager
  if (current !== session?.h.manager) current?.dispose()
  session = undefined
  jest.useRealTimers()
})

test('a session AI is given its own CLI exit file, made empty before it starts', async () => {
  session = await runningSession()
  const { exitFile, runId, h } = session
  expect(exitFile).toBe(`/tmp/taskchute-${runId}.cli-exit`)
  expect(h.cliExitFiles.get(exitFile)).toBe('')
})

test('while the CLI runs, ai-status shows the session as its task: its taskId and one timer', async () => {
  session = await runningSession()
  const { ask, note, runId } = session
  await expect(ask({ op: 'ai-status' })).resolves.toMatchObject({
    ok: true,
    runs: [{ runId, kind: 'task', status: 'running', taskId: note.taskId, taskPath: note.path, endedAt: null, cliEndedAt: null }],
    timers: [{ taskId: note.taskId, path: note.path, instanceId: 'row-1' }],
  })
})

test('the CLI ending stops the task at its end, writes the note as of then, and leaves the terminal running', async () => {
  session = await runningSession()
  const { h, runId, note, stops, ask, exitFile, cliExits } = session
  jest.setSystemTime(LATER)
  cliExits(1)
  await flush()

  expect(stops).toEqual([new Date(CLI_ENDED)])
  expect(h.manager.getRun(runId)).toMatchObject({ status: 'running', cliEndedAt: CLI_ENDED })
  expect(h.writeTerminalRunLog).toHaveBeenCalledTimes(1)
  expect(h.writeTerminalRunLog.mock.calls[0][0]).toMatchObject({ id: runId, status: 'failed', exitCode: 1, endedAt: CLI_ENDED })
  expect(h.cliExitFiles.has(exitFile)).toBe(false)
  expect(h.sessionState.load().find((item) => item.record.id === runId)?.record.cliEndedAt).toBe(CLI_ENDED)
  await expect(ask({ op: 'ai-status' })).resolves.toMatchObject({
    ok: true,
    runs: [{ runId, kind: 'task', status: 'running', taskId: note.taskId, endedAt: null, cliEndedAt: new Date(CLI_ENDED).toISOString() }],
    timers: [],
  })
})

test('closing the shell afterwards writes no second note and stops nothing more, not the task started again', async () => {
  session = await runningSession()
  const { h, runId, note, stops, ledger, setLedger, cliExits } = session
  jest.setSystemTime(LATER)
  cliExits(0, STARTED + 60_000)
  await flush()
  expect(h.readAndDeleteFile.mock.calls).toEqual([['/tmp/log']])
  // ▶ on its row again, before the old shell is closed.
  const again = { taskPath: note.path, taskTitle: note.name, taskId: note.taskId!, instanceId: 'row-2', startTime: new Date(LATER).toISOString(), date: '2026-12-18' } as AiRequestRunningTimer
  setLedger([again])
  const changes: string[] = []
  h.manager.onChange((record, change) => {
    if (record.id === runId) changes.push(`${record.status} ${change}`)
  })
  h.exit(0, { status: 'succeeded', exitCode: 0, signal: null })
  await flush()

  expect(h.manager.getRun(runId)?.status).toBe('succeeded')
  expect(stops).toHaveLength(1)
  expect(ledger()).toEqual([again])
  expect(h.writeTerminalRunLog).toHaveBeenCalledTimes(1)
  expect(h.writeTerminalRunLog.mock.calls[0][0]).toMatchObject({ status: 'succeeded', exitCode: 0, endedAt: STARTED + 60_000 })
  // Closed: its transcript was read once, when the CLI ended, and the tab may go.
  expect(h.readAndDeleteFile).toHaveBeenCalledTimes(1)
  expect(changes.at(-1)).toBe('succeeded persisted')
})

test('once the CLI ended, the task can start again: ▶, reopening, or tco start-ai', async () => {
  session = await runningSession()
  const { h, note, ask, startAiTask, cliExits } = session
  // A copy of the note has its taskId.
  const copy = { taskPath: 'Tasks/copy.md', taskId: note.taskId! }
  expect(h.manager.getActiveRunForTask(note.path)).toBeDefined()
  expect(h.manager.isHeldByAnotherNote(copy)).toBe(true)
  await expect(ask({ op: 'start-ai' })).resolves.toMatchObject({ ok: true, reason: 'already_running' })

  cliExits(0)
  await flush()
  expect(h.manager.getActiveRunForTask(note.path)).toBeUndefined()
  expect(h.manager.isHeldByAnotherNote(copy)).toBe(false)
  expect(h.manager.hasTaskRunLifecycle(note.path)).toBe(false)
  // The timer it started is still its own until stopped; one started since is not.
  expect(h.manager.hasTaskRunLifecycle(note.path, { instanceId: 'row-1', timerStartedAt: STARTED, taskId: note.taskId! })).toBe(true)
  expect(h.manager.hasTaskRunLifecycle(note.path, { instanceId: 'row-1', timerStartedAt: CLI_ENDED + 1, taskId: note.taskId! })).toBe(false)
  await expect(ask({ op: 'start-ai' })).resolves.toMatchObject({ ok: true, task: { taskId: note.taskId } })
  expect(startAiTask).toHaveBeenCalledWith(note.taskId)
})

test('stopping the task after its CLI ended (■ on its row, as the end does) leaves the shell running', async () => {
  session = await runningSession()
  const { h, runId, note, cliExits } = session
  cliExits(0)
  await flush()

  // What TaskChute does when the row's timer stops: the run that holds the task stops with it.
  expect(h.manager.requestStopForTask(note.path, { evenIfRenamed: true })).toBe(false)
  expect(h.manager.getRun(runId)?.status).toBe('running')
  expect(h.start.mock.results[0].value.stop).not.toHaveBeenCalled()
})

/** A session's task whose CLI ended (at CLI_ENDED, read at LATER): its shell is left running. */
async function cliEndedSession(options: Parameters<typeof runningSession>[0] = {}) {
  session = await runningSession(options)
  jest.setSystemTime(LATER)
  session.cliExits(0)
  await flush()
  return session
}

test('ai-status gives when the CLI ended as an ISO 8601 UTC string, the only form tco reads', async () => {
  const { runId, ask } = await cliEndedSession()
  const answer = (await ask({ op: 'ai-status' })) as unknown as { runs: Array<{ runId: string; cliEndedAt: unknown }> }
  expect(answer.runs.find((run) => run.runId === runId)?.cliEndedAt).toEqual(
    expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
  )
})

test('tco stop-ai after the CLI ended leaves the shell: nothing of the task runs', async () => {
  const { h, runId, note, ask } = await cliEndedSession()
  await expect(ask({ op: 'stop-ai' })).resolves.toMatchObject({ ok: true, reason: 'not_running', task: { taskId: note.taskId }, runs: [] })
  expect(h.manager.getRun(runId)?.status).toBe('running')
  expect(h.start.mock.results[0].value.stop).not.toHaveBeenCalled()
})

test('tco start-ai after the CLI ended does not answer with the shell left as the run it started', async () => {
  const { note, ask } = await cliEndedSession()
  await expect(ask({ op: 'start-ai' })).resolves.toMatchObject({ ok: true, task: { taskId: note.taskId }, runs: [] })
})

test('tco stop-timer after the CLI ended names no run for a timer started again', async () => {
  const { note, ask, setLedger } = await cliEndedSession()
  setLedger([{ taskPath: note.path, taskTitle: note.name, taskId: note.taskId!, instanceId: 'row-2', startTime: new Date(LATER).toISOString(), date: '2026-12-18' } as AiRequestRunningTimer])
  await expect(ask({ op: 'stop-timer' })).resolves.toMatchObject({ ok: true, runs: [], timers: [{ instanceId: 'row-2' }] })
})

test('the marker counts once, and only after the file says when', async () => {
  session = await runningSession()
  const { h, runId, stops, exitFile } = session
  jest.setSystemTime(LATER)
  h.print(0, CLI_EXIT_MARKER)
  await flush()
  expect(h.manager.getRun(runId)?.cliEndedAt).toBeUndefined()
  expect(h.cliExitFiles.get(exitFile)).toBe('')

  h.cliExitFiles.set(exitFile, `0 ${CLI_ENDED / 1000}\n`)
  h.print(0, CLI_EXIT_MARKER)
  h.print(0, CLI_EXIT_MARKER)
  await flush()
  expect(h.manager.getRun(runId)?.cliEndedAt).toBe(CLI_ENDED)
  expect(stops).toHaveLength(1)
  expect(h.writeTerminalRunLog).toHaveBeenCalledTimes(1)
})

test('an end time outside the run is held to it', async () => {
  session = await runningSession()
  const { h, runId, cliExits } = session
  jest.setSystemTime(LATER)
  cliExits(0, LATER + 3_600_000)
  await flush()
  expect(h.manager.getRun(runId)?.cliEndedAt).toBe(LATER)
})

test('a CLI that failed within the second it started ends the task at its start, not before', async () => {
  session = await runningSession()
  const { h, runId, stops, cliExits } = session
  // The bootstrap writes whole seconds, by a clock that may lag the plugin's.
  const started = h.manager.getRun(runId)!.startedAt
  cliExits(127, Math.floor(started / 1000) * 1000 - 1000)
  await flush()
  expect(h.manager.getRun(runId)?.cliEndedAt).toBe(started)
  expect(stops).toEqual([new Date(started)])
})

test('a CLI that ended while the window was reloading is read when the terminal is reattached', async () => {
  session = await runningSession({ persistent: true })
  const { h, runId, stops, exitFile } = session
  h.manager.prepareForRendererReload()
  jest.setSystemTime(LATER)
  h.cliExitFiles.set(exitFile, `0 ${CLI_ENDED / 1000}\n`)

  const attached: { callbacks?: TerminalRunCallbacks } = {}
  const attach = jest.fn((sessionId: string, callbacks: TerminalRunCallbacks): TerminalRunHandle => {
    attached.callbacks = callbacks
    return { sessionId, write: jest.fn(), resize: jest.fn(), stop: jest.fn(), forceKill: jest.fn() }
  })
  const reloaded = new AiTaskManager({
    ...h.deps,
    terminal: { ...h.deps.terminal, dispatcher: { isPersistent: true, start: h.start, attach } },
  })
  Object.assign(h.plugin, { aiTaskManager: reloaded })
  watchSessionTaskEnds(h.plugin as never)
  try {
    expect(attach).toHaveBeenCalledTimes(1)
    attached.callbacks?.onAttached?.(1, '/tmp/log')
    await flush()
    expect(reloaded.getRun(runId)).toMatchObject({ status: 'running', cliEndedAt: CLI_ENDED })
    expect(stops).toEqual([new Date(CLI_ENDED)])
    expect(h.cliExitFiles.has(exitFile)).toBe(false)
  } finally {
    reloaded.dispose()
  }
})

test('a session whose terminal ends as the plugin stops leaves no CLI exit file behind', async () => {
  session = await runningSession()
  const { h, exitFile } = session
  h.manager.dispose()
  h.exit(0, { status: 'stopped', exitCode: null, signal: 'SIGTERM' })
  await flush()
  expect(h.cliExitFiles.has(exitFile)).toBe(false)
})

test('a session that cannot be reattached after a reload leaves no CLI exit file behind', async () => {
  session = await runningSession({ persistent: true })
  const { h, runId, exitFile } = session
  h.manager.prepareForRendererReload()
  const reloaded = new AiTaskManager({ ...h.deps, terminal: { ...h.deps.terminal, dispatcher: { start: h.start } } })
  try {
    await flush()
    expect(reloaded.getRun(runId)?.status).toBe('interrupted')
    expect(h.cliExitFiles.has(exitFile)).toBe(false)
  } finally {
    reloaded.dispose()
  }
})

test('a session started where no CLI exit file can be made ends with its shell, as before', async () => {
  jest.useFakeTimers({ now: STARTED, doNotFake: [...DATE_ONLY] })
  const h: Harness = harness()
  try {
    const runId = (await startGoalSession(h.plugin as never, h.goal, 'brainstorm', { choice: { ...picked, mode: 'brainstorm' } }))!
    expect(h.start.mock.calls[0][0].envPatch).not.toHaveProperty('TASKCHUTE_AI_CLI_EXIT_FILE')
    h.print(0, CLI_EXIT_MARKER)
    await flush()
    expect(h.manager.getRun(runId)?.cliEndedAt).toBeUndefined()
  } finally {
    h.manager.dispose()
  }
})

type Row = { instanceId: string; state: 'running' | 'done' | 'idle'; startedAt: number }

/** A real TaskChute view on today over the session's runtime, its rows (by default the one it started, running) restored from the ledger. */
function taskChuteView(
  manager: AiTaskManager,
  note: AiRequestTaskNote,
  rows: Row[] = [{ instanceId: 'row-1', state: 'running', startedAt: STARTED }],
  file: TFile = Object.assign(new TFile(), { path: note.path, basename: note.name, extension: 'md' }),
) {
  const plugin = {
    app: {
      vault: {
        getAbstractFileByPath: jest.fn(() => null), getMarkdownFiles: jest.fn(() => []), getFiles: jest.fn(() => []),
        read: jest.fn(async () => ''), modify: jest.fn(), create: jest.fn(), on: jest.fn(() => ({ detach: jest.fn() })),
        adapter: { stat: jest.fn(async () => ({ ctime: 1, mtime: 1 })), exists: jest.fn(async () => false), read: jest.fn(async () => '{}'), write: jest.fn(), mkdir: jest.fn() },
      },
      metadataCache: { getFileCache: jest.fn(() => null) },
      workspace: { openLinkText: jest.fn() },
      setting: { open: jest.fn(), openTabById: jest.fn() },
      commands: { commands: {}, executeCommandById: jest.fn() },
    },
    settings: { slotKeys: {}, useOrderBasedSort: true, taskFolderPath: 'TASKS', projectFolderPath: 'PROJECTS', logDataPath: 'LOGS', reviewDataPath: 'REVIEWS', aiRobotButtonEnabled: false, aiTaskEnabled: true },
    saveSettings: jest.fn(),
    pathManager: {
      getTaskFolderPath: () => 'TASKS', getProjectFolderPath: () => 'PROJECTS', getLogDataPath: () => 'LOGS', getReviewDataPath: () => 'REVIEWS',
      ensureFolderExists: jest.fn(), getLogYearPath: (year: string | number) => `${year}`, ensureYearFolder: jest.fn(async (year: string | number) => `${year}`), validatePath: () => ({ valid: true }),
    },
    dayStateService: { loadDay: jest.fn(async () => ({ hiddenRoutines: [], deletedInstances: [], duplicatedInstances: [], slotOverrides: {}, orders: {} })), saveDay: jest.fn(async () => undefined), consumeLocalStateWrite: jest.fn(() => false) },
    routineAliasService: { getRouteNameFromAlias: jest.fn((name: string) => name), loadAliases: jest.fn().mockResolvedValue({}) },
    manifest: { id: 'taskchute-plus' },
    _notify: jest.fn(),
    aiTaskManager: manager,
  } as unknown as TaskChutePluginLike
  const view = new TaskChuteView({ containerEl: document.createElement('div') } as unknown as WorkspaceLeaf, plugin)
  view.containerEl = document.createElement('div')
  view.renderTaskList = jest.fn()
  const instances: TaskInstance[] = rows.map((row) => ({
    task: { file, frontmatter: { ai_task: true, taskId: note.taskId }, path: note.path, name: note.name, taskId: note.taskId } as never,
    instanceId: row.instanceId, state: row.state, slotKey: 'none', startTime: new Date(row.startedAt),
  }))
  const stopInstance = jest.fn<Promise<boolean>, [TaskInstance, Date?]>(async (target) => {
    target.state = 'done'
    return true
  })
  Object.assign(view, {
    taskExecutionService: { startInstance: jest.fn(), stopInstance },
    // Its load restores the rows from the ledger.
    taskReloadCoordinator: { reloadTasksAndRestore: async () => { view.taskInstances = instances } },
  })
  const idled = jest.spyOn(view.runningTasksService, 'deleteByInstanceOrPathStrict').mockImplementation(async (_owner, before) => {
    await before?.()
    return 1
  })
  jest.spyOn(view.runningTasksService, 'loadAll').mockResolvedValue([])
  jest.spyOn(view, 'removeTaskLogForInstanceOnDate').mockResolvedValue(undefined)
  const outcome = () => ({
    states: Object.fromEntries(instances.map((row) => [row.instanceId, row.state])),
    idled: idled.mock.calls.length,
    stopped: stopInstance.mock.calls.map(([row, at]) => [row.instanceId, at]),
  })
  return { view, outcome, file }
}

test('with no TaskChute view showing the row, its CLI ending still stops its timer at that time, in a view of its own', async () => {
  session = await runningSession()
  const { h, note, runId, cliExits } = session
  const { view, outcome } = taskChuteView(h.manager, note)
  const close = jest.fn()
  Object.assign(h.plugin.taskChuteViews!, { getViews: () => [], createBackgroundView: jest.fn(async () => ({ view, close })) })

  jest.setSystemTime(LATER)
  cliExits(0)
  await flush()

  expect(h.manager.getRun(runId)).toMatchObject({ status: 'running', cliEndedAt: CLI_ENDED })
  expect(close).toHaveBeenCalledTimes(1)
  expect(outcome()).toEqual({ states: { 'row-1': 'done' }, idled: 0, stopped: [['row-1', new Date(CLI_ENDED)]] })
})

test('a TaskChute view reloading between the CLI ending and its stop keeps the row running for that stop', async () => {
  session = await runningSession()
  const { h, note, runId, cliExits } = session
  const { view, outcome } = taskChuteView(h.manager, note)
  // Nothing stops it yet: the reload comes first.
  Object.assign(h.plugin.taskChuteViews!, { getViews: () => [], createBackgroundView: jest.fn(async () => null) })
  jest.setSystemTime(LATER)
  cliExits(0)
  await flush()
  expect(h.manager.getRun(runId)).toMatchObject({ status: 'running', cliEndedAt: CLI_ENDED })

  await view.reloadTasksAndRestore()
  expect(outcome()).toEqual({ states: { 'row-1': 'running' }, idled: 0, stopped: [] })

  await view.stopTaskTimersForRequest(note.path, new Date(CLI_ENDED))
  expect(outcome()).toEqual({ states: { 'row-1': 'done' }, idled: 0, stopped: [['row-1', new Date(CLI_ENDED)]] })
})

const timerOf = (note: AiRequestTaskNote, instanceId: string, startedAt: number) =>
  ({ taskPath: note.path, taskTitle: note.name, taskId: note.taskId!, instanceId, startTime: new Date(startedAt).toISOString(), date: '2026-12-18' }) as AiRequestRunningTimer

/** The same task started again as its next run, on row-2, as reopening the conversation or ▶ on its row does. */
async function startAgain(h: Harness) {
  const [file, , , choice] = h.startPickedAiTask.mock.calls[0]
  return h.manager.startPreparedRun(await h.manager.prepareSessionRun(file, choice), { instanceId: 'row-2' })
}

/**
 * Obsidian opens again an hour later, on a runtime of its own. The broker
 * still has the terminals `kept` names (by the order they started) and lost
 * the others while Obsidian was closed.
 */
async function openAgain(h: Harness, kept: (index: number) => boolean = () => false) {
  h.manager.prepareForRendererReload()
  jest.setSystemTime(LATER + 3_600_000)
  const attached: TerminalRunCallbacks[] = []
  const attach = jest.fn((sessionId: string, callbacks: TerminalRunCallbacks): TerminalRunHandle => {
    attached.push(callbacks)
    return { sessionId, write: jest.fn(), resize: jest.fn(), stop: jest.fn(), forceKill: jest.fn() }
  })
  const reloaded = new AiTaskManager({ ...h.deps, terminal: { ...h.deps.terminal, dispatcher: { isPersistent: true, start: h.start, attach } } })
  Object.assign(h.plugin, { aiTaskManager: reloaded })
  watchSessionTaskEnds(h.plugin as never)
  attached.forEach((callbacks, index) => (kept(index) ? callbacks.onAttached?.(1, '/tmp/log') : callbacks.onUnavailable?.()))
  await flush()
  return reloaded
}

test('a session whose CLI had ended holds nothing of its task once Obsidian opens again without its shell', async () => {
  const { h, runId, note } = await cliEndedSession({ persistent: true })
  const reloaded = await openAgain(h)
  expect(reloaded.getRun(runId)).toMatchObject({ status: 'interrupted', cliEndedAt: CLI_ENDED })
  expect(reloaded.hasTaskRunLifecycle(note.path)).toBe(false)

  const { view, outcome } = taskChuteView(reloaded, note, [{ instanceId: 'row-1', state: 'done', startedAt: STARTED }])
  await view.reloadTasksAndRestore()
  expect(outcome()).toEqual({ states: { 'row-1': 'done' }, idled: 0, stopped: [] })
  expect(reloaded.hasTaskRunLifecycle(note.path)).toBe(false)
})

test('a session whose CLI had ended holds nothing of its task after a reload with no terminals to reattach', async () => {
  const { h, runId, note } = await cliEndedSession({ persistent: true })
  h.manager.prepareForRendererReload()
  const reloaded = new AiTaskManager({ ...h.deps, terminal: { ...h.deps.terminal, dispatcher: { start: h.start } } })
  Object.assign(h.plugin, { aiTaskManager: reloaded })
  await flush()
  expect(reloaded.getRun(runId)).toMatchObject({ status: 'interrupted', cliEndedAt: CLI_ENDED })
  expect(reloaded.hasTaskRunLifecycle(note.path)).toBe(false)
})

test('tco start-ai starts a session whose CLI had ended again once Obsidian opens again without its shell', async () => {
  const { h, note, ask, startAiTask } = await cliEndedSession({ persistent: true })
  await openAgain(h)
  const answer = await ask({ op: 'start-ai' })
  expect(answer).toMatchObject({ ok: true, task: { taskId: note.taskId } })
  expect(answer).not.toHaveProperty('reason')
  expect(startAiTask).toHaveBeenCalledWith(note.taskId)
})

/**
 * The TaskChute view on today that reopening the conversation from the
 * history starts its task in, through the view's own start. The row's launch
 * is the harness's: whether it gets that far is what counts here.
 */
function reopeningView(h: Harness, manager: AiTaskManager, note: AiRequestTaskNote, rows: Row[]) {
  const taskFile = h.taskNotes()[0].file
  const built = taskChuteView(manager, note, rows, taskFile)
  const { view } = built
  // The view reads the vault the session's note is in.
  Object.assign(view.app.vault, { getAbstractFileByPath: (path: string) => (path === note.path ? taskFile : null) })
  Object.assign(view.app.metadataCache, { getFileCache: () => ({ frontmatter: frontmatterOf(h.files.get(note.path)!.content) }) })
  const viewPlugin = (view as unknown as { plugin: { pathManager: object } }).plugin
  Object.assign(viewPlugin, { licenseManager: { isActive: () => true } })
  Object.assign(viewPlugin.pathManager, { getAiLogsPath: () => 'AI/Logs', getAiLogsMonthPath: () => 'AI/Logs/2026-12' })
  Object.assign(h.plugin.taskChuteViews!, { getViews: () => [], createBackgroundView: jest.fn(async () => ({ view, close: jest.fn() })) })
  /** Whether TaskChute still counted the note as run by an AI when the row launched. */
  const heldAtLaunch: boolean[] = []
  const launch = jest.fn(async (row: TaskInstance, choice: AiSessionLaunchChoice) => {
    heldAtLaunch.push(manager.hasTaskRunLifecycle(note.path))
    await manager.startPreparedRun(await manager.prepareSessionRun(taskFile, choice), { instanceId: 'row-2' })
    return row
  })
  Object.assign(view, { startLinkedAiTask: launch })
  const resume = () => resumeSessionTask(h.plugin as never, {
    id: '019f7a85-27e5-7b93-9a12-2eb5a79e3bdf', host: 'claude', cwd: '/vault', path: '/home/.claude/sessions/s.jsonl',
    title: 'Brainstorm the TaskChute goal', archived: false, updatedAt: 1,
  })
  return { ...built, launch, heldAtLaunch, resume }
}

const NOT_STARTED = 'Could not start working on the goal with AI.'
const notices = () => (Notice as unknown as jest.Mock).mock.calls.map(([message]) => message as string)

test('reopening the conversation from the history starts its task again once Obsidian opened again without its shell', async () => {
  let conversation: string | null = null
  const { h, runId, note } = await cliEndedSession({ persistent: true, conversation: () => conversation })
  conversation = h.start.mock.calls[0][0].prompt
  const reloaded = await openAgain(h)
  const { resume } = reopeningView(h, reloaded, note, [{ instanceId: 'row-1', state: 'done', startedAt: STARTED }])

  const resumed = await resume()

  expect(resumed).toEqual(expect.any(String))
  expect(resumed).not.toBe(runId)
  expect(reloaded.getRun(resumed!)).toMatchObject({ taskPath: note.path, status: 'running' })
  expect(h.start).toHaveBeenCalledTimes(2)
})

test('a session whose CLI had ended, cut off when Obsidian opens again, leaves the task started again running', async () => {
  const { h, note } = await cliEndedSession({ persistent: true })
  const again = await startAgain(h)
  const reloaded = await openAgain(h, (index) => index === 1)
  expect(reloaded.getRun(again.id)?.status).toBe('running')

  const { view, outcome } = taskChuteView(reloaded, note, [
    { instanceId: 'row-1', state: 'done', startedAt: STARTED },
    { instanceId: 'row-2', state: 'running', startedAt: LATER },
  ])
  await view.reloadTasksAndRestore()
  expect(outcome()).toEqual({ states: { 'row-1': 'done', 'row-2': 'running' }, idled: 0, stopped: [] })
})

test('closing the shell a session left from the AI pane of TaskChute leaves the task started again running', async () => {
  const { h, runId, note } = await cliEndedSession()
  const again = await startAgain(h)
  const { view, outcome } = taskChuteView(h.manager, note, [
    { instanceId: 'row-1', state: 'done', startedAt: STARTED },
    { instanceId: 'row-2', state: 'running', startedAt: LATER },
  ])
  await view.reloadTasksAndRestore()
  // What the × of an active run's tab asks of TaskChute before the pane stops the run.
  ;(view as unknown as { handleAiRunStopAndClose(record: AiRunRecord): void }).handleAiRunStopAndClose(h.manager.getRun(runId)!)
  await flush()
  expect(outcome()).toEqual({ states: { 'row-1': 'done', 'row-2': 'running' }, idled: 0, stopped: [] })
  expect(h.manager.getRun(again.id)?.status).toBe('running')
})

test('with no TaskChute view showing them, the CLI ending stops a duplicate row started meanwhile at that time too', async () => {
  session = await runningSession()
  const { h, note, setLedger, cliExits } = session
  // Its row duplicated and started a minute in: one AI, two timers.
  setLedger([timerOf(note, 'row-1', STARTED), timerOf(note, 'row-2', STARTED + 60_000)])
  const { view, outcome } = taskChuteView(h.manager, note, [
    { instanceId: 'row-1', state: 'running', startedAt: STARTED },
    { instanceId: 'row-2', state: 'running', startedAt: STARTED + 60_000 },
  ])
  Object.assign(h.plugin.taskChuteViews!, { getViews: () => [], createBackgroundView: jest.fn(async () => ({ view, close: jest.fn() })) })
  jest.setSystemTime(LATER)
  cliExits(0)
  await flush()
  await flush()
  expect(outcome()).toEqual({
    states: { 'row-1': 'done', 'row-2': 'done' },
    idled: 0,
    stopped: [['row-1', new Date(CLI_ENDED)], ['row-2', new Date(CLI_ENDED)]],
  })
})

test('closing the shell afterwards does not make the run the owner of a timer started after its CLI ended', async () => {
  const { h, note } = await cliEndedSession()
  const sameRow = { instanceId: 'row-1', timerStartedAt: CLI_ENDED + 1, taskId: note.taskId! }
  const otherRow = { instanceId: 'row-9', timerStartedAt: LATER, taskId: note.taskId! }
  expect(h.manager.hasTaskRunLifecycle(note.path, sameRow)).toBe(false)
  expect(h.manager.hasTaskRunLifecycle(note.path, otherRow)).toBe(false)

  jest.setSystemTime(LATER + 60_000)
  h.exit(0, { status: 'succeeded', exitCode: 0, signal: null })
  await flush()
  expect(h.manager.hasTaskRunLifecycle(note.path, sameRow)).toBe(false)
  expect(h.manager.hasTaskRunLifecycle(note.path, otherRow)).toBe(false)
})

/** The view keeps its timers in the session's ledger, and a task from another day moves to today. */
function readsTheLedger(h: Harness, view: TaskChuteView) {
  const { ledger, setLedger } = session!
  jest.spyOn(view.runningTasksService, 'loadAll').mockImplementation(async () => ledger() as never)
  jest.spyOn(view.runningTasksService, 'deleteByInstanceOrPathStrict').mockImplementation(async (target, before) => {
    await before?.()
    setLedger(ledger().filter((timer) => timer.taskPath !== target.taskPath))
    return 1
  })
  // The write answers with the note's mtime after it.
  jest.spyOn(view as unknown as { writeTaskDate(): Promise<number | undefined> }, 'writeTaskDate')
    .mockImplementation(async () => h.taskNotes()[0].file.stat?.mtime)
}

test('a conversation cut off while its CLI ran, reopened from the history on a later day, starts again and idles the timer it left on its day', async () => {
  let conversation: string | null = null
  session = await runningSession({ persistent: true, conversation: () => conversation })
  const { h, runId, note, ledger } = session
  conversation = h.start.mock.calls[0][0].prompt
  const reloaded = await openAgain(h)
  expect(reloaded.getRun(runId)?.status).toBe('interrupted')
  jest.setSystemTime(NEXT_DAY)
  // Today has no row of that day's timer; the ledger still has it.
  const { view, outcome, launch, heldAtLaunch, resume } = reopeningView(h, reloaded, note, [])
  readsTheLedger(h, view)
  ;(Notice as unknown as jest.Mock).mockClear()

  const resumed = await resume()

  expect(notices()).toEqual([])
  expect(launch).toHaveBeenCalledTimes(1)
  expect(heldAtLaunch).toEqual([false])
  expect(resumed).toEqual(expect.any(String))
  expect(resumed).not.toBe(runId)
  expect(reloaded.getRun(resumed!)).toMatchObject({ taskPath: note.path, status: 'running' })
  expect(h.start).toHaveBeenCalledTimes(2)
  expect(ledger()).toEqual([])
  // Idled, not completed: none of it is logged as done.
  expect(outcome()).toMatchObject({ idled: 1, stopped: [] })
  expect(view.removeTaskLogForInstanceOnDate).toHaveBeenCalledWith('row-1', '2026-12-18', note.taskId, note.path)
})

test('a conversation reopened from the history while TaskChute still times its task says once that it did not start', async () => {
  let conversation: string | null = null
  session = await runningSession({ conversation: () => conversation })
  const { h, note, cliExits } = session
  conversation = h.start.mock.calls[0][0].prompt
  // The CLI ends while no view can stop its timer.
  Object.assign(h.plugin.taskChuteViews!, { getViews: () => [], createBackgroundView: jest.fn(async () => null) })
  jest.setSystemTime(LATER)
  cliExits(0)
  await flush()
  const { outcome, launch, resume } = reopeningView(h, h.manager, note, [{ instanceId: 'row-1', state: 'running', startedAt: STARTED }])
  ;(Notice as unknown as jest.Mock).mockClear()

  await expect(resume()).resolves.toBeNull()

  expect(notices()).toEqual([NOT_STARTED])
  expect(launch).not.toHaveBeenCalled()
  expect(h.start).toHaveBeenCalledTimes(1)
  expect(outcome()).toEqual({ states: { 'row-1': 'running' }, idled: 0, stopped: [] })
})

test('a session whose CLI ended with its timers left running, cut off when Obsidian opens again, idles its row and the duplicate alike', async () => {
  session = await runningSession({ persistent: true })
  const { h, note, setLedger, cliExits } = session
  setLedger([timerOf(note, 'row-1', STARTED), timerOf(note, 'row-2', STARTED + 60_000)])
  Object.assign(h.plugin.taskChuteViews!, { getViews: () => [], createBackgroundView: jest.fn(async () => null) })
  jest.setSystemTime(LATER)
  cliExits(0)
  await flush()
  const reloaded = await openAgain(h)

  const { view, outcome } = taskChuteView(reloaded, note, [
    { instanceId: 'row-1', state: 'running', startedAt: STARTED },
    { instanceId: 'row-2', state: 'running', startedAt: STARTED + 60_000 },
  ])
  await view.reloadTasksAndRestore()

  expect(outcome()).toEqual({ states: { 'row-1': 'idle', 'row-2': 'idle' }, idled: 2, stopped: [] })
})

/** A session whose CLI ended while no view could stop its timer, left running; then its task started again on row-2. */
async function leftOverAndStartedAgain() {
  session = await runningSession()
  const { h, cliExits } = session
  Object.assign(h.plugin.taskChuteViews!, { getViews: () => [], createBackgroundView: jest.fn(async () => null) })
  jest.setSystemTime(LATER)
  cliExits(0)
  await flush()
  return { ...session, again: await startAgain(h) }
}

/** × on the tab of the run whose CLI ended (its shell), in the AI pane of `view`. */
async function closeShell(view: TaskChuteView, h: Harness, runId: string) {
  ;(view as unknown as { handleAiRunStopAndClose(record: AiRunRecord): void }).handleAiRunStopAndClose(h.manager.getRun(runId)!)
  await flush()
}

test('closing the shell from the AI pane stops a timer its CLI ending left running at that end, not the task started again', async () => {
  const { h, runId, note, again } = await leftOverAndStartedAgain()
  const { view, outcome } = taskChuteView(h.manager, note, [
    { instanceId: 'row-1', state: 'running', startedAt: STARTED },
    { instanceId: 'row-2', state: 'running', startedAt: LATER },
  ])
  await view.reloadTasksAndRestore()

  await closeShell(view, h, runId)

  expect(outcome()).toEqual({ states: { 'row-1': 'done', 'row-2': 'running' }, idled: 0, stopped: [['row-1', new Date(CLI_ENDED)]] })
  expect(h.manager.getRun(again.id)?.status).toBe('running')
})

test('closing the shell from a view without the row started again stops the timer left running, not the task started again', async () => {
  const { h, runId, note, again } = await leftOverAndStartedAgain()
  const { view, outcome } = taskChuteView(h.manager, note, [{ instanceId: 'row-1', state: 'running', startedAt: STARTED }])
  await view.reloadTasksAndRestore()

  await closeShell(view, h, runId)

  expect(outcome()).toEqual({ states: { 'row-1': 'done' }, idled: 0, stopped: [['row-1', new Date(CLI_ENDED)]] })
  expect(h.manager.getRun(again.id)?.status).toBe('running')
})

test('closing the shell from a view on another day stops the timer left running, not the task started again', async () => {
  const { h, runId, note, again } = await leftOverAndStartedAgain()
  const { view, outcome } = taskChuteView(h.manager, note, [])
  jest.spyOn(view.runningTasksService, 'loadAll').mockResolvedValue([timerOf(note, 'row-1', STARTED), timerOf(note, 'row-2', LATER)] as never)
  await view.reloadTasksAndRestore()

  await closeShell(view, h, runId)

  expect(outcome()).toEqual({ states: {}, idled: 0, stopped: [['row-1', new Date(CLI_ENDED)]] })
  expect(h.manager.getRun(again.id)?.status).toBe('running')
})

test('reopening a conversation on a later day leaves another conversation cut off with it alone: its timer and its hold on its task', async () => {
  let conversation: string | null = null
  session = await runningSession({ persistent: true, conversation: () => conversation })
  const { h, note, ledger, setLedger } = session
  conversation = h.start.mock.calls[0][0].prompt
  const otherFile = Object.assign(new TFile(), { path: 'Tasks/Another conversation.md', basename: 'Another conversation', extension: 'md', stat: { mtime: 1 } })
  h.files.set(otherFile.path, { file: otherFile, content: h.taskNotes()[0].content.replace(note.taskId!, 'tc-task-other') })
  const [, , , choice] = h.startPickedAiTask.mock.calls[0]
  const other = await h.manager.startPreparedRun(await h.manager.prepareSessionRun(otherFile, choice), { instanceId: 'row-b' })
  setLedger([...ledger(), { ...timerOf(note, 'row-b', STARTED), taskPath: otherFile.path }])
  const reloaded = await openAgain(h)
  expect(reloaded.getRun(other.id)?.status).toBe('interrupted')
  expect(reloaded.hasTaskRunLifecycle(otherFile.path)).toBe(true)
  jest.setSystemTime(NEXT_DAY)
  const { view, resume } = reopeningView(h, reloaded, note, [])
  readsTheLedger(h, view)

  const resumed = await resume()

  expect(reloaded.getRun(resumed!)).toMatchObject({ taskPath: note.path, status: 'running' })
  expect(ledger().map((timer) => [timer.instanceId, timer.taskPath])).toEqual([['row-b', otherFile.path]])
  expect(reloaded.hasTaskRunLifecycle(otherFile.path)).toBe(true)
})

/**
 * The TaskChute tabs as the plugin finds them: first one Obsidian has not
 * loaded yet (behind another tab since Obsidian opened; its view names the
 * type and has none of the view's methods), then the `loaded` views.
 */
function withTabNotLoaded(h: Harness, loaded: readonly object[] = []) {
  const tabs = [
    { view: { getViewType: () => VIEW_TYPE_TASKCHUTE }, isDeferred: true },
    ...loaded.map((view) => ({ view: { ...view, getViewType: () => VIEW_TYPE_TASKCHUTE }, isDeferred: false })),
  ]
  const controller = new TaskChuteViewController({ app: { workspace: { getLeavesOfType: () => tabs } } } as never)
  Object.assign(h.plugin.taskChuteViews!, { getViews: () => controller.getViews() })
}

const CREATED = 'Created task "Brainstorm goal - 講座を出す"'

/** A goal session started with nothing running yet. */
async function newSession(h: Harness) {
  ;(Notice as unknown as jest.Mock).mockClear()
  return startGoalSession(h.plugin as never, h.goal, 'brainstorm', { choice: { ...picked, mode: 'brainstorm' } })
}

test('a new conversation starts its task while a TaskChute tab is not loaded yet', async () => {
  jest.useFakeTimers({ now: STARTED, doNotFake: [...DATE_ONLY] })
  const h = harness({ cliExit: true })
  session = { h } as Session
  withTabNotLoaded(h)

  const runId = await newSession(h)

  expect(notices()).toEqual([CREATED])
  expect(h.trashed).toEqual([])
  expect(h.manager.getRun(runId!)).toMatchObject({ status: 'running', taskPath: h.taskNotes()[0].file.path })
  expect(h.showAgentRun).toHaveBeenCalledTimes(1)
})

test('a new conversation started keeps its task when a view on today fails to read the new timer in', async () => {
  jest.useFakeTimers({ now: STARTED, doNotFake: [...DATE_ONLY] })
  const h = harness({ cliExit: true })
  session = { h } as Session
  const failure = new Error('could not read the tasks')
  const reloadTasksAndRestore = jest.fn(async () => {
    throw failure
  })
  Object.assign(h.plugin.taskChuteViews!, { getViews: () => [{ getCurrentDateString: getToday, reloadTasksAndRestore }] })
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)

  const runId = await newSession(h)
  const warned = [...warn.mock.calls]
  warn.mockRestore()

  expect(notices()).toEqual([CREATED])
  expect(h.trashed).toEqual([])
  expect(h.manager.getRun(runId!)).toMatchObject({ status: 'running', taskPath: h.taskNotes()[0].file.path })
  expect(reloadTasksAndRestore).toHaveBeenCalledTimes(1)
  expect(warned).toEqual([[expect.any(String), failure]])
})

test('a conversation reopened from the history starts its task again while a TaskChute tab is not loaded yet', async () => {
  let conversation: string | null = null
  const { h, runId, note } = await cliEndedSession({ conversation: () => conversation })
  conversation = h.start.mock.calls[0][0].prompt
  const { resume } = reopeningView(h, h.manager, note, [{ instanceId: 'row-1', state: 'done', startedAt: STARTED }])
  withTabNotLoaded(h)
  ;(Notice as unknown as jest.Mock).mockClear()

  const resumed = await resume()

  expect(notices()).toEqual([])
  expect(resumed).not.toBe(runId)
  expect(h.manager.getRun(resumed!)).toMatchObject({ taskPath: note.path, status: 'running' })
  expect(h.start).toHaveBeenCalledTimes(2)
})

test('the CLI ending stops its timer at that end while a TaskChute tab is not loaded yet', async () => {
  session = await runningSession()
  const { h, ledger, stops, cliExits } = session
  withTabNotLoaded(h, h.plugin.taskChuteViews!.getViews())
  const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined)

  jest.setSystemTime(LATER)
  cliExits(0)
  await flush()
  const logged = [...errors.mock.calls]
  errors.mockRestore()

  expect(logged).toEqual([])
  expect(stops).toEqual([new Date(CLI_ENDED)])
  expect(ledger()).toEqual([])
})
