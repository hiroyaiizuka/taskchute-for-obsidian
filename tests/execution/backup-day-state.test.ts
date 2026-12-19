import { TFile, TFolder } from 'obsidian'
import DayStatePersistenceService from '@/services/DayStatePersistenceService'
import { BackupRestoreService } from '@/features/log/services/BackupRestoreService'
import { LogSnapshotWriter } from '@/features/log/services/LogSnapshotWriter'
import { BackupPruner } from '@/features/log/services/BackupPruner'
import { LogReconciler } from '@/features/log/services/LogReconciler'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import { parseBackupTimestamp, stateBackupPathFor } from '@/features/log/services/MonthBackupSet'
import type { TaskChutePluginLike } from '@/types'

/**
 * A vault kept as a flat map of paths to contents. Folders are derived from
 * the paths, so a backup folder lists whatever files sit under it.
 */
function createVault() {
  const files = new Map<string, string>()
  const mtimes = new Map<string, number>()
  const put = (path: string, content: string) => {
    files.set(path, content)
    mtimes.set(path, Date.now())
  }
  const fileNode = (path: string) => {
    const file = new TFile()
    Object.setPrototypeOf(file, TFile.prototype)
    file.path = path
    file.name = path.split('/').pop() ?? path
    const dot = file.name.lastIndexOf('.')
    file.basename = dot >= 0 ? file.name.slice(0, dot) : file.name
    file.extension = dot >= 0 ? file.name.slice(dot + 1) : ''
    return file
  }
  const folderNode = (path: string): TFolder | null => {
    const prefix = `${path}/`
    const childNames = new Set<string>()
    for (const key of files.keys()) {
      if (!key.startsWith(prefix)) continue
      childNames.add(key.slice(prefix.length).split('/')[0])
    }
    if (childNames.size === 0) return null
    const folder = new TFolder()
    Object.setPrototypeOf(folder, TFolder.prototype)
    folder.path = path
    folder.name = path.split('/').pop() ?? path
    folder.children = Array.from(childNames).map((name) => {
      const childPath = `${prefix}${name}`
      return files.has(childPath) ? fileNode(childPath) : folderNode(childPath)!
    })
    return folder
  }
  const vault = {
    getAbstractFileByPath: jest.fn((path: string) => (files.has(path) ? fileNode(path) : folderNode(path))),
    read: jest.fn(async (file: TFile) => files.get(file.path) ?? ''),
    modify: jest.fn(async (file: TFile, content: string) => {
      put(file.path, content)
    }),
    create: jest.fn(async (path: string, content: string) => {
      put(path, content)
      return fileNode(path)
    }),
    adapter: {
      read: jest.fn(async (path: string) => {
        if (!files.has(path)) throw new Error(`missing ${path}`)
        return files.get(path)!
      }),
      write: jest.fn(async (path: string, content: string) => {
        put(path, content)
      }),
      exists: jest.fn(async (path: string) => files.has(path)),
      stat: jest.fn(async (path: string) => (mtimes.has(path) ? { mtime: mtimes.get(path) } : null)),
    },
  }
  const trash = (entry: { path: string }) => {
    for (const path of Array.from(files.keys())) {
      if (path === entry.path || path.startsWith(`${entry.path}/`)) files.delete(path)
    }
  }
  return { files, mtimes, vault, trash }
}

function createPlugin(settings: Record<string, unknown> = {}) {
  const { files, mtimes, vault, trash } = createVault()
  const leaves: Array<{ view: { reloadTasksAndRestore: jest.Mock } }> = []
  const plugin = {
    app: {
      vault,
      workspace: { getLeavesOfType: jest.fn(() => leaves) },
      fileManager: { trashFile: jest.fn(async (entry: { path: string }) => trash(entry)) },
    },
    settings: { useOrderBasedSort: true, slotKeys: {}, backupIntervalHours: 2, ...settings },
    pathManager: {
      getLogDataPath: () => 'LOGS',
      getTaskFolderPath: () => 'TASKS',
      getProjectFolderPath: () => 'PROJECTS',
      getReviewDataPath: () => 'REVIEWS',
      ensureFolderExists: jest.fn().mockResolvedValue(undefined),
      getLogYearPath: jest.fn((year: string) => `LOGS/${year}`),
      ensureYearFolder: jest.fn(async () => undefined),
      validatePath: jest.fn(() => ({ valid: true })),
    },
    routineAliasService: { loadAliases: jest.fn().mockResolvedValue({}) },
    saveSettings: jest.fn(),
    manifest: { id: 'taskchute-plus' },
  } as unknown as TaskChutePluginLike
  const dayStateService = new DayStatePersistenceService(plugin)
  ;(plugin as { dayStateService: unknown }).dayStateService = dayStateService
  return { plugin, files, mtimes, vault, dayStateService, leaves }
}

const STATE = 'LOGS/2026-10-state.json'
const TASKS = 'LOGS/2026-10-tasks.json'
const FOLDER = 'LOGS/backups/2026-10'

const stateFile = (comments: Array<{ id: string; text: string }>) =>
  JSON.stringify({
    days: {
      '2026-10-08': {
        hiddenRoutines: [],
        deletedInstances: [],
        duplicatedInstances: [],
        slotOverrides: {},
        orders: {},
        comments: comments.map((c) => ({ ...c, at: 1000, updatedAt: 1000 })),
      },
    },
    metadata: { version: '1.0', lastUpdated: '2026-10-08T00:00:00.000Z' },
  })

const tasksFile = (title: string) =>
  JSON.stringify({
    taskExecutions: { '2026-10-08': [{ instanceId: 'i-1', taskTitle: title, startTime: '09:00', stopTime: '10:00' }] },
    dailySummary: {},
    meta: { revision: 3, processedCursor: {} },
  })

const backupsIn = (files: Map<string, string>) =>
  Array.from(files.keys()).filter((p) => p.startsWith(`${FOLDER}/`)).sort()

/**
 * Runs `reconcile`, which leaves the pruning it starts running, and waits for
 * the pruning each of its `reconciles` started.
 */
async function reconcileThenAwaitPruning(reconcile: () => Promise<unknown>, reconciles = 1) {
  const pruneIfDue = jest.spyOn(BackupPruner.prototype, 'pruneIfDue')
  try {
    await reconcile()
    expect(pruneIfDue).toHaveBeenCalledTimes(reconciles)
    await Promise.all(pruneIfDue.mock.results.map((result) => result.value as Promise<void>))
  } finally {
    pruneIfDue.mockRestore()
  }
}

describe('backup file names', () => {
  test('both halves of a set carry the same timestamp', () => {
    expect(parseBackupTimestamp('2026-10-08T03-00-00-000Z.json')).toBe(Date.parse('2026-10-08T03:00:00.000Z'))
    expect(parseBackupTimestamp('2026-10-08T03-00-00-000Z.state.json')).toBe(Date.parse('2026-10-08T03:00:00.000Z'))
    expect(parseBackupTimestamp('notes.json')).toBeNull()
    expect(stateBackupPathFor(`${FOLDER}/2026-10-08T03-00-00-000Z.json`)).toBe(`${FOLDER}/2026-10-08T03-00-00-000Z.state.json`)
  })
})

