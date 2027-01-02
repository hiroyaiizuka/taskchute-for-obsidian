import { Notice, TFile, TFolder, mockApp } from 'obsidian'
import TaskChutePlusPlugin from '@/main'
import { ensureRequiredFolders } from '@/app/serviceFactory'
import { findTarget, TopGoals } from '@/features/bot/botScope'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { TaskReuseService } from '@/features/core/services/TaskReuseService'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { listProjectTaskFiles } from '@/features/goal/GoalTreeData'
import { BackupPruner } from '@/features/log/services/BackupPruner'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import { LogReconciler } from '@/features/log/services/LogReconciler'
import { createTodayTask } from '@/features/project/addProjectTask'
import { listOpenProjects } from '@/features/project/openProjects'
import { confirmAndDeleteProject } from '@/features/project/deleteProject'
import { openProjectInstructionsEditor } from '@/features/project/instructions/openProjectInstructionsEditor'
import RecipeManagerModal from '@/features/recipe/modals/RecipeManagerModal'
import { RoutineAliasService } from '@/features/routine/services/RoutineAliasService'
import DayStatePersistenceService from '@/services/DayStatePersistenceService'
import DayStateStoreService from '@/services/DayStateStoreService'
import { PathService } from '@/services/PathService'
import { TaskIdManager } from '@/services/TaskIdManager'
import { AmbiguousFolderError } from '@/services/folderNames'
import { ProjectBoardService } from '@/services/projects/ProjectBoardService'
import { TaskChuteSettingTab } from '@/settings/SettingsTab'
import { DEFAULT_SETTINGS } from '@/settings/defaults'
import { flatten } from './definitionHelpers'
import NavigationReviewController from '@/ui/navigation/NavigationReviewController'
import NavigationRoutineController from '@/ui/navigation/NavigationRoutineController'
import ProjectBoardView from '@/ui/project/ProjectBoardView'
import { ProjectFolderUnsetError, type TaskChutePluginLike, type TaskChuteSettings, type TaskInstance } from '@/types'
import type { Plugin, WorkspaceLeaf } from 'obsidian'

/** Folders in the fake vault: path → number of things inside. */
type Vault = Record<string, number>

function folder(children: number): TFolder {
  return Object.assign(Object.create(TFolder.prototype) as TFolder, {
    children: Array.from({ length: children }, () => ({})),
  })
}

const listeners: (() => void)[] = []
afterEach(() => {
  for (const remove of listeners.splice(0)) remove()
})

function makePathService(
  settings: Partial<TaskChuteSettings>,
  vault: Vault = {},
  options: { layoutReady?: boolean; files?: Record<string, string> } = {},
) {
  const files = options.files ?? {}
  const saveData = jest.fn(() => Promise.resolve())
  const createFolder = jest.fn((path: string) => {
    vault[path] ??= 0
    return Promise.resolve()
  })
  const create = jest.fn((path: string, content = '') => {
    files[path] = content
    return Promise.resolve(Object.assign(Object.create(TFile.prototype) as TFile, { path }))
  })
  const modify = jest.fn((file: TFile, content: string) => {
    files[file.path] = content
    return Promise.resolve()
  })
  const adapterWrite = jest.fn(() => Promise.resolve())
  const processFrontMatter = jest.fn(() => Promise.resolve())
  const plugin = {
    manifest: { id: 'taskchute-plus', version: '3.2.0' },
    settings: settings as TaskChuteSettings,
    saveData,
    saveSettings: jest.fn(function (this: TaskChutePlusPlugin) {
      return TaskChutePlusPlugin.prototype.saveSettings.call(this)
    }),
    registerDomEvent(target: Window, type: string, handler: EventListener, capture = false) {
      const listener: EventListener = (event) => {
        if ((event as Event & { __trusted?: boolean }).__trusted) {
          handler(
            new Proxy(event, {
              get: (raw, prop) => (prop === 'isTrusted' ? true : Reflect.get(raw, prop, raw)),
            }),
          )
          return
        }
        handler(event)
      }
      target.addEventListener(type, listener, capture)
      listeners.push(() => target.removeEventListener(type, listener, capture))
    },
    app: {
      ...mockApp,
      vault: {
        getAbstractFileByPath: (path: string) => {
          if (path in files) return Object.assign(Object.create(TFile.prototype) as TFile, { path })
          return path in vault ? folder(vault[path]) : null
        },
        getFiles: () =>
          Object.keys(files).map((path) =>
            Object.assign(Object.create(TFile.prototype) as TFile, {
              path,
              extension: path.split('.').pop() ?? '',
              basename: (path.split('/').pop() ?? '').replace(/\.[^.]+$/, ''),
            }),
          ),
        getMarkdownFiles: () => [],
        createFolder,
        create,
        modify,
        read: jest.fn((file: TFile) => Promise.resolve(files[file.path] ?? '')),
        cachedRead: jest.fn((file: TFile) => Promise.resolve(files[file.path] ?? '')),
        adapter: {
          exists: jest.fn((path: string) => Promise.resolve(path in files)),
          read: jest.fn((path: string) => Promise.resolve(files[path] ?? '')),
          write: adapterWrite,
        },
      },
      fileManager: {
        processFrontMatter,
      },
      metadataCache: {
        getFileCache: () => null,
      },
      workspace: {
        layoutReady: options.layoutReady ?? true,
        getLeaf: () => ({
          openFile: jest.fn(() => Promise.resolve()),
        }),
        revealLeaf: jest.fn(() => Promise.resolve()),
      },
    },
  } as unknown as Plugin & {
    settings: TaskChuteSettings
    saveData: jest.Mock<Promise<void>, []>
    saveSettings: jest.Mock<Promise<void>, []>
    pathManager?: PathService
  }
  const pm = new PathService(plugin)
  plugin.pathManager = pm
  return {
    pm,
    plugin,
    settings: settings as TaskChuteSettings,
    saveSettings: plugin.saveSettings,
    saveData,
    createFolder,
    create,
    modify,
    adapterWrite,
    processFrontMatter,
  }
}

function trustedInput(type: 'keydown' | 'pointerdown'): Event {
  return Object.assign(new Event(type, { bubbles: true }), { __trusted: true })
}

