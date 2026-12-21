import { TFile } from 'obsidian'
import type { AiRunRecord, AiRunStatus } from '@/features/ai-task/types'
import { watchSessionTaskEnds } from '@/features/goal/sessionTaskEnd'

/**
 * LEV-607: a goal or project session's task ends with its AI: when the
 * process ends on its own, fails, or is stopped with the tab's ×. Closing the
 * goal tree or the TaskChute view (an Obsidian tab) ends nothing. An AI task
 * row is left as before: its timer keeps running after its AI exits.
 */

const TASK = 'Tasks/プロジェクトの壁打ち：LP を作る.md'

function harness(options: { timerRunning?: boolean; onScreen?: boolean; timerStart?: string } = {}) {
  const listeners = new Set<(record: AiRunRecord, change?: string) => void>()
  const runs: AiRunRecord[] = []
  const manager = {
    getRuns: () => runs,
    onChange: (listener: (record: AiRunRecord, change?: string) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  const emit = (record: AiRunRecord, change?: string) => {
    for (const listener of [...listeners]) listener({ ...record }, change)
  }
  let timers = options.timerRunning === false ? [] : [
    { date: '2026-12-18', taskTitle: 'プロジェクトの壁打ち：LP を作る', taskPath: TASK, startTime: options.timerStart ?? new Date().toISOString(), instanceId: 'row-1' },
  ]
  const ledger = Object.assign(new TFile(), { path: 'Log/running-task.json' })
  const stopTaskTimersForRequest = jest.fn(async (path: string) => {
    timers = timers.filter((timer) => timer.taskPath !== path)
  })
  const shown = {
    hasRunningTimerOnScreen: jest.fn(() => options.onScreen === true),
    stopTaskTimersForRequest,
    reloadTasksAndRestore: jest.fn(async () => undefined),
  }
  const background = { ...shown, hasRunningTimerOnScreen: jest.fn(() => false) }
  const close = jest.fn()
  const createBackgroundView = jest.fn(async () => ({ view: background, close }))
  const plugin = {
    app: {
      vault: {
        getAbstractFileByPath: (path: string) => (path === ledger.path ? ledger : null),
        read: async () => JSON.stringify(timers),
      },
    },
    pathManager: { getLogDataPath: () => 'Log' },
    aiTaskManager: manager,
    taskChuteViews: { getViews: () => [shown], createBackgroundView },
    register: jest.fn(),
  }
  return { plugin, manager, emit, runs, shown, background, createBackgroundView, close, stopTaskTimersForRequest }
}

function run(status: AiRunStatus, extra: Partial<AiRunRecord> = {}): AiRunRecord {
  return {
    id: 'ai-run-1', taskPath: TASK, taskId: 'tc-task-1', taskName: 'プロジェクトの壁打ち：LP を作る',
    host: 'claude', mode: 'terminal', status, startedAt: 1, events: [], instanceId: 'row-1', endsWithProcess: true, ...extra,
  }
}

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}

test.each(['succeeded', 'failed', 'stopped'] as const)('a session run that %s ends its task', async (status) => {
  const h = harness()
  watchSessionTaskEnds(h.plugin as never)
  h.emit(run('running'))
  h.emit(run(status))
  await flush()
  expect(h.stopTaskTimersForRequest).toHaveBeenCalledTimes(1)
  expect(h.stopTaskTimersForRequest).toHaveBeenCalledWith(TASK, undefined)
})

test('the view whose row runs stops it; with none on screen, a view of its own does', async () => {
  const onScreen = harness({ onScreen: true })
  watchSessionTaskEnds(onScreen.plugin as never)
  onScreen.emit(run('running'))
  onScreen.emit(run('succeeded'))
  await flush()
  expect(onScreen.createBackgroundView).not.toHaveBeenCalled()

  const offScreen = harness({ onScreen: false })
  watchSessionTaskEnds(offScreen.plugin as never)
  offScreen.emit(run('running'))
  offScreen.emit(run('succeeded'))
  await flush()
  expect(offScreen.createBackgroundView).toHaveBeenCalledTimes(1)
  expect(offScreen.background.stopTaskTimersForRequest).toHaveBeenCalledWith(TASK, undefined)
  expect(offScreen.close).toHaveBeenCalled()
})

test('a timer already stopped (■ on the row, × in TaskChute) is left alone and opens no view', async () => {
  const h = harness({ timerRunning: false })
  watchSessionTaskEnds(h.plugin as never)
  h.emit(run('running'))
  h.emit(run('stopped'))
  await flush()
  expect(h.stopTaskTimersForRequest).not.toHaveBeenCalled()
  expect(h.createBackgroundView).not.toHaveBeenCalled()
})

test.each([
  ['an AI task row', { endsWithProcess: undefined }],
  ['a + terminal', { endsWithProcess: undefined, host: 'shell', taskPath: '' }],
] as const)('%s ending leaves its timer as before', async (_case, extra) => {
  const h = harness()
  watchSessionTaskEnds(h.plugin as never)
  h.emit(run('running', extra))
  h.emit(run('succeeded', extra))
  await flush()
  expect(h.stopTaskTimersForRequest).not.toHaveBeenCalled()
})

test('a run restored after a reload, or interrupted, is not ended here', async () => {
  const h = harness()
  watchSessionTaskEnds(h.plugin as never)
  h.emit(run('interrupted'))
  h.emit(run('succeeded'))
  await flush()
  expect(h.stopTaskTimersForRequest).not.toHaveBeenCalled()
})

test('watching twice for one runtime ends a task once', async () => {
  const h = harness()
  watchSessionTaskEnds(h.plugin as never)
  watchSessionTaskEnds(h.plugin as never)
  h.emit(run('running'))
  h.emit(run('succeeded'))
  h.emit(run('succeeded'), 'persisted')
  await flush()
  expect(h.stopTaskTimersForRequest).toHaveBeenCalledTimes(1)
})

const STARTED = Date.parse('2026-12-18T09:00:00.000Z')
const CLI_ENDED = Date.parse('2026-12-18T09:20:00.000Z')

test('the CLI ending (/exit or failing) ends the task at that time, and the shell closing later ends nothing more', async () => {
  const h = harness({ timerStart: new Date(STARTED).toISOString() })
  watchSessionTaskEnds(h.plugin as never)
  h.emit(run('running', { startedAt: STARTED }))
  h.emit(run('running', { startedAt: STARTED, cliEndedAt: CLI_ENDED }))
  await flush()
  expect(h.stopTaskTimersForRequest).toHaveBeenCalledTimes(1)
  expect(h.stopTaskTimersForRequest).toHaveBeenCalledWith(TASK, new Date('2026-12-18T09:20:00.000Z'))

  h.emit(run('succeeded', { startedAt: STARTED, cliEndedAt: CLI_ENDED }))
  await flush()
  expect(h.stopTaskTimersForRequest).toHaveBeenCalledTimes(1)
})

test('a timer started again after the CLI ended is not stopped by that end', async () => {
  const h = harness({ timerStart: '2026-12-18T09:30:00.000Z' })
  watchSessionTaskEnds(h.plugin as never)
  h.emit(run('running', { startedAt: STARTED }))
  h.emit(run('running', { startedAt: STARTED, cliEndedAt: CLI_ENDED }))
  await flush()
  expect(h.stopTaskTimersForRequest).not.toHaveBeenCalled()
})

test('a run whose CLI ended before the watch began (read back after a reload) ends its task once', async () => {
  const h = harness({ timerStart: new Date(STARTED).toISOString() })
  h.runs.push(run('running', { startedAt: STARTED, cliEndedAt: CLI_ENDED }))
  watchSessionTaskEnds(h.plugin as never)
  h.emit(run('running', { startedAt: STARTED, cliEndedAt: CLI_ENDED }))
  await flush()
  expect(h.stopTaskTimersForRequest).toHaveBeenCalledTimes(1)
  expect(h.stopTaskTimersForRequest).toHaveBeenCalledWith(TASK, new Date('2026-12-18T09:20:00.000Z'))
})

test('an AI task row whose CLI ended keeps its timer', async () => {
  const h = harness()
  watchSessionTaskEnds(h.plugin as never)
  h.emit(run('running', { endsWithProcess: undefined }))
  h.emit(run('running', { endsWithProcess: undefined, cliEndedAt: CLI_ENDED }))
  await flush()
  expect(h.stopTaskTimersForRequest).not.toHaveBeenCalled()
})

test('a completed turn ignores a replayed CLI end without silencing another turn', async () => {
  const h = harness({ timerStart: new Date(STARTED).toISOString() })
  const record = run('running', { timerStopRunId: 'ai-run-1' })
  h.runs.push({ ...record, cliEndedAt: CLI_ENDED })
  watchSessionTaskEnds(h.plugin as never)
  await flush()
  expect(h.stopTaskTimersForRequest).not.toHaveBeenCalled()
  const turns = { runId: 'another', startedAt: STARTED, earlierRunIds: [record.id] }
  h.emit({ ...record, turns })
  h.emit({ ...record, turns, status: 'succeeded' })
  await flush()
  expect(h.stopTaskTimersForRequest).toHaveBeenCalledTimes(1)
})
