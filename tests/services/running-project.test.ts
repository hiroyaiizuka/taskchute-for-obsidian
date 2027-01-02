import { TFile } from 'obsidian'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import TaskCompletionController from '@/ui/task/TaskCompletionController'
import ProjectController from '@/ui/project/ProjectController'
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
  const snapshot = Object.assign(new TFile(), { path: 'LOGS/2025-09-tasks.json' })
  const record = {
    date: dateString, taskTitle: file.basename, taskPath, instanceId: 'timer',
    startTime: '2025-09-23T23:59:00.000Z', isRoutine: true,
  }
  const notes = new Map([
    [taskPath, current], [target.path, '# Atlas'], [other.path, '# Atlas'],
    [timers.path, JSON.stringify([record])],
  ])
  const files = [file, timers, target, other, snapshot]
  const projects = [other]
  context.plugin.pathManager.getProjectFolderPath = () => 'Projects'
  vault.getAbstractFileByPath.mockImplementation((path) => {
    if (path === 'TASKS') return { children: [file] }
    if (path === 'Projects') return { children: projects }
    return notes.has(path) ? [...files, ...projects].find((f) => f.path === path) ?? null : null
  })
  vault.read.mockImplementation(async (f) => notes.get((f as TFile).path) ?? '')
  Object.assign(vault.adapter, {
    exists: async (path: string) => notes.has(path),
    read: async (path: string) => notes.get(path),
    write: async (path: string, value: string) => { notes.set(path, value) },
  })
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
    app: plugin.app, plugin, appendCommentDelta, loggedEntry: async () => null, getCurrentDate: () => new Date(2025, 8, 24),
    calculateCrossDayDuration: () => 120000, tv: (_key, fallback) => fallback,
    getInstanceDisplayTitle: () => 'Draft', renderTaskList: jest.fn(),
  })
  return { context, taskPath, load, resolve, restore, record, notes, timers, view, stopInstance, completion, appendCommentDelta,
    service, snapshot, projects, plugin }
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
  ['replacement without an id', today],
  ['removed link', '---\ntaskId: tc-task-original\ntags: [task]\n---\n'],
  ['missing path', today.replace(project, '[[Gone/Atlas]]').replace('tags:', 'taskId: tc-task-original\ntags:')],
  ['missing legacy path', today.replace(`project: "${project}"`, 'taskId: tc-task-original\nproject_path: Gone/Atlas.md\nproject: "[[Atlas]]"')],
])('%s cannot transfer comments or a persisted timer to a different project', async (_case, text) => {
  const { context, taskPath, load, restore, view, notes, record, timers, stopInstance, completion, appendCommentDelta } =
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
  const payload = appendCommentDelta.mock.calls[0][1]
  expect(payload.taskId).toBe('tc-task-original')
  if (text?.includes('taskId: tc-task-original')) {
    expect(payload).toMatchObject({ project: null, project_path: null })
  } else {
    expect(payload).not.toHaveProperty('project')
    expect(payload).not.toHaveProperty('project_path')
  }
  expect(notes.get(target.path)).toBe('# Atlas')
  expect(notes.get(other.path)).toBe('# Atlas')
  view.taskInstances = []
  const saved = notes.get(timers.path)
  await view.stopTaskTimersForRequest(taskPath)
  if (_case.startsWith('replace')) {
    // The request is for the note there now. The timer goes on as the task it was started for.
    expect(stopInstance).not.toHaveBeenCalled()
    expect(notes.get(timers.path)).toBe(saved)
  }
  const stopped = stopInstance.mock.calls[0]?.[0] ?? (await restore())[0]
  expect(stopped.task.taskId).toBe('tc-task-original')
  expect(stopped.task.projectPath).toBeUndefined()
})

