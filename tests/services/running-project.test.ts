import { TFile } from 'obsidian'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import TaskCompletionController from '@/ui/task/TaskCompletionController'
import type { TaskChutePluginLike, TaskInstance } from '@/types'
import { createNonRoutineLoadContext } from '@tests/utils/taskViewTestUtils'

const dateString = '2025-09-24'
const project = '[[Archive/Atlas|Launch]]'
const target = Object.assign(new TFile(), { path: 'Archive/Atlas.md', basename: 'Atlas', extension: 'md' })
const other = Object.assign(new TFile(), { path: 'Projects/Atlas.md', basename: 'Atlas', extension: 'md' })

function board(current: string, cached?: Record<string, unknown>) {
  const { context, nonRoutinePath: taskPath, load } = createNonRoutineLoadContext()
  const { vault, metadataCache } = context.app
  const file = vault.getAbstractFileByPath(taskPath) as TFile
  const timers = Object.assign(new TFile(), { path: 'LOGS/running-task.json' })
  const record = {
    date: dateString, taskTitle: file.basename, taskPath, instanceId: 'timer',
    startTime: '2025-09-23T23:59:00.000Z', isRoutine: true,
  }
  const notes = new Map([
    [taskPath, current], [target.path, '# Atlas'], [other.path, '# Atlas'],
    [timers.path, JSON.stringify([record])],
  ])
  const files = [file, timers, target, other]
  vault.getAbstractFileByPath.mockImplementation((path) => {
    if (path === 'TASKS') return { children: [file] }
    if (path === 'PROJECTS') return { children: [other] }
    return notes.has(path) ? files.find((f) => f.path === path) ?? null : null
  })
  vault.read.mockImplementation(async (f) => notes.get((f as TFile).path) ?? '')
  Object.assign(vault, {
    process: async (f: TFile, update: (content: string) => string) => {
      notes.set(f.path, update(notes.get(f.path)!))
    },
  })
  metadataCache.getFileCache.mockReturnValue(cached ? { frontmatter: cached } : null)
  const resolve = jest.fn((path: string) => {
    if (path === 'Archive/Atlas') return target
    if (path === 'Atlas' || path === 'Projects/Atlas') return other
    return null
  })
  Object.assign(metadataCache, { getFirstLinkpathDest: resolve })
  const plugin = { ...context.plugin, app: context.app } as unknown as TaskChutePluginLike
  const service = new RunningTasksService(plugin)
  const restore = (instances: TaskInstance[] = []) => service.restoreForDate({
    dateString, instances, deletedPaths: [], hiddenRoutines: [], deletedInstances: [],
    findTaskByPath: (path) => context.tasks.find((t) => t.path === path),
    generateInstanceId: () => 'generated',
  })
  const view = Object.create(TaskChuteView.prototype) as TaskChuteView
  const stopInstance = jest.fn<Promise<void>, [TaskInstance]>().mockResolvedValue(undefined)
  Object.assign(view, { app: plugin.app, plugin, runningTasksService: service, taskInstances: [], stopInstance })
  const appendCommentDelta = jest.fn()
  const completion = new TaskCompletionController({
    app: plugin.app, plugin, appendCommentDelta, getCurrentDate: () => new Date(2025, 8, 24),
    calculateCrossDayDuration: () => 120000, tv: (_key, fallback) => fallback,
    getInstanceDisplayTitle: () => 'Draft', renderTaskList: jest.fn(),
  })
  return { context, taskPath, load, resolve, restore, record, notes, timers, view, stopInstance, completion, appendCommentDelta }
}

const today = `---\ntags: [task]\ntarget_date: "${dateString}"\nproject: "${project}"\n---\n`

test('ordinary load resolves a path and alias from the task note, outside the project folder', async () => {
  const { context, load, resolve, taskPath } = board(today)
  await load()
  expect(context.tasks[0]).toMatchObject({ project, projectPath: target.path, projectTitle: target.basename })
  expect(resolve).toHaveBeenCalledWith('Archive/Atlas', taskPath)
})

test('a legacy timer for a non-due routine restores note fields even before indexing', async () => {
  const { restore, load, context } = board([
    '---', 'tags: [task]', 'isRoutine: true', 'routine_type: daily', 'routine_start: "2025-10-01"',
    `project: "${project}"`, 'scheduled_time: "10:15"', 'recipe: Recipes/Launch', '---', '',
  ].join('\n'))
  await load()
  expect(context.tasks).toHaveLength(0)
  const [running] = await restore()
  expect(running).toMatchObject({
    instanceId: 'timer', state: 'running',
    task: { project, projectPath: target.path, projectTitle: 'Atlas', isRoutine: true,
      scheduledTime: '10:15', recipePath: 'Recipes/Launch.md' },
  })
})

