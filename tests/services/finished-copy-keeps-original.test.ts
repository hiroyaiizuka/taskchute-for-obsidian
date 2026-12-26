/**
 * A finished copy is a run of its own: the original row and the other copies
 * keep their rows and their state when the list is read again.
 */
import { Obsidian } from '@tests/features/ai-task/renamedNoteHarness'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'
import type TaskMutationService from '@/features/core/services/TaskMutationService'
import type { DayState, TaskInstance } from '@/types'

const LOG_FOLDER = 'TaskChute/Log/'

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
const rows = () => view().taskInstances.map((row) => `${row.instanceId} ${row.state}`).sort()

function row(id: string): TaskInstance {
  const found = view().taskInstances.find((inst) => inst.instanceId === id)
  if (!found) throw new Error(`No row ${id}: ${rows().join()}`)
  return found
}

async function start(id: string): Promise<void> {
  await view().startInstance(row(id))
  await flush()
}

async function run(id: string): Promise<void> {
  await start(id)
  app.wait(10)
  await view().stopInstance(row(id))
  await flush()
}

async function originalWithCopies(): Promise<{ original: string; first: string; second: string }> {
  const original = app.row(note).instanceId
  const first = (await app.duplicate(note)).instanceId
  const second = (await app.duplicate(note)).instanceId
  return { original, first, second }
}

/** The rows after the list reloads, after TaskChute opens again, and after Obsidian restarts. */
async function rowsLater(): Promise<Record<string, string[]>> {
  await view().reloadTasksAndRestore({ runBoundaryCheck: false, clearDayStateCache: 'all' })
  const reloaded = rows()
  app.closeViews()
  await app.openView()
  const reopened = rows()
  await app.reload()
  return { reloaded, reopened, restarted: rows() }
}

const always = (...expected: string[]) => {
  const list = expected.sort()
  return { reloaded: list, reopened: list, restarted: list }
}

test('the original that has not started stays after a copy is finished', async () => {
  const { original, first, second } = await originalWithCopies()

  await run(first)

  expect(await rowsLater()).toEqual(always(`${original} idle`, `${first} done`, `${second} idle`))
})

test('the original at work leaves the other copy its row', async () => {
  const { original, first, second } = await originalWithCopies()
  await start(original)
  await run(first)
  const timers = app.timers()

  expect(await rowsLater()).toEqual(always(`${original} running`, `${first} done`, `${second} idle`))
  expect(app.timers()).toEqual(timers)
})

test('a finished original gets no second row', async () => {
  const { original, first, second } = await originalWithCopies()

  await run(original)
  await run(first)

  expect(await rowsLater()).toEqual(always(`${original} done`, `${first} done`, `${second} idle`))
})

test('a run of the original under an id of its own, as older versions gave it, gets no second row', async () => {
  const { original, first, second } = await originalWithCopies()
  await run(original)
  await run(first)
  const old = `${note}_${app.today}_1727130000000_abc123xyz`
  for (const [path, { text }] of app.vault.files) {
    if (path.startsWith(LOG_FOLDER)) app.vault.put(path, text.split(original).join(old))
  }

  await app.reload()

  expect(rows()).toEqual([`${old} done`, `${first} done`, `${second} idle`].sort())
})

/** Saves the original beside its copies, as a later version may. */
function recordOriginal(original: string): void {
  const path = `${LOG_FOLDER}${app.today.slice(0, 7)}-state.json`
  const state = JSON.parse(app.vault.files.get(path)!.text) as { days: Record<string, DayState> }
  state.days[app.today].duplicatedInstances.unshift({ instanceId: original, originalPath: note, originalTaskId: 'tc-work' })
  app.vault.put(path, JSON.stringify(state))
}

test('an original saved among the copies gets no second row once it is finished', async () => {
  const { original, first, second } = await originalWithCopies()
  recordOriginal(original)
  await app.reload()
  expect(rows()).toEqual([`${original} idle`, `${first} idle`, `${second} idle`].sort())

  await run(original)
  expect(await rowsLater()).toEqual(always(`${original} done`, `${first} idle`, `${second} idle`))

  await run(first)
  expect(await rowsLater()).toEqual(always(`${original} done`, `${first} done`, `${second} idle`))
})

test('a finished original saved among the copies gets no second row after its note is renamed', async () => {
  const { original, first, second } = await originalWithCopies()
  recordOriginal(original)
  await app.reload()
  await run(original)

  await app.vault.rename(note, 'TaskChute/Task/Renamed.md')
  await flush()

  expect(await rowsLater()).toEqual(always(`${original} done`, `${first} idle`, `${second} idle`))
})

test('an original saved among the copies stays in the slot it is moved to', async () => {
  const { original, first } = await originalWithCopies()
  recordOriginal(original)
  await app.reload()

  const { taskMutationService } = view() as unknown as { taskMutationService: TaskMutationService }
  await taskMutationService.moveInstanceToSlot(row(original), '16:00-0:00')
  await flush()
  await app.reload()

  expect(row(original).slotKey).toBe('16:00-0:00')
  expect(row(first).slotKey).toBe('none')
})