test.each(['unreadable', 'bad yaml', 'different id', 'missing id'] as const)(
  'a timer outside today’s schedule survives another task starting and stopping (%s)', async (reason) => {
    const isRoutine = reason === 'bad yaml'
    const schedule = isRoutine ? 'isRoutine: true\nroutine_type: daily\nroutine_start: "2099-12-31"' : 'target_date: "2099-12-31"'
    const original = `---\ntags: [task]\ntaskId: original\n${schedule}\nproject: "${project}"\n---\n`
    const { context, taskPath, notes, timers, load, record, view } = board(original)
    const saved = { ...record, taskTitle: 'Original title', taskId: 'original', isRoutine }
    notes.set(timers.path, JSON.stringify([saved]))
    await load()
    expect(context.tasks).toHaveLength(0)
    if (reason === 'unreadable') {
      context.app.vault.read.mockImplementation(async file => {
        const path = (file as TFile).path
        if (path === taskPath) throw new Error('unavailable')
        return notes.get(path) ?? ''
      })
    } else if (reason === 'bad yaml') {
      notes.set(taskPath, '---\ntags: [task\n---\n')
    } else {
      notes.set(taskPath, original.replace('taskId: original', reason === 'different id' ? 'taskId: replacement' : ''))
    }
    Object.assign(view, {
      currentDate: new Date(2025, 8, 24), tasks: context.tasks,
      dayStateManager: { getHidden: () => [], getDeleted: () => [] },
      renderTaskList: jest.fn(), startGlobalTimer: jest.fn(),
    })
    await view.restoreRunningTaskState()
    const another: TaskInstance = {
      instanceId: 'other', state: 'running', startTime: new Date(2025, 8, 24, 12), slotKey: 'none',
      task: { path: 'TASKS/Other.md', name: 'Other', file: null, frontmatter: {} },
    }
    view.taskInstances.push(another)
    await view.saveRunningTasksState()
    const during = JSON.parse(notes.get(timers.path)!)
    another.state = 'done'
    await view.saveRunningTasksState()
    expect(JSON.parse(notes.get(timers.path)!)).toEqual([expect.objectContaining(saved)])
    expect(during).toEqual([expect.objectContaining(saved), expect.objectContaining({ instanceId: 'other' })])
    view.taskInstances = []
    await view.restoreRunningTaskState()
    expect(view.taskInstances).toHaveLength(1)
    expect(view.taskInstances[0]).toMatchObject({
      state: 'running', instanceId: saved.instanceId, startTime: new Date(saved.startTime),
      task: { file: null, name: saved.taskTitle, taskId: saved.taskId, path: taskPath },
    })
    expect(view.taskInstances[0].task.projectPath).toBeUndefined()
    await view['syncRunningCommentToProject']({
      type: 'add', dateKey: dateString,
      comment: { instanceId: saved.instanceId, text: 'Private', at: 123, updatedAt: 123, id: 'first' },
    })
    expect(notes.get(target.path)).toBe('# Atlas')
    context.app.vault.read.mockImplementation(async file => notes.get((file as TFile).path) ?? '')
    notes.set(taskPath, original)
    await view.restoreRunningTaskState()
    expect(view.taskInstances[0].task.file).toBe(context.app.vault.getAbstractFileByPath(taskPath))
    view.taskInstances = []
    await view.restoreRunningTaskState()
    expect(view.taskInstances[0].task.projectPath).toBe(target.path)
  },
)

