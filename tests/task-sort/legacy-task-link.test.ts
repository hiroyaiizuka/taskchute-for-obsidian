import { readTaskCards } from '@/features/project/board/readTaskCards'
import { Obsidian } from '@tests/features/ai-task/renamedNoteHarness'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'

test.each([false, true])('a note acquired an ID after its run, renamed: %s', async rename => {
  const app = new Obsidian()
  const path = app.humanTask('Work', 'tc-A')
  const project = 'Projects/Sample.md'
  app.vault.note(project, { status: 'todo' })
  app.vault.note(path, { ...app.vault.frontmatter(path), project: '[[Projects/Sample]]' })
  app.plugin.app.metadataCache.getFirstLinkpathDest = name => app.vault.files.get(name + '.md')?.file ?? null
  const instanceId = path + '_' + app.today + '_base'
  const run = {
    taskPath: path, taskTitle: 'Work', instanceId, executionComment: 'owner',
    startTime: '08:00:00', stopTime: '08:05:00', durationSec: 300,
  }
  const log = 'TaskChute/Log/2026-12-tasks.json'
  app.vault.put(log, JSON.stringify({
    taskExecutions: { [app.today]: [run] }, dailySummary: {},
  }))
  try {
    const view = await app.openView()
    const target = rename ? 'TaskChute/Task/Renamed.md' : path
    if (rename) {
      await app.vault.rename(path, target)
      await flush()
      await view.executionLogService.ensureReconciled()
    }
    const rows = () => view.taskInstances.map(row => [row.state, row.task.path])
    expect(rows()).toEqual([['done', target]])
    const [card] = await readTaskCards(app.plugin, view.executionLogService, project, new Date())
    await view.reloadTasksAndRestore()
    const stored = JSON.parse(app.vault.files.get(log)!.text) as { taskExecutions: Record<string, unknown[]> }
    expect(stored.taskExecutions[app.today]).toEqual([expect.objectContaining({ taskPath: target, instanceId, executionComment: 'owner' })])
    expect(card).toMatchObject({ column: 'done', commentCount: 1, run: { instanceId, comment: 'owner' } })
    expect(rows()).toEqual([['done', target]])
  } finally {
    app.closeViews()
    jest.useRealTimers()
    jest.restoreAllMocks()
  }
})
