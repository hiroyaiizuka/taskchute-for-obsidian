import { TFile, TFolder } from 'obsidian'
import { bootstrapPlugin, prepareSettings } from '@/app/bootstrap'
import * as services from '@/app/serviceFactory'
import { ProjectCommentsWindow } from '@/features/project/ui/ProjectCommentsWindow'
import TaskChutePlusPlugin from '@/main'
import { PathService } from '@/services/PathService'
import { TaskIdManager } from '@/services/TaskIdManager'
import type { TaskChutePlugin, TaskChuteSettings } from '@/types'

const project = 'TaskChute/Project'
const post = '## Log\n- [[2026-12-18]]\n    - 💬 11:02 Ready'
const cleanup: (() => void)[] = []

beforeEach(() => {
  jest.useFakeTimers()
  jest.spyOn(ProjectCommentsWindow, 'settingsChanged').mockImplementation(() => {})
  jest.spyOn(TaskIdManager.prototype, 'ensureAllTaskIds').mockResolvedValue(undefined)
})

afterEach(() => {
  for (const remove of cleanup.splice(0)) remove()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

async function load(saved?: TaskChuteSettings) {
  const initial = { defaultReminderMinutes: 37, folderNames: { task: 'Tasks', log: 'Logs', review: 'Reviews' } }
  return prepareSettings({ loadData: async () => saved ?? initial } as TaskChutePlugin)
}

type Mode = 'normal' | 'failure' | 'conflict' | 'EIO' | 'earlyFailure' | 'addReview' | 'overlap'

async function start(mode: Mode = 'normal', saved?: TaskChuteSettings) {
  const settings = await load(saved)
  if (mode === 'addReview') delete settings.folderNames?.review
  const reads = jest.fn(async () => post)
  const writes: TaskChuteSettings[] = []
  const events: string[] = []
  const unload: (() => void)[] = []
  const folder = Object.assign(Object.create(TFolder.prototype) as TFolder, {
    children: [{ path: project + '/A.md' }],
  })
  let ready!: () => void
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  let finishSecond!: () => void
  const second = new Promise<void>(resolve => { finishSecond = resolve })
  const captured = new Error('layout callback registered')
  const plugin = {
    settings,
    register: (fn: () => void) => unload.push(fn),
    registerEvent: jest.fn(),
    registerDomEvent(target: Window, type: string, listener: EventListener, capture = false) {
      target.addEventListener(type, listener, capture)
      cleanup.push(() => target.removeEventListener(type, listener, capture))
    },
    app: {
      metadataCache: { getFileCache: () => null, on: jest.fn() },
      workspace: {
        layoutReady: true,
        onLayoutReady(callback: () => void) {
          ready = callback
          throw captured
        },
      },
      vault: {
        on: jest.fn(),
        getAbstractFileByPath: (path: string) => {
          if (mode === 'addReview' && path === 'TaskChute/Reviews') {
            return Object.assign(Object.create(TFolder.prototype) as TFolder, { children: [{ path: path + '/review.md' }] })
          }
          return path === project || (mode === 'conflict' && path === project + 's') ? folder : null
        },
        cachedRead: reads,
        adapter: {
          async list() {
            if (mode === 'EIO') throw new Error('EIO')
            return { files: [], folders: [] }
          },
        },
        createFolder: async (path: string) => {
          // Let the one-second folder save start before the layout check finishes.
          if (path === 'TaskChute/Logs') await new Promise<void>(resolve => window.setTimeout(resolve, 1100))
        },
      },
    },
    saveSettings(this: TaskChutePlusPlugin) { return TaskChutePlusPlugin.prototype.saveSettings.call(this) },
    async saveData(data: TaskChuteSettings) {
      const snapshot = JSON.parse(JSON.stringify(data)) as TaskChuteSettings
      const value = String(snapshot.projectCommentsEnabled ?? 'unset')
      events.push('start ' + value)
      if (events.length === 1) {
        if (mode === 'earlyFailure') throw new Error('disk full')
        await pending
        if (mode === 'failure') throw new Error('disk full')
      } else if (mode === 'overlap' && events.length === 2) {
        await second
      }
      writes.push(snapshot)
      events.push('end ' + value)
    },
  } as unknown as TaskChutePlugin
  const pathManager = new PathService(plugin)
  plugin.pathManager = pathManager
  cleanup.push(() => pathManager.dispose())
  jest.spyOn(services, 'initializeServices').mockResolvedValueOnce({ pathManager } as services.InitializedServices)
  // Stop before unrelated managers start, then run the real layout callback.
  await expect(bootstrapPlugin(plugin)).rejects.toBe(captured)
  ready()
  await jest.advanceTimersByTimeAsync(1101)
  return { plugin, settings, pathManager, reads, writes, events, unload: () => unload.forEach(fn => fn()), finish, finishSecond }
}

test('discovery shows the button immediately and repeats until a regular save', async () => {
  jest.mocked(ProjectCommentsWindow.settingsChanged).mockRestore()
  const first = await start()
  const root = document.createElement('div')
  const comments = new ProjectCommentsWindow({
    root, plugin: first.plugin, getProject: () => new TFile(),
    getCards: () => [], openCard: jest.fn(), reloadLists: jest.fn(),
  })
  cleanup.push(() => comments.destroy())
  const button = root.querySelector<HTMLButtonElement>('.taskchute-day-comments-button')!
  expect(button.hidden).toBe(true)
  first.finish()
  await jest.advanceTimersByTimeAsync(5000)
  expect(button.hidden).toBe(false)
  expect(first.events).toEqual(['start unset', 'end unset'])
  first.unload()

  const next = await start('normal', first.writes[0])
  next.finish()
  await jest.advanceTimersByTimeAsync(5000)
  expect(next.reads).toHaveBeenCalledTimes(1)
  expect(next.settings.projectCommentsEnabled).toBe(true)
  expect(next.events).toEqual([])
  next.settings.dayCommentsEnabled = true
  await next.plugin.saveSettings()
  expect(await load(next.writes[0])).toMatchObject({
    projectCommentsEnabled: true, dayCommentsEnabled: true, defaultReminderMinutes: 37,
  })
})

test('a failed folder save defers discovery until a successful startup', async () => {
  const failed = await start('failure')
  failed.finish()
  await jest.advanceTimersByTimeAsync(5000)
  expect(failed.events).toEqual(['start unset'])
  expect(failed.reads).not.toHaveBeenCalled()
  expect(failed.settings.projectCommentsEnabled).toBeUndefined()
  expect(TaskIdManager.prototype.ensureAllTaskIds).toHaveBeenCalledTimes(1)
  failed.unload()

  const next = await start()
  expect(next.events).toEqual(['start unset'])
  expect(next.reads).not.toHaveBeenCalled()
  next.finish()
  await jest.advanceTimersByTimeAsync(5000)
  expect(next.events).toEqual(['start unset', 'end unset'])
  expect(next.reads).toHaveBeenCalledTimes(1)
  expect(next.settings.projectCommentsEnabled).toBe(true)
  await next.plugin.saveSettings()
  expect(await load(next.writes[1])).toMatchObject({
    projectCommentsEnabled: true, defaultReminderMinutes: 37, folderNames: { project: 'Project' },
  })
})

test('a successful final retry still leaves discovery for the next startup', async () => {
  const failed = await start('earlyFailure')
  await jest.advanceTimersByTimeAsync(5000)
  expect(failed.events).toEqual(['start unset', 'start unset', 'end unset'])
  expect(failed.reads).not.toHaveBeenCalled()
  expect(failed.writes[0].folderNames?.project).toBe('Project')
  expect((await load(failed.writes[0])).projectCommentsEnabled).toBeUndefined()
  failed.unload()

  const next = await start('normal', failed.writes[0])
  next.finish()
  await jest.advanceTimersByTimeAsync(5000)
  expect(next.events).toEqual([])
  expect(next.reads).toHaveBeenCalledTimes(1)
  expect(next.settings.projectCommentsEnabled).toBe(true)
  await next.plugin.saveSettings()
  expect((await load(next.writes[0])).projectCommentsEnabled).toBe(true)
})

test('discovery follows the save of the review name found during startup', async () => {
  const s = await start('addReview')
  await jest.advanceTimersByTimeAsync(1100)
  expect(s.events).toEqual(['start unset'])
  expect(s.reads).not.toHaveBeenCalled()
  s.finish()
  await jest.advanceTimersByTimeAsync(5000)
  expect(s.events).toEqual(['start unset', 'end unset', 'start unset', 'end unset'])
  expect(s.writes.map(write => write.folderNames?.review)).toEqual([undefined, 'Reviews'])
  expect(s.reads).toHaveBeenCalledTimes(1)
  expect(s.settings.projectCommentsEnabled).toBe(true)
  await s.plugin.saveSettings()
  expect(await load(s.writes[2])).toMatchObject({
    projectCommentsEnabled: true, folderNames: { project: 'Project', review: 'Reviews' },
  })
})

test('discovery waits for a second save of the same names', async () => {
  const s = await start('overlap')
  const later = s.plugin.saveSettings()
  s.finish()
  await jest.advanceTimersByTimeAsync(1100)
  expect(s.events).toEqual(['start unset', 'start unset', 'end unset'])
  expect(s.reads).not.toHaveBeenCalled()
  s.finishSecond()
  await later
  await jest.advanceTimersByTimeAsync(5000)
  expect(s.events).toEqual(['start unset', 'start unset', 'end unset', 'end unset'])
  expect(s.writes[0].folderNames).toEqual(s.writes[1].folderNames)
  expect(s.reads).toHaveBeenCalledTimes(1)
  expect(s.settings.projectCommentsEnabled).toBe(true)
  await s.plugin.saveSettings()
  expect((await load(s.writes[2])).projectCommentsEnabled).toBe(true)
})

test.each(['exit', 'dispose', 'unload', 'reload'])('no discovery when startup stops during the save (%s)', async reason => {
  const s = await start()
  if (reason === 'exit') window.dispatchEvent(new Event('beforeunload'))
  if (reason === 'dispose') s.pathManager.dispose()
  if (reason === 'unload') s.unload()
  if (reason === 'reload') s.pathManager.canSaveSettingsNow = () => false
  s.finish()
  await jest.advanceTimersByTimeAsync(5000)
  expect(s.events).toEqual(['start unset', 'end unset'])
  expect(s.reads).not.toHaveBeenCalled()
  expect(s.settings.projectCommentsEnabled).toBeUndefined()
  expect(TaskIdManager.prototype.ensureAllTaskIds).toHaveBeenCalledTimes(reason === 'unload' ? 0 : 1)
})

test('a cancelled exit keeps discovery in memory until a regular save', async () => {
  const s = await start()
  window.dispatchEvent(new Event('beforeunload'))
  window.dispatchEvent(new Event('pageshow'))
  s.finish()
  await jest.advanceTimersByTimeAsync(5000)
  expect(s.events).toEqual(['start unset', 'end unset'])
  expect(s.settings.projectCommentsEnabled).toBe(true)
  await s.plugin.saveSettings()
  expect((await load(s.writes[1])).projectCommentsEnabled).toBe(true)
})

test.each([true, false])('a choice of %s made while waiting wins', async enabled => {
  const s = await start()
  s.settings.projectCommentsEnabled = enabled
  s.finish()
  await jest.advanceTimersByTimeAsync(5000)
  expect(s.reads).not.toHaveBeenCalled()
  expect(s.events).toEqual(['start unset', 'end unset'])
  await s.plugin.saveSettings()
  expect((await load(s.writes[1])).projectCommentsEnabled).toBe(enabled)
})

test.each(['conflict', 'EIO'] as const)('a settled check can still leave the project folder unresolved (%s)', async mode => {
  const check = jest.spyOn(services, 'ensureRequiredFolders')
  const s = await start(mode)
  await expect(check.mock.results[0].value).resolves.toBe(true)
  expect(TaskIdManager.prototype.ensureAllTaskIds).toHaveBeenCalledTimes(1)
  expect(s.pathManager.getProjectFolderPath()).toBeNull()
  expect(s.settings.projectCommentsEnabled).toBeUndefined()
  expect(s.reads).not.toHaveBeenCalled()
  expect(s.events).toEqual([])
})

test('two populated project folders leave discovery for the start after a name is known', async () => {
  const held = await start('conflict')
  held.finish()
  await held.plugin.saveSettings()
  await jest.advanceTimersByTimeAsync(5000)
  expect(held.reads).not.toHaveBeenCalled()
  expect(held.settings.folderNames?.project).toBeUndefined()
  expect(held.writes[0]).not.toHaveProperty('projectCommentsEnabled')
  held.unload()

  const saved = held.writes[0]
  const next = await start('conflict', { ...saved, folderNames: { ...saved.folderNames, project: 'Project' } })
  await jest.advanceTimersByTimeAsync(5000)
  expect(next.reads).toHaveBeenCalledTimes(1)
  expect(next.settings.projectCommentsEnabled).toBe(true)
  expect(next.events).toEqual([])
})

test.each(['exit', 'unload', 'reload', true, false])('no automatic save when the read overlaps %s', async action => {
  const s = await start()
  s.reads.mockImplementationOnce(async () => {
    if (action === 'exit') window.dispatchEvent(new Event('beforeunload'))
    if (action === 'unload') s.unload()
    if (action === 'reload') s.pathManager.canSaveSettingsNow = () => false
    if (typeof action === 'boolean') s.settings.projectCommentsEnabled = action
    return post
  })
  s.finish()
  await jest.advanceTimersByTimeAsync(5000)
  expect(s.reads).toHaveBeenCalledTimes(1)
  // Only the save of the folder names, before the read.
  expect(s.events).toEqual(['start unset', 'end unset'])
  if (typeof action === 'boolean') expect(s.settings.projectCommentsEnabled).toBe(action)
  if (action === 'unload' || action === 'reload') expect(s.settings.projectCommentsEnabled).toBeUndefined()
})