test.each([undefined, 'outdated'])('a duplicate timer keeps its editable file and overrides after verifying a stale cached id (%s)', async cachedId => {
  const { context, taskPath, record, timers, notes, load, restore, plugin } = board(
    today.replace('tags:', 'taskId: original\ntags:'),
    { tags: ['task'], target_date: dateString, project, taskId: cachedId },
  )
  context.getCurrentDayState().duplicatedInstances.push({
    instanceId: record.instanceId, originalPath: taskPath, scheduledTime: '12:30', reminderTime: '12:15',
  })
  notes.set(timers.path, JSON.stringify([{ ...record, taskId: 'original' }]))
  await load()
  const duplicate = context.taskInstances.find(row => row.instanceId === record.instanceId)!
  expect(duplicate.task.taskId).toBe(cachedId ?? 'original')
  const file = duplicate.task.file
  const [running] = await restore(context.taskInstances)
  const fm = { taskId: 'original', project }
  Object.assign(plugin.app, { fileManager: {
    processFrontMatter: async (_file: TFile, edit: (value: typeof fm) => void) => edit(fm),
  } })
  const picker = new ProjectController({
    app: plugin.app, plugin, tv: (_key, fallback) => fallback, getInstanceDisplayTitle: () => 'Draft',
    renderTaskList: jest.fn(), getTaskListElement: () => null,
  })
  await picker.setProjectForTask(running.task, '')
  expect({ project: fm.project, file: running.task.file, taskId: running.task.taskId,
    scheduledTime: running.task.scheduledTime, reminderTime: running.task.reminder_time }).toEqual({
    project: undefined, file, taskId: 'original', scheduledTime: '12:30', reminderTime: '12:15',
  })
  expect(running.task.frontmatter).toMatchObject({ taskId: 'original', scheduled_time: '12:30', reminder_time: '12:15' })
})

test('a timer on a reused visible path cannot edit the replacement through the project picker', async () => {
  const { context, load, notes, timers, record, restore, plugin } = board(today.replace('tags:', 'taskId: replacement\ntags:'))
  await load()
  notes.set(timers.path, JSON.stringify([{ ...record, taskTitle: 'Original title', taskId: 'original' }]))
  const [running] = await restore(context.taskInstances)
  const fm = { taskId: 'replacement', project }
  const processFrontMatter = jest.fn(async (_file: TFile, edit: (value: typeof fm) => void) => edit(fm))
  Object.assign(plugin.app, { fileManager: { processFrontMatter } })
  const picker = new ProjectController({
    app: plugin.app, plugin, tv: (_key, fallback) => fallback, getInstanceDisplayTitle: () => 'Draft',
    renderTaskList: jest.fn(), getTaskListElement: () => null,
  })
  await picker.setProjectForTask(running.task, '')
  expect(fm.project).toBe(project)
  expect(processFrontMatter).not.toHaveBeenCalled()
  expect(running.task).toMatchObject({ file: null, taskId: 'original', name: 'Original title' })
  expect(running.task.frontmatter).toEqual({})
})

test.each(['deleted', 'hidden', 'missing'] as const)('a detached timer respects existing exclusions (%s)', async reason => {
  const { taskPath, record, timers, notes, service } = board('---\ntags: [task\n---\n')
  notes.set(timers.path, JSON.stringify([{ ...record, taskId: 'original' }]))
  if (reason === 'missing') notes.delete(taskPath)
  const restored = await service.restoreForDate({
    dateString, instances: [], deletedInstances: [],
    deletedPaths: reason === 'deleted' ? [taskPath] : [],
    hiddenRoutines: reason === 'hidden' ? [taskPath] : [],
    findTaskByPath: () => undefined, generateInstanceId: () => 'generated',
  })
  expect(restored).toEqual([])
})

test('a timer with a known id cannot adopt the project of a replacement with no id', async () => {
  const { context, load, notes, timers, record, restore, taskPath, service } = board(today)
  await load()
  notes.set(timers.path, JSON.stringify([{ ...record, taskId: 'original' }]))
  const [running] = await restore(context.taskInstances)
  expect(running.task.taskId).toBe('original')
  expect(running.task.projectPath).toBeUndefined()
  expect((await service.resolveTaskDataFromPath(taskPath, 'original'))?.projectPath).toBeUndefined()
  expect((await service.resolveTaskDataFromPath(taskPath))?.projectPath).toBe(target.path)
})

test('a completed base instance stays unique while its task is still being indexed', async () => {
  const { load, context, taskPath, notes, snapshot } = board(today.replace('tags:', 'taskId: original\ntags:'))
  const instanceId = `${taskPath}_${dateString}_base`
  notes.set(snapshot.path, JSON.stringify({ taskExecutions: { [dateString]: [{
    taskPath, taskTitle: 'Draft', instanceId, taskId: 'original', startTime: '09:00:00', stopTime: '09:05:00',
  }] } }))
  await load()
  expect(context.taskInstances).toHaveLength(1)
  expect(context.taskInstances[0]).toMatchObject({
    instanceId, state: 'done', task: { taskId: 'original', projectPath: target.path },
  })
})