describe('making a backup set', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-10-08T03:00:00.000Z') })
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  test('an execution-log backup also copies the day state, as one set', async () => {
    const { plugin, files } = createPlugin()
    files.set(TASKS, tasksFile('before'))
    files.set(STATE, stateFile([{ id: 'c1', text: 'comment' }]))
    await new LogSnapshotWriter(plugin).write('2026-10', JSON.parse(tasksFile('after')), { forceBackup: true })
    expect(backupsIn(files)).toEqual([
      `${FOLDER}/2026-10-08T03-00-00-000Z.json`,
      `${FOLDER}/2026-10-08T03-00-00-000Z.state.json`,
    ])
    expect(files.get(`${FOLDER}/2026-10-08T03-00-00-000Z.state.json`)).toBe(stateFile([{ id: 'c1', text: 'comment' }]))
  })

  test('a month with no day state yet backs up the execution log alone, as before', async () => {
    const { plugin, files } = createPlugin()
    files.set(TASKS, tasksFile('before'))
    await new LogSnapshotWriter(plugin).write('2026-10', JSON.parse(tasksFile('after')), { forceBackup: true })
    expect(backupsIn(files)).toEqual([`${FOLDER}/2026-10-08T03-00-00-000Z.json`])
  })

  test('writing the day state backs up the month once per interval, before the write', async () => {
    const { files, dayStateService } = createPlugin()
    files.set(TASKS, tasksFile('log'))
    files.set(STATE, stateFile([{ id: 'c1', text: 'old' }]))
    const date = new Date(2026, 9, 8)
    const day = await dayStateService.loadDay(date)
    await dayStateService.saveDay(date, { ...day, comments: [{ id: 'c2', text: 'new', at: 2000, updatedAt: 2000 }] })
    expect(backupsIn(files)).toEqual([
      `${FOLDER}/2026-10-08T03-00-00-000Z.json`,
      `${FOLDER}/2026-10-08T03-00-00-000Z.state.json`,
    ])
    // The state half is the file as it was before this write.
    expect(files.get(`${FOLDER}/2026-10-08T03-00-00-000Z.state.json`)).toBe(stateFile([{ id: 'c1', text: 'old' }]))

    // Within the interval: no new set.
    jest.advanceTimersByTime(60 * 60 * 1000)
    await dayStateService.saveDay(date, { ...day, comments: [{ id: 'c3', text: 'later', at: 3000, updatedAt: 3000 }] })
    expect(backupsIn(files)).toHaveLength(2)

    // Past the interval: a new set.
    jest.advanceTimersByTime(61 * 60 * 1000)
    await dayStateService.saveDay(date, { ...day, comments: [{ id: 'c4', text: 'much later', at: 4000, updatedAt: 4000 }] })
    expect(backupsIn(files)).toHaveLength(4)
  })

  test('counts backups made earlier (by another session) toward the interval', async () => {
    const { files, dayStateService } = createPlugin()
    files.set(STATE, stateFile([]))
    files.set(`${FOLDER}/2026-10-08T02-30-00-000Z.json`, tasksFile('earlier'))
    const date = new Date(2026, 9, 8)
    const day = await dayStateService.loadDay(date)
    await dayStateService.saveDay(date, { ...day, comments: [{ id: 'c1', text: 'x', at: 1, updatedAt: 1 }] })
    expect(backupsIn(files)).toEqual([`${FOLDER}/2026-10-08T02-30-00-000Z.json`])
  })

  test('a new month file (nothing to back up yet) is created without a backup', async () => {
    const { files, dayStateService } = createPlugin()
    const date = new Date(2026, 9, 8)
    const day = await dayStateService.loadDay(date)
    await dayStateService.saveDay(date, { ...day, comments: [{ id: 'c1', text: 'x', at: 1, updatedAt: 1 }] })
    expect(files.has(STATE)).toBe(true)
    expect(backupsIn(files)).toEqual([])
  })

  test('the day state and the execution log share one interval: a change that writes both makes one set', async () => {
    const { plugin, files, dayStateService } = createPlugin()
    files.set(TASKS, tasksFile('before'))
    files.set(STATE, stateFile([{ id: 'c1', text: 'old' }]))
    const date = new Date(2026, 9, 8)
    const day = await dayStateService.loadDay(date)
    await dayStateService.saveDay(date, { ...day, comments: [{ id: 'c2', text: 'new', at: 2, updatedAt: 2 }] })
    jest.advanceTimersByTime(20)
    // The log has never recorded a backup of its own, which used to mean "back up now".
    await new LogSnapshotWriter(plugin).write('2026-10', JSON.parse(tasksFile('after')))
    expect(backupsIn(files)).toEqual([
      `${FOLDER}/2026-10-08T03-00-00-000Z.json`,
      `${FOLDER}/2026-10-08T03-00-00-000Z.state.json`,
    ])

    // Either way round.
    jest.advanceTimersByTime(3 * 60 * 60 * 1000)
    await new LogSnapshotWriter(plugin).write('2026-10', JSON.parse(tasksFile('later')))
    jest.advanceTimersByTime(20)
    await dayStateService.saveDay(date, { ...day, comments: [{ id: 'c3', text: 'later', at: 3, updatedAt: 3 }] })
    expect(backupsIn(files)).toHaveLength(4)
  })

  test('forcing a backup of the execution log still makes a set within the interval', async () => {
    const { plugin, files, dayStateService } = createPlugin()
    files.set(TASKS, tasksFile('before'))
    files.set(STATE, stateFile([]))
    const date = new Date(2026, 9, 8)
    const day = await dayStateService.loadDay(date)
    await dayStateService.saveDay(date, { ...day, comments: [{ id: 'c1', text: 'x', at: 1, updatedAt: 1 }] })
    jest.advanceTimersByTime(1000)
    await new LogSnapshotWriter(plugin).write('2026-10', JSON.parse(tasksFile('after')), { forceBackup: true })
    expect(backupsIn(files)).toHaveLength(4)
  })

  test('after a failed backup, the next write tries again', async () => {
    const { files, vault, dayStateService } = createPlugin()
    files.set(STATE, stateFile([]))
    vault.adapter.write.mockRejectedValueOnce(new Error('disk full'))
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const date = new Date(2026, 9, 8)
    const day = await dayStateService.loadDay(date)
    await dayStateService.saveDay(date, { ...day, comments: [{ id: 'c1', text: 'x', at: 1, updatedAt: 1 }] })
    expect(backupsIn(files)).toEqual([])
    jest.advanceTimersByTime(1000)
    await dayStateService.saveDay(date, { ...day, comments: [{ id: 'c2', text: 'y', at: 2, updatedAt: 2 }] })
    expect(backupsIn(files)).toEqual([`${FOLDER}/2026-10-08T03-00-01-000Z.state.json`])
    warn.mockRestore()
  })

  test('a failed backup does not stop the write', async () => {
    const { files, vault, dayStateService } = createPlugin()
    files.set(STATE, stateFile([]))
    vault.adapter.write.mockRejectedValueOnce(new Error('disk full'))
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const date = new Date(2026, 9, 8)
    const day = await dayStateService.loadDay(date)
    await dayStateService.saveDay(date, { ...day, comments: [{ id: 'c1', text: 'kept', at: 1, updatedAt: 1 }] })
    expect(files.get(STATE)).toContain('kept')
    warn.mockRestore()
  })
})