test.each([
  [today, target.path],
  ['---\ntags: [task]\n---\n', undefined],
  ['---\ntags: [task]\nproject_path: Archive/Atlas.md\n---\n', target.path],
  ['---\ntags: [task]\nproject: "[[Gone/Atlas]]"\n---\n', undefined],
])('restoring a visible timer respects the note despite a stale project in cache (%#)', async (text, expected) => {
  const { context, load, restore } = board(text, { tags: ['task'], target_date: dateString, project: '[[Atlas]]' })
  await load()
  const row = context.taskInstances[0]
  expect(row).toBeDefined()
  const [running] = await restore(context.taskInstances)
  expect(running).toBe(row)
  expect(running.task.projectPath).toBe(expected)
  expect(running.task.projectTitle).toBe(expected ? 'Atlas' : undefined)
})

test('stopping an off-screen timer uses the task note and keeps its original date and id', async () => {
  const { view, stopInstance, taskPath, record } = board(today)
  await view.stopTaskTimersForRequest(taskPath)
  expect(stopInstance.mock.calls[0][0]).toMatchObject({
    instanceId: record.instanceId, date: dateString, startTime: new Date(record.startTime),
    task: { project, projectPath: target.path, projectTitle: 'Atlas' },
  })
})

test('comments follow a changed link, then an explicit unlink, even before the next reload', async () => {
  const { context, taskPath, load, view, notes, completion, appendCommentDelta } = board(today)
  await load()
  const inst = context.taskInstances[0]
  inst.state = 'running'
  inst.startTime = new Date(2025, 8, 23, 23, 59)
  view.taskInstances = [inst]
  notes.set(taskPath, today.replace(project, '[[Projects/Atlas|Current]]'))
  const at = inst.startTime.getTime()
  await view['syncRunningCommentToProject']({
    type: 'add', dateKey: dateString,
    comment: { instanceId: inst.instanceId, text: 'Draft ready', at, updatedAt: at, id: 'first' },
  })
  expect(notes.get(other.path)).toContain('Draft ready')
  expect(notes.get(target.path)).toBe('# Atlas')

  inst.state = 'done'
  inst.stopTime = new Date(2025, 8, 24, 0, 1)
  notes.set(taskPath, '---\ntags: [task]\n---\n')
  await completion['saveTaskComment'](inst, { comment: 'Published', energy: 3, focus: 4 })
  expect(appendCommentDelta).toHaveBeenCalledWith('2025-09-23', expect.objectContaining({
    project_path: null, project: null,
  }))
  expect(notes.get(other.path)).not.toContain('Published')
  expect(notes.get(target.path)).toBe('# Atlas')
})

test.each([
  ['missing task', undefined],
  ['replaced task', today.replace('tags:', 'taskId: tc-task-other\ntags:')],
  ['removed link', '---\ntags: [task]\n---\n'],
  ['missing path', today.replace(project, '[[Gone/Atlas]]')],
  ['missing legacy path', today.replace(`project: "${project}"`, 'project_path: Gone/Atlas.md\nproject: "[[Atlas]]"')],
])('%s cannot transfer comments or a persisted timer to a different project', async (_case, text) => {
  const { context, taskPath, load, view, notes, record, timers, stopInstance, completion, appendCommentDelta } =
    board(today.replace('tags:', 'taskId: tc-task-original\nproject_path: Archive/Atlas.md\ntags:'))
  await load()
  const inst = context.taskInstances[0]
  expect(inst.task.projectPath).toBe(target.path)
  inst.state = 'running'
  const completed: TaskInstance = { ...inst, state: 'done', task: { ...inst.task } }
  notes.set(timers.path, JSON.stringify([{ ...record, taskId: inst.task.taskId }]))
  if (text === undefined) notes.delete(taskPath)
  else notes.set(taskPath, text)
  view.taskInstances = [inst]
  const at = Date.now()
  await view['syncRunningCommentToProject']({
    type: 'add', dateKey: dateString,
    comment: { instanceId: inst.instanceId, text: 'Private', at, updatedAt: at, id: 'second' },
  })
  await completion['saveTaskComment'](completed, { comment: 'Private too', energy: 3, focus: 4 })
  expect(appendCommentDelta).toHaveBeenCalledWith(dateString, expect.objectContaining({ project: null, project_path: null }))
  expect(notes.get(target.path)).toBe('# Atlas')
  expect(notes.get(other.path)).toBe('# Atlas')
  view.taskInstances = []
  await view.stopTaskTimersForRequest(taskPath)
  const stopped = stopInstance.mock.calls[0][0]
  expect(stopped.task.taskId).toBe('tc-task-original')
  expect(stopped.task.projectPath).toBeUndefined()
})
