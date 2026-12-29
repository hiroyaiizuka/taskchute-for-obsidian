/**
 * Deleting the original row of a task that was duplicated: its copies are rows
 * of their own and stay, on screen and in the saved day (LEV-665).
 */
import { Obsidian } from '@tests/features/ai-task/renamedNoteHarness'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'
import type { DayState, TaskInstance } from '@/types'

const STATE = 'TaskChute/Log/2026-12-state.json'
const LOG = 'TaskChute/Log/2026-12-tasks.json'

let app: Obsidian
let note: string

beforeEach(async () => {
  app = new Obsidian()
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  note = app.humanTask('Work', 'tc-work')
  await app.openView()
})

afterEach(() => {
  app.closeViews()
  jest.useRealTimers()
  jest.restoreAllMocks()
})

const view = () => app.views[app.views.length - 1]
const rowIds = () => view().taskInstances.map((row) => row.instanceId).sort()

function row(id: string): TaskInstance {
  const found = view().taskInstances.find((inst) => inst.instanceId === id)
  if (!found) throw new Error(`No row ${id}: ${rowIds().join()}`)
  return found
}

async function remove(id: string): Promise<void> {
  await (view() as unknown as { deleteTask(inst: TaskInstance): Promise<void> }).deleteTask(row(id))
  await flush()
}

function savedCopies(): string[] {
  const { days } = JSON.parse(app.vault.files.get(STATE)!.text) as { days: Record<string, DayState> }
  return days[app.today].duplicatedInstances.map((entry) => entry.instanceId).sort()
}

const logEntries = () =>
  (JSON.parse(app.vault.files.get(LOG)!.text) as { taskExecutions: Record<string, unknown[]> }).taskExecutions[app.today]

async function originalWithCopies(count: number): Promise<{ original: string; copies: string[] }> {
  const original = app.row(note).instanceId
  const copies: string[] = []
  for (let i = 0; i < count; i++) copies.push((await app.duplicate(note)).instanceId)
  return { original, copies: copies.sort() }
}

/** The rows after the list reloads, after TaskChute opens again, and after Obsidian restarts. */
async function rowIdsLater(): Promise<Record<string, string[]>> {
  await view().reloadTasksAndRestore({ runBoundaryCheck: false, clearDayStateCache: 'all' })
  const reloaded = rowIds()
  app.closeViews()
  await app.openView()
  const reopened = rowIds()
  await app.reload()
  return { reloaded, reopened, restarted: rowIds() }
}

test('both copies stay after the original row is deleted', async () => {
  const { original, copies } = await originalWithCopies(2)

  await remove(original)

  expect(rowIds()).toEqual(copies)
  expect(savedCopies()).toEqual(copies)
  expect(await rowIdsLater()).toEqual({ reloaded: copies, reopened: copies, restarted: copies })
  expect(savedCopies()).toEqual(copies)
})

test('the note stays when the copies are deleted after the original, and no row comes back', async () => {
  const { original, copies } = await originalWithCopies(2)

  await remove(original)
  for (const copy of copies) await remove(copy)

  expect(app.vault.files.has(note)).toBe(true)
  expect(savedCopies()).toEqual([])
  expect(await rowIdsLater()).toEqual({ reloaded: [], reopened: [], restarted: [] })
  expect(app.vault.files.has(note)).toBe(true)
})

test('deleting one copy takes only that copy', async () => {
  const { original, copies: [first, second] } = await originalWithCopies(2)
  const rest = [original, second].sort()

  await remove(first)

  expect(savedCopies()).toEqual([second])
  expect(await rowIdsLater()).toEqual({ reloaded: rest, reopened: rest, restarted: rest })
  expect(app.vault.files.has(note)).toBe(true)
})

test('a running copy keeps its timer and a finished copy its log entry when the original is deleted', async () => {
  const { original, copies } = await originalWithCopies(2)
  const [running, done] = copies
  await view().startInstance(row(done))
  app.wait(10)
  await view().stopInstance(row(done))
  await flush()
  await view().startInstance(row(running))
  await flush()
  const timers = app.timers()
  const entries = logEntries()
  expect(timers).toEqual([expect.objectContaining({ instanceId: running })])
  expect(entries).toEqual([expect.objectContaining({ instanceId: done })])

  app.wait(5)
  await remove(original)

  expect(await rowIdsLater()).toEqual({ reloaded: copies, reopened: copies, restarted: copies })
  expect(row(running)).toMatchObject({ state: 'running', startTime: new Date(timers[0].startTime) })
  expect(row(done).state).toBe('done')
  expect(app.timers()).toEqual(timers)
  expect(logEntries()).toEqual(entries)
  expect(savedCopies()).toEqual(copies)
})

/**
 * A run is logged on the day it started, and its row can be of an earlier day:
 * deleting the row takes that run and no other (LEV-672). The list opens on
 * 2026-12-16.
 */
