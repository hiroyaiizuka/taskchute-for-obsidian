import { TFile, TFolder } from 'obsidian'
import { initializeServices, ensureRequiredFolders } from '@/app/serviceFactory'
import type { TaskLogEntry } from '@/types/ExecutionLog'
import { Obsidian } from '@tests/features/ai-task/renamedNoteHarness'

test.each([
  ['remeasure', 'tc-A'], ['remeasure', undefined],
  ['duplicate', 'tc-A'], ['duplicate', undefined],
])('only the new copy of a restored timer from yesterday starts today (%s, ID %s)', async (action, taskId) => {
  const app = new Obsidian()
  const path = app.humanRoutine('Work', 'tc-B')
  const note = app.vault.files.get(path)!.text
  const original = {
    date: '2026-12-15', taskPath: path, taskTitle: 'original', taskId, instanceId: 'iA',
    startTime: new Date(2026, 11, 15, 23, 52).toISOString(), executionComment: 'kept',
  }
  const other = {
    ...original, date: app.today, taskPath: 'TaskChute/Task/C.md', taskId: 'tc-C',
    instanceId: 'iC', startTime: new Date(2026, 11, 16, 8, 52).toISOString(),
  }
  app.vault.put('TaskChute/Log/running-task.json', JSON.stringify([original, other]))
  const saved = (day: string) => {
    const text = app.vault.files.get('TaskChute/Log/2026-12-tasks.json')!.text
    return (JSON.parse(text) as { taskExecutions: Record<string, TaskLogEntry[]> }).taskExecutions[day]
  }

  // The timer guard checks folder identity. The in-memory vault rebuilds folders on lookup.
  const vault = app.plugin.app.vault
  const lookup = vault.getAbstractFileByPath.bind(vault)
  const folders = new Map<string, TFolder>()
  vault.getAbstractFileByPath = name => {
    const file = lookup(name)
    if (!file || file instanceof TFile) return file
    const folder = folders.get(name) ?? (Object.create(TFolder.prototype) as TFolder)
    folders.set(name, folder)
    return Object.assign(folder, file)
  }
  Object.assign(app.plugin.app.workspace, { layoutReady: true })
  const services = await initializeServices(app.plugin as Parameters<typeof initializeServices>[0])
  Object.assign(app.plugin, services)
  try {
    await ensureRequiredFolders(services.pathManager)
    const view = await app.openView(new Date(2026, 11, 15))
    const row = app.row(path)
    await view['stopDisplayedRow'](row)
    await view.executionLogService.ensureReconciled()
    const previous = saved(original.date)
    expect(previous).toHaveLength(1)
    expect(previous[0].instanceId).toBe(original.instanceId)
    expect(previous[0].taskId).toBe(taskId)
    app.wait(1)

    if (action === 'remeasure') await view['duplicateAndStartInstance'](row)
    else await view.startInstance(await app.duplicate(path))

    const next = app.timers().find(timer => timer.instanceId !== other.instanceId)
    expect(next).toMatchObject({ date: app.today, taskPath: path })
    expect(next!.taskId).toBe(taskId)
    expect(next!.instanceId).not.toBe(original.instanceId)
    const copies = view.taskInstances.filter(item => item.instanceId === next!.instanceId)
    expect(copies).toHaveLength(1)
    const copy = copies[0]
    expect(copy.state).toBe('running')
    app.wait(1)
    await view['stopDisplayedRow'](copy)
    await view.executionLogService.ensureReconciled()

    expect(app.timers()).toEqual([other])
    expect(saved(app.today)).toHaveLength(1)
    expect(saved(app.today)[0].instanceId).toBe(next!.instanceId)
    expect(saved(app.today)[0].taskId).toBe(taskId)
    expect(saved(original.date)).toEqual(previous)
    expect(app.vault.files.get(path)!.text).toBe(note)
  } finally {
    app.closeViews()
    services.pathManager.dispose()
    jest.useRealTimers()
  }
})
