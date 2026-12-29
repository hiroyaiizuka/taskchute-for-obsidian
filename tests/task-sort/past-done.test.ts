import { TFile, TFolder } from 'obsidian'
import { initializeServices } from '@/app/serviceFactory'
import { Obsidian } from '@tests/features/ai-task/renamedNoteHarness'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'

test.each(['routine', 'legacy', 'different'])('opening a past day with two log folders: %s', async kind => {
  const app = new Obsidian()
  const day = '2026-12-15'
  const path = app.humanTask('Work', 'tc-B')
  const schedule = kind === 'routine'
    ? { isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: day }
    : { target_date: day }
  app.vault.note(path, { tags: ['task'], taskId: 'tc-B', ...schedule })
  // Before fixed base IDs, original instances also had a timestamp and a random suffix.
  const instanceId = path + '_' + day + (kind === 'routine' ? '_base' : '_1797292800000_jmob2pepp')
  const run = {
    taskPath: path, taskTitle: 'Work', instanceId, executionComment: 'owner',
    startTime: '08:00:00', stopTime: '08:05:00', durationSec: 300,
    ...(kind === 'different' ? { taskId: 'tc-A' } : {}),
  }
  const summary = { totalTasks: 1, completedTasks: 1, totalMinutes: 5, completionRate: 1 }
  const log = 'TaskChute/Log/2026-12-tasks.json'
  app.vault.put(log, JSON.stringify({ taskExecutions: { [day]: [run] }, dailySummary: { [day]: summary } }))
  app.vault.put('TaskChute/Logs/seed.json', '{}')
  Object.assign(app.plugin.settings, { folderNames: { task: 'Task', log: 'Log' } })
  // Use real TFolder instances so both populated folders are detected. The in-memory vault rebuilds folders on lookup.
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
  const services = await initializeServices(app.plugin as unknown as Parameters<typeof initializeServices>[0])
  Object.assign(app.plugin, services)
  const saved = () => {
    const month = JSON.parse(app.vault.files.get(log)!.text)
    return { summary: month.dailySummary[day], runs: month.taskExecutions[day] }
  }
  try {
    expect(services.pathManager.hasConflictingFolders('log')).toBe(true)
    const before = saved()
    const view = await app.openView(new Date(2026, 11, 15))
    view.taskList = document.createElement('div')
    view.containerEl.appendChild(view.taskList)
    const update = jest.spyOn(view.executionLogService, 'updateDailySummaryTotals')
    const read = async () => {
      update.mockClear()
      view['taskListRenderer'].render()
      expect(update).toHaveBeenCalledTimes(1)
      await update.mock.results[0].value
      await flush()
      await view.executionLogService.ensureReconciled()
      const rows = view.taskInstances.map(i => [i.state, i.instanceId, i.task.taskId, i.task.file?.path, i.comment])
      const dom = Array.from(view.taskList.querySelectorAll('.task-item'), e => e.getAttribute('data-instance-id'))
      return { rows, dom, ...saved() }
    }
    const first = await read()
    await view.reloadTasksAndRestore()
    const again = await read()
    expect(app.vault.files.get('TaskChute/Logs/seed.json')?.text).toBe('{}')
    expect(before).toEqual({ summary, runs: [run] })
    for (const snapshot of [first, again]) {
      expect(snapshot.runs).toEqual([run])
      expect(snapshot.summary).toMatchObject(kind === 'different' ? { ...summary, totalTasks: 2, completionRate: 0.5 } : summary)
      expect(snapshot.dom).toHaveLength(kind === 'different' ? 2 : 1)
      expect(snapshot.rows).toContainEqual(['done', instanceId, run.taskId, undefined, 'owner'])
      if (kind === 'different') expect(snapshot.rows).toContainEqual(['idle', path + '_' + day + '_base', 'tc-B', path, undefined])
    }
  } finally {
    services.pathManager.dispose()
    app.closeViews()
    jest.restoreAllMocks()
    jest.useRealTimers()
  }
})