test.each(['replacement', undefined])('a completed execution keeps its id after the path is reused (%s)', async (id) => {
  const { load, restore, context, notes, timers, taskPath, snapshot, completion, appendCommentDelta } =
    board(id ? today.replace('tags:', `taskId: ${id}\ntags:`) : today, { tags: ['task'], taskId: id, project })
  const instanceId = `${taskPath}_${dateString}_base`
  notes.set(snapshot.path, JSON.stringify({ taskExecutions: { [dateString]: [{
    taskPath, taskTitle: 'Draft', instanceId, taskId: 'original',
    startTime: '09:00:00', stopTime: '09:05:00', project_path: other.path, project: '[[Atlas]]',
  }] } }))
  notes.set(timers.path, '[]')
  await load()
  // The list gives rows their final ids when it restores the timers.
  await restore(context.taskInstances)
  const completed = context.taskInstances.find(i => i.instanceId === instanceId)!
  expect(completed.state).toBe('done')
  await completion['saveTaskComment'](completed, { comment: 'Private', focus: 3, energy: 3 })
  expect(notes.get(target.path)).toBe('# Atlas')
  expect(notes.get(other.path)).toBe('# Atlas')
  expect(completed.task.taskId).toBe('original')
  expect(completed.task.projectPath).toBeUndefined()
  const payload = appendCommentDelta.mock.calls[0][1]
  expect(payload).toMatchObject({ taskId: 'original', instanceId, executionComment: 'Private' })
  expect(payload).not.toHaveProperty('project_path')
  expect(payload).not.toHaveProperty('project')
  expect(context.taskInstances.filter(i => i.instanceId === instanceId)).toEqual([completed])
  // Another task under the name is still to do, under an id of its own.
  expect(context.taskInstances.filter(i => i !== completed).map(i => [i.instanceId, i.state, i.task.taskId]))
    .toEqual(id ? [[`${instanceId}2`, 'idle', id]] : [])
})

test('a failed read preserves the last recorded project without writing a stale note', async () => {
  const { load, context, notes, completion, appendCommentDelta } = board(today)
  await load()
  const inst = context.taskInstances[0]
  inst.state = 'done'
  context.app.vault.read.mockRejectedValueOnce(new Error('unavailable'))
  await completion['saveTaskComment'](inst, { comment: 'Private', focus: 3, energy: 3 })
  expect(notes.get(target.path)).toBe('# Atlas')
  const payload = appendCommentDelta.mock.calls[0][1]
  expect(payload.executionComment).toBe('Private')
  expect(payload).not.toHaveProperty('project_path')
  expect(payload).not.toHaveProperty('project')
})

test('running comment deletion waits for the earlier link read and project write', async () => {
  const { load, context, view, notes } = board(today)
  await load()
  const inst = context.taskInstances[0]
  inst.state = 'running'
  view.taskInstances = [inst]
  let release!: (content: string) => void
  let reading!: () => void
  const started = new Promise<void>(resolve => { reading = resolve })
  context.app.vault.read.mockImplementationOnce(() => new Promise<string>(resolve => {
    release = resolve
    reading()
  }))
  const comment = { instanceId: inst.instanceId, text: 'Remove me', at: 123, updatedAt: 123, id: 'first' }
  const add = view['syncRunningCommentToProject']({ type: 'add', dateKey: dateString, comment })
  await started
  const remove = view['syncRunningCommentToProject']({ type: 'delete', dateKey: dateString, comment })
  release(today)
  await Promise.all([add, remove])
  expect(notes.get(target.path)).toContain('## ')
  expect(notes.get(target.path)).not.toContain(comment.text)
})