describe('saving without pageshow after beforeunload', () => {
  const date = '2026-12-28'
  const log = 'TaskChute/Log'
  const instance = {
    instanceId: 'focus',
    slotKey: '8:00-12:00',
    originalSlotKey: '8:00-12:00',
    startTime: new Date(date + 'T09:00:00'),
    task: { path: 'TaskChute/Tasks/Focus.md', name: 'Focus', taskId: 'tc-focus' },
  } as TaskInstance

  function setup(known = true, folders: Vault = { [log]: 1, 'TaskChute/Logs': 1 }) {
    const files: Record<string, string> = {}
    const fixture = makePathService(known ? { folderNames: { log: 'Log' } } : {}, folders, { files })
    const { plugin } = fixture
    plugin.app.vault.adapter.write = jest.fn(async (path: string, value: string) => { files[path] = value })
    const host = plugin as unknown as TaskChutePluginLike
    const timers = new RunningTasksService(host)
    const days = () => new DayStatePersistenceService(host)
    const store = new DayStateStoreService({
      dayStateService: days(),
      getCurrentDateString: () => date,
      parseDateString: key => new Date(key + 'T00:00:00'),
    })
    return { ...fixture, files, timers, days, store, host }
  }

  test.each(['same note', 'replacement'])('an unkeyed timer follows only the note it started on (%s)', async mode => {
    const { plugin, host, timers, files } = setup()
    const old = 'TaskChute/Tasks/Original.md'
    const next = 'TaskChute/Tasks/Moved.md'
    const note = () => Object.assign(new TFile(), { path: old, basename: 'Original', extension: 'md' })
    const original = note()
    const { vault } = plugin.app
    const lookup = vault.getAbstractFileByPath
    const folder = lookup(log)
    let current = original
    vault.getAbstractFileByPath = path => path === log ? folder : path === current.path ? current : lookup(path)
    const row = { ...instance, date, state: 'running' as const, task: { ...instance.task, name: 'Original', path: old, taskId: undefined, file: original } }
    await timers.save([row], date, 'start')
    if (mode === 'replacement') current = note()
    current.path = next
    const view = {
      app: plugin.app, plugin: host, tasks: [row.task], taskInstances: [row],
      aiTaskLinkSync: { rememberPair: jest.fn() }, runningTasksService: timers,
      executionLogService: new ExecutionLogService(host), dayStateManager: { renameTaskPath: jest.fn() },
      reloadTasksAndRestore: jest.fn(),
    }
    const rename = (TaskChuteView.prototype as unknown as {
      handleFileRename(file: TFile, oldPath: string): Promise<void>
    }).handleFileRename
    await rename.call(view, current, old)
    expect(await timers.loadAll()).toEqual([expect.objectContaining({
      instanceId: row.instanceId, taskPath: mode === 'replacement' ? old : next,
    })])
    expect(files['TaskChute/Logs/running-task.json']).toBeUndefined()
  })

  test('the timer start is readable in the remembered folder', async () => {
    const { timers, files, saveSettings } = setup()
    window.dispatchEvent(new Event('beforeunload'))
    await timers.save([instance], date, 'start')
    expect((await timers.loadAll()).map(t => t.instanceId)).toEqual(['focus'])
    expect(Object.keys(files)).toEqual([log + '/running-task.json'])
    expect(saveSettings).not.toHaveBeenCalled()
  })

  test('an existing timer can stop and its completion is written to the same inbox', async () => {
    const { timers, files, host, saveSettings } = setup()
    await timers.save([instance], date, 'start')
    const logs = new ExecutionLogService(host)
    await logs.ensureReconciled()
    window.dispatchEvent(new Event('beforeunload'))
    expect(await timers.deleteByInstanceOrPathStrict({ instanceId: instance.instanceId })).toBe(1)
    expect(await timers.loadAll()).toEqual([])
    await logs.saveTaskLog({ ...instance, stopTime: new Date(date + 'T09:01:00') }, 60)
    await logs.ensureReconciled()
    const delta = Object.keys(files).find(path => path.endsWith('/2026-12.jsonl'))
    expect(delta).toMatch(/^TaskChute\/Log\/inbox\//)
    if (!delta) throw new Error('Missing completion log')
    expect(JSON.parse(files[delta])).toMatchObject({ payload: { instanceId: 'focus', durationSec: 60 } })
    expect(saveSettings).not.toHaveBeenCalled()
  })

  test('a day comment survives a fresh read of the remembered folder', async () => {
    const { store, days, saveSettings } = setup()
    window.dispatchEvent(new Event('beforeunload'))
    await store.addCommentTo(date, { text: 'kept' })
    await store.persist(date)
    const day = await days().loadDay(new Date(date + 'T00:00:00'))
    expect(day.comments?.map(c => c.text)).toEqual(['kept'])
    expect(saveSettings).not.toHaveBeenCalled()
  })

  test('manual settings still persist the new value and folder exactly once', async () => {
    const { plugin, saveData, settings } = setup()
    let stored = ''
    saveData.mockImplementation(async (value?: unknown) => { stored = JSON.stringify(value) })
    window.dispatchEvent(new Event('beforeunload'))
    settings.defaultReminderMinutes = 49
    await plugin.saveSettings()
    expect(JSON.parse(stored)).toMatchObject({ defaultReminderMinutes: 49, folderNames: { log: 'Log' } })
    expect(saveData).toHaveBeenCalledTimes(1)
  })

  test.each(['unselected', 'unverified', 'no folder', 'disposed'])(
    'does not guess or prompt while leaving with %s', async reason => {
      const folders: Vault = reason === 'no folder' ? {} : { [log]: reason === 'unverified' ? 0 : 1, 'TaskChute/Logs': 1 }
      const { pm, timers, files, plugin, store, saveSettings } = setup(
        reason === 'unverified' || reason === 'disposed', folders,
      )
      const list = jest.fn(async () => { throw Object.assign(new Error('I/O'), { code: 'EIO' }) })
      plugin.app.vault.adapter.list = list
      if (reason === 'unverified') expect(await pm.verifyGroupFolderPath('log')).toBeNull()
      window.dispatchEvent(new Event('beforeunload'))
      if (reason === 'disposed') pm.dispose()
      await expect(timers.save([instance], date, 'start')).rejects.toBeInstanceOf(AmbiguousFolderError)
      await expect(timers.deleteByInstanceOrPathStrict({ instanceId: 'prev' })).rejects.toBeInstanceOf(AmbiguousFolderError)
      await store.addCommentTo(date, { text: 'held' })
      await expect(store.persist(date)).rejects.toBeInstanceOf(AmbiguousFolderError)
      expect(files).toEqual({})
      expect(list).toHaveBeenCalledTimes(reason === 'unverified' ? 1 : 0)
      expect(saveSettings).not.toHaveBeenCalled()
    },
  )

  test('uses a newly verified name without restarting automatic saves', async () => {
    const { pm, timers, saveSettings } = setup(false, { [log]: 1 })
    expect(await pm.verifyGroupFolderPath('log')).toBe(log)
    window.dispatchEvent(new Event('beforeunload'))
    await timers.save([instance], date, 'start')
    expect((await timers.loadAll()).map(t => t.instanceId)).toEqual(['focus'])
    expect(await pm.verifyGroupFolderPath('log')).toBeNull()
    await pm.flushRememberedFolderNames()
    expect(saveSettings).not.toHaveBeenCalled()
  })
})

describe('checking folder contents before choosing a log destination', () => {
  const singular = 'TaskChute/Log'
  const plural = 'TaskChute/Logs'
  const month = '/2025-10-tasks.json'
  const delta = '/inbox/device/2025-10.jsonl'
  const empty = { files: [], folders: [] }
  const filled = { files: [], folders: [singular + '/inbox'] }

  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
    document.body.innerHTML = ''
  })

  function setup(both: boolean, indexed = false, remembered?: string) {
    const files: Record<string, string> = {}
    for (const root of both ? [singular, plural] : [plural]) {
      files[root + month] = JSON.stringify({
        taskExecutions: {}, dailySummary: {}, meta: { revision: 7, processedCursor: {} },
      })
      files[root + delta] = JSON.stringify({
        schemaVersion: 1, op: 'upsert', entryId: 'device:1', deviceId: 'device',
        monthKey: '2025-10', dateKey: '2025-10-01', recordedAt: '2025-10-01T08:00:00.000Z',
        payload: { instanceId: root, taskId: 'tc-task', taskTitle: root, durationSec: 600, stopTime: '08:10' },
      }) + '\n'
    }
    const original = { ...files }
    const vault: Vault = { [plural]: 2, 'TaskChute/Tasks': 1, 'TaskChute/Reviews': 1 }
    if (indexed) vault[singular] = 0
    const fixture = makePathService({ folderNames: { task: 'Tasks', review: 'Reviews', log: remembered } }, vault, { files })
    const { pm, plugin, saveSettings, settings, adapterWrite, modify } = fixture
    const probe = jest.fn<Promise<{ files: string[]; folders: string[] }>, []>()
      .mockRejectedValue({ code: 'EACCES' })
    plugin.app.vault.adapter.list = async (path) => {
      if (path === singular) return probe()
      if (path.endsWith('/inbox')) return { files: [], folders: [path + '/device'] }
      if (path.endsWith('/inbox/device')) return { files: [path + '/2025-10.jsonl'], folders: [] }
      return empty
    }
    const reconcile = jest.spyOn(LogReconciler.prototype, 'reconcilePendingDeltas')
    const prune = jest.spyOn(BackupPruner.prototype, 'pruneIfDue')
    const chosen = jest.fn()
    pm.onFolderChosen(chosen)
    const start = () => new ExecutionLogService(plugin as unknown as TaskChutePluginLike)

    function expectHeld() {
      expect(settings.folderNames?.log).toBe(remembered)
      expect(saveSettings).not.toHaveBeenCalled()
      expect(reconcile).not.toHaveBeenCalled()
      expect(prune).not.toHaveBeenCalled()
      expect(adapterWrite).not.toHaveBeenCalled()
      expect(files).toEqual(original)
      expect(document.querySelector('.modal-container')).toBeNull()
    }

    async function expectAppliedOnce(service: ExecutionLogService, root: string) {
      expect(pm.getLogDataPath()).toBe(root)
      expect(pm.peekGroupFolderPath('log')).toBe(root)
      await pm.flushRememberedFolderNames()
      expect(reconcile).toHaveBeenCalledTimes(1)
      expect(prune).toHaveBeenCalledTimes(1)
      const snapshot = JSON.parse(files[root + month])
      expect(snapshot.meta).toMatchObject({ revision: 8, processedCursor: { device: 1 } })
      expect(snapshot.taskExecutions['2025-10-01']).toEqual([expect.objectContaining({ instanceId: root })])
      const applied = { ...files }
      await service.ensureReconciled()
      await pm.flushRememberedFolderNames()
      expect(files).toEqual(applied)
      expect(modify).toHaveBeenCalledTimes(1)
      expect(settings.folderNames?.log).toBe(root.split('/')[1])
      expect(saveSettings).toHaveBeenCalledTimes(remembered === root.split('/')[1] ? 0 : 1)
      const other = root === singular ? plural : singular
      expect(files[other + month]).toBe(original[other + month])
      for (const path of [singular, plural]) expect(files[path + delta]).toBe(original[path + delta])
    }
    return { ...fixture, probe, start, chosen, expectHeld, expectAppliedOnce }
  }

  test.each(['filled', 'unindexed', 'empty', 'ENOENT'])('checks the remembered Log before switching to Logs: %s', async result => {
    const keep = result === 'filled' || result === 'unindexed'
    const { start, probe, pm, expectHeld, expectAppliedOnce, saveSettings, settings } =
      setup(keep, result === 'filled' || result === 'empty', 'Log')
    const service = start()
    await service.ensureReconciled()
    expectHeld()
    expect(pm.peekGroupFolderPath('log')).toBeNull()
    probe.mockRejectedValueOnce({ code: 'EIO' })
    await service.ensureReconciled()
    expectHeld()
    if (result === 'ENOENT') probe.mockRejectedValue({ code: 'ENOENT' })
    else probe.mockResolvedValue(keep ? filled : empty)
    await service.ensureReconciled()
    await expectAppliedOnce(service, keep ? singular : plural)
    expect(settings.folderNames?.log).toBe(keep ? 'Log' : 'Logs')
    expect(saveSettings).toHaveBeenCalledTimes(keep ? 0 : 1)
    expect(probe).toHaveBeenCalledTimes(3)
  })

  test('checks older folders after layout and leaves explicit project paths alone', async () => {
    const { pm, plugin, settings, saveSettings } = makePathService(
      { projectsFolder: 'Work', folderNames: { log: 'Log' } },
      { 'TaskChute/Task': 1, 'TaskChute/Review': 0, 'TaskChute/Log': 1 },
      { layoutReady: false },
    )
    const list = jest.fn(async (path: string) => {
      if (path === 'TaskChute/Review') return empty
      throw Object.assign(new Error(), { code: 'ENOENT' })
    })
    plugin.app.vault.adapter.list = list
    await expect(pm.resolveGroupFolderPath('task')).resolves.toBeNull()
    expect(list).not.toHaveBeenCalled()
    expect(pm.getProjectFolderPath()).toBe('Work')
    expect(pm.getLogDataPath()).toBe(singular)
    plugin.app.workspace.layoutReady = true
    await ensureRequiredFolders(pm)
    expect(list.mock.calls.flat().sort()).toEqual(['TaskChute/Review', 'TaskChute/Reviews', 'TaskChute/Tasks'])
    expect(settings.folderNames).toEqual({ task: 'Task', log: 'Log', review: 'Review' })
    expect(saveSettings).toHaveBeenCalledTimes(1)
  })

  test('startup holds both logs when listing Log fails', async () => {
    jest.useFakeTimers()
    const { pm, probe, start, expectHeld, createFolder } = setup(true, true)
    await ensureRequiredFolders(pm)
    expectHeld()
    expect(createFolder).not.toHaveBeenCalled()
    expect(probe).toHaveBeenCalledTimes(1)
    expect(pm.peekGroupFolderPath('log')).toBeNull()
    expect(() => pm.getLogDataPath()).toThrow(AmbiguousFolderError)
    const service = start()
    await service.ensureReconciled()
    await jest.advanceTimersByTimeAsync(5000)
    expect(probe).toHaveBeenCalledTimes(2)
    for (const code of ['ELOOP', 'EBUSY', 'EIO', 'ENOTDIR', 'UNKNOWN']) {
      probe.mockRejectedValueOnce({ code })
      await expect(pm.resolveGroupFolderPath('log')).resolves.toBeNull()
      expect(pm.hasConflictingFolders('log')).toBe(false)
    }
    await expect(pm.requireGroupFolderPath('log')).rejects.toThrow(AmbiguousFolderError)
    await service.ensureReconciled()
    expect(probe).toHaveBeenCalledTimes(9)
    expectHeld()
  })

  test('keeps new folders usable after creation and discovers an older Project without creating Projects', async () => {
    const folders: Vault = { 'TaskChute/Project': 0 }
    const { pm, plugin, settings, createFolder } = makePathService({}, folders)
    plugin.app.vault.adapter.list = async path => {
      if (path in folders) return empty
      throw Object.assign(new Error(), { code: 'ENOENT' })
    }
    expect(pm.getTaskFolderPath()).toBe('TaskChute/Tasks')
    expect(settings.folderNames).toBeUndefined()
    await ensureRequiredFolders(pm)
    expect(pm.getTaskFolderPath()).toBe('TaskChute/Tasks')
    expect(pm.getLogDataPath()).toBe(plural)
    expect(pm.getReviewDataPath()).toBe('TaskChute/Reviews')
    expect(pm.getProjectFolderPath()).toBe('TaskChute/Project')
    expect(createFolder).not.toHaveBeenCalledWith('TaskChute/Projects')
    pm.dispose()
  })

  // A folder that has not synced to disk yet and a truly absent one both return ENOENT.
  test.each(['ENOENT', 'empty'])('retries on demand and applies only Logs after %s', async result => {
    const { start, probe, chosen, expectHeld, expectAppliedOnce } = setup(false, result === 'empty')
    const service = start()
    await service.ensureReconciled()
    expectHeld()
    if (result === 'empty') probe.mockResolvedValue(empty)
    else probe.mockRejectedValue({ code: 'ENOENT' })
    await service.ensureReconciled()
    await expectAppliedOnce(service, plural)
    expect(probe).toHaveBeenCalledTimes(2)
    expect(chosen).not.toHaveBeenCalled()
  })

  test.each([true, false])('holds through Cancel and applies only the chosen Log (indexed: %s)', async indexed => {
    const { pm, start, probe, expectHeld, expectAppliedOnce } = setup(true, indexed)
    probe.mockResolvedValue(filled)
    if (indexed) probe.mockRejectedValueOnce({ code: 'EACCES' })
    const service = start()
    await service.ensureReconciled()
    if (indexed) await service.ensureReconciled()
    expectHeld()
    expect(pm.hasConflictingFolders('log')).toBe(true)
    expect(pm.peekGroupFolderPath('log')).toBeNull()
    const cancel = pm.resolveGroupFolderPath('log')
    await Promise.resolve()
    document.querySelector<HTMLButtonElement>('button.mod-cancel')!.click()
    await expect(cancel).resolves.toBeNull()
    await ensureRequiredFolders(pm)
    await service.ensureReconciled()
    expectHeld()
    expect(probe).toHaveBeenCalledTimes(indexed ? 2 : 1)
    const choose = pm.resolveGroupFolderPath('log')
    await Promise.resolve()
    document.querySelector<HTMLButtonElement>('button[data-folder-choice="Log"]')!.click()
    await expect(choose).resolves.toBe(singular)
    expect(pm.getLogDataPath()).toBe(singular)
    await service.ensureReconciled()
    await expectAppliedOnce(service, singular)
  })

  test.each(['beforeunload', 'dispose', 'ENOENT', 'filled', 'EIO'])(
    'shares one pending check and discards stale results after %s', async result => {
      const { pm, probe, start, expectHeld, expectAppliedOnce } = setup(true)
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      probe.mockImplementation(async () => {
        await gate
        if (result === 'filled') return filled
        throw Object.assign(new Error(), { code: result === 'EIO' ? 'EIO' : 'ENOENT' })
      })
      const service = start()
      const pending = pm.resolveGroupFolderPath('log')
      expect(probe).toHaveBeenCalledTimes(1)
      if (result === 'dispose') pm.dispose()
      else if (result === 'beforeunload') window.dispatchEvent(new Event('beforeunload'))
      else await pm.chooseFolderName('log', 'Log')
      release()
      await service.ensureReconciled()
      if (result === 'dispose' || result === 'beforeunload') {
        await expect(pending).resolves.toBeNull()
        await pm.flushRememberedFolderNames()
        expectHeld()
      } else {
        await expect(pending).resolves.toBe(singular)
        await expectAppliedOnce(service, singular)
      }
      expect(probe).toHaveBeenCalledTimes(1)
    },
  )
})