describe.each(['task', 'routine'] as const)('deleting a %s takes its run off the day it started', (kind) => {
  const ROW_DAY = '2026-12-16'
  const NEXT_DAY = '2026-12-17'
  let id: string

  beforeEach(async () => {
    if (kind === 'routine') {
      note = app.humanRoutine('Routine', 'tc-routine')
      await view().reloadTasksAndRestore()
    }
    id = app.row(note).instanceId
  })

  async function start(rowId: string): Promise<void> {
    await view().startInstance(row(rowId))
    await flush()
  }

  async function finish(rowId: string, minutes = 10): Promise<void> {
    await start(rowId)
    app.wait(minutes)
    await view().stopInstance(row(rowId))
    await flush()
  }

  /** Writes a finished run beside the one under test, through the log service. */
  async function logRun(day: string, instanceId: string, more: Partial<TaskInstance> = {}): Promise<void> {
    await view().executionLogService.saveTaskLog({
      ...row(id), instanceId, startTime: new Date(`${day}T06:00:00`), stopTime: new Date(`${day}T06:10:00`), ...more,
    }, 600)
    await view().executionLogService.ensureReconciled()
  }

  function runs(day: string): { ids: string[]; completed: number | undefined } {
    const log = JSON.parse(app.vault.files.get(LOG)!.text) as {
      taskExecutions: Record<string, Array<{ instanceId: string }>>
      dailySummary: Record<string, { completedTasks: number }>
    }
    return {
      ids: (log.taskExecutions[day] ?? []).map(({ instanceId }) => instanceId).sort(),
      completed: log.dailySummary[day]?.completedTasks,
    }
  }

  /** The runs of both days once the logs are settled, and after a restart settles them again. */
  async function runsLater() {
    const both = async () => {
      await view().executionLogService.ensureReconciled()
      return { [ROW_DAY]: runs(ROW_DAY).ids, [NEXT_DAY]: runs(NEXT_DAY).ids }
    }
    const now = await both()
    await app.reload()
    expect(await both()).toEqual(now)
    return now
  }

  async function openAgain(day?: Date): Promise<void> {
    app.closeViews()
    await app.openView(day)
  }

  const nextMorning = () => app.wait(24 * 60)

  test.each([['at once', false], ['after the list is opened again', true]])('a row of yesterday finished today, deleted %s', async (_when, reopen) => {
    nextMorning()
    await finish(id)
    expect(runs(NEXT_DAY)).toEqual({ ids: [id], completed: 1 })
    if (reopen) await openAgain()
    expect(row(id).state).toBe('done')

    await remove(id)

    expect(await runsLater()).toEqual({ [ROW_DAY]: [], [NEXT_DAY]: [] })
    expect(runs(NEXT_DAY).completed).toBe(0)
    expect(view().taskInstances.filter(({ state }) => state === 'done')).toEqual([])
  })

  test.each([['at once', false], ['from the list of the day it started', true]])('a run over midnight, deleted %s', async (_when, reopen) => {
    app.wait(14 * 60 + 50)
    await finish(id, 20)
    expect(app.today).toBe(NEXT_DAY)
    const other = `${id}-next-day`
    await logRun(NEXT_DAY, id)
    await logRun(NEXT_DAY, other)
    expect(runs(ROW_DAY)).toEqual({ ids: [id], completed: 1 })
    if (reopen) await openAgain(new Date(`${ROW_DAY}T00:00:00`))

    await remove(id)

    expect(await runsLater()).toEqual({ [ROW_DAY]: [], [NEXT_DAY]: [id, other] })
    expect(runs(ROW_DAY).completed).toBe(0)
  })

  test('a row of yesterday started late today and finished tomorrow', async () => {
    app.wait((24 + 14) * 60 + 50)
    await finish(id, 20)
    expect(app.today).toBe('2026-12-18')
    expect(runs(NEXT_DAY)).toEqual({ ids: [id], completed: 1 })

    await remove(id)

    expect(await runsLater()).toEqual({ [ROW_DAY]: [], [NEXT_DAY]: [] })
    expect(runs(NEXT_DAY).completed).toBe(0)
  })

  test('the run of its row day under the same id stays, as do other runs of the note', async () => {
    const other = `${id}-other`
    await logRun(ROW_DAY, id)
    nextMorning()
    await logRun(NEXT_DAY, other)
    await finish(id)

    await remove(id)

    expect(await runsLater()).toEqual({ [ROW_DAY]: [id], [NEXT_DAY]: [other] })
    expect(runs(ROW_DAY).completed).toBe(1)
    expect(runs(NEXT_DAY).completed).toBe(1)
  })

  test.each(['original', 'copy'])('only the run of the %s', async (which) => {
    const copy = (await app.duplicate(note)).instanceId
    const yesterday = new Date()
    nextMorning()
    await finish(copy)
    await openAgain(yesterday)
    await finish(id)
    await openAgain()
    expect(runs(NEXT_DAY)).toEqual({ ids: [id, copy].sort(), completed: 2 })
    const [gone, kept] = which === 'original' ? [id, copy] : [copy, id]

    await remove(gone)

    expect(await runsLater()).toEqual({ [ROW_DAY]: [], [NEXT_DAY]: [kept] })
    expect(runs(NEXT_DAY).completed).toBe(1)
  })

  const unfinished: Array<[string, () => Promise<void>]> = [
    ['not started', async () => undefined],
    ['at work', () => start(id)],
    ['put back to not started', async () => {
      await finish(id)
      await app.reset(note)
    }],
  ]
  test.each(unfinished)('no run when the row is %s', async (_what, act) => {
    nextMorning()
    await act()
    const other = `${id}-other`
    await logRun(NEXT_DAY, id)
    await logRun(NEXT_DAY, other)

    await remove(id)

    expect(await runsLater()).toEqual({ [ROW_DAY]: [], [NEXT_DAY]: [id, other].sort() })
    expect(runs(NEXT_DAY).completed).toBe(2)
  })
})
