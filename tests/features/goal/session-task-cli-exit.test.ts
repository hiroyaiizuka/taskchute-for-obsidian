import { TFile } from 'obsidian'
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { CLI_EXIT_MARKER } from '@/features/ai-task/services/cliExit'
import type { TerminalRunCallbacks, TerminalRunHandle } from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
import { AiRequestHandler, type AiRequestRunningTimer, type AiRequestTaskNote } from '@/features/ai-task/uri/AiRequestHandler'
import { startGoalSession } from '@/features/goal/goalSession'
import { watchSessionTaskEnds } from '@/features/goal/sessionTaskEnd'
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
    stopTaskTimers: async () => 'done',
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
  return { h, runId, note, ledger, stops, ask, startAiTask, exitFile, cliExits }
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

test('closing the shell afterwards writes no second note and stops nothing more', async () => {
  session = await runningSession()
  const { h, runId, stops, cliExits } = session
  jest.setSystemTime(LATER)
  cliExits(0, STARTED + 60_000)
  await flush()
  h.exit(0, { status: 'succeeded', exitCode: 0, signal: null })
  await flush()

  expect(h.manager.getRun(runId)?.status).toBe('succeeded')
  expect(stops).toHaveLength(1)
  expect(h.writeTerminalRunLog).toHaveBeenCalledTimes(1)
  expect(h.writeTerminalRunLog.mock.calls[0][0]).toMatchObject({ status: 'succeeded', exitCode: 0, endedAt: STARTED + 60_000 })
  expect(h.readAndDeleteFile).toHaveBeenLastCalledWith('/tmp/log')
})

test('once the CLI ended, the task can start again: ▶, reopening, or tco start-ai', async () => {
  session = await runningSession()
  const { h, note, ask, startAiTask, cliExits } = session
  expect(h.manager.getActiveRunForTask(note.path)).toBeDefined()
  await expect(ask({ op: 'start-ai' })).resolves.toMatchObject({ ok: true, reason: 'already_running' })

  cliExits(0)
  await flush()
  expect(h.manager.getActiveRunForTask(note.path)).toBeUndefined()
  expect(h.manager.hasTaskRunLifecycle(note.path)).toBe(false)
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
