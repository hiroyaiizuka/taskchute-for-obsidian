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
  jest.spyOn(TaskIdManager.prototype, 'ensureAllTaskIds').mockResolvedValue(undefined)
})

afterEach(() => {
  for (const remove of cleanup.splice(0)) remove()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

async function start(folders = [project], saved?: Partial<TaskChuteSettings>) {
  const initial = { defaultReminderMinutes: 37, folderNames: { task: 'Tasks', log: 'Logs', review: 'Reviews' } }
  const settings = await prepareSettings({ loadData: async () => saved ?? initial } as TaskChutePlugin)
  const reads = jest.fn(async () => post)
  const writes: TaskChuteSettings[] = []
  const unload: (() => void)[] = []
  const foldersByPath = new Map(folders.map(path => [
    path, Object.assign(Object.create(TFolder.prototype) as TFolder, {
      children: [Object.assign(new TFile(), { path: path + '/A.md' })],
    }),
  ]))
  let ready!: () => void
  const captured = new Error('layout callback registered')
  const plugin = {
    settings,
    register: (fn: () => void) => unload.push(fn),
    app: {
      metadataCache: { getFileCache: () => null },
      workspace: {
        layoutReady: true,
        onLayoutReady(callback: () => void) {
          ready = callback
          throw captured
        },
      },
      vault: {
        getAbstractFileByPath: (path: string) => foldersByPath.get(path) ?? null,
        cachedRead: reads,
        adapter: { list: async (path: string) => ({ files: [path + '/A.md'], folders: [] }) },
        createFolder: async () => undefined,
      },
    },
    saveSettings(this: TaskChutePlusPlugin) { return TaskChutePlusPlugin.prototype.saveSettings.call(this) },
    async saveData(data: TaskChuteSettings) { writes.push(JSON.parse(JSON.stringify(data)) as TaskChuteSettings) },
  } as unknown as TaskChutePlugin
  const pathManager = new PathService(plugin)
  plugin.pathManager = pathManager
  cleanup.push(() => pathManager.dispose())
  jest.spyOn(services, 'initializeServices').mockResolvedValueOnce({ pathManager } as services.InitializedServices)
  // Run the real layout callback without starting unrelated managers.
  await expect(bootstrapPlugin(plugin)).rejects.toBe(captured)
  return { plugin, settings, pathManager, reads, writes, ready, unload: () => unload.forEach(fn => fn()) }
}

test('discovery shows the button immediately and repeats until a regular save', async () => {
  const first = await start()
  const root = document.createElement('div')
  const comments = new ProjectCommentsWindow({
    root, plugin: first.plugin, getProject: () => new TFile(),
    getCards: () => [], openCard: jest.fn(), reloadLists: jest.fn(),
  })
  cleanup.push(() => comments.destroy())
  const button = root.querySelector<HTMLButtonElement>('.taskchute-day-comments-button')!
  expect(button.hidden).toBe(true)
  first.ready()
  await jest.advanceTimersByTimeAsync(5000)
  expect(button.hidden).toBe(false)
  expect(first.writes).toEqual([])
  expect(first.settings.folderNames?.project).toBeUndefined()
  first.unload()

  const next = await start()
  next.ready()
  await jest.advanceTimersByTimeAsync(5000)
  expect(next.reads).toHaveBeenCalledTimes(1)
  expect(next.settings.projectCommentsEnabled).toBe(true)
  expect(next.writes).toEqual([])
  next.settings.dayCommentsEnabled = true
  await next.plugin.saveSettings()
  expect(next.writes).toEqual([expect.objectContaining({
    projectCommentsEnabled: true, dayCommentsEnabled: true, defaultReminderMinutes: 37,
  })])
})

test('two populated project folders defer discovery until a name is known', async () => {
  const folders = [project, project + 's']
  const held = await start(folders)
  held.ready()
  await jest.advanceTimersByTimeAsync(5000)
  expect(held.reads).not.toHaveBeenCalled()
  expect(held.settings.projectCommentsEnabled).toBeUndefined()
  expect(held.settings.folderNames?.project).toBeUndefined()
  expect(held.writes).toEqual([])
  await held.plugin.saveSettings()
  expect(held.writes[0]).not.toHaveProperty('projectCommentsEnabled')
  held.unload()

  const saved = held.writes[0]
  const next = await start(folders, { ...saved, folderNames: { ...saved.folderNames, project: 'Project' } })
  next.ready()
  await jest.advanceTimersByTimeAsync(5000)
  expect(next.reads).toHaveBeenCalledWith(expect.objectContaining({ path: project + '/A.md' }))
  expect(next.settings.projectCommentsEnabled).toBe(true)
  expect(next.writes).toEqual([])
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
  s.ready()
  await jest.advanceTimersByTimeAsync(5000)
  expect(s.reads).toHaveBeenCalledTimes(1)
  expect(s.writes).toEqual([])
  expect(s.settings.folderNames?.project).toBeUndefined()
  if (typeof action === 'boolean') expect(s.settings.projectCommentsEnabled).toBe(action)
  if (action === 'unload' || action === 'reload') expect(s.settings.projectCommentsEnabled).toBeUndefined()
})
