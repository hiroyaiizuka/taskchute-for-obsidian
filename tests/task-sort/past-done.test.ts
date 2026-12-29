import { TFile, TFolder } from 'obsidian'
import { initializeServices } from '@/app/serviceFactory'
import { Obsidian } from '@tests/features/ai-task/renamedNoteHarness'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'

const originals = [
  'routine', 'legacy', 'legacy routine', 'base',
  'renamed routine', 'renamed legacy routine', 'renamed base', 'renamed legacy',
]

test.each([...originals, 'different', 'legacy copy', 'multiple', 'renamed reused', 'renamed legacy routine replace'])('opening a past day with two log folders: %s', async kind => {
  const app = new Obsidian()
  const day = '2026-12-15'
  const path = app.humanTask('Work', 'tc-B')
  const schedule = kind.includes('routine')
    ? { isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: day }
    : { target_date: day }
  app.vault.note(path, { tags: ['task'], taskId: 'tc-B', ...schedule })
  // Before fixed base IDs, original instances also had a timestamp and a random suffix.
  // Renaming moves taskPath, keeping the recorded title and original instance ID.
  const old = 'TaskChute/Task/Old.md'
  const renamed = kind.includes('renamed')
  const legacy = kind.includes('legacy') || kind === 'different'
  const instanceId = (renamed ? old : path) + '_' + day + (legacy ? '_1797292800000_jmob2pepp' : '_base')
  if (kind === 'renamed reused') app.vault.note(old, { tags: ['task'], taskId: 'tc-D', target_date: day })
  const run = {
    taskPath: path, taskTitle: renamed ? 'Old' : 'Work', instanceId, executionComment: 'owner',
    startTime: '08:00:00', stopTime: '08:05:00', durationSec: 300,
    ...(kind === 'different' ? { taskId: 'tc-A' } : {}),
  }
  const runs = [run]
  if (kind === 'multiple') runs.push({
    ...run, instanceId: path + '_' + day + '_1797292800001_b', executionComment: 'another',
    startTime: '09:00:00', stopTime: '09:05:00',
  })
  const summary = { totalTasks: runs.length, completedTasks: runs.length, totalMinutes: runs.length * 5, completionRate: 1 }
  const state = 'TaskChute/Log/2026-12-state.json'
  if (kind === 'legacy copy') app.vault.put(state, JSON.stringify({
    days: { [day]: { duplicatedInstances: [{ instanceId, originalPath: path, timestamp: 1797292800000, slotKey: 'none' }] } },
  }))
  const log = 'TaskChute/Log/2026-12-tasks.json'
  app.vault.put(log, JSON.stringify({ taskExecutions: { [day]: runs }, dailySummary: { [day]: summary } }))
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
    Object.assign(app.plugin, { taskChuteViews: { getViews: () => [view] } })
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
    const extra = ['different', 'legacy copy', 'renamed reused'].includes(kind)
    expect(before).toEqual({ summary, runs })
    for (const snapshot of [first, again]) {
      expect(snapshot.runs).toEqual(runs)
      expect(snapshot.summary).toMatchObject(extra ? { ...summary, totalTasks: 2, completionRate: 0.5 } : summary)
      expect(snapshot.dom).toHaveLength(extra ? 2 : runs.length)
      for (const item of runs) {
        expect(snapshot.rows).toContainEqual(['done', item.instanceId, item.taskId, undefined, item.executionComment])
      }
      if (extra) {
        const reused = kind === 'renamed reused'
        const idlePath = reused ? old : path
        const idleId = idlePath + '_' + day + (reused ? '_base2' : '_base')
        expect(snapshot.rows).toContainEqual(['idle', idleId, reused ? 'tc-D' : 'tc-B', idlePath, undefined])
      }
    }
    expect(app.vault.files.get('TaskChute/Logs/seed.json')?.text).toBe('{}')
    if (!originals.includes(kind) && !kind.endsWith('replace')) return

    const writes = jest.spyOn(app.vault, 'put')
    const choose = async () => {
      view.taskCreationController.showAddTaskModal()
      const modal = document.querySelector<HTMLElement>('.modal-container')!
      const name = modal.querySelector<HTMLInputElement>('input.form-input')!
      name.value = 'Work'
      name.dispatchEvent(new Event('input', { bubbles: true }))
      name.focus()
      await new Promise(resolve => setTimeout(resolve, 170))
      Array.from(document.querySelectorAll<HTMLElement>('.suggestion-item')).find(e => e.textContent?.includes('Work'))!.click()
      await flush()
      expect(modal.querySelector<HTMLInputElement>('input[name=taskCreationMode]:checked')?.value).toBe('reuse')
      return modal
    }
    const cancel = await choose()
    Array.from(cancel.querySelectorAll('button')).find(btn => btn.textContent?.trim() === 'Cancel')!.click()
    await flush()
    expect(writes).not.toHaveBeenCalled()
    const modal = await choose()
    expect(writes).not.toHaveBeenCalled()
    if (kind.endsWith('replace')) {
      app.vault.files.delete(path)
      app.vault.note(path, { tags: ['task'], taskId: 'tc-B', ...schedule })
      writes.mockClear()
    }
    modal.querySelector<HTMLButtonElement>('button[type=submit]')!.click()
    await flush()
    await view.executionLogService.ensureReconciled()
    if (kind.endsWith('replace')) {
      expect(writes).not.toHaveBeenCalled()
      expect(modal.isConnected).toBe(true)
      return
    }
    const copies = () => JSON.parse(app.vault.files.get(state)?.text ?? '{}').days?.[day]?.duplicatedInstances ?? []
    expect(copies()).toEqual([expect.objectContaining({ originalPath: path, originalTaskId: 'tc-B' })])
    const copyId = copies()[0].instanceId
    expect(modal.isConnected).toBe(false)
    expect(writes.mock.calls.map(([p]) => p)).toEqual([state])
    await view.reloadTasksAndRestore()
    const after = await read()
    expect(after.rows).toEqual(expect.arrayContaining([
      ['idle', copyId, 'tc-B', path, undefined], ['done', instanceId, undefined, undefined, 'owner'],
    ]))
    expect(after.dom).toHaveLength(2)
    expect(after.runs).toEqual(runs)
    expect(after.summary).toMatchObject({ ...summary, totalTasks: 2, completionRate: 0.5 })
    expect(copies()).toHaveLength(1)
    expect(JSON.parse(app.vault.files.get('TaskChute/Log/running-task.json')?.text ?? '[]')).toEqual([])
    expect(writes.mock.calls.every(([p]) => p.startsWith('TaskChute/Log/'))).toBe(true)
  } finally {
    services.pathManager.dispose()
    app.closeViews()
    document.body.innerHTML = ''
    jest.restoreAllMocks()
    jest.useRealTimers()
  }
})