describe('folder checks on startup and first use', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  function listedVault(folders: Vault, settings: Partial<TaskChuteSettings> = {}, mobile = false) {
    const files: Record<string, string> = {}
    const fixture = makePathService(settings, folders, { files })
    const vault = fixture.plugin.app.vault
    const lookup = vault.getAbstractFileByPath
    vault.getAbstractFileByPath = (path: string) => {
      const entry = lookup(path)
      if (entry instanceof TFolder) {
        entry.children.push(...vault.getFiles().filter(file => file.path.startsWith(path + '/')))
      }
      return entry
    }
    const list = jest.fn(async (path: string) => {
      if (!(path in folders)) throw new Error(mobile ? "The folder doesn't exist." : 'ENOENT')
      return { files: Object.keys(files).filter(file => file.startsWith(path + '/')), folders: [] }
    })
    vault.adapter.list = list
    return { ...fixture, list, files, folders }
  }

  test.each([true, false])('recognizes the mobile missing-folder response (existing: %s)', async existing => {
    const { pm, settings, saveSettings } = listedVault(existing ? { 'TaskChute/Task': 1 } : {}, {}, true)
    await ensureRequiredFolders(pm)
    const expected = existing ? 'Task' : 'Tasks'
    expect(pm.peekGroupFolderPath('task')).toBe('TaskChute/' + expected)
    await expect(pm.requireGroupFolderPath('task')).resolves.toBe('TaskChute/' + expected)
    expect(settings.folderNames).toMatchObject({ task: expected, log: 'Logs', review: 'Reviews' })
    expect(saveSettings).toHaveBeenCalledTimes(1)
  })

  test('keeps access failures held even with exists false and a missing-looking message', async () => {
    const { pm, settings, saveSettings, list } = listedVault({ 'TaskChute/Task': 1 }, {}, true)
    for (const code of ['EACCES', 'EIO', 'ELOOP']) {
      list.mockRejectedValueOnce(Object.assign(new Error("The folder doesn't exist."), { code }))
      await expect(pm.resolveGroupFolderPath('task')).resolves.toBeNull()
    }
    list.mockRejectedValueOnce(new Error('Cannot read folder'))
    await expect(pm.requireGroupFolderPath('task')).rejects.toThrow(AmbiguousFolderError)
    expect(settings.folderNames).toBeUndefined()
    expect(saveSettings).not.toHaveBeenCalled()
    await expect(pm.requireGroupFolderPath('task')).resolves.toBe('TaskChute/Task')
    await pm.flushRememberedFolderNames()
    expect(saveSettings).toHaveBeenCalledTimes(1)
  })

  test.each([null, 'Work'])('the first project is immediately on the board and in the picker (override: %s)', async projectsFolder => {
    const { plugin, pm, list, settings } = listedVault({}, { projectsFolder })
    const board = new ProjectBoardService(plugin as unknown as TaskChutePluginLike)
    const item = await board.createProject({ title: 'First', status: 'todo' })
    expect(item.path).toBe((projectsFolder ?? 'TaskChute/Projects') + '/First.md')
    expect(listOpenProjects(plugin.app, pm).map(file => file.path)).toEqual([item.path])
    expect(board.loadProjectItems().map(project => project.path)).toEqual([item.path])
    if (projectsFolder) {
      expect(list).not.toHaveBeenCalled()
      expect(settings.folderNames).toBeUndefined()
    }
    pm.dispose()
  })

  function projectBoard(settings: Partial<TaskChuteSettings> = {}) {
    jest.useFakeTimers()
    const fixture = listedVault({ 'TaskChute/Project': 0 }, settings)
    const { plugin, files } = fixture
    const path = 'TaskChute/Project/First.md'
    files[path] = '# First'
    const read = jest.spyOn(ProjectBoardService.prototype, 'loadProjectItems')
    const view = new ProjectBoardView({} as WorkspaceLeaf, plugin as unknown as TaskChutePluginLike)
    view.app = plugin.app
    view.containerEl = document.createElement('div')
    const open = () => ProjectBoardView.prototype.onOpen.call(view)
    const close = () => ProjectBoardView.prototype.onClose.call(view)
    const cards = () => Array.from(view.containerEl.querySelectorAll('.project-board-card'), el => el.getAttribute('data-path'))
    return { ...fixture, path, open, close, cards, read }
  }

  test('reopening the board retries a failed startup check without creating a folder', async () => {
    const { pm, list, settings, saveSettings, path, open, close, cards, createFolder } = projectBoard()
    list.mockRejectedValueOnce({ code: 'EIO' })
    await expect(pm.verifyGroupFolderPath('project')).resolves.toBeNull()
    expect(settings.folderNames).toBeUndefined()
    await open()
    expect(cards()).toEqual([path])
    await jest.advanceTimersByTimeAsync(3000)
    expect(saveSettings).toHaveBeenCalledTimes(1)
    expect(createFolder).not.toHaveBeenCalled()
    await close()
  })

  test('the board follows a renamed Project folder when reopened', async () => {
    const { open, close, cards, files, folders, path, saveSettings, settings } =
      projectBoard({ folderNames: { project: 'Project' } })
    await open()
    expect(cards()).toEqual([path])
    await close()
    const moved = 'TaskChute/Projects/First.md'
    folders['TaskChute/Projects'] = 0
    files[moved] = files[path]
    delete folders['TaskChute/Project']
    delete files[path]
    await open()
    expect(cards()).toEqual([moved])
    await jest.advanceTimersByTimeAsync(3000)
    expect(settings.folderNames?.project).toBe('Projects')
    expect(saveSettings).toHaveBeenCalledTimes(1)
    await close()
  })

  test('the restored board loads when layout becomes ready', async () => {
    const { plugin, open, close, cards, path, list, saveSettings } = projectBoard()
    const callbacks: Array<() => void> = []
    plugin.app.workspace.layoutReady = false
    plugin.app.workspace.onLayoutReady = callback => { callbacks.push(callback) }
    await open()
    expect(list).not.toHaveBeenCalled()
    expect(saveSettings).not.toHaveBeenCalled()
    plugin.app.workspace.layoutReady = true
    for (const notify of callbacks) notify()
    await jest.advanceTimersByTimeAsync(3000)
    expect(cards()).toEqual([path])
    expect(saveSettings).toHaveBeenCalledTimes(1)
    await close()
  })

  test('closing the board discards its late folder check and unsubscribes', async () => {
    const { pm, open, close, cards, list, saveSettings, settings, read } = projectBoard()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    list.mockImplementationOnce(async () => {
      await gate
      throw Object.assign(new Error(), { code: 'ENOENT' })
    })
    const opening = open()
    await Promise.resolve()
    expect(list).toHaveBeenCalledWith('TaskChute/Projects')
    await close()
    release()
    await opening
    await jest.advanceTimersByTimeAsync(2000)
    expect(cards()).toEqual([])
    expect(settings.folderNames).toBeUndefined()
    expect(saveSettings).not.toHaveBeenCalled()
    await pm.verifyGroupFolderPath('project')
    expect(read).not.toHaveBeenCalled()
    expect(cards()).toEqual([])
    pm.dispose()
  })

  test('closing one board leaves a shared check active for another caller', async () => {
    const { pm, open, close, cards, list, saveSettings } = projectBoard()
    const opening = open()
    const shared = pm.verifyGroupFolderPath('project')
    await close()
    await opening
    await expect(shared).resolves.toBe('TaskChute/Project')
    await jest.advanceTimersByTimeAsync(2000)
    expect(cards()).toEqual([])
    expect(list).toHaveBeenCalledTimes(1)
    expect(saveSettings).toHaveBeenCalledTimes(1)
  })

  test('a fresh board shows known projects after a cancelled close without pageshow', async () => {
    const { open, close, cards, path, saveSettings, pm } = projectBoard({ folderNames: { project: 'Project' } })
    window.dispatchEvent(new Event('beforeunload'))
    await open()
    await jest.advanceTimersByTimeAsync(2000)
    expect(cards()).toEqual([path])
    expect(pm.canVerify()).toBe(false)
    expect(saveSettings).not.toHaveBeenCalled()
    await close()
  })

  test('the board resumes a folder check interrupted by leaving only after pageshow', async () => {
    const { open, close, cards, list, path, saveSettings } = projectBoard()
    const opening = open()
    window.dispatchEvent(new Event('beforeunload'))
    await opening
    await jest.advanceTimersByTimeAsync(2000)
    expect(cards()).toEqual([])
    expect(saveSettings).not.toHaveBeenCalled()
    window.dispatchEvent(new Event('pageshow'))
    await jest.advanceTimersByTimeAsync(2000)
    expect(cards()).toEqual([path])
    expect(list).toHaveBeenCalledTimes(2)
    expect(saveSettings).toHaveBeenCalledTimes(1)
    await close()
  })

  test('an open board follows a later successful check and stops listening when closed', async () => {
    const { pm, open, close, cards, list, path, saveSettings, createFolder } = projectBoard()
    list.mockRejectedValueOnce({ code: 'EIO' })
    await open()
    await jest.advanceTimersByTimeAsync(3000)
    expect(cards()).toEqual([])
    expect(list).toHaveBeenCalledTimes(1)
    expect(saveSettings).not.toHaveBeenCalled()
    expect(createFolder).not.toHaveBeenCalled()
    await pm.verifyGroupFolderPath('project')
    expect(cards()).toEqual([path])
    await close()
    await pm.chooseFolderName('project', 'Project')
    expect(cards()).toEqual([])
  })

  test('the board waits for a choice when both names have notes and respects explicit paths', async () => {
    const { pm, open, close, cards, list, path, folders, files, saveSettings } = projectBoard()
    folders['TaskChute/Projects'] = 0
    files['TaskChute/Projects/Second.md'] = '# Second'
    await open()
    expect(cards()).toEqual([])
    expect(saveSettings).not.toHaveBeenCalled()
    expect(list).not.toHaveBeenCalled()
    expect(document.querySelector('.modal-container')).toBeNull()
    await pm.chooseFolderName('project', 'Project')
    expect(cards()).toEqual([path])
    expect(saveSettings).toHaveBeenCalledTimes(1)
    await close()
    const explicit = projectBoard({ projectsFolder: 'Work' })
    explicit.folders.Work = 0
    explicit.files['Work/Other.md'] = '# Other'
    await explicit.open()
    expect(explicit.cards()).toEqual(['Work/Other.md'])
    expect(explicit.list).not.toHaveBeenCalled()
    await explicit.close()
  })

  function prepareToday(remembered: boolean, name: string) {
    jest.useFakeTimers()
    const folders: Vault = { ['TaskChute/' + name]: 0, 'TaskChute/Log': 1, 'TaskChute/Reviews': 1 }
    const fixture = listedVault(folders, {
      ...DEFAULT_SETTINGS,
      folderNames: remembered ? { task: name, log: 'Log', review: 'Reviews' } : { review: 'Reviews' },
    })
    const { plugin, pm } = fixture
    const host = plugin as unknown as TaskChutePluginLike
    host.dayStateService = new DayStatePersistenceService(host)
    const { workspace, vault, metadataCache } = host.app
    workspace.layoutReady = false
    const ready: Array<() => void> = []
    workspace.onLayoutReady = callback => { ready.push(callback) }
    const created: Array<(file: TFile) => void> = []
    const renamed: Array<(file: TFolder, oldPath: string) => void> = []
    Object.assign(vault, { on: (event: string, listener: (file: TFile) => void) => {
      if (event === 'create') created.push(listener)
      if (event === 'rename') renamed.push(listener as unknown as (file: TFolder, oldPath: string) => void)
      return {}
    } })
    Object.assign(metadataCache, { on: () => ({}) })
    const chosen = jest.fn()
    pm.onFolderChosen(chosen)
    const reconcile = jest.spyOn(LogReconciler.prototype, 'reconcilePendingDeltas')
    const view = new TaskChuteView({} as WorkspaceLeaf, host)
    const reload = jest.spyOn(view, 'reloadTasksAndRestore')
    Object.assign(view, {
      getContentContainer: () => ({ empty: jest.fn() }),
      setupUI: jest.fn(), ensureTimerService: jest.fn(), setupAccentContrast: jest.fn(),
      renderTaskList: jest.fn(), buildReminderSchedules: jest.fn(),
    })
    view.navigationController.initializeNavigationEventListeners = jest.fn()
    view.taskReloadCoordinator.scheduleBoundaryCheck = jest.fn()
    view.taskReloadCoordinator.checkBoundaryTasks = jest.fn()
    const path = 'TaskChute/' + name + '/Restored.md'
    const note = '---\ntarget_date: ' + view.getCurrentDateString() + '\n---\n#task'
    return { fixture, view, path, note, chosen, reconcile, reload, workspace, vault, ready, renamed, created }
  }

  test('a fresh Today loads and watches known tasks after a cancelled close without pageshow', async () => {
    const { fixture, view, path, note, workspace, renamed } = prepareToday(true, 'Task')
    workspace.layoutReady = true
    fixture.files[path] = note
    window.dispatchEvent(new Event('beforeunload'))
    await TaskChuteView.prototype.onOpen.call(view)
    await jest.advanceTimersByTimeAsync(2000)
    expect(view.taskInstances.map(row => row.task.path)).toEqual([path])
    expect(renamed).toHaveLength(3)
    expect(fixture.pm.canVerify()).toBe(false)
    expect(fixture.saveSettings).not.toHaveBeenCalled()
    await TaskChuteView.prototype.onClose.call(view)
  })

  async function openBeforeLayout(remembered: boolean, name = 'Task', empty = false) {
    const { fixture, view, path, note, chosen, reconcile, reload, workspace, vault, ready, renamed, created } =
      prepareToday(remembered, name)
    const { files, folders, list, pm } = fixture
    await TaskChuteView.prototype.onOpen.call(view)
    if (!empty) {
      files[path] = note
      for (const notify of created) notify(vault.getFiles()[0])
    }
    await jest.advanceTimersByTimeAsync(600)
    expect(reconcile).not.toHaveBeenCalled()
    expect(list).not.toHaveBeenCalled()
    expect(fixture.saveSettings).not.toHaveBeenCalled()
    const layout = async () => {
      workspace.layoutReady = true
      const startup = ensureRequiredFolders(pm)
      for (const notify of ready) notify()
      await startup
      await jest.advanceTimersByTimeAsync(600)
      await view.taskReloadCoordinator.settled()
    }
    function changeFolder() {
      const next = name === 'Task' ? 'Tasks' : 'Task'
      const root = 'TaskChute/' + next
      const target = root + '/Restored.md'
      folders[root] = 0
      files[target] = note
      if (empty) {
        for (const notify of created) notify(vault.getFiles()[0])
      } else {
        delete folders['TaskChute/' + name]
        delete files[path]
        const moved = Object.assign(folder(1), { path: root })
        for (const notify of renamed) notify(moved, 'TaskChute/' + name)
      }
      return target
    }
    return { ...fixture, chosen, reconcile, reload, layout, view, path, changeFolder, renamed }
  }

  test.each<[string, boolean]>([
    ['Task', false], ['Tasks', false], ['Tasks', true],
  ])('Today follows a candidate event after startup (from %s, empty: %s)', async (from, empty) => {
    const { view, layout, path, changeFolder, reload, saveSettings, settings, chosen } =
      await openBeforeLayout(true, from, empty)
    await layout()
    expect(view.taskInstances.map(row => row.task.path)).toEqual(empty ? [] : [path])
    reload.mockClear()
    const target = changeFolder()
    await jest.advanceTimersByTimeAsync(5000)
    await view.taskReloadCoordinator.settled()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(view.taskInstances.map(row => row.task.path)).toEqual([target])
    expect(settings.folderNames?.task).toBe(target.split('/')[1])
    expect(saveSettings).toHaveBeenCalledTimes(1)
    expect(chosen).not.toHaveBeenCalled()
    await TaskChuteView.prototype.onClose.call(view)
  })

  test('Today follows two moved notes when only .DS_Store remains in Task', async () => {
    const { view, layout, path, files, folders, list, settings, saveSettings, chosen } = await openBeforeLayout(true)
    const original = [path, 'TaskChute/Task/Second.md']
    files[original[1]] = files[path]
    await layout()
    expect(view.taskInstances.map(row => row.task.path).sort()).toEqual(original)

    folders['TaskChute/Tasks'] = 0
    const moved = ['TaskChute/Tasks/Restored.md', 'TaskChute/Tasks/Second.md']
    original.forEach((source, index) => {
      files[moved[index]] = files[source]
      delete files[source]
    })
    list.mockResolvedValueOnce({ files: ['TaskChute/Task/.DS_Store'], folders: [] })
    await view.reloadTasksAndRestore()
    await jest.advanceTimersByTimeAsync(2000)
    expect(list).toHaveBeenCalledWith('TaskChute/Task')
    expect(view.taskInstances.map(row => row.task.path).sort()).toEqual(moved)
    expect(settings.folderNames?.task).toBe('Tasks')
    expect(saveSettings).toHaveBeenCalledTimes(1)
    expect(chosen).not.toHaveBeenCalled()
    await TaskChuteView.prototype.onClose.call(view)
  })

  test.each<[string[], string[], string]>([
    [[], [], 'Tasks'],
    [['readme.md'], [], 'Task'],
    [['.DS_Store', 'readme.md'], [], 'Task'],
    [['.hidden'], [], 'Task'],
    [['.DS_Store.bak'], [], 'Task'],
    [['.ds_store'], [], 'Task'],
    [['sub/.DS_Store'], [], 'Task'],
    [[], ['.DS_Store'], 'Task'],
  ])('checks files %j and directories %j before switching to %s', async (files, folders, expected) => {
    const { plugin, pm, settings, saveSettings } = makePathService(
      { folderNames: { task: 'Task' } }, { 'TaskChute/Task': 0, 'TaskChute/Tasks': 2 },
    )
    plugin.app.vault.adapter.list = async path => ({
      files: files.map(file => path + '/' + file),
      folders: folders.map(folder => path + '/' + folder),
    })
    await expect(pm.verifyGroupFolderPath('task')).resolves.toBe('TaskChute/' + expected)
    expect(pm.getTaskFolderPath()).toBe('TaskChute/' + expected)
    expect(settings.folderNames?.task).toBe(expected)
    await pm.flushRememberedFolderNames()
    expect(saveSettings).toHaveBeenCalledTimes(expected === 'Tasks' ? 1 : 0)
  })

  test('a failed listing holds the switch and a later .DS_Store result respects a manual choice', async () => {
    const { pm, list, settings, saveSettings } = listedVault(
      { 'TaskChute/Task': 0, 'TaskChute/Tasks': 2 }, { folderNames: { task: 'Task' } },
    )
    list.mockRejectedValueOnce({ code: 'EIO' })
    await expect(pm.verifyGroupFolderPath('task')).resolves.toBeNull()
    await pm.flushRememberedFolderNames()
    expect(settings.folderNames?.task).toBe('Task')
    expect(saveSettings).not.toHaveBeenCalled()

    list.mockResolvedValueOnce({ files: ['TaskChute/Task/.DS_Store'], folders: [] })
    const pending = pm.verifyGroupFolderPath('task')
    await pm.chooseFolderName('task', 'Task')
    await expect(pending).resolves.toBe('TaskChute/Task')
    expect(pm.getTaskFolderPath()).toBe('TaskChute/Task')
    await pm.flushRememberedFolderNames()
    expect(saveSettings).toHaveBeenCalledTimes(1)
  })

  test('Today holds a failed rename check and retries on the next reload', async () => {
    const { view, layout, path, list, changeFolder, settings, saveSettings, reconcile } = await openBeforeLayout(true)
    await layout()
    const normal = list.getMockImplementation()!
    const check = jest.fn().mockRejectedValue({ code: 'EIO' })
    list.mockImplementation(folder => folder === 'TaskChute/Task' ? check() : normal(folder))
    const target = changeFolder()
    await jest.advanceTimersByTimeAsync(5000)
    expect(check).toHaveBeenCalledTimes(1)
    expect(view.taskInstances.map(row => row.task.path)).toEqual([path])
    expect(settings.folderNames?.task).toBe('Task')
    expect(saveSettings).not.toHaveBeenCalled()
    expect(reconcile).toHaveBeenCalledTimes(1)
    list.mockImplementation(normal)
    await view.reloadTasksAndRestore()
    await jest.advanceTimersByTimeAsync(2000)
    expect(view.taskInstances.map(row => row.task.path)).toEqual([target])
    expect(settings.folderNames?.task).toBe('Tasks')
    expect(saveSettings).toHaveBeenCalledTimes(1)
    expect(reconcile).toHaveBeenCalledTimes(2)
    await TaskChuteView.prototype.onClose.call(view)
  })

  test('a normal Today reload checks the renamed task folder even without an event', async () => {
    const { view, layout, files, folders, path, pm } = await openBeforeLayout(true)
    await layout()
    const moved = path.replace('Task/', 'Tasks/')
    folders['TaskChute/Tasks'] = 0
    files[moved] = files[path]
    delete folders['TaskChute/Task']
    delete files[path]
    await view.reloadTasksAndRestore()
    expect(view.taskInstances.map(row => row.task.path)).toEqual([moved])
    await pm.flushRememberedFolderNames()
    await TaskChuteView.prototype.onClose.call(view)
  })

  test('Today resumes a missed layout after leaving is cancelled', async () => {
    const { view, layout, path, saveSettings, reconcile, reload } = await openBeforeLayout(false)
    window.dispatchEvent(new Event('beforeunload'))
    await layout()
    expect(reconcile).not.toHaveBeenCalled()
    expect(saveSettings).not.toHaveBeenCalled()
    window.dispatchEvent(new Event('pageshow'))
    window.dispatchEvent(new Event('pageshow'))
    await jest.advanceTimersByTimeAsync(3000)
    expect(view.taskInstances.map(row => row.task.path)).toEqual([path])
    expect(reload).toHaveBeenCalledTimes(1)
    expect(reconcile).toHaveBeenCalledTimes(1)
    expect(saveSettings).toHaveBeenCalledTimes(1)
    await TaskChuteView.prototype.onClose.call(view)
  })

  async function pauseInitialLoad() {
    const fixture = await openBeforeLayout(true)
    const { view, layout } = fixture
    view.renderTaskList = TaskChuteView.prototype.renderTaskList
    const draw = jest.spyOn(view.taskListRenderer, 'render').mockImplementation(() => {})
    const load = view.loadTasks.bind(view)
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const loading = jest.spyOn(view, 'loadTasks').mockImplementationOnce(async options => {
      await gate
      await load(options)
    })
    const ready = layout()
    expect(loading).toHaveBeenCalledTimes(1)
    return { ...fixture, draw, release, ready }
  }

  test.each([false, true])('Today watches renames once after the initial load (interrupted: %s)', async interrupted => {
    const { view, renamed, draw, reload, ready, release, changeFolder, saveSettings } = await pauseInitialLoad()
    if (interrupted) window.dispatchEvent(new Event('beforeunload'))
    release()
    await ready
    if (interrupted) {
      expect(renamed).toHaveLength(0)
      window.dispatchEvent(new Event('pageshow'))
      expect(renamed).toHaveLength(3)
      expect(draw).toHaveBeenCalledTimes(1)
    }
    window.dispatchEvent(new Event('beforeunload'))
    window.dispatchEvent(new Event('pageshow'))
    window.dispatchEvent(new Event('pageshow'))
    expect(renamed).toHaveLength(3)
    expect(draw).toHaveBeenCalled()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(saveSettings).not.toHaveBeenCalled()
    reload.mockClear()
    const target = changeFolder()
    await jest.advanceTimersByTimeAsync(2000)
    await view.taskReloadCoordinator.settled()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(view.taskInstances.map(row => row.task.path)).toEqual([target])
    expect(saveSettings).toHaveBeenCalledTimes(1)
    await TaskChuteView.prototype.onClose.call(view)
  })

  test.each(['leaving', 'close', 'dispose'])('a late initial load does not watch, draw or save after %s', async action => {
    const { pm, view, renamed, draw, ready, release, saveSettings } = await pauseInitialLoad()
    if (action === 'close') await TaskChuteView.prototype.onClose.call(view)
    else if (action === 'dispose') pm.dispose()
    else window.dispatchEvent(new Event('beforeunload'))
    release()
    await ready
    await jest.advanceTimersByTimeAsync(3000)
    expect(renamed).toHaveLength(0)
    expect(draw).not.toHaveBeenCalled()
    expect(saveSettings).not.toHaveBeenCalled()
    if (action !== 'close') await TaskChuteView.prototype.onClose.call(view)
    window.dispatchEvent(new Event('pageshow'))
    expect(renamed).toHaveLength(0)
    expect(draw).not.toHaveBeenCalled()
  })

  test.each([false, true])('restores Today once after layout (remembered: %s)', async remembered => {
    const { view, layout, path, chosen, reconcile, reload } = await openBeforeLayout(remembered)
    await layout()
    expect(view.taskInstances.map(row => row.task.path)).toEqual([path])
    expect(reconcile).toHaveBeenCalledTimes(1)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(chosen).not.toHaveBeenCalled()
    await TaskChuteView.prototype.onClose.call(view)
  })

  test.each(['task', 'log', 'reload-task', 'reload-log'] as const)('restores Today after a failed check: %s', async kind => {
    const { view, layout, path, pm, list, chosen, reconcile } = await openBeforeLayout(false)
    const normal = list.getMockImplementation()!
    list.mockImplementation(async folderPath => {
      if (folderPath === (kind.endsWith('task') ? 'TaskChute/Tasks' : 'TaskChute/Logs')) throw new Error('I/O failure')
      return normal(folderPath)
    })
    await layout()
    expect(reconcile).not.toHaveBeenCalled()
    list.mockImplementation(normal)
    if (kind === 'task') await expect(pm.requireGroupFolderPath('task')).resolves.toBe('TaskChute/Task')
    else if (kind === 'log') await view.executionLogService.ensureReconciled()
    else await view.reloadTasksAndRestore()
    await view.taskReloadCoordinator.settled()
    expect(view.taskInstances.map(row => row.task.path)).toEqual([path])
    expect(chosen).not.toHaveBeenCalled()
    expect(reconcile).toHaveBeenCalledTimes(1)
    await TaskChuteView.prototype.onClose.call(view)
  })

  test.each(['close', 'dispose', 'beforeunload'])('ignores layout readiness after %s', async action => {
    const { pm, view, layout, reconcile, reload } = await openBeforeLayout(true)
    reload.mockClear()
    if (action === 'close') await TaskChuteView.prototype.onClose.call(view)
    else if (action === 'dispose') pm.dispose()
    else window.dispatchEvent(new Event('beforeunload'))
    await layout()
    expect(reconcile).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })
})