describe('listing and restoring backup sets', () => {
  const stamp = '2026-10-08T03-00-00-000Z'

  test('old backups (execution log only) are listed as before; a set is listed once', () => {
    const { plugin, files } = createPlugin()
    files.set(`${FOLDER}/2026-10-07T03-00-00-000Z.json`, tasksFile('old'))
    files.set(`${FOLDER}/${stamp}.json`, tasksFile('set'))
    files.set(`${FOLDER}/${stamp}.state.json`, stateFile([]))
    const entries = new BackupRestoreService(plugin).listBackups().get('2026-10') ?? []
    expect(entries.map((e) => e.path)).toEqual([`${FOLDER}/${stamp}.json`, `${FOLDER}/2026-10-07T03-00-00-000Z.json`])
  })

  test('a set with only the day state is listed by its day-state file', () => {
    const { plugin, files } = createPlugin()
    files.set(`${FOLDER}/${stamp}.state.json`, stateFile([]))
    const entries = new BackupRestoreService(plugin).listBackups().get('2026-10') ?? []
    expect(entries.map((e) => e.path)).toEqual([`${FOLDER}/${stamp}.state.json`])
  })

  test('restoring a set puts back the execution log and the day state, and reloads open views', async () => {
    const { plugin, files, dayStateService, leaves } = createPlugin({ backupIntervalHours: 0 })
    const view = { reloadTasksAndRestore: jest.fn().mockResolvedValue(undefined) }
    leaves.push({ view })
    files.set(TASKS, tasksFile('current'))
    files.set(STATE, stateFile([{ id: 'now', text: 'written after the backup' }]))
    await dayStateService.loadDay(new Date(2026, 9, 8))
    files.set(`${FOLDER}/${stamp}.json`, tasksFile('backed up'))
    files.set(`${FOLDER}/${stamp}.state.json`, stateFile([{ id: 'then', text: 'from the backup' }]))

    await new BackupRestoreService(plugin).restoreFromBackup('2026-10', `${FOLDER}/${stamp}.json`)

    expect(files.get(TASKS)).toContain('backed up')
    const restored = await dayStateService.loadDay(new Date(2026, 9, 8))
    expect(restored.comments?.map((c) => c.id)).toEqual(['then'])
    expect(view.reloadTasksAndRestore).toHaveBeenCalledWith({ clearDayStateCache: 'all' })
  })

  test('restoring an old backup without a day-state half leaves the day state alone', async () => {
    const { plugin, files, dayStateService } = createPlugin()
    files.set(TASKS, tasksFile('current'))
    files.set(STATE, stateFile([{ id: 'now', text: 'kept' }]))
    files.set(`${FOLDER}/${stamp}.json`, tasksFile('backed up'))
    const restoreMonth = jest.spyOn(dayStateService, 'restoreMonth')

    await new BackupRestoreService(plugin).restoreFromBackup('2026-10', `${FOLDER}/${stamp}.json`)

    expect(files.get(TASKS)).toContain('backed up')
    expect(restoreMonth).not.toHaveBeenCalled()
    expect(files.get(STATE)).toContain('kept')
  })

  test('a set whose day-state half cannot be read is not restored, not even its execution log', async () => {
    const { plugin, files } = createPlugin({ backupIntervalHours: 0 })
    files.set(TASKS, tasksFile('current'))
    files.set(STATE, '{"days": {')
    files.set(`${FOLDER}/${stamp}.json`, tasksFile('backed up'))
    files.set(`${FOLDER}/${stamp}.state.json`, '{"days": {')

    await expect(new BackupRestoreService(plugin).restoreFromBackup('2026-10', `${FOLDER}/${stamp}.json`)).rejects.toThrow()

    expect(files.get(TASKS)).toBe(tasksFile('current'))
    expect(files.get(STATE)).toBe('{"days": {')
  })

  test('a set whose execution-log half cannot be read is not restored, not even its day state', async () => {
    const { plugin, files } = createPlugin({ backupIntervalHours: 0 })
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    files.set(TASKS, tasksFile('current'))
    files.set(STATE, stateFile([{ id: 'now', text: 'kept' }]))
    files.set(`${FOLDER}/${stamp}.json`, '{"taskExecutions": {')
    files.set(`${FOLDER}/${stamp}.state.json`, stateFile([{ id: 'then', text: 'from the backup' }]))

    await expect(new BackupRestoreService(plugin).restoreFromBackup('2026-10', `${FOLDER}/${stamp}.json`)).rejects.toThrow()

    expect(files.get(TASKS)).toBe(tasksFile('current'))
    expect(files.get(STATE)).toBe(stateFile([{ id: 'now', text: 'kept' }]))
    warn.mockRestore()
  })

  test('restoring a day-state-only set puts back the day state and leaves the execution log alone', async () => {
    const { plugin, files, dayStateService } = createPlugin({ backupIntervalHours: 0 })
    files.set(TASKS, tasksFile('current'))
    files.set(STATE, stateFile([{ id: 'now', text: 'replaced' }]))
    files.set(`${FOLDER}/${stamp}.state.json`, stateFile([{ id: 'then', text: 'restored' }]))

    await new BackupRestoreService(plugin).restoreFromBackup('2026-10', `${FOLDER}/${stamp}.state.json`)

    expect(files.get(TASKS)).toContain('current')
    const restored = await dayStateService.loadDay(new Date(2026, 9, 8))
    expect(restored.comments?.map((c) => c.id)).toEqual(['then'])
  })
})

describe('pruning while the day state file cannot be read', () => {
  const HOUR = 60 * 60 * 1000
  const BROKEN = '{"days": {"2026-10-08": {"comments": [{"id": "c1"'
  const date = new Date(2026, 9, 8)

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-10-08T03:00:00.000Z') })
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  /** A day of normal use: a comment saved, which backs the month up as it was. */
  async function useNormally(context: ReturnType<typeof createPlugin>) {
    const { files, dayStateService } = context
    files.set(TASKS, tasksFile('log'))
    files.set(STATE, stateFile([{ id: 'c1', text: 'written before it broke' }]))
    const day = await dayStateService.loadDay(date)
    await dayStateService.saveDay(date, {
      ...day,
      comments: [...(day.comments ?? []), { id: 'c2', text: 'also before', at: 2000, updatedAt: 2000 }],
    })
  }

  /** The sets the restore dialog lists whose day-state half can be read. */
  function restorableSets(plugin: TaskChutePluginLike, files: Map<string, string>) {
    const entries = new BackupRestoreService(plugin).listBackups().get('2026-10') ?? []
    return entries.filter((entry) => {
      const state = files.get(entry.path.endsWith('.state.json') ? entry.path : stateBackupPathFor(entry.path))
      if (!state) return false
      try {
        JSON.parse(state)
        return true
      } catch {
        return false
      }
    })
  }

  async function restoredCommentIds(context: ReturnType<typeof createPlugin>, path: string) {
    await new BackupRestoreService(context.plugin).restoreFromBackup('2026-10', path)
    context.dayStateService.clearCache()
    const day = await context.dayStateService.loadDay(date)
    return day.comments?.map((c) => c.id)
  }

  test('used for more than a day after the file broke, a set from before it broke is still there to restore', async () => {
    const context = createPlugin({ backupRetentionDays: 1, backupIntervalHours: 2 })
    const { plugin, files } = context
    await useNormally(context)
    files.set(STATE, BROKEN)
    for (let hour = 3; hour <= 27; hour += 3) {
      jest.advanceTimersByTime(3 * HOUR)
      await new LogSnapshotWriter(plugin).write('2026-10', JSON.parse(tasksFile(`stopped at +${hour}h`)))
    }

    await new BackupPruner(plugin).prune()

    const restorable = restorableSets(plugin, files)
    expect(restorable).toHaveLength(1)
    expect(await restoredCommentIds(context, restorable[0].path)).toEqual(['c1'])
  })

  test('closed for more than a day while the file broke, a set from before is still there when it opens', async () => {
    const context = createPlugin({ backupRetentionDays: 1, backupIntervalHours: 2 })
    const { plugin, files } = context
    await useNormally(context)
    jest.advanceTimersByTime(48 * HOUR)
    files.set(STATE, BROKEN)

    await new BackupPruner(plugin).prune()

    const restorable = restorableSets(plugin, files)
    expect(restorable).toHaveLength(1)
    expect(await restoredCommentIds(context, restorable[0].path)).toEqual(['c1'])
  })

  test('closed for more than a day, with the broken file arriving by sync after the pruning, a set from before is still there', async () => {
    const context = createPlugin({ backupRetentionDays: 1, backupIntervalHours: 2 })
    const { plugin, files } = context
    await useNormally(context)
    jest.advanceTimersByTime(48 * HOUR)

    await new BackupPruner(plugin).prune()
    files.set(STATE, BROKEN)

    const restorable = restorableSets(plugin, files)
    expect(restorable).toHaveLength(1)
    expect(await restoredCommentIds(context, restorable[0].path)).toEqual(['c1'])
  })
})

