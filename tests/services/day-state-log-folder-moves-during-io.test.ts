/**
 * Another log folder is chosen while a month's file is being read, written or
 * backed up. Each folder keeps its own days: what was read from one is never
 * shown, saved or backed up as the other's.
 *
 * Real: the path service, the day-state persistence, the time log's writer.
 * Fake: the vault.
 */
import { TFolder } from 'obsidian'
import { LogSnapshotWriter } from '@/features/log/services/LogSnapshotWriter'
import { DayStatePersistenceService } from '@/services/DayStatePersistenceService'
import { PathService } from '@/services/PathService'
import type { DayState } from '@/types'
import { createPlugin, NoteVault } from '@tests/views/taskchute-view/noteEventsHarness'

const FORMER = 'TaskChute/Log/2026-12-state.json'
const CHOSEN = 'TaskChute/Logs/2026-12-state.json'
const DATE = new Date(2026, 11, 15)
const DAY = '2026-12-15'

const day = (path: string): DayState => ({
  hiddenRoutines: [{ path, instanceId: null }],
  deletedInstances: [],
  duplicatedInstances: [],
  slotOverrides: {},
  orders: {},
})
const monthOf = (path: string, dateKey = DAY) =>
  JSON.stringify({ days: { [dateKey]: day(path) }, metadata: { version: '1.0', lastUpdated: '2026-12-15T00:00:00.000Z' } })
const shown = (state: DayState | undefined) =>
  (state?.hiddenRoutines ?? []).map((item) => (typeof item === 'string' ? item : item.path))

function setup({ former = monthOf('former.md'), chosen = monthOf('chosen.md') } = {}) {
  const vault = new NoteVault()
  vault.write('TaskChute/Log/2026-11-state.json', '{}')
  if (former) vault.write(FORMER, former)
  vault.write(CHOSEN, chosen)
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
  const service = new DayStatePersistenceService(plugin)
  /** Holds the next read or write of a file until the returned function is called. */
  const hold = (kind: 'read' | 'create', path: string) => {
    let release = () => {}
    let reached = () => {}
    const waiting = new Promise<void>((resolve) => (release = resolve))
    const started = new Promise<void>((resolve) => (reached = resolve))
    const original = files[kind] as (file: never, text: never) => Promise<unknown>
    let held = false
    Object.assign(files, {
      [kind]: async (file: { path: string } | string, text: never) => {
        if (!held && (typeof file === 'string' ? file : file.path) === path) {
          held = true
          reached()
          await waiting
        }
        return original(file as never, text)
      },
    })
    return { release, started }
  }
  const choose = () => {
    plugin.settings.folderNames = { log: 'Logs' }
    service.clearCache()
  }
  const text = (path: string) => vault.files.get(path)?.text ?? ''
  const hidden = (path: string, dateKey = DAY) =>
    shown((JSON.parse(text(path)) as { days: Record<string, DayState> }).days[dateKey])
  const backups = (folder: string) =>
    [...vault.files].filter(([path]) => path.startsWith(`TaskChute/${folder}/backup`)).map(([, { text }]) => text)
  return { vault, plugin, service, hold, choose, text, hidden, backups }
}

beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(() => jest.restoreAllMocks())

