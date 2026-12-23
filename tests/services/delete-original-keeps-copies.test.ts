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