describe('which backups the pruning keeps', () => {
  const HOUR = 60 * 60 * 1000
  const DAY = 24 * HOUR
  const NOW = Date.parse('2026-10-08T03:00:00.000Z')
  const BROKEN = '{"days": {'

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW })
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  const stampAt = (time: number) => new Date(time).toISOString().replace(/[:.]/g, '-')

  /** Puts a backup set made `age` ago; a half given as null is left out. */
  function putSet(
    context: ReturnType<typeof createPlugin>,
    age: number,
    halves: { tasks?: string | null; state?: string | null },
    folder = FOLDER,
  ) {
    const time = NOW - age
    const stamp = stampAt(time)
    for (const [suffix, content] of [['.json', halves.tasks], ['.state.json', halves.state]] as const) {
      if (content == null) continue
      context.files.set(`${folder}/${stamp}${suffix}`, content)
      context.mtimes.set(`${folder}/${stamp}${suffix}`, time)
    }
    return stamp
  }

  const backupReads = (context: ReturnType<typeof createPlugin>) =>
    context.vault.read.mock.calls.filter(([file]) => file.path.includes('/backups/')).length

  test('a month still in use loses its old sets as before, since a newer one can be read', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 3 * DAY, { tasks: tasksFile('3d'), state: stateFile([]) })
    putSet(context, 2 * DAY, { tasks: tasksFile('2d'), state: stateFile([]) })
    const recent = putSet(context, HOUR, { tasks: tasksFile('1h'), state: stateFile([]) })

    await new BackupPruner(context.plugin).prune()

    expect(backupsIn(context.files)).toEqual([`${FOLDER}/${recent}.json`, `${FOLDER}/${recent}.state.json`])
  })

  test('a month no longer written keeps its newest set that can be read, both halves, and its newest set', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 5 * DAY, { tasks: tasksFile('5d'), state: stateFile([]) })
    const kept = putSet(context, 4 * DAY, { tasks: tasksFile('4d'), state: stateFile([]) })
    putSet(context, 3 * DAY, { tasks: tasksFile('3d'), state: BROKEN })
    const newest = putSet(context, 2 * DAY, { tasks: tasksFile('2d'), state: '  \n' })

    await new BackupPruner(context.plugin).prune()

    expect(backupsIn(context.files)).toEqual([
      `${FOLDER}/${kept}.json`,
      `${FOLDER}/${kept}.state.json`,
      `${FOLDER}/${newest}.json`,
      `${FOLDER}/${newest}.state.json`,
    ])
  })

  test('a kept set with only a day-state half keeps that half', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 3 * DAY, { tasks: tasksFile('3d'), state: stateFile([]) })
    const kept = putSet(context, 2 * DAY, { state: stateFile([]) })

    await new BackupPruner(context.plugin).prune()

    expect(backupsIn(context.files)).toEqual([`${FOLDER}/${kept}.state.json`])
  })

  test('a set with only an execution-log half is never the kept one, and goes by age as before', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    const kept = putSet(context, 3 * DAY, { tasks: tasksFile('3d'), state: stateFile([]) })
    putSet(context, 2 * DAY, { tasks: tasksFile('2d (log only)') })

    await new BackupPruner(context.plugin).prune()

    expect(backupsIn(context.files)).toEqual([`${FOLDER}/${kept}.json`, `${FOLDER}/${kept}.state.json`])
  })

  test('old backups of the execution log alone all go by age, as before', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 3 * DAY, { tasks: tasksFile('3d') })
    putSet(context, 2 * DAY, { tasks: tasksFile('2d') })
    putSet(context, 2 * DAY, { tasks: tasksFile('legacy') }, 'LOGS/.backups/2026-10')

    await new BackupPruner(context.plugin).prune()

    expect(Array.from(context.files.keys()).filter((p) => p.includes('backups/'))).toEqual([])
  })

  test('a set that fails to read stays this time, and is read again next time', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 3 * DAY, { tasks: tasksFile('3d'), state: stateFile([]) })
    const newest = putSet(context, 2 * DAY, { tasks: tasksFile('2d'), state: stateFile([]) })
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    context.vault.read.mockRejectedValueOnce(new Error('EIO'))
    const pruner = new BackupPruner(context.plugin)

    await pruner.prune()
    expect(backupsIn(context.files)).toHaveLength(4)

    jest.advanceTimersByTime(HOUR)
    await pruner.prune()
    expect(backupsIn(context.files)).toEqual([`${FOLDER}/${newest}.json`, `${FOLDER}/${newest}.state.json`])
    warn.mockRestore()
  })

  test('sets within the retention are kept, and nothing is read for a month with nothing to prune', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 20 * HOUR, { tasks: tasksFile('20h'), state: BROKEN })
    putSet(context, HOUR, { tasks: tasksFile('1h'), state: BROKEN })

    await new BackupPruner(context.plugin).prune()

    expect(backupsIn(context.files)).toHaveLength(4)
    expect(backupReads(context)).toBe(0)
  })

  test('reads the sets past the retention and, within it, down to the first that can be read; each file once for the whole vault', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    const months = Array.from({ length: 24 }, (_, i) => `${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`)
    for (const month of months) {
      for (let day = 2; day <= 13; day += 1) {
        putSet(context, day * DAY, { tasks: tasksFile(`${day}d`), state: stateFile([]) }, `LOGS/backups/${month}`)
      }
    }
    // The current month: twelve sets outside the retention, and a readable
    // one inside it that settles the month.
    for (let day = 2; day <= 13; day += 1) putSet(context, day * DAY, { tasks: tasksFile(`${day}d`), state: stateFile([]) })
    putSet(context, HOUR, { tasks: tasksFile('1h'), state: stateFile([]) })
    // Another month whose three newest day states are broken.
    for (let day = 2; day <= 13; day += 1) {
      putSet(context, day * DAY, { tasks: tasksFile(`${day}d`), state: day <= 4 ? BROKEN : stateFile([]) }, 'LOGS/backups/2026-09')
    }

    // Each view of the vault reconciles through a reconciler of its own.
    await reconcileThenAwaitPruning(() => new LogReconciler(context.plugin).reconcilePendingDeltas())
    // Both halves of every set past the retention, to find the one with the
    // most days: twelve in each of 24 months, and twelve in the current month
    // with its newest set inside the retention. The broken month's three
    // newest day states, then both halves of its other nine sets.
    expect(backupReads(context)).toBe(2 * 12 * 24 + 2 * (12 + 1) + (3 + 2 * 9))
    // The broken month also keeps its newest set.
    expect(Array.from(context.files.keys()).filter((p) => p.includes('/backups/')).length).toBe(2 * (24 + 1 + 2))

    jest.advanceTimersByTime(HOUR)
    context.vault.read.mockClear()
    await reconcileThenAwaitPruning(() => new LogReconciler(context.plugin).reconcilePendingDeltas())
    expect(backupReads(context)).toBe(0)

    putSet(context, 0, { tasks: tasksFile('new'), state: stateFile([]) })
    jest.advanceTimersByTime(DAY)
    context.vault.read.mockClear()
    await reconcileThenAwaitPruning(() => new LogReconciler(context.plugin).reconcilePendingDeltas())
    expect(backupReads(context)).toBe(2)
  })

  test('the reconcilers of one vault prune once an hour between them', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 3 * DAY, { tasks: tasksFile('3d'), state: stateFile([]) })
    const recent = putSet(context, HOUR, { tasks: tasksFile('1h'), state: stateFile([]) })
    await reconcileThenAwaitPruning(() => new LogReconciler(context.plugin).reconcilePendingDeltas())
    expect(backupsIn(context.files)).toHaveLength(2)

    const later = putSet(context, 2 * DAY, { tasks: tasksFile('2d'), state: stateFile([]) })
    jest.advanceTimersByTime(30 * 60 * 1000)
    const another = new LogReconciler(context.plugin)
    await reconcileThenAwaitPruning(() => another.reconcilePendingDeltas())
    expect(backupsIn(context.files)).toEqual([
      `${FOLDER}/${later}.json`,
      `${FOLDER}/${later}.state.json`,
      `${FOLDER}/${recent}.json`,
      `${FOLDER}/${recent}.state.json`,
    ])

    jest.advanceTimersByTime(30 * 60 * 1000)
    await reconcileThenAwaitPruning(() => another.reconcilePendingDeltas())
    expect(backupsIn(context.files)).toEqual([`${FOLDER}/${recent}.json`, `${FOLDER}/${recent}.state.json`])
  })

  test('two views reconciling at the same moment prune once between them', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    const kept = ['2026-07', '2026-08', '2026-09'].map((month) => {
      putSet(context, 5 * DAY, { tasks: tasksFile('5d'), state: stateFile([]) }, `LOGS/backups/${month}`)
      return `LOGS/backups/${month}/${putSet(context, 4 * DAY, { tasks: tasksFile('4d'), state: stateFile([]) }, `LOGS/backups/${month}`)}`
    })

    await reconcileThenAwaitPruning(
      () => Promise.all([new LogReconciler(context.plugin).reconcilePendingDeltas(), new LogReconciler(context.plugin).reconcilePendingDeltas()]),
      2,
    )

    // Both halves of both sets of each month, once.
    expect(backupReads(context)).toBe(3 * 4)
    expect(context.plugin.app.fileManager.trashFile).toHaveBeenCalledTimes(3 * 2)
    expect(Array.from(context.files.keys()).filter((p) => p.includes('/backups/')).sort()).toEqual(
      kept.flatMap((set) => [`${set}.json`, `${set}.state.json`]),
    )
  })

  test('a pruning that fails settles without an error, apart from the reconcile that started it', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 3 * DAY, { tasks: tasksFile('3d'), state: stateFile([]) })
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const find = context.vault.getAbstractFileByPath.getMockImplementation()!
    context.vault.getAbstractFileByPath.mockImplementation((path: string) => {
      if (path.includes('backups')) throw new Error('EIO')
      return find(path)
    })

    await reconcileThenAwaitPruning(() => new LogReconciler(context.plugin).reconcilePendingDeltas())

    expect(warn).toHaveBeenCalledWith('[BackupPruner] Failed to prune backups', expect.any(Error))
    expect(backupsIn(context.files)).toHaveLength(2)
    warn.mockRestore()
  })

  test('a month with no set that can be read keeps its newest set', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 3 * DAY, { tasks: tasksFile('3d'), state: BROKEN })
    const newest = putSet(context, 2 * DAY, { tasks: tasksFile('2d'), state: '  \n' })

    await new BackupPruner(context.plugin).prune()

    expect(backupsIn(context.files)).toEqual([`${FOLDER}/${newest}.json`, `${FOLDER}/${newest}.state.json`])
  })

  test('a read of the last set that comes back blank does not send it to the trash', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    const last = putSet(context, 3 * DAY, { tasks: tasksFile('3d'), state: stateFile([]) })
    context.vault.read.mockResolvedValueOnce('')

    await new BackupPruner(context.plugin).prune()

    expect(backupsIn(context.files)).toEqual([`${FOLDER}/${last}.json`, `${FOLDER}/${last}.state.json`])
  })

  test('a set whose execution-log half cannot be read is not the kept one that restores: the newest set with both halves readable is', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    const whole = putSet(context, 4 * DAY, { tasks: tasksFile('4d'), state: stateFile([]) })
    const newest = putSet(context, 3 * DAY, { tasks: '{"taskExecutions": {', state: stateFile([]) })

    await new BackupPruner(context.plugin).prune()

    expect(backupsIn(context.files)).toEqual([
      `${FOLDER}/${whole}.json`,
      `${FOLDER}/${whole}.state.json`,
      `${FOLDER}/${newest}.json`,
      `${FOLDER}/${newest}.state.json`,
    ])
    await new BackupRestoreService(context.plugin).restoreFromBackup('2026-10', `${FOLDER}/${whole}.json`)
    expect(context.files.get(TASKS)).toContain('4d')
  })
})