describe('PathService: where TaskChute keeps its folders', () => {
  test('a new vault gets plural folders under TaskChute', () => {
    const { pm } = makePathService({ locationMode: 'vaultRoot' })
    expect(pm.getTaskFolderPath()).toBe('TaskChute/Tasks')
    expect(pm.getLogDataPath()).toBe('TaskChute/Logs')
    expect(pm.getReviewDataPath()).toBe('TaskChute/Reviews')
    expect(pm.getProjectFolderPath()).toBe('TaskChute/Projects')
    expect(pm.getGroupFolderPath('goal')).toBe('TaskChute/Goals')
  })

  test('a vault that already has singular folders keeps using them', () => {
    const { pm } = makePathService(
      { locationMode: 'vaultRoot' },
      { 'TaskChute/Task': 3, 'TaskChute/Log': 1, 'TaskChute/Review': 0, 'TaskChute/Project': 2 },
    )
    expect(pm.getTaskFolderPath()).toBe('TaskChute/Task')
    expect(pm.getLogDataPath()).toBe('TaskChute/Log')
    expect(pm.getReviewDataPath()).toBe('TaskChute/Review')
    expect(pm.getProjectFolderPath()).toBe('TaskChute/Project')
  })

  test('the folders follow the specified base folder', () => {
    const { pm } = makePathService(
      { locationMode: 'specifiedFolder', specifiedFolder: '02_Config' },
      { '02_Config/TaskChute/Task': 1 },
    )
    expect(pm.getTaskFolderPath()).toBe('02_Config/TaskChute/Task')
    expect(pm.getLogDataPath()).toBe('02_Config/TaskChute/Logs')
  })

  describe('saving the remembered spelling', () => {
    beforeEach(() => jest.useFakeTimers())
    afterEach(() => jest.useRealTimers())

    test('is kept in the settings at once and saved a moment later, once for several names', async () => {
      const { pm, settings, saveSettings } = makePathService({}, { 'TaskChute/Task': 1, 'TaskChute/Log': 1 })
      pm.getTaskFolderPath()
      pm.getLogDataPath()
      expect(settings.folderNames).toEqual({ task: 'Task', log: 'Log' })
      expect(saveSettings).not.toHaveBeenCalled()
      await jest.advanceTimersByTimeAsync(1000)
      expect(saveSettings).toHaveBeenCalledTimes(1)
      // Nothing new, nothing saved.
      await pm.flushRememberedFolderNames()
      expect(saveSettings).toHaveBeenCalledTimes(1)
    })

    test('waits while the window is about to reload, and goes out with the next flush', async () => {
      const { pm, saveSettings } = makePathService({}, { 'TaskChute/Task': 1 })
      let reloading = true
      pm.canSaveSettingsNow = () => !reloading
      pm.getTaskFolderPath()
      await jest.advanceTimersByTimeAsync(1000)
      expect(saveSettings).not.toHaveBeenCalled()
      reloading = false
      await pm.flushRememberedFolderNames()
      expect(saveSettings).toHaveBeenCalledTimes(1)
    })

    test('a folder check resuming after beforeunload does not start a save', async () => {
      const vault = { 'TaskChute/Review': 1 }
      const old = makePathService({}, vault)
      old.pm.getReviewDataPath()
      expect(old.settings.folderNames).toEqual({ review: 'Review' })
      const pending = Promise.resolve().then(() => old.pm.flushRememberedFolderNames())
      window.dispatchEvent(new Event('beforeunload'))
      await pending
      expect(old.saveSettings).not.toHaveBeenCalled()
      expect(old.pm.canSaveSettingsNow()).toBe(true)
      old.pm.dispose()

      const next = makePathService({}, vault)
      next.pm.getReviewDataPath()
      await next.pm.flushRememberedFolderNames()
      expect(next.settings.folderNames).toEqual({ review: 'Review' })
      expect(next.saveSettings).toHaveBeenCalledTimes(1)
    })

    test('a timer deferred during exit saves once when the page returns', async () => {
      const { pm, saveSettings } = makePathService({}, { 'TaskChute/Task': 1 })
      pm.getTaskFolderPath()
      window.dispatchEvent(new Event('beforeunload'))
      await jest.runOnlyPendingTimersAsync()
      expect(saveSettings).not.toHaveBeenCalled()
      window.dispatchEvent(new Event('pageshow'))
      window.dispatchEvent(new Event('pageshow'))
      await jest.runOnlyPendingTimersAsync()
      expect(saveSettings).toHaveBeenCalledTimes(1)
    })

    test.each(['saved', 'failed', 'beforeunload', 'dispose', 'reload', 'changed'])(
      'startup waits for the timer save while Logs is being created (%s)',
      async outcome => {
        const { pm, createFolder, saveData, settings } = makePathService(
          { folderNames: { task: 'Tasks', log: 'Logs', review: 'Reviews' } },
          { 'TaskChute/Tasks': 1, 'TaskChute/Project': 1, 'TaskChute/Reviews': 1 },
        )
        let created!: () => void
        let finish!: () => void
        createFolder.mockImplementationOnce(() => new Promise<void>(resolve => { created = resolve }))
        saveData.mockImplementationOnce(async () => {
          // A regular flush inside saveSettings must not wait for its own completion.
          await pm.flushRememberedFolderNames()
          await new Promise<void>(resolve => { finish = resolve })
          if (outcome === 'failed') throw new Error('disk full')
        })
        const done = jest.fn()
        const startup = ensureRequiredFolders(pm).then(done)
        await jest.advanceTimersByTimeAsync(1100)
        expect(createFolder).toHaveBeenCalledWith('TaskChute/Logs')
        expect(saveData).toHaveBeenCalledTimes(1)
        created()
        await jest.advanceTimersByTimeAsync(1)
        expect(done).not.toHaveBeenCalled()
        if (outcome === 'dispose') pm.dispose()
        if (outcome === 'beforeunload') window.dispatchEvent(new Event('beforeunload'))
        if (outcome === 'reload') pm.canSaveSettingsNow = () => false
        if (outcome === 'changed') await pm.chooseFolderName('project', 'Projects')
        finish()
        await startup
        expect(done).toHaveBeenCalledWith(outcome === 'saved')
        await jest.advanceTimersByTimeAsync(5000)
        expect(saveData).toHaveBeenCalledTimes(outcome === 'changed' ? 2 : 1)
        expect(settings.folderNames?.project).toBe(outcome === 'changed' ? 'Projects' : 'Project')
        if (outcome === 'failed') {
          await expect(ensureRequiredFolders(pm)).resolves.toBe(true)
          expect(saveData).toHaveBeenCalledTimes(2)
        }
        if (outcome === 'beforeunload' || outcome === 'dispose') {
          await expect(ensureRequiredFolders(pm)).resolves.toBe(false)
          window.dispatchEvent(new Event('pageshow'))
          await expect(ensureRequiredFolders(pm)).resolves.toBe(outcome === 'beforeunload')
          await jest.advanceTimersByTimeAsync(1100)
          expect(saveData).toHaveBeenCalledTimes(1)
        }
      },
    )

    test.each(['project', 'log'])('startup waits for saved names after a %s folder creation error', async kind => {
      const project = 'Work'
      const log = 'TaskChute/Logs'
      const failed = kind === 'project' ? project : log
      const { pm, createFolder, saveData } = makePathService(
        { projectsFolder: project, folderNames: { log: 'Logs', review: 'Reviews' } },
        { 'TaskChute/Task': 1, [kind === 'project' ? log : project]: 1 },
      )
      const notice = jest.mocked(Notice).mockClear()
      createFolder.mockRejectedValueOnce(new Error('EACCES'))
      const finish = jest.fn(pm.beginStartupFolderCheck())
      jest.spyOn(pm, 'beginStartupFolderCheck').mockReturnValueOnce(finish)
      let saved!: () => void
      saveData.mockImplementationOnce(() => new Promise<void>(resolve => { saved = resolve }))
      const done = jest.fn()
      const startup = ensureRequiredFolders(pm).then(done)
      await jest.advanceTimersByTimeAsync(1)
      expect(createFolder.mock.calls).toEqual([[failed], ['TaskChute/Reviews']])
      expect(notice).toHaveBeenCalledTimes(1)
      expect(finish).toHaveBeenCalledTimes(1)
      expect(notice.mock.invocationCallOrder[0]).toBeLessThan(finish.mock.invocationCallOrder[0])
      expect(saveData).toHaveBeenCalledTimes(1)
      expect(done).not.toHaveBeenCalled()
      saved()
      await startup
      expect(done).toHaveBeenCalledWith(kind !== 'project')
      await expect(ensureRequiredFolders(pm)).resolves.toBe(true)
      expect(createFolder).toHaveBeenLastCalledWith(failed)
      expect(notice).toHaveBeenCalledTimes(1)
      expect(saveData).toHaveBeenCalledTimes(1)
    })

    test.each(['conflict', 'EIO'])('startup leaves an unresolved project folder on hold (%s)', async reason => {
      const { pm, plugin, saveData, settings, createFolder } = makePathService(
        { folderNames: { task: 'Tasks', log: 'Logs', review: 'Reviews' } },
        {
          'TaskChute/Tasks': 1, 'TaskChute/Logs': 1, 'TaskChute/Reviews': 1,
          'TaskChute/Project': 1, 'TaskChute/Projects': reason === 'conflict' ? 1 : 0,
        },
      )
      const list = jest.fn().mockRejectedValue({ code: 'EIO' })
      plugin.app.vault.adapter.list = list
      await ensureRequiredFolders(pm)
      await jest.advanceTimersByTimeAsync(1100)
      expect(pm.getProjectFolderPath()).toBeNull()
      expect(pm.hasConflictingFolders('project')).toBe(reason === 'conflict')
      expect(settings.folderNames?.project).toBeUndefined()
      expect(createFolder).not.toHaveBeenCalled()
      expect(saveData).not.toHaveBeenCalled()
      if (reason === 'EIO') {
        expect(list).toHaveBeenCalledTimes(1)
        list.mockResolvedValueOnce({ files: [], folders: [] })
        await expect(ensureRequiredFolders(pm)).resolves.toBe(true)
        expect(pm.getProjectFolderPath()).toBe('TaskChute/Project')
        expect(saveData).toHaveBeenCalledTimes(1)
      }
    })

    test('startup holds while a different folder choice is still being saved', async () => {
      const { pm, settings, saveData } = makePathService(
        { folderNames: { task: 'Tasks', log: 'Logs', review: 'Reviews', project: 'Projects' } },
        { 'TaskChute/Tasks': 1, 'TaskChute/Logs': 1, 'TaskChute/Reviews': 1, 'TaskChute/Projects': 1 },
      )
      const previous = pm.noteFolderNamesSaving({ ...settings.folderNames, project: 'Project' })
      await expect(ensureRequiredFolders(pm)).resolves.toBe(false)
      previous(true)
      await expect(ensureRequiredFolders(pm)).resolves.toBe(true)
      expect(pm.getProjectFolderPath()).toBe('TaskChute/Projects')
      expect(saveData).not.toHaveBeenCalled()
    })

    test('a failed direct startup save holds the next step until a new folder check succeeds', async () => {
      const { pm, saveData } = makePathService({}, { 'TaskChute/Task': 1 })
      saveData.mockRejectedValueOnce(new Error('disk full'))
      await expect(ensureRequiredFolders(pm)).resolves.toBe(false)
      await jest.advanceTimersByTimeAsync(5000)
      expect(saveData).toHaveBeenCalledTimes(1)
      await expect(ensureRequiredFolders(pm)).resolves.toBe(true)
      expect(saveData).toHaveBeenCalledTimes(2)
      await expect(ensureRequiredFolders(pm)).resolves.toBe(true)
      expect(saveData).toHaveBeenCalledTimes(2)
    })

    function slowLogs(rememberReview = true) {
      const service = makePathService(
        { folderNames: { task: 'Tasks', log: 'Logs', ...(rememberReview && { review: 'Reviews' }) } },
        { 'TaskChute/Tasks': 1, 'TaskChute/Project': 1, 'TaskChute/Reviews': 1 },
      )
      let created!: () => void
      service.createFolder.mockImplementationOnce(() => new Promise<void>(resolve => { created = resolve }))
      const writes: TaskChuteSettings['folderNames'][] = []
      service.saveData.mockImplementation(async () => { writes.push({ ...service.settings.folderNames }) })
      return { ...service, writes, created: () => created() }
    }

    test.each([false, true])('startup makes one final attempt after an early timer failure (fails again: %s)', async twice => {
      const { pm, saveData, settings, created, writes } = slowLogs()
      const names = { task: 'Tasks', log: 'Logs', review: 'Reviews', project: 'Project' }
      const fail = async () => {
        writes.push({ ...settings.folderNames })
        throw new Error('disk full')
      }
      saveData.mockImplementationOnce(fail)
      if (twice) saveData.mockImplementationOnce(fail)
      const startup = ensureRequiredFolders(pm)
      await jest.advanceTimersByTimeAsync(1100)
      expect(writes).toEqual([names])
      created()
      const result = await startup
      await jest.advanceTimersByTimeAsync(5000)
      expect(writes).toEqual([names, names])
      expect(result).toBe(false)
      await expect(ensureRequiredFolders(pm)).resolves.toBe(true)
      expect(saveData).toHaveBeenCalledTimes(twice ? 3 : 2)
    })

    test.each(['exit', 'dispose', 'reload', 'manual'])('an early failure cannot trigger a stale save after %s', async reason => {
      const { pm, saveData, created, settings } = slowLogs()
      saveData.mockRejectedValueOnce(new Error('disk full'))
      const startup = ensureRequiredFolders(pm)
      await jest.advanceTimersByTimeAsync(1100)
      if (reason === 'exit') window.dispatchEvent(new Event('beforeunload'))
      if (reason === 'dispose') pm.dispose()
      if (reason === 'reload') pm.canSaveSettingsNow = () => false
      if (reason === 'manual') await pm.chooseFolderName('project', 'Projects')
      created()
      await expect(startup).resolves.toBe(false)
      await jest.advanceTimersByTimeAsync(5000)
      expect(saveData).toHaveBeenCalledTimes(reason === 'manual' ? 2 : 1)
      expect(settings.folderNames?.project).toBe(reason === 'manual' ? 'Projects' : 'Project')
    })

    test.each(['manual', 'replacement', 'restart'])('startup ignores a superseded folder check (%s)', async reason => {
      const { pm, plugin, saveData, created, settings } = slowLogs()
      const startup = ensureRequiredFolders(pm)
      await jest.advanceTimersByTimeAsync(1100)
      if (reason === 'manual') await pm.chooseFolderName('project', 'Projects')
      if (reason === 'replacement') plugin.settings = { ...settings }
      if (reason === 'restart') await expect(ensureRequiredFolders(pm)).resolves.toBe(true)
      created()
      await expect(startup).resolves.toBe(false)
      expect(saveData).toHaveBeenCalledTimes(reason === 'manual' ? 2 : 1)
    })

    test('startup saves a later automatic Review choice only after the earlier write', async () => {
      const { pm, saveData, settings, created, writes } = slowLogs(false)
      let finish!: () => void
      saveData.mockImplementationOnce(() => {
        writes.push({ ...settings.folderNames })
        return new Promise<void>(resolve => { finish = resolve })
      })
      const done = jest.fn()
      const startup = ensureRequiredFolders(pm).then(done)
      await jest.advanceTimersByTimeAsync(1100)
      created()
      await jest.advanceTimersByTimeAsync(1100)
      const first = { task: 'Tasks', log: 'Logs', project: 'Project' }
      expect(settings.folderNames?.review).toBe('Reviews')
      const startsBeforeFinish = writes.length
      const returnedEarly = done.mock.calls.length
      finish()
      await startup
      await jest.advanceTimersByTimeAsync(5000)
      expect(startsBeforeFinish).toBe(1)
      expect(returnedEarly).toBe(0)
      expect(writes).toEqual([first, { ...first, review: 'Reviews' }])
      expect(done).toHaveBeenCalledWith(true)
    })

    test.each(['saved', 'failed', 'exit', 'dispose', 'reload'])(
      'startup recovers a skipped Review timer after the earlier save fails (%s)', async outcome => {
        const { pm, saveData, settings, created, writes } = slowLogs(false)
        let release!: () => void
        saveData.mockImplementation(async () => {
          writes.push({ ...settings.folderNames })
          if (writes.length === 1) {
            await new Promise<void>(resolve => { release = resolve })
            throw new Error('EIO')
          }
          if (outcome === 'failed' && writes.length === 2) throw new Error('EIO')
        })
        const startup = ensureRequiredFolders(pm)
        await jest.advanceTimersByTimeAsync(1100)
        created()
        await jest.advanceTimersByTimeAsync(1100)
        const first = { task: 'Tasks', log: 'Logs', project: 'Project' }
        const latest = { ...first, review: 'Reviews' }
        expect(settings.folderNames).toEqual(latest)
        const beforeRelease = writes.length
        if (outcome === 'exit') window.dispatchEvent(new Event('beforeunload'))
        if (outcome === 'dispose') pm.dispose()
        if (outcome === 'reload') pm.canSaveSettingsNow = () => false
        release()
        const result = await startup
        await jest.advanceTimersByTimeAsync(5000)
        expect(beforeRelease).toBe(1)
        expect(result).toBe(false)
        const active = outcome === 'saved' || outcome === 'failed'
        expect(writes).toEqual(active ? [first, latest] : [first])
        if (outcome === 'exit' || outcome === 'dispose') {
          window.dispatchEvent(new Event('pageshow'))
          await jest.advanceTimersByTimeAsync(1100)
          expect(writes).toEqual(outcome === 'exit' ? [first, latest] : [first])
        }
        if (active) {
          await expect(ensureRequiredFolders(pm)).resolves.toBe(true)
          expect(writes).toHaveLength(outcome === 'failed' ? 3 : 2)
        }
      },
    )

    describe.each(['settings', 'choice'])('startup recovers the timer cancelled by a failed %s save', source => {
      test.each(['saved', 'failed', 'already saved', 'replacement'])('%s', async outcome => {
        const { pm, plugin, saveData, settings, created, writes } = slowLogs()
        const names = { task: 'Tasks', log: 'Logs', review: 'Reviews', project: 'Project' }
        const minutes: Array<number | undefined> = []
        settings.defaultReminderMinutes = 37
        saveData.mockImplementation(async () => {
          writes.push({ ...plugin.settings.folderNames })
          minutes.push(plugin.settings.defaultReminderMinutes)
          if (writes.length === 1 || (outcome === 'failed' && writes.length === 2)) throw new Error('EIO')
        })
        const startup = ensureRequiredFolders(pm)
        await jest.advanceTimersByTimeAsync(500)
        const choice = source === 'choice'
        await expect(choice ? pm.chooseFolderName('goal', 'Goal') : plugin.saveSettings()).rejects.toThrow('EIO')
        expect(settings.folderNames).toEqual(names)
        settings.defaultReminderMinutes = 49
        if (outcome === 'already saved') await plugin.saveSettings()
        if (outcome === 'replacement') plugin.settings = { ...settings }
        await jest.advanceTimersByTimeAsync(600)
        created()
        await expect(startup).resolves.toBe(false)
        await jest.advanceTimersByTimeAsync(5000)
        const first = choice ? { ...names, goal: 'Goal' } : names
        expect(writes).toEqual(outcome === 'replacement' ? [first] : [first, names])
        expect(minutes).toEqual(outcome === 'replacement' ? [37] : [37, 49])
        if (outcome !== 'replacement') {
          await expect(ensureRequiredFolders(pm)).resolves.toBe(true)
          expect(saveData).toHaveBeenCalledTimes(outcome === 'failed' ? 3 : 2)
        }
      })
    })

    test('startup waits for a second matching save started during the first', async () => {
      const { pm, plugin, saveData, created } = slowLogs()
      let first!: () => void
      let second!: () => void
      saveData.mockImplementationOnce(() => new Promise<void>(resolve => { first = resolve }))
      saveData.mockImplementationOnce(() => new Promise<void>(resolve => { second = resolve }))
      const done = jest.fn()
      const startup = ensureRequiredFolders(pm).then(done)
      await jest.advanceTimersByTimeAsync(1100)
      created()
      await jest.advanceTimersByTimeAsync(1)
      const later = plugin.saveSettings()
      first()
      await jest.advanceTimersByTimeAsync(1100)
      const returnedEarly = done.mock.calls.length
      second()
      await Promise.all([startup, later])
      expect(returnedEarly).toBe(0)
      expect(done).toHaveBeenCalledWith(true)
      expect(saveData).toHaveBeenCalledTimes(2)
    })

    test('startup stops joining saves when another one starts during the second wait', async () => {
      const { pm, settings, saveData } = makePathService(
        { folderNames: { task: 'Tasks', log: 'Logs', review: 'Reviews' } },
        { 'TaskChute/Tasks': 1, 'TaskChute/Logs': 1, 'TaskChute/Reviews': 1 },
      )
      const first = pm.noteFolderNamesSaving(settings.folderNames)
      const startup = ensureRequiredFolders(pm)
      await jest.advanceTimersByTimeAsync(1)
      const second = pm.noteFolderNamesSaving(settings.folderNames)
      first(true)
      await jest.advanceTimersByTimeAsync(1)
      const third = pm.noteFolderNamesSaving(settings.folderNames)
      second(true)
      await expect(startup).resolves.toBe(false)
      third(true)
      await expect(ensureRequiredFolders(pm)).resolves.toBe(true)
      expect(saveData).not.toHaveBeenCalled()
    })

    test('a matching save cannot mask the failure of another pending save', async () => {
      const { pm, settings, saveData } = makePathService(
        { folderNames: { task: 'Tasks', log: 'Logs', review: 'Reviews' } },
        { 'TaskChute/Tasks': 1, 'TaskChute/Logs': 1, 'TaskChute/Reviews': 1 },
      )
      const first = pm.noteFolderNamesSaving(settings.folderNames)
      const second = pm.noteFolderNamesSaving(settings.folderNames)
      const done = jest.fn()
      const startup = ensureRequiredFolders(pm).then(done)
      await jest.advanceTimersByTimeAsync(1)
      first(true)
      await jest.advanceTimersByTimeAsync(1)
      expect(done).not.toHaveBeenCalled()
      second(false)
      await startup
      expect(done).toHaveBeenCalledWith(false)
      await expect(ensureRequiredFolders(pm)).resolves.toBe(true)
      expect(saveData).not.toHaveBeenCalled()
    })

    test('a save already started finishes across beforeunload', async () => {
      const { pm, saveSettings } = makePathService({}, { 'TaskChute/Task': 1 })
      let finish!: () => void
      saveSettings.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
      pm.getTaskFolderPath()
      const pending = pm.flushRememberedFolderNames()
      expect(saveSettings).toHaveBeenCalledTimes(1)
      window.dispatchEvent(new Event('beforeunload'))
      finish()
      await pending
      await jest.runOnlyPendingTimersAsync()
      expect(saveSettings).toHaveBeenCalledTimes(1)
    })

    test('trusted keydown or pointerdown after beforeunload never restarts a folder save', async () => {
      for (const inputType of ['keydown', 'pointerdown'] as const) {
        const scheduled = makePathService({}, { 'TaskChute/Review': 1 })
        scheduled.pm.getReviewDataPath()
        window.dispatchEvent(new Event('beforeunload'))
        window.dispatchEvent(trustedInput(inputType))
        await jest.runOnlyPendingTimersAsync()
        expect(scheduled.saveSettings).not.toHaveBeenCalled()
        scheduled.pm.dispose()

        const direct = makePathService({}, { 'TaskChute/Review': 1 })
        direct.pm.getReviewDataPath()
        window.dispatchEvent(new Event('beforeunload'))
        window.dispatchEvent(trustedInput(inputType))
        await direct.pm.flushRememberedFolderNames()
        expect(direct.saveSettings).not.toHaveBeenCalled()
        direct.pm.dispose()
      }
    })

    test('a manual settings save after beforeunload keeps 37 minutes and does not save twice on pageshow', async () => {
      const { pm, plugin, settings, saveSettings } = makePathService(
        { defaultReminderMinutes: 5 },
        { 'TaskChute/Review': 1 },
      )
      pm.getReviewDataPath()
      window.dispatchEvent(new Event('beforeunload'))
      await jest.runOnlyPendingTimersAsync()
      expect(saveSettings).not.toHaveBeenCalled()

      settings.defaultReminderMinutes = 37
      await plugin.saveSettings()
      expect(settings.defaultReminderMinutes).toBe(37)
      expect(settings.folderNames).toEqual({ review: 'Review' })
      expect(saveSettings).toHaveBeenCalledTimes(1)

      window.dispatchEvent(new Event('pageshow'))
      await jest.runOnlyPendingTimersAsync()
      await pm.flushRememberedFolderNames()
      expect(settings.defaultReminderMinutes).toBe(37)
      expect(saveSettings).toHaveBeenCalledTimes(1)
    })

    test('a failed auto-save does not retry every second, and an in-flight manual save suppresses the timer while saving a newer choice afterwards', async () => {
      const failed = makePathService({}, { 'TaskChute/Review': 1 })
      failed.saveData.mockRejectedValueOnce(new Error('io error'))
      failed.pm.getReviewDataPath()
      await jest.advanceTimersByTimeAsync(1000)
      expect(failed.saveData).toHaveBeenCalledTimes(1)
      // Must NOT enter a 1s retry loop on failure, yet keeps the name unsaved for the next normal save.
      await jest.advanceTimersByTimeAsync(5000)
      expect(failed.saveData).toHaveBeenCalledTimes(1)
      await failed.plugin.saveSettings()
      expect(failed.saveData).toHaveBeenCalledTimes(2)
      await jest.advanceTimersByTimeAsync(2000)
      expect(failed.saveData).toHaveBeenCalledTimes(2)
      failed.pm.dispose()

      const inflight = makePathService({ defaultReminderMinutes: 5 }, { 'TaskChute/Review': 1, 'TaskChute/Task': 1 })
      let resolveManual!: () => void
      inflight.saveData.mockImplementationOnce(
        () => new Promise<void>((resolve) => { resolveManual = resolve }),
      )
      inflight.pm.getReviewDataPath()
      inflight.settings.defaultReminderMinutes = 37
      const manual = inflight.plugin.saveSettings()
      // Timer fires while manual save is still awaiting I/O -> must not start a duplicate save.
      await jest.advanceTimersByTimeAsync(1000)
      expect(inflight.saveData).toHaveBeenCalledTimes(1)
      // Another folder decided before manual save finishes gets one follow-up save after completion.
      inflight.pm.getTaskFolderPath()
      resolveManual()
      await manual
      await jest.advanceTimersByTimeAsync(1000)
      expect(inflight.saveData).toHaveBeenCalledTimes(2)
      expect(inflight.settings.folderNames).toEqual({ review: 'Review', task: 'Task' })
      inflight.pm.dispose()
    })

    test('another window unloading does not block a main-window save', async () => {
      const { pm, saveSettings } = makePathService({}, { 'TaskChute/Task': 1 })
      pm.getTaskFolderPath()
      const frame = document.createElement('iframe')
      document.body.append(frame)
      frame.contentWindow!.dispatchEvent(new Event('beforeunload'))
      frame.remove()
      await pm.flushRememberedFolderNames()
      expect(saveSettings).toHaveBeenCalledTimes(1)
    })

    test('a pending save is dropped on dispose', async () => {
      const { pm, saveSettings } = makePathService({}, { 'TaskChute/Task': 1 })
      pm.getTaskFolderPath()
      pm.dispose()
      await jest.advanceTimersByTimeAsync(1000)
      expect(saveSettings).not.toHaveBeenCalled()
    })

    test('after dispose, a flush called directly (the folder check still running) writes nothing', async () => {
      const { pm, saveSettings } = makePathService({}, { 'TaskChute/Task': 1 })
      pm.getTaskFolderPath()
      pm.dispose()
      await pm.flushRememberedFolderNames()
      expect(saveSettings).not.toHaveBeenCalled()
    })
  })

  test('a spelling not yet made in the vault is not remembered', () => {
    const { pm, settings, saveSettings } = makePathService({})
    pm.getTaskFolderPath()
    expect(settings.folderNames).toBeUndefined()
    expect(saveSettings).not.toHaveBeenCalled()
  })

  test('a remembered spelling wins over a folder that appears later', () => {
    const { pm } = makePathService(
      { folderNames: { task: 'Task' } },
      { 'TaskChute/Task': 2, 'TaskChute/Tasks': 1 },
    )
    expect(pm.getTaskFolderPath()).toBe('TaskChute/Task')
  })

  test('a chosen project folder is used as is; the default is only a fallback', () => {
    const { pm } = makePathService({ projectsFolder: '06_Projects' })
    expect(pm.getProjectFolderPath()).toBe('06_Projects')
    expect(pm.getChosenProjectFolderPath()).toBe('06_Projects')
  })

  test('with no project folder chosen, nothing is reported as chosen', () => {
    const { pm } = makePathService({ projectsFolder: null })
    expect(pm.getChosenProjectFolderPath()).toBeNull()
  })

  describe('holding when both singular and plural folders hold files', () => {
    afterEach(() => {
      jest.useRealTimers()
      document.body.innerHTML = ''
    })

    test('when both Review and Reviews hold notes and none is saved, holds writes and settings until chosen', async () => {
      const { pm, plugin, settings, saveSettings, create } = makePathService(
        {},
        {
          'TaskChute/Tasks': 1,
          'TaskChute/Logs': 1,
          'TaskChute/Review': 1,
          'TaskChute/Reviews': 1,
        },
      )

      const controller = new NavigationReviewController({
        app: plugin.app,
        plugin: plugin as unknown as TaskChutePluginLike,
        leaf: {} as WorkspaceLeaf,
        navigationState: { selectedSection: null, isOpen: true },
        getCurrentDateString: () => '2026-12-28',
      })

      await ensureRequiredFolders(pm)
      saveSettings.mockClear()

      // First attempt: user dismisses the choice modal with Cancel -> zero writes, zero saves, still held.
      const firstOpen = controller.showReviewSection()
      await Promise.resolve()
      await Promise.resolve()
      const firstModal = document.querySelector('.modal-container')
      expect(create).not.toHaveBeenCalled()
      expect(settings.folderNames?.review).toBeUndefined()
      expect(firstModal).not.toBeNull()
      expect(saveSettings).not.toHaveBeenCalled()
      ;(firstModal!.querySelector('button.mod-cancel') as HTMLButtonElement).click()
      await firstOpen
      expect(create).not.toHaveBeenCalled()
      expect(saveSettings).not.toHaveBeenCalled()
      expect(settings.folderNames?.review).toBeUndefined()

      // Second attempt: user chooses TaskChute/Review -> saved once and written only to TaskChute/Review.
      const secondOpen = controller.showReviewSection()
      await Promise.resolve()
      const secondModal = document.querySelector('.modal-container')
      expect(secondModal).not.toBeNull()
      const chooseSingular = secondModal!.querySelector('button[data-folder-choice="Review"]') as HTMLButtonElement
      expect(chooseSingular?.textContent).toBe('TaskChute/Review')
      chooseSingular.click()
      await secondOpen

      expect(settings.folderNames?.review).toBe('Review')
      expect(saveSettings).toHaveBeenCalledTimes(1)
      expect(create).toHaveBeenCalledTimes(1)
      expect(create).toHaveBeenCalledWith('TaskChute/Review/Review - 2026-12-28.md', '')
      expect(pm.getReviewDataPath()).toBe('TaskChute/Review')
    })

    test('dismissing via backdrop click keeps hold intact, and Settings dropdown hides once chosen', async () => {
      const { pm, plugin, settings, saveSettings, create } = makePathService(
        { ...DEFAULT_SETTINGS },
        {
          'TaskChute/Review': 1,
          'TaskChute/Reviews': 1,
        },
      )

      // Dismiss modal via real backdrop (.modal-bg) click rather than synthetic stub.
      const pending = pm.resolveGroupFolderPath('review')
      await Promise.resolve()
      const bg = document.querySelector('.modal-container .modal-bg') as HTMLElement
      expect(bg).not.toBeNull()
      bg.click()
      expect(await pending).toBeNull()
      expect(settings.folderNames?.review).toBeUndefined()
      expect(saveSettings).not.toHaveBeenCalled()
      expect(create).not.toHaveBeenCalled()
      expect(() => pm.getReviewDataPath()).toThrow(AmbiguousFolderError)

      // Re-select from Settings screen ("TaskChute file paths" -> folderChoice.review).
      const tab = new TaskChuteSettingTab(plugin.app, plugin as never)
      expect(tab.getControlValue('folderChoice.review')).toBe('')
      await tab.setControlValue('folderChoice.review', '')
      expect(saveSettings).not.toHaveBeenCalled()

      await tab.setControlValue('folderChoice.review', 'Reviews')
      expect(settings.folderNames?.review).toBe('Reviews')
      expect(pm.getReviewDataPath()).toBe('TaskChute/Reviews')
      expect(saveSettings).toHaveBeenCalledTimes(1)

      const reviewRow = flatten(tab.getSettingDefinitions()).find(
        (item) => 'control' in item && item.control?.key === 'folderChoice.review',
      ) as { visible?: () => boolean } | undefined
      expect(reviewRow?.visible?.()).toBe(false)
    })

    test.each(['boundary', 'drag'])('%s while log is held preserves saved slots and orders for the same tasks', async (action) => {
      jest.useFakeTimers().setSystemTime(new Date(2026, 11, 28, 13))
      const day = '2026-12-28'
      const path = 'TaskChute/Log/2026-12-state.json'
      const routine = 'TaskChute/Tasks/A.md'
      const peer = 'TaskChute/Tasks/B.md'
      const noon = '12:00-16:00'
      const evening = '16:00-0:00'
      const saved = {
        slotOverrides: { [routine]: evening },
        orders: { [`${routine}::${evening}`]: 700, [`${peer}::${noon}`]: 900 },
      }
      const files = { [path]: JSON.stringify({ days: { [day]: saved } }) }
      const { pm, plugin } = makePathService(
        { ...DEFAULT_SETTINGS },
        { 'TaskChute/Log': 1, 'TaskChute/Logs': 1 },
        { files },
      )
      const host = plugin as unknown as TaskChutePluginLike
      host.dayStateService = new DayStatePersistenceService(host)
      const view = new TaskChuteView({ containerEl: document.createElement('div') } as unknown as WorkspaceLeaf, host)
      view.renderTaskList = jest.fn()
      await view.ensureDayStateForCurrentDate()
      view.taskInstances = [
        { task: { path: routine, isRoutine: true, scheduledTime: '08:00' }, state: 'idle', slotKey: '8:00-12:00', order: 100 },
        { task: { path: peer }, state: 'idle', slotKey: noon, order: 300 },
      ] as TaskInstance[]

      const operation = action === 'boundary'
        ? view.taskReloadCoordinator.checkBoundaryTasks()
        : view.taskMutationService.moveInstanceToSlot(view.taskInstances[0], noon)
      await jest.advanceTimersByTimeAsync(0)
      const choice = document.querySelector<HTMLButtonElement>('button[data-folder-choice="Log"]')
      if (choice) choice.click()
      await operation
      if (!choice) await pm.chooseFolderName('log', 'Log')
      await view.ensureDayStateForCurrentDate()
      await view.persistDayState(day)
      expect(JSON.parse(files[path]).days[day]).toMatchObject(saved)
      expect(Boolean(choice)).toBe(action === 'drag')
      expect(view.taskInstances[0].slotKey).toBe('8:00-12:00')
    })

    test('loading day state while log is held never overwrites existing records in the chosen folder, nor across a folder change', async () => {
      const files: Record<string, string> = {
        'TaskChute/Log/2026-12-state.json': JSON.stringify({
          days: {
            '2026-12-28': {
              hiddenRoutines: [{ path: 'TaskChute/Tasks/R1.md', instanceId: null }],
              deletedInstances: [],
              duplicatedInstances: [],
              slotOverrides: { 'TaskChute/Tasks/A.md': '8:00-12:00' },
              orders: { 'TaskChute/Tasks/A.md::none': 0 },
              comments: [{ id: 'c1', at: 10, updatedAt: 10, text: 'keep existing log' }],
            },
          },
          metadata: { version: '1.0', lastUpdated: '2026-12-28T00:00:00.000Z' },
        }),
        'TaskChute/Logs/2026-12-state.json': JSON.stringify({
          days: {
            '2026-12-02': {
              hiddenRoutines: [],
              deletedInstances: [],
              duplicatedInstances: [],
              slotOverrides: {},
              orders: {},
              comments: [{ id: 'c2', at: 20, updatedAt: 20, text: 'keep plural month' }],
            },
          },
          metadata: { version: '1.0', lastUpdated: '2026-12-02T00:00:00.000Z' },
        }),
        'TaskChute/Tasks/B.md': '---\ntarget_date: "2026-12-28"\n---\n',
      }
      const { pm, plugin } = makePathService(
        { ...DEFAULT_SETTINGS },
        { 'TaskChute/Tasks': 1, 'TaskChute/Log': 1, 'TaskChute/Logs': 1 },
        { files },
      )
      const dayStateService = new DayStatePersistenceService(plugin as unknown as TaskChutePluginLike)
      ;(plugin as unknown as { dayStateService: DayStatePersistenceService }).dayStateService = dayStateService
      const store = new DayStateStoreService({
        dayStateService,
        getCurrentDateString: () => '2026-12-28',
        parseDateString: (key) => new Date(`${key}T00:00:00`),
      })

      // List opens while log is held -> reads provisional empty day.
      const heldDay = await store.ensure('2026-12-28')
      expect(heldDay.comments ?? []).toEqual([])

      // User later selects Log and saves a new order + reuses a task -> existing Log records must remain!
      await pm.chooseFolderName('log', 'Log')
      store.getCurrent().orders['TaskChute/Tasks/B.md::none'] = 1
      await store.persist('2026-12-28')
      await new TaskReuseService(plugin as unknown as TaskChutePluginLike).reuseTaskAtDate(
        'TaskChute/Tasks/B.md',
        '2026-12-28',
      )

      const savedInLog = JSON.parse(files['TaskChute/Log/2026-12-state.json']).days['2026-12-28']
      expect(savedInLog.comments).toEqual([expect.objectContaining({ id: 'c1', text: 'keep existing log' })])
      expect(savedInLog.hiddenRoutines).toEqual([expect.objectContaining({ path: 'TaskChute/Tasks/R1.md' })])
      expect(savedInLog.orders['TaskChute/Tasks/A.md::none']).toBe(0)
      expect(savedInLog.orders['TaskChute/Tasks/B.md::none']).toBe(1)
      expect(savedInLog.duplicatedInstances).toHaveLength(1)
      // And TaskChute/Logs was never touched.
      expect(JSON.parse(files['TaskChute/Logs/2026-12-state.json']).days['2026-12-28']).toBeUndefined()
    })

    function heldBotScope() {
      const { plugin, pm } = makePathService({ goalFeatureEnabled: true, goalsFolder: 'Goals' }, { 'TaskChute/Tasks': 1 })
      const goal = Object.assign(new TFile(), { path: 'Goals/Launch.md' })
      const project = Object.assign(new TFile(), { path: 'Projects/Website.md' })
      const task = Object.assign(new TFile(), { path: 'TaskChute/Task/Publish.md' })
      const tasks = Object.assign(folder(0), { children: [task] })
      const lookup = plugin.app.vault.getAbstractFileByPath
      plugin.app.vault.getAbstractFileByPath = (path) => {
        if (path === 'TaskChute/Task') return tasks
        return path === project.path ? project : lookup(path)
      }
      plugin.app.metadataCache.getFileCache = (file) => {
        if (file === project) return { frontmatter: { goal: '[[Launch]]' } }
        if (file === task) return { frontmatter: { project_path: project.path, taskId: 'publish' } }
        return null
      }
      plugin.app.metadataCache.getFirstLinkpathDest = (link) => link === 'Launch' ? goal : null
      expect(pm.peekGroupFolderPath('task')).toBeNull()
      return { scope: { app: plugin.app, settings: plugin.settings, pathManager: pm }, goal, project, task }
    }

    test('bot home keeps project goals while the task folder is held', async () => {
      const { scope, goal, project, task } = heldBotScope()
      const goals = new TopGoals(scope)
      expect(goals.of([project])).toEqual([{ path: goal.path, name: 'Launch' }])
      expect(goals.ofNote(task)).toBeNull()
      await scope.pathManager.chooseFolderName('task', 'Task')
      expect(goals.ofNote(task)).toBe(goal.path)
    })

    test('bot home resolves note paths but skips task IDs while the task folder is held', async () => {
      const { scope, project, task } = heldBotScope()
      expect(findTarget(scope, project.path)).toBe(project)
      expect(findTarget(scope, 'publish')).toBeNull()
      await scope.pathManager.chooseFolderName('task', 'Task')
      expect(findTarget(scope, 'publish')).toBe(task)
    })

    test.each(['edit', 'delete'])('project %s waits for the task folder and stops on cancel', async (action) => {
      const { plugin, pm, processFrontMatter } = makePathService({}, { 'TaskChute/Task': 1, 'TaskChute/Tasks': 1 })
      const project = Object.assign(new TFile(), { path: 'TaskChute/Projects/A.md', basename: 'A' })
      const operation = action === 'edit'
        ? openProjectInstructionsEditor(plugin as unknown as TaskChutePluginLike, project)
        : confirmAndDeleteProject(plugin.app, pm, project, 'A')
      const cancel = document.querySelector<HTMLButtonElement>('button.mod-cancel')
      cancel?.click()
      expect(await operation).toBe(action === 'edit' ? undefined : false)
      expect(cancel).not.toBeNull()
      expect(pm.peekGroupFolderPath('task')).toBeNull()
      expect(processFrontMatter).not.toHaveBeenCalled()
    })

    test('recipe manager shows unknown usage and keeps the recipe when task folder choice is cancelled', async () => {
      const path = 'TaskChute/Recipes/A.md'
      const { plugin, processFrontMatter } = makePathService({}, { 'TaskChute/Task': 1, 'TaskChute/Tasks': 1 }, {
        files: { [path]: '---\ntitle: A\n---\n- [ ] step' },
      })
      const { vault, fileManager } = plugin.app
      const lookup = vault.getAbstractFileByPath
      const recipes = Object.assign(new TFolder(), { children: [lookup(path)] })
      vault.getAbstractFileByPath = (key) => key === 'TaskChute/Recipes' ? recipes : lookup(key)
      fileManager.trashFile = jest.fn()
      const modal = new RecipeManagerModal(plugin.app, plugin as unknown as TaskChutePluginLike)
      modal.open()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(document.querySelector('.recipe-card-meta')?.textContent).toContain('—')
      document.querySelector<HTMLButtonElement>('.recipe-card-delete-button')!.click()
      document.querySelector<HTMLButtonElement>('.taskchute-confirm-modal .form-button.danger')!.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(document.querySelector('button[data-folder-choice="Task"]')).not.toBeNull()
      document.querySelector<HTMLButtonElement>('button.mod-cancel')!.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(fileManager.trashFile).not.toHaveBeenCalled()
      expect(processFrontMatter).not.toHaveBeenCalled()
      modal.close()
    })

    test('review without template log token, project task creation, and read-only views do not crash while task or log is held', async () => {
      const { plugin, create } = makePathService(
        { ...DEFAULT_SETTINGS },
        {
          'TaskChute/Task': 1,
          'TaskChute/Tasks': 1,
          'TaskChute/Log': 1,
          'TaskChute/Logs': 1,
          'TaskChute/Review': 1,
          'TaskChute/Reviews': 1,
        },
      )

      // Read-only callers return empty without throwing while task is held.
      expect(listProjectTaskFiles(plugin.app, plugin.pathManager!, 'Projects/P.md')).toEqual([])
      const navContent = document.createElement('div')
      const routineNav = new NavigationRoutineController({
        tv: (_k, fallback) => fallback ?? '',
        app: plugin.app,
        plugin: { pathManager: plugin.pathManager! },
        navigationContent: navContent,
        getWeekdayNames: () => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
      })
      expect(() => routineNav.renderRoutineList()).not.toThrow()

      // Review opens and creates the review note after choosing Review even while Log/Logs is still held.
      const reviewNav = new NavigationReviewController({
        app: plugin.app,
        plugin: plugin as unknown as TaskChutePluginLike,
        leaf: {} as WorkspaceLeaf,
        navigationState: { selectedSection: null, isOpen: true },
        getCurrentDateString: () => '2026-12-28',
      })
      const openingReview = reviewNav.showReviewSection()
      await Promise.resolve()
      ;(document.querySelector('button[data-folder-choice="Review"]') as HTMLButtonElement).click()
      await openingReview
      expect(create).toHaveBeenCalledWith('TaskChute/Review/Review - 2026-12-28.md', '')

      // Project task creation prompts for Task vs Tasks before ensureUniqueBasename instead of throwing immediately.
      const addingTask = createTodayTask(plugin as unknown as TaskChutePluginLike, 'From project', null)
      await Promise.resolve()
      const taskChoice = document.querySelector('button[data-folder-choice="Task"]') as HTMLButtonElement
      expect(taskChoice).not.toBeNull()
      taskChoice.click()
      await addingTask
      expect(create).toHaveBeenCalledWith('TaskChute/Task/From project.md', expect.any(String))
    })

    test('holds writes before layoutReady and rolls back only the failed kind when saveSettings rejects', async () => {
      const beforeReady = makePathService(
        {},
        { 'TaskChute/Review': 1, 'TaskChute/Reviews': 1 },
        { layoutReady: false },
      )
      expect(await beforeReady.pm.resolveGroupFolderPath('review')).toBeNull()
      expect(document.querySelector('.modal-container')).toBeNull()
      expect(beforeReady.saveSettings).not.toHaveBeenCalled()

      const { pm, settings, saveData, create } = makePathService(
        { defaultReminderMinutes: 37, folderNames: { task: 'Tasks' } },
        { 'TaskChute/Tasks': 1, 'TaskChute/Review': 1, 'TaskChute/Reviews': 1 },
      )
      saveData.mockRejectedValueOnce(new Error('disk full'))

      const choosing = pm.resolveGroupFolderPath('review')
      await Promise.resolve()
      ;(document.querySelector('button[data-folder-choice="Review"]') as HTMLButtonElement).click()
      await expect(choosing).rejects.toThrow('disk full')

      // Only `review` rolled back; `task: "Tasks"` and `defaultReminderMinutes: 37` stayed intact, 0 vault writes.
      expect(settings.folderNames).toEqual({ task: 'Tasks' })
      expect(settings.defaultReminderMinutes).toBe(37)
      expect(create).not.toHaveBeenCalled()
    })

    test('holds writes across task, log, project, and goal until chosen (single save for goal)', async () => {
      const { pm, plugin, settings, saveSettings, create, createFolder, adapterWrite, processFrontMatter } =
        makePathService(
          { ...DEFAULT_SETTINGS, projectsFolder: null, goalsFolder: null, goalFeatureEnabled: true },
          {
            'TaskChute/Task': 1,
            'TaskChute/Tasks': 1,
            'TaskChute/Log': 1,
            'TaskChute/Logs': 1,
            'TaskChute/Review': 1,
            'TaskChute/Reviews': 1,
            'TaskChute/Project': 1,
            'TaskChute/Projects': 1,
            'TaskChute/Goal': 1,
            'TaskChute/Goals': 1,
          },
        )

      // Startup & passive readers touch none of the 4 pairs.
      await ensureRequiredFolders(pm)
      await new TaskIdManager(plugin as unknown as TaskChutePluginLike).ensureAllTaskIds()
      await new RoutineAliasService(plugin as never).loadAliases()
      const logService = new ExecutionLogService(plugin as unknown as TaskChutePluginLike)
      await logService.updateDailySummaryTotals('2026-12-28', 3)
      const dayState = new DayStatePersistenceService(plugin as unknown as TaskChutePluginLike)
      await dayState.loadDay(new Date('2026-12-28T00:00:00Z'))
      expect(pm.getProjectFolderPath()).toBeNull()
      expect(settings.folderNames).toBeUndefined()
      expect(saveSettings).not.toHaveBeenCalled()
      expect(create).not.toHaveBeenCalled()
      expect(createFolder).not.toHaveBeenCalled()
      expect(adapterWrite).not.toHaveBeenCalled()
      expect(processFrontMatter).not.toHaveBeenCalled()

      // 1) task: cancel writes 0, choosing "Task" writes only under TaskChute/Task.
      const taskCreator = new TaskCreationService(plugin as never)
      const cancelTask = taskCreator.createTaskFile('Morning check', '2026-12-28')
      await Promise.resolve()
      ;(document.querySelector('button.mod-cancel') as HTMLButtonElement).click()
      await expect(cancelTask).rejects.toThrow(AmbiguousFolderError)
      expect(create).not.toHaveBeenCalled()

      const pickTask = taskCreator.createTaskFile('Morning check', '2026-12-28')
      await Promise.resolve()
      ;(document.querySelector('button[data-folder-choice="Task"]') as HTMLButtonElement).click()
      await pickTask
      expect(settings.folderNames?.task).toBe('Task')
      expect(create).toHaveBeenLastCalledWith('TaskChute/Task/Morning check.md', expect.any(String))

      // 2) log: cancel writes 0, choosing "Log" writes running-task.json only under TaskChute/Log.
      const running = new RunningTasksService(plugin as unknown as TaskChutePluginLike)
      const sampleInstance = {
        instanceId: 'inst-1',
        slotKey: '8:00-12:00',
        originalSlotKey: '8:00-12:00',
        startTime: new Date('2026-12-28T09:00:00Z'),
        task: { name: 'Focus', path: 'TaskChute/Task/Focus.md', taskId: 'tc-1', isRoutine: false },
      } as unknown as TaskInstance
      const cancelLog = running.save([sampleInstance], '2026-12-28', 'start')
      await Promise.resolve()
      ;(document.querySelector('button.mod-cancel') as HTMLButtonElement).click()
      await expect(cancelLog).rejects.toThrow(AmbiguousFolderError)
      expect(adapterWrite).not.toHaveBeenCalled()

      const pickLog = running.save([sampleInstance], '2026-12-28', 'start')
      await Promise.resolve()
      ;(document.querySelector('button[data-folder-choice="Log"]') as HTMLButtonElement).click()
      await pickLog
      expect(settings.folderNames?.log).toBe('Log')
      expect(adapterWrite).toHaveBeenCalledWith('TaskChute/Log/running-task.json', expect.any(String))

      // 3) project: cancel throws ProjectFolderUnsetError with 0 writes, choosing "Project" creates under TaskChute/Project.
      create.mockClear()
      const board = new ProjectBoardService(plugin as unknown as TaskChutePluginLike)
      const cancelProject = board.createProject({ title: 'Q4', status: 'todo' })
      await Promise.resolve()
      ;(document.querySelector('button.mod-cancel') as HTMLButtonElement).click()
      await expect(cancelProject).rejects.toThrow(ProjectFolderUnsetError)
      expect(create).not.toHaveBeenCalled()

      const pickProject = board.createProject({ title: 'Q4', status: 'todo' })
      await Promise.resolve()
      ;(document.querySelector('button[data-folder-choice="Project"]') as HTMLButtonElement).click()
      await pickProject
      expect(settings.folderNames?.project).toBe('Project')
      expect(create).toHaveBeenCalledWith('TaskChute/Project/Project - Q4.md', expect.any(String))

      // 4) goal: selecting folderChoice.goal in Settings saves folderNames.goal and goalsFolder in 1 single saveSettings call.
      saveSettings.mockClear()
      const tab = new TaskChuteSettingTab(plugin.app, plugin as never)
      await tab.setControlValue('folderChoice.goal', 'Goal')
      expect(settings.folderNames?.goal).toBe('Goal')
      expect(settings.goalsFolder).toBe('TaskChute/Goal')
      expect(saveSettings).toHaveBeenCalledTimes(1)
    })
  })
})