describe('chosen while the month is being read', () => {
  test.each(['first', 'last'])('the former folder is read %s: the chosen folder shows and saves its own days', async (order) => {
    const { service, hold, choose, hidden } = setup()
    const former = hold('read', FORMER)
    const chosen = hold('read', CHOSEN)
    const before = service.loadDay(DATE)
    await former.started
    choose()
    const after = service.loadDay(DATE)
    await chosen.started
    if (order === 'first') {
      former.release()
      await before
      chosen.release()
    } else {
      chosen.release()
      await after
      former.release()
    }

    expect(shown(await before)).toEqual(['former.md'])
    expect(shown(await after)).toEqual(['chosen.md'])
    expect(shown(await service.loadDay(DATE))).toEqual(['chosen.md'])

    await service.updateDay(new Date(2026, 11, 16), () => day('next.md'))
    expect(hidden(CHOSEN)).toEqual(['chosen.md'])
    expect(hidden(CHOSEN, '2026-12-16')).toEqual(['next.md'])
    expect(hidden(FORMER)).toEqual(['former.md'])
  })

  test('a save that was reading the former folder is written there only', async () => {
    const { service, hold, choose, hidden, text } = setup()
    const chosen = text(CHOSEN)
    const former = hold('read', FORMER)
    const saving = service.saveDay(DATE, day('mine.md'))
    await former.started
    choose()
    await service.loadDay(DATE)
    former.release()
    await saving

    expect(hidden(FORMER)).toEqual(['mine.md'])
    expect(text(CHOSEN)).toBe(chosen)
    expect(shown(await service.loadDay(DATE))).toEqual(['chosen.md'])
  })

  test('the former file cannot be read: it is left alone and the chosen folder still saves', async () => {
    const { service, hold, choose, hidden, text } = setup({ former: '{ broken' })
    const former = hold('read', FORMER)
    const saving = service.saveDay(DATE, day('mine.md'))
    await former.started
    choose()
    former.release()

    await expect(saving).rejects.toThrow()
    expect(text(FORMER)).toBe('{ broken')
    expect(hidden(CHOSEN)).toEqual(['chosen.md'])
    await service.saveDay(DATE, day('next.md'))
    expect(hidden(CHOSEN)).toEqual(['next.md'])
  })

  test('changes from another device: the former month is not taken for the chosen one', async () => {
    const { service, hold, choose } = setup()
    const former = hold('read', FORMER)
    const merging = service.mergeExternalChange('2026-12')
    await former.started
    choose()
    former.release()
    await merging

    expect(shown(await service.loadDay(DATE))).toEqual(['chosen.md'])
  })

  test('days saved together after a sync: the former month is not written over the chosen one', async () => {
    const { service, hold, choose, hidden, text } = setup()
    const chosen = text(CHOSEN)
    const former = hold('read', FORMER)
    const saving = service.mergeAndSaveMonth('2026-12', new Map([['2026-12-16', day('mine.md')]]))
    await former.started
    choose()
    former.release()
    await saving

    expect(text(CHOSEN)).toBe(chosen)
    expect(hidden(FORMER)).toEqual(['former.md'])
    expect(hidden(FORMER, '2026-12-16')).toEqual(['mine.md'])
  })
})

describe('chosen before the month is backed up', () => {
  test('the write waits for an earlier one: its backup stays in the former folder', async () => {
    const { service, hold, choose, backups } = setup({ former: '' })
    const former = hold('create', FORMER)
    const first = service.saveDay(DATE, day('former.md'))
    await former.started
    const second = service.saveDay(DATE, day('mine.md'))
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
    choose()
    former.release()
    await Promise.all([first, second])

    expect(backups('Logs')).toEqual([])
    expect(backups('Log')).toEqual([expect.stringContaining('former.md')])
  })

  test('the backup is being read: both halves come from the former folder and stay there', async () => {
    const { vault, service, hold, choose, backups } = setup()
    vault.write('TaskChute/Log/2026-12-tasks.json', '{"former":1}')
    vault.write('TaskChute/Logs/2026-12-tasks.json', '{"chosen":1}')
    await service.loadDay(DATE)
    const former = hold('read', FORMER)
    const saving = service.saveDay(DATE, day('mine.md'))
    await former.started
    choose()
    former.release()
    await saving

    expect(backups('Logs')).toEqual([])
    expect(backups('Log').sort()).toEqual([monthOf('former.md'), '{"former":1}'].sort())
  })

  test('the time log: both halves come from the former folder and stay there', async () => {
    const { vault, plugin, hold, choose, backups } = setup()
    const tasks = 'TaskChute/Log/2026-12-tasks.json'
    vault.write(tasks, '{"former":1}')
    const former = hold('read', tasks)
    const writing = new LogSnapshotWriter(plugin).write(
      '2026-12',
      { taskExecutions: {}, dailySummary: {}, meta: { revision: 1, processedCursor: {} } },
      { logBase: 'TaskChute/Log' },
    )
    await former.started
    choose()
    former.release()
    await writing

    expect(backups('Logs')).toEqual([])
    expect(backups('Log').sort()).toEqual([monthOf('former.md'), '{"former":1}'].sort())
  })
})
