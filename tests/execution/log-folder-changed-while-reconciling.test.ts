/**
 * The log folder changes while the time log is being put together: what was
 * read from one folder is written to that folder. The other folder's month and
 * its record notes stay as they were.
 *
 * Real: the path service and the reconciler with its writers. Fake: the vault.
 */
import { TFolder } from 'obsidian'
import { LogReconciler } from '@/features/log/services/LogReconciler'
import { PathService } from '@/services/PathService'
import { createPlugin, NoteVault } from '@tests/views/taskchute-view/noteEventsHarness'

const DEVICE = 'tc-dev-496fb093-4a52-4243-88ea-52446f3187d0'
const DAY = '2026-12-15'
const MONTH = 'TaskChute/Log/2026-12-tasks.json'
const INBOX = `TaskChute/Log/inbox/${DEVICE}/2026-12.jsonl`
const RECORD = 'records/2026/record-2026-12-15.md'

const entry = (taskTitle: string) => ({
  taskTitle,
  taskPath: `${taskTitle}.md`,
  taskId: taskTitle,
  instanceId: taskTitle,
  slotKey: 'none',
  startTime: '10:00:00',
  stopTime: '10:10:00',
  durationSec: 600,
  deviceId: DEVICE,
  entryId: `${DEVICE}:${taskTitle}`,
})
const monthOf = (...titles: string[]) =>
  JSON.stringify({
    taskExecutions: titles.length ? { [DAY]: titles.map(entry) } : {},
    dailySummary: {},
    meta: { revision: 0, processedCursor: {} },
  })
const added = JSON.stringify({
  schemaVersion: 1,
  op: 'upsert',
  entryId: `${DEVICE}:mine`,
  deviceId: DEVICE,
  monthKey: '2026-12',
  dateKey: DAY,
  recordedAt: '2026-12-16T04:00:00.015Z',
  payload: entry('mine'),
})

function setup() {
  const vault = new NoteVault()
  vault.write(INBOX, `${added}\n`)
  vault.write('TaskChute/Logs/2026-12-tasks.json', monthOf('theirs'))
  vault.write(`TaskChute/Logs/${RECORD}`, `---\ndate: "${DAY}"\n---\ntheirs`)
  const plugin = createPlugin(vault)
  plugin.settings.folderNames = { log: 'Log' }
  plugin.pathManager = new PathService(plugin as never)
  const files = vault.app.vault
  const { getAbstractFileByPath } = files
  // The path service tells folders from notes by their class.
  files.getAbstractFileByPath = (path: string) => {
    const found = getAbstractFileByPath(path)
    return found && 'children' in found ? Object.assign(Object.create(TFolder.prototype) as TFolder, found) : found
  }
  const theirs = () =>
    [...vault.files].filter(([path]) => path.startsWith('TaskChute/Logs/')).map(([path, { text }]) => `${path}\n${text}`)
  const change = () => {
    plugin.settings.folderNames = { log: 'Logs' }
  }
  const text = (path: string) => vault.files.get(path)?.text
  return { vault, plugin, files, theirs, change, text }
}

test('once the month is saved: its record note goes beside it', async () => {
  const { vault, plugin, files, theirs, change, text } = setup()
  vault.write(MONTH, monthOf())
  const { modify } = files
  files.modify = async (file, data) => {
    await modify(file, data)
    if (file.path === MONTH) change()
  }
  const before = theirs()

  await new LogReconciler(plugin).reconcilePendingDeltas()

  expect(plugin.settings.folderNames).toEqual({ log: 'Logs' })
  expect(theirs()).toEqual(before)
  expect(text(`TaskChute/Log/${RECORD}`)).toContain('mine')
})

test('before the first file of the month is made: it is made in the folder that was read', async () => {
  const { vault, plugin, theirs, change, text } = setup()
  const { read } = vault.adapter
  vault.adapter.read = async (path) => {
    const data = await read(path)
    if (path === INBOX) change()
    return data
  }
  const before = theirs()

  await new LogReconciler(plugin).reconcilePendingDeltas()

  expect(plugin.settings.folderNames).toEqual({ log: 'Logs' })
  expect(theirs()).toEqual(before)
  expect(text(MONTH)).toContain('"mine"')
  expect(text(`TaskChute/Log/${RECORD}`)).toContain('mine')
})
