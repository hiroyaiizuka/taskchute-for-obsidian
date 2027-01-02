import { Notice, TFile, TFolder } from 'obsidian'
import { ensureRequiredFolders, initializeServices } from '@/app/serviceFactory'
import { readTaskCards } from '@/features/project/board/readTaskCards'
import { moveTaskCard } from '@/features/project/board/moveTaskCard'
import * as chooser from '@/ui/modals/ChooseFolderModal'
import { Obsidian } from '@tests/features/ai-task/renamedNoteHarness'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'

// Snapshot after reopening: A moved, a different note B now occupies its old path.
test.each(['running', 'completed', 'replacement'])('temporary removal after a base row collision: %s', async mode => {
  const app = new Obsidian()
  const path = app.humanTask('Work', 'tc-B')
  const project = 'Projects/Sample.md'
  app.vault.note(project, { status: 'todo' })
  app.vault.note(path, { ...app.vault.frontmatter(path), project: '[[Projects/Sample]]' })
  app.plugin.app.metadataCache.getFirstLinkpathDest = name => app.vault.files.get(name + '.md')?.file ?? null
  app.humanRoutine('Renamed', 'tc-A')
  const instanceId = path + '_' + app.today + '_base'
  const record = {
    taskId: mode === 'completed' ? undefined : 'tc-A',
    instanceId, date: app.today, taskPath: path, taskTitle: 'Work',
    startTime: new Date(2026, 11, 16, 8).toISOString(),
  }
  const timers = 'TaskChute/Logs/running-task.json'
  const state = 'TaskChute/Logs/2026-12-state.json'
  const log = 'TaskChute/Logs/2026-12-tasks.json'
  app.vault.put(timers, JSON.stringify([record]))
  app.vault.put('TaskChute/Log/seed.json', '{}')
  const vault = app.plugin.app.vault
  const get = vault.getAbstractFileByPath.bind(vault)
  const folders = new Map<string, TFolder>()
  vault.getAbstractFileByPath = p => {
    const file = get(p)
    if (!file || file instanceof TFile) return file
    const folder = folders.get(p) ?? Object.assign(Object.create(TFolder.prototype) as TFolder, file)
    folders.set(p, folder)
    return folder
  }
  Object.assign(app.plugin.app.workspace, { layoutReady: true })
  const services = await initializeServices(app.plugin as Parameters<typeof initializeServices>[0])
  Object.assign(app.plugin, services)
  const pm = services.pathManager
  const open = async () => { app.closeViews(); const view = await app.openView(); await flush(); return view }
  try {
    jest.spyOn(chooser, 'showChooseFolderModal').mockResolvedValue('Logs')
    await ensureRequiredFolders(pm)
    await pm.requireGroupFolderPath('log')
    let view = await open()
    const original = () => view.taskInstances.find(row => row.instanceId === instanceId)!
    const current = () => view.taskInstances.find(row => row.task.taskId === 'tc-B')
    if (mode === 'running') {
      const [card] = await readTaskCards(app.plugin, view.executionLogService, project, new Date())
      await moveTaskCard({
        app: app.plugin.app, changeTimer: (file, change) => view.changeTaskTimerForRequest(file, change),
      }, card, 'today', new Date())
      expect(app.vault.files.get(timers)!.text).toBe(JSON.stringify([record]))
      expect(card.column).toBe('today')
    }
    if (mode === 'completed') {
      await view['createTaskListRendererHost']().stopInstance(original())
      await flush()
      view = await open()
      expect(original().state).toBe('done')
      const saved = app.vault.files.get(log)!.text
      const trash = jest.spyOn(app.plugin.app.fileManager, 'trashFile')
      jest.mocked(Notice).mockClear()
      await view['deleteTask'](original())
      expect(Notice).toHaveBeenCalled()
      expect(trash).not.toHaveBeenCalled()
      view = await open()
      expect(original().state).toBe('done')
      expect(app.vault.files.get(log)!.text).toBe(saved)
    }
    const snapshot = () => [timers, log, path].map(p => app.vault.files.get(p)?.text)
    const before = snapshot()
    expect(current()?.instanceId).toBe(instanceId + '2')
    await view['deleteTask'](current()!)
    const day = () => JSON.parse(app.vault.files.get(state)!.text).days[app.today]
    expect(day().deletedInstances).toEqual([expect.objectContaining({
      path, instanceId: instanceId + '2', taskId: 'tc-B', deletionType: 'temporary',
    })])
    if (mode === 'replacement') app.humanTask('Work', 'tc-D')
    view = await open()
    expect(current()).toBeUndefined()
    if (mode === 'replacement') {
      expect(view.taskInstances.some(row => row.task.taskId === 'tc-D')).toBe(true)
      return
    }
    expect(await view['taskCreationController']['reuseExistingTask'](path)).toBe(true)
    view = await open()
    expect(current()?.instanceId).toBe(instanceId + '2')
    expect(day().duplicatedInstances).toEqual([])
    expect(day().deletedInstances[0].restoredAt).toBeGreaterThan(day().deletedInstances[0].deletedAt)
    expect(snapshot()).toEqual(before)
  } finally {
    app.closeViews()
    pm.dispose()
    jest.useRealTimers()
    jest.restoreAllMocks()
  }
})