describe('a month file that loses days keeps the set from before (LEV-619)', () => {
  const HOUR = 60 * 60 * 1000
  const DAY = 24 * HOUR
  const NOW = Date.parse('2026-10-08T03:00:00.000Z')
  const DATES = ['2026-10-06', '2026-10-07', '2026-10-08']
  const today = new Date(2026, 9, 8)

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW })
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  /** A month whose days each hold one comment, `c<day of month>`. */
  const monthOf = (dates: string[]) =>
    JSON.stringify({
      days: Object.fromEntries(
        dates.map((date) => [
          date,
          {
            hiddenRoutines: [],
            deletedInstances: [],
            duplicatedInstances: [],
            slotOverrides: {},
            orders: {},
            comments: [{ id: `c${Number(date.slice(-2))}`, text: date, at: 1000, updatedAt: 1000 }],
          },
        ]),
      ),
      metadata: { version: '1.0', lastUpdated: '2026-10-08T00:00:00.000Z' },
    })

  const stampAt = (time: number) => new Date(time).toISOString().replace(/[:.]/g, '-')

  function putSet(context: ReturnType<typeof createPlugin>, age: number, state: string, tasks: string | null = tasksFile('log')) {
    const time = NOW - age
    const stamp = stampAt(time)
    for (const [suffix, content] of [['.json', tasks], ['.state.json', state]] as const) {
      if (content == null) continue
      context.files.set(`${FOLDER}/${stamp}${suffix}`, content)
      context.mtimes.set(`${FOLDER}/${stamp}${suffix}`, time)
    }
    return stamp
  }

  const setsLeft = (context: ReturnType<typeof createPlugin>) =>
    backupsIn(context.files)
      .filter((path) => path.endsWith('.state.json'))
      .map((path) => path.slice(FOLDER.length + 1, -'.state.json'.length))

  const backupReads = (context: ReturnType<typeof createPlugin>) =>
    context.vault.read.mock.calls.map(([file]) => file.path).filter((path) => path.includes('/backups/'))

  /** Comments of each day after restoring `entryPath` from the restore dialog. */
  async function restoredMonth(context: ReturnType<typeof createPlugin>, entryPath: string) {
    await new BackupRestoreService(context.plugin).restoreFromBackup('2026-10', entryPath)
    context.dayStateService.clearCache()
    const month: Record<string, string[] | undefined> = {}
    for (const date of DATES) {
      const day = await context.dayStateService.loadDay(new Date(`${date}T12:00:00`))
      month[date] = day.comments?.map((c) => c.id)
    }
    return month
  }

  /**
   * Three days in use; a comment saved backs the month up as it was. Then
   * something outside breaks the file, and use goes on past the retention:
   * every three hours the log is written and today gets a comment. Dates in
   * `lookAt` are opened once, as when looking for what went: in the Log
   * three hours in, or in the Today view, which clears the month as it moves,
   * before anything is saved.
   */
  async function breakThenUse(
    context: ReturnType<typeof createPlugin>,
    breakIt: () => void,
    lookAt: string[] = [],
    lookIn: 'log' | 'today' = 'log',
  ) {
    const { plugin, files, dayStateService } = context
    files.set(TASKS, tasksFile('log'))
    files.set(STATE, monthOf(DATES))
    const day = await dayStateService.loadDay(today)
    await dayStateService.saveDay(today, {
      ...day,
      comments: [...(day.comments ?? []), { id: 'before', text: 'before it broke', at: 2000, updatedAt: 2000 }],
    })
    breakIt()
    dayStateService.clearCache()
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    if (lookIn === 'today') {
      for (const date of [...lookAt, '2026-10-08']) {
        dayStateService.clearCacheForDate(date)
        await dayStateService.loadDay(new Date(`${date}T12:00:00`))
      }
    }
    for (let hour = 3; hour <= 27; hour += 3) {
      jest.advanceTimersByTime(3 * HOUR)
      await new LogSnapshotWriter(plugin).write('2026-10', JSON.parse(tasksFile(`at +${hour}h`)))
      const now = await dayStateService.loadDay(today)
      await dayStateService.saveDay(today, {
        ...now,
        comments: [...(now.comments ?? []), { id: `after-${hour}`, text: 'after', at: 3000 + hour, updatedAt: 3000 + hour }],
      })
      if (hour === 3 && lookIn === 'log') {
        for (const date of lookAt) await dayStateService.loadDay(new Date(`${date}T12:00:00`))
      }
    }
    errors.mockRestore()
    await new BackupPruner(plugin).prune()
  }

  /** The restore dialog's entries whose restore brings back all three days as they were. */
  async function entriesRestoringTheMonth(context: ReturnType<typeof createPlugin>) {
    const entries = new BackupRestoreService(context.plugin).listBackups().get('2026-10') ?? []
    const whole: string[] = []
    for (const entry of entries) {
      const month = await restoredMonth(context, entry.path).catch(() => null)
      if (month?.['2026-10-06']?.[0] === 'c6' && month['2026-10-07']?.[0] === 'c7' && month['2026-10-08']?.[0] === 'c8') {
        whole.push(entry.path)
      }
    }
    return whole
  }

  test.each([
    ['emptied to 0 bytes', (files: Map<string, string>) => files.set(STATE, '')],
    ['deleted', (files: Map<string, string>) => files.delete(STATE)],
    ['replaced with {}', (files: Map<string, string>) => files.set(STATE, '{}')],
    ['cut down to today alone', (files: Map<string, string>) => files.set(STATE, monthOf(['2026-10-08']))],
  ])('a month file %s, then used past the retention, still has a set from before to restore', async (_, breakIt) => {
    const context = createPlugin({ backupRetentionDays: 1, backupIntervalHours: 2 })

    await breakThenUse(context, () => breakIt(context.files))

    const entries = await entriesRestoringTheMonth(context)
    expect(entries).toEqual([`${FOLDER}/${stampAt(NOW)}.json`])
    expect(await restoredMonth(context, entries[0])).toEqual({
      '2026-10-06': ['c6'],
      '2026-10-07': ['c7'],
      '2026-10-08': ['c8'],
    })
  })

  test.each([
    ['emptied to 0 bytes', (files: Map<string, string>) => files.set(STATE, '')],
    ['deleted', (files: Map<string, string>) => files.delete(STATE)],
  ])('a month file %s, its earlier dates looked at, then used past the retention, still has a set from before to restore', async (_, breakIt) => {
    const context = createPlugin({ backupRetentionDays: 1, backupIntervalHours: 2 })

    await breakThenUse(context, () => breakIt(context.files), DATES.slice(0, 2))

    // Opening a date adds it to the month as an empty day, so the newer sets
    // hold as many dates as the set from before.
    expect(Object.keys(JSON.parse(context.files.get(STATE)!).days).sort()).toEqual(DATES)
    const entries = await entriesRestoringTheMonth(context)
    expect(entries).toEqual([`${FOLDER}/${stampAt(NOW)}.json`])
    expect(await restoredMonth(context, entries[0])).toEqual({
      '2026-10-06': ['c6'],
      '2026-10-07': ['c7'],
      '2026-10-08': ['c8'],
    })
  })

  test('a month file emptied to 0 bytes, its earlier dates moved to in the Today view, then used past the retention, still has a set from before to restore', async () => {
    const context = createPlugin({ backupRetentionDays: 1, backupIntervalHours: 2 })

    await breakThenUse(context, () => context.files.set(STATE, ''), DATES.slice(0, 2), 'today')

    // While the month cannot be read, the dates moved to are kept with it as empty days.
    expect(Object.keys(JSON.parse(context.files.get(STATE)!).days).sort()).toEqual(DATES)
    const entries = await entriesRestoringTheMonth(context)
    expect(entries).toEqual([`${FOLDER}/${stampAt(NOW)}.json`])
    expect(await restoredMonth(context, entries[0])).toEqual({
      '2026-10-06': ['c6'],
      '2026-10-07': ['c7'],
      '2026-10-08': ['c8'],
    })
  })

  /** A day as the view saves one it only opened: every field there, none holding anything. */
  const EMPTY_DAY = {
    hiddenRoutines: [],
    deletedInstances: [],
    duplicatedInstances: [],
    slotOverrides: {},
    slotOverridesMeta: {},
    orders: {},
    ordersMeta: {},
    recipeProgress: {},
    comments: [],
  }

  const monthOfDays = (days: Record<string, object>) =>
    JSON.stringify({ days, metadata: { version: '1.0', lastUpdated: '2026-10-08T00:00:00.000Z' } })

  test.each([
    ['hiddenRoutines', [{ path: 'TASKS/routine.md', instanceId: null, hiddenAt: 1 }]],
    ['deletedInstances', [{ path: 'TASKS/a.md', instanceId: 'i-1', deletionType: 'temporary', deletedAt: 1 }]],
    ['duplicatedInstances', [{ instanceId: 'd-1', originalPath: 'TASKS/a.md', createdMillis: 1 }]],
    ['slotOverrides', { 'TASKS/a.md': '8:00-12:00' }],
    ['slotOverridesMeta', { 'TASKS/a.md': { slotKey: '8:00-12:00', updatedAt: 1 } }],
    ['orders', { 'TASKS/a.md::none': 100 }],
    ['ordersMeta', { 'TASKS/a.md::none': { order: 100, updatedAt: 1 } }],
    ['recipeProgress', { 'i-1::RECIPES/r.md': { recipePath: 'RECIPES/r.md', checkedStepIds: ['s1'], updatedAt: 1 } }],
    ['comments', [{ id: 'c1', text: 'a comment', at: 1, updatedAt: 1 }]],
    ['a field added later', { anything: 'set' }],
    ['0, false and an empty string in a field added later', { count: 0, done: false, note: '' }],
  ])('a day holding only %s counts toward the days a set holds; an empty day does not', async (field, value) => {
    const context = createPlugin({ backupRetentionDays: 1 })
    const fullest = putSet(context, 3 * DAY, monthOfDays(Object.fromEntries(DATES.map((date) => [date, { ...EMPTY_DAY, [field]: value }]))))
    const newest = putSet(
      context,
      2 * DAY,
      monthOfDays({
        '2026-10-06': EMPTY_DAY,
        '2026-10-07': EMPTY_DAY,
        '2026-10-08': { ...EMPTY_DAY, comments: [{ id: 'after', text: 'after it broke', at: 2, updatedAt: 2 }] },
      }),
    )

    await new BackupPruner(context.plugin).prune()

    expect(setsLeft(context)).toEqual([fullest, newest])
  })

  test('a month whose days only grow or stay keeps only its newest set past the retention, as before', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 4 * DAY, monthOf(DATES.slice(0, 1)))
    putSet(context, 3 * DAY, monthOf(DATES.slice(0, 2)))
    putSet(context, 2 * DAY, monthOf(DATES))
    const newest = putSet(context, 30 * HOUR, monthOf(DATES))

    await new BackupPruner(context.plugin).prune()

    expect(setsLeft(context)).toEqual([newest])
  })

  test('a month that lost days, grew, and lost them again keeps its newest set and one with the most days, no more', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 6 * DAY, monthOf(DATES.slice(0, 2)))
    const fullest = putSet(context, 5 * DAY, monthOf(DATES))
    putSet(context, 4 * DAY, monthOf(DATES.slice(2)))
    putSet(context, 3 * DAY, monthOf(DATES.slice(1)))
    putSet(context, 2 * DAY, '{}')
    const newest = putSet(context, HOUR, monthOf(DATES.slice(2)))

    await new BackupPruner(context.plugin).prune()

    expect(setsLeft(context)).toEqual([fullest, newest].sort())
  })

  test('a month no longer written, past the retention, keeps both its newest set and the one with the most days', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 6 * DAY, monthOf(DATES.slice(1)))
    const fullest = putSet(context, 5 * DAY, monthOf(DATES))
    putSet(context, 4 * DAY, monthOf(DATES.slice(2)))
    const newest = putSet(context, 3 * DAY, monthOf(DATES.slice(1)))

    await new BackupPruner(context.plugin).prune()

    expect(setsLeft(context)).toEqual([fullest, newest])
  })

  test('the newest set stays when its one read came back blank, though the vault does not read it again', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    const older = putSet(context, 3 * HOUR, monthOf(DATES))
    putSet(context, 2 * DAY, monthOf(DATES))
    const newest = putSet(context, HOUR, monthOf(DATES))
    context.vault.read.mockResolvedValueOnce('')
    await new BackupPruner(context.plugin).pruneIfDue()
    expect(setsLeft(context)).toEqual([older, newest])

    jest.advanceTimersByTime(2 * DAY)
    context.vault.read.mockClear()
    await new BackupPruner(context.plugin).pruneIfDue()

    expect(backupReads(context)).toEqual([])
    expect(setsLeft(context)).toEqual([older, newest])
  })

  test('the newest set stays when its execution-log half cannot be read, next to the newest set that restores', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    context.files.set(STATE, '{"days": {')
    const whole = putSet(context, 4 * DAY, monthOf(DATES))
    const newest = putSet(context, 3 * DAY, monthOf(DATES), '{"taskExecutions": {')

    await new BackupPruner(context.plugin).prune()

    expect(setsLeft(context)).toEqual([whole, newest])
  })

  test('a month that lost days and then broke keeps three sets: the newest, the newest that restores, and the fullest', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 6 * DAY, monthOf(DATES))
    const fullest = putSet(context, 5 * DAY, monthOf(DATES))
    putSet(context, 4 * DAY, monthOf(DATES.slice(2)))
    const restorable = putSet(context, 3 * DAY, monthOf(DATES.slice(1)))
    const newest = putSet(context, 2 * DAY, '{"days": {')

    await new BackupPruner(context.plugin).prune()

    expect(setsLeft(context)).toEqual([fullest, restorable, newest])
  })

  test('of two sets with the most days, the newer one is kept', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 4 * DAY, monthOf(DATES))
    const newer = putSet(context, 3 * DAY, monthOf(DATES))
    putSet(context, 2 * DAY, monthOf(DATES.slice(2)))
    const newest = putSet(context, HOUR, monthOf(DATES.slice(2)))

    await new BackupPruner(context.plugin).prune()

    expect(setsLeft(context)).toEqual([newer, newest].sort())
  })

  test('once a set with as many days comes in again (sync or a restore), the set from before goes by age', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 3 * DAY, monthOf(DATES))
    putSet(context, 2 * DAY, monthOf(DATES.slice(2)))
    const newest = putSet(context, HOUR, monthOf(DATES))

    await new BackupPruner(context.plugin).prune()

    expect(setsLeft(context)).toEqual([newest])
  })

  test('the set with the most days whose execution-log half cannot be read is not kept; the fullest one that restores is', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    const whole = putSet(context, 4 * DAY, monthOf(DATES.slice(0, 2)))
    putSet(context, 3 * DAY, monthOf(DATES), '{"taskExecutions": {')
    const newest = putSet(context, HOUR, monthOf(DATES.slice(2)))

    await new BackupPruner(context.plugin).prune()

    expect(setsLeft(context)).toEqual([whole, newest].sort())
  })

  /** Makes every read of a set's day-state half fail while `failing` says so. */
  function failReadsOf(context: ReturnType<typeof createPlugin>, stamp: string, failing: () => boolean = () => true) {
    const read = context.vault.read.getMockImplementation()!
    context.vault.read.mockImplementation(async (file: TFile) => {
      if (file.path === `${FOLDER}/${stamp}.state.json` && failing()) throw new Error('EIO')
      return read(file)
    })
  }

  test('a set that fails to read every time stays, and the rest of its month is pruned as before', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const stuck = putSet(context, 5 * DAY, monthOf(DATES.slice(0, 1)))
    putSet(context, 4 * DAY, monthOf(DATES.slice(0, 2)))
    putSet(context, 3 * DAY, monthOf(DATES))
    putSet(context, 2 * DAY, monthOf(DATES))
    failReadsOf(context, stuck)
    const pruner = new BackupPruner(context.plugin)

    await pruner.prune()
    const first = setsLeft(context)

    jest.advanceTimersByTime(2 * DAY)
    const later = putSet(context, 0, monthOf(DATES))
    await pruner.prune()

    expect(first).toEqual([stuck, stampAt(NOW - 2 * DAY)])
    expect(setsLeft(context)).toEqual([stuck, later])
    warn.mockRestore()
  })

  test('a set that fails to read stays even when it holds the most days, so the sets pruned beside it hold no more', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const fullest = putSet(context, 4 * DAY, monthOf(DATES))
    putSet(context, 3 * DAY, monthOf(DATES.slice(2)))
    const newest = putSet(context, 2 * DAY, monthOf(DATES.slice(2)))
    let failing = true
    failReadsOf(context, fullest, () => failing)
    const pruner = new BackupPruner(context.plugin)

    await pruner.prune()
    expect(setsLeft(context)).toEqual([fullest, newest])

    failing = false
    jest.advanceTimersByTime(HOUR)
    await pruner.prune()
    expect(setsLeft(context)).toEqual([fullest, newest])
    expect(await restoredMonth(context, `${FOLDER}/${fullest}.json`)).toEqual({
      '2026-10-06': ['c6'],
      '2026-10-07': ['c7'],
      '2026-10-08': ['c8'],
    })
    warn.mockRestore()
  })

  test('sets that fail to read all stay, and none of them stands for the newest set that restores', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    putSet(context, 6 * DAY, monthOf(DATES.slice(2)))
    const fullest = putSet(context, 5 * DAY, monthOf(DATES))
    const olderFailing = putSet(context, 4 * DAY, monthOf(DATES.slice(2)))
    const restorable = putSet(context, 3 * DAY, monthOf(DATES.slice(1)))
    const newestFailing = putSet(context, 2 * DAY, monthOf(DATES.slice(2)))
    failReadsOf(context, olderFailing)
    failReadsOf(context, newestFailing)

    await new BackupPruner(context.plugin).prune()

    expect(setsLeft(context)).toEqual([fullest, olderFailing, restorable, newestFailing])
    warn.mockRestore()
  })

  test.each([
    [
      'older than the set that fails, so read after it',
      (context: ReturnType<typeof createPlugin>) => {
        const fullest = putSet(context, 4 * DAY, monthOf(DATES))
        putSet(context, 3 * DAY, monthOf(DATES.slice(2)))
        const newest = putSet(context, 2 * DAY, monthOf(DATES.slice(2)))
        return { fullest, newest, failing: newest, blank: `${fullest}.state.json` }
      },
    ],
    [
      'newer than the set that fails, so read before it',
      (context: ReturnType<typeof createPlugin>) => {
        const failing = putSet(context, 5 * DAY, monthOf(DATES.slice(1)))
        const fullest = putSet(context, 4 * DAY, monthOf(DATES))
        const newest = putSet(context, 2 * DAY, monthOf(DATES.slice(2)))
        return { fullest, newest, failing, blank: `${fullest}.state.json` }
      },
    ],
    [
      'its execution-log half read back blank',
      (context: ReturnType<typeof createPlugin>) => {
        const fullest = putSet(context, 4 * DAY, monthOf(DATES))
        putSet(context, 3 * DAY, monthOf(DATES.slice(2)))
        const newest = putSet(context, 2 * DAY, monthOf(DATES.slice(2)))
        return { fullest, newest, failing: newest, blank: `${fullest}.json` }
      },
    ],
  ])('the set from before, read back blank in a pruning where another read fails, stays and is read again next time (%s)', async (_, putSets) => {
    const context = createPlugin({ backupRetentionDays: 1 })
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { fullest, newest, failing, blank } = putSets(context)
    let firstPruning = true
    const read = context.vault.read.getMockImplementation()!
    context.vault.read.mockImplementation(async (file: TFile) => {
      if (firstPruning && file.path === `${FOLDER}/${failing}.state.json`) throw new Error('EIO')
      if (firstPruning && file.path === `${FOLDER}/${blank}`) return ''
      return read(file)
    })
    const pruner = new BackupPruner(context.plugin)

    await pruner.prune()
    expect(setsLeft(context)).toContain(fullest)

    firstPruning = false
    jest.advanceTimersByTime(HOUR)
    await pruner.prune()
    expect(setsLeft(context)).toEqual([fullest, newest])
    expect(await restoredMonth(context, `${FOLDER}/${fullest}.json`)).toEqual({
      '2026-10-06': ['c6'],
      '2026-10-07': ['c7'],
      '2026-10-08': ['c8'],
    })
    warn.mockRestore()
  })

  test('reads each set past the retention once for the vault, and no set within it but the newest readable', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    const expired = [4, 3, 2].map((days) => putSet(context, days * DAY, monthOf(DATES)))
    const within = [20, 10, 5].map((hours) => putSet(context, hours * HOUR, monthOf(DATES.slice(2))))
    const newest = putSet(context, HOUR, monthOf(DATES.slice(2)))

    await reconcileThenAwaitPruning(() => new LogReconciler(context.plugin).reconcilePendingDeltas())

    const read = backupReads(context).sort()
    expect(read).toEqual(
      [newest, ...expired].flatMap((stamp) => [`${FOLDER}/${stamp}.json`, `${FOLDER}/${stamp}.state.json`]).sort(),
    )
    expect(read.filter((path) => within.some((stamp) => path.includes(stamp)))).toEqual([])
    expect(setsLeft(context)).toEqual([expired[2], ...within, newest].sort())

    jest.advanceTimersByTime(HOUR)
    context.vault.read.mockClear()
    await reconcileThenAwaitPruning(() => new LogReconciler(context.plugin).reconcilePendingDeltas())
    expect(backupReads(context)).toEqual([])
  })

  /** Holds every read of the backups whose path passes `holds` until the returned release is called. */
  function holdBackupReads(context: ReturnType<typeof createPlugin>, holds: (path: string) => boolean) {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const read = context.vault.read.getMockImplementation()!
    context.vault.read.mockImplementation(async (file: TFile) => {
      if (holds(file.path)) await held
      return read(file)
    })
    return release
  }

  test('a view opening does not wait for the pruning to read the backups', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 5 * DAY, monthOf(DATES))
    const kept = putSet(context, 4 * DAY, monthOf(DATES))
    const release = holdBackupReads(context, (path) => path.includes('/backups/'))
    const pruneIfDue = jest.spyOn(BackupPruner.prototype, 'pruneIfDue')

    let reconciled = false
    void new ExecutionLogService(context.plugin).ensureReconciled().then(() => {
      reconciled = true
    })
    await jest.advanceTimersByTimeAsync(1000)

    expect(reconciled).toBe(true)
    expect(setsLeft(context)).toHaveLength(2)
    release()
    expect(pruneIfDue).toHaveBeenCalledTimes(1)
    await pruneIfDue.mock.results[0].value
    pruneIfDue.mockRestore()
    expect(setsLeft(context)).toEqual([kept])
  })

  test('a set backed up while the pruning runs stays, being within the retention', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    putSet(context, 5 * DAY, monthOf(DATES))
    const kept = putSet(context, 4 * DAY, monthOf(DATES))
    const release = holdBackupReads(context, (path) => path.includes('/backups/'))
    const pruning = new BackupPruner(context.plugin).pruneIfDue()

    const during = putSet(context, 0, monthOf(DATES))
    release()
    await pruning

    expect(setsLeft(context)).toEqual([kept, during])
  })

  test('a set restored while the pruning runs is put back, and the set and the backup the restore took stay', async () => {
    const context = createPlugin({ backupRetentionDays: 1 })
    context.files.set(TASKS, tasksFile('current'))
    context.files.set(STATE, monthOf(DATES.slice(2)))
    const older = putSet(context, 5 * DAY, monthOf(DATES))
    const kept = putSet(context, 4 * DAY, monthOf(DATES))
    const release = holdBackupReads(context, (path) => path.startsWith(`${FOLDER}/${older}`))
    const pruning = new BackupPruner(context.plugin).pruneIfDue()

    const month = await restoredMonth(context, `${FOLDER}/${kept}.json`)
    release()
    await pruning

    expect(month).toEqual({ '2026-10-06': ['c6'], '2026-10-07': ['c7'], '2026-10-08': ['c8'] })
    // The restore backs up the month as it was first.
    expect(setsLeft(context)).toEqual([kept, stampAt(NOW)])
  })
})