test.each([
  ['unique', '[[Atlas]]'], ['missing', '[[Atlas]]'], ['ambiguous', '[[Atlas]]'],
  ['unique', '[[Atlas|Choice]]'], ['missing', '[[Atlas|Choice]]'], ['ambiguous', '[[Atlas|Choice]]'],
  ['unique', '[[Atlas#Details]]'], ['missing', '[[Atlas#Details]]'], ['ambiguous', '[[Atlas#Details|Choice]]'],
  ['unique', '[[Atlas.md]]'],
])(
  'a same-named unrelated note cannot capture a short project link (%s, %s)', async (scenario, link) => {
    const { load, context, resolve, projects, restore, view, notes } = board(today.replace(project, link))
    resolve.mockReturnValue(target)
    if (scenario === 'missing') projects.length = 0
    if (scenario === 'ambiguous') projects.push(Object.assign(new TFile(), other, { path: 'Projects/Sub/Atlas.md' }))
    await load()
    const expected = scenario === 'unique' ? other.path : undefined
    expect(context.tasks[0].projectPath).toBe(expected)
    const [inst] = await restore(context.taskInstances)
    view.taskInstances = [inst]
    await view['syncRunningCommentToProject']({
      type: 'add', dateKey: dateString,
      comment: { instanceId: inst.instanceId, text: 'Private', at: 123, updatedAt: 123, id: 'first' },
    })
    expect(notes.get(target.path)?.includes('Private')).toBe(expected === target.path)
    expect(notes.get(other.path)?.includes('Private')).toBe(expected === other.path)
  },
)

test.each([
  ['Atlas#2', '[[Atlas#2]]'], ['Atlas#2', '[[Projects/Atlas#2|Choice]]'],
  ['Atlas.md', '[[Atlas.md]]'], ['Atlas.md', '[[Projects/Atlas.md]]'],
])('a literal project basename wins over its shorter namesake (%s, %s)', async (basename, link) => {
  const { context, load, projects, notes, restore, view, completion, appendCommentDelta } = board(today.replace(project, link))
  const file = Object.assign(new TFile(), { path: `Projects/${basename}.md`, basename, extension: 'md' })
  projects.push(file)
  notes.set(file.path, '# Literal')
  await load()
  expect(context.tasks[0].projectPath).toBe(file.path)
  const [inst] = await restore(context.taskInstances)
  view.taskInstances = [inst]
  await view['syncRunningCommentToProject']({
    type: 'add', dateKey: dateString,
    comment: { instanceId: inst.instanceId, text: 'Draft', at: 123, updatedAt: 123, id: 'first' },
  })
  inst.state = 'done'
  await completion['saveTaskComment'](inst, { comment: 'Published', focus: 3, energy: 3 })
  expect(notes.get(other.path)).toBe('# Atlas')
  expect(notes.get(file.path)).toContain('Draft')
  expect(notes.get(file.path)).toContain('✓ Published')
  expect(appendCommentDelta.mock.calls[0][1]).toMatchObject({ project: `[[${basename}]]`, project_path: file.path })
})

test.each(['Atlas#2', 'Atlas.md'])('ambiguous literal %s cannot fall back to Atlas', async basename => {
  const { context, load, projects } = board(today.replace(project, `[[${basename}]]`))
  for (const sub of ['A', 'B']) {
    projects.push(Object.assign(new TFile(), { path: `Projects/${sub}/${basename}.md`, basename, extension: 'md' }))
  }
  await load()
  expect(context.tasks[0].projectPath).toBeUndefined()
})

test('moving a running instance to today cannot revive a timer stopped by another view', async () => {
  const { context, load, view, record, notes, timers, plugin } = board(today)
  await load()
  const inst = context.taskInstances[0]
  const another = { ...record, instanceId: 'keep', extra: 'preserve' }
  notes.set(timers.path, JSON.stringify([record, another]))
  await Promise.all([
    view['persistCrossDayRunningTasks'](dateString, inst),
    new RunningTasksService(plugin).deleteByInstanceOrPathStrict({ instanceId: record.instanceId }),
  ])
  expect(JSON.parse(notes.get(timers.path)!)).toEqual([
    another, expect.objectContaining({ instanceId: inst.instanceId, date: dateString }),
  ])
})
