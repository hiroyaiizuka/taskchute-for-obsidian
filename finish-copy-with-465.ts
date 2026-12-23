/**
 * Needs #465 and the finished-copy fix together: without #465 the copies go
 * with the deleted original, without the fix the original is not there to delete.
 */
import { Obsidian } from '@tests/features/ai-task/renamedNoteHarness'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'
import type { TaskInstance } from '@/types'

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

async function reopen(): Promise<void> {
  app.closeViews()
  await app.openView()
}

async function deleteRow(id: string): Promise<void> {
  await (view() as unknown as { deleteTask(inst: TaskInstance): Promise<void> }).deleteTask(row(id))
  await flush()
}

test.each([false, true])('a deleted original does not come back beside a finished copy (list opened again before the deletion: %s)', async (again) => {
  const original = app.row(note).instanceId
  const first = (await app.duplicate(note)).instanceId
  const second = (await app.duplicate(note)).instanceId
  await view().startInstance(row(first))
  await flush()
  app.wait(10)
  await view().stopInstance(row(first))
  await flush()
  if (again) await reopen()

  await deleteRow(original)

  const left = [`${first} done`, `${second} idle`].sort()
  expect(rows()).toEqual(left)
  await reopen()
  expect(rows()).toEqual(left)
  await app.reload()
  expect(rows()).toEqual(left)
})
