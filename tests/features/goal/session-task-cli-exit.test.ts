import { TFile, type WorkspaceLeaf } from 'obsidian'
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { CLI_EXIT_MARKER } from '@/features/ai-task/services/cliExit'
import type { TerminalRunCallbacks, TerminalRunHandle } from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { AiRequestHandler, type AiRequestRunningTimer, type AiRequestTaskNote } from '@/features/ai-task/uri/AiRequestHandler'
import { startGoalSession } from '@/features/goal/goalSession'
import { watchSessionTaskEnds } from '@/features/goal/sessionTaskEnd'
import type { TaskChutePluginLike, TaskInstance } from '@/types'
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
const STARTED = Date.parse('2026-12-18T09:00:00.000Z')
const CLI_ENDED = Date.parse('2026-12-18T09:20:00.000Z')
const LATER = Date.parse('2026-12-18T09:30:00.000Z')
const LEDGER = 'Log/running-task.json'
const picked = { host: 'claude', modelId: '', effort: 'automatic' } as const

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

/** A session's task running in TaskChute: its note, its timer, a view that stops it, and ai-status. */
async function runningSession(options: { persistent?: boolean } = {}) {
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
    getManager: () => h.manager,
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
    runs: [{ runId, kind: 'task', status: 'running', taskId: note.taskId, endedAt: null, cliEndedAt: '2026-12-18T09:20:00.000Z' }],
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
async function cliEndedSession() {
  session = await runningSession()
  jest.setSystemTime(LATER)
  session.cliExits(0)
  await flush()
  return session
}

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

/** A real TaskChute view on today over the session's runtime, its row restored running from the ledger. */
function taskChuteView(manager: AiTaskManager, note: AiRequestTaskNote) {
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
  const file = Object.assign(new TFile(), { path: note.path, basename: note.name, extension: 'md' })
  const row: TaskInstance = {
    task: { file, frontmatter: { ai_task: true, taskId: note.taskId }, path: note.path, name: note.name, taskId: note.taskId } as never,
    instanceId: 'row-1', state: 'running', slotKey: 'none', startTime: new Date(STARTED),
  }
  const stopInstance = jest.fn<Promise<boolean>, [TaskInstance, Date?]>(async (target) => {
    target.state = 'done'
    return true
  })
  Object.assign(view, {
    taskExecutionService: { startInstance: jest.fn(), stopInstance },
    // Its load restores the running row from the ledger.
    taskReloadCoordinator: { reloadTasksAndRestore: async () => { view.taskInstances = [row] } },
  })
  const idled = jest.spyOn(view.runningTasksService, 'deleteByInstanceOrPathStrict').mockImplementation(async (_owner, before) => {
    await before?.()
    return 1
  })
  jest.spyOn(view.runningTasksService, 'loadAll').mockResolvedValue([])
  jest.spyOn(view, 'removeTaskLogForInstanceOnDate').mockResolvedValue(undefined)
  const outcome = () => ({ state: row.state, idled: idled.mock.calls.length, stoppedAt: stopInstance.mock.calls.map(([, at]) => at) })
  return { view, outcome }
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
  expect(outcome()).toEqual({ state: 'done', idled: 0, stoppedAt: [new Date(CLI_ENDED)] })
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
  expect(outcome()).toEqual({ state: 'running', idled: 0, stoppedAt: [] })

  await view.stopTaskTimersForRequest(note.path, new Date(CLI_ENDED))
  expect(outcome()).toEqual({ state: 'done', idled: 0, stoppedAt: [new Date(CLI_ENDED)] })
})
