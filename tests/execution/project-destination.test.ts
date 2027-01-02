import { TFile, TFolder, type WorkspaceLeaf } from 'obsidian'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'
import { confirmAndDeleteProject } from '@/features/project/deleteProject'
import { DEVICE_ID_STORAGE_KEY } from '@/services/DeviceIdentityService'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { parseFrontmatterFromContent } from '@/utils/taskFrontmatter'
import type { TaskInstance } from '@/types'
import type { TaskLogEntry } from '@/types/ExecutionLog'
import { createPluginStub, seedDeltaFile, seedVaultFile } from './logTestUtils'

jest.mock('@/ui/modals/ConfirmModal', () => ({ showConfirmModal: jest.fn(async () => true) }))

const day = '2025-09-24'
const taskPath = 'Tasks/Draft.md'
const shorter = 'Projects/Atlas.md'

beforeEach(() => {
  window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, 'device-alpha')
  jest.useFakeTimers().setSystemTime(new Date(2025, 8, 24, 10))
})
afterEach(() => {
  jest.useRealTimers()
  window.localStorage.removeItem(DEVICE_ID_STORAGE_KEY)
})

async function projectVault(link: string, destination: string, folder = 'Projects') {
  const { plugin, store, abstractStore, deltaStore } = createPluginStub()
  const { app, pathManager } = plugin
  pathManager.getTaskFolderPath = () => 'Tasks'
  pathManager.getProjectFolderPath = () => folder
  const put = (path: string, text = '# Project') => seedVaultFile(store, abstractStore, path, text)
  const setLink = (project: string) => put(taskPath, `---\ntags: [task]\ntaskId: original\nproject: "${project}"\n---\n`)
  setLink(link)
  put(destination)
  if (destination.startsWith('Projects/Atlas')) put(shorter)
  const remove = (file: TFile) => {
    file.parent!.children = file.parent!.children.filter(child => child !== file)
    abstractStore.delete(file.path)
    store.delete(file.path)
  }
  const move = (file: TFile) => {
    const content = store.get(file.path)!
    remove(file)
    put('Projects/Next/Index.md')
    const folder = abstractStore.get('Projects/Next') as TFolder
    file.path = `Projects/Next/${file.basename}.md`
    folder.children.push(file)
    abstractStore.set(file.path, file)
    store.set(file.path, content)
  }
  const fields = (file: TFile) => parseFrontmatterFromContent(store.get(file.path) ?? '') ?? {}
  Object.assign(app.vault, {
    process: async (file: TFile, edit: (source: string) => string) => store.set(file.path, edit(store.get(file.path)!)),
  })
  Object.assign(app, {
    metadataCache: {
      getFileCache: (file: TFile) => ({ frontmatter: fields(file) }),
      getFirstLinkpathDest: (path: string) =>
        abstractStore.get(path) ?? abstractStore.get(path + '.md') ?? abstractStore.get(folder + '/' + path + '.md') ?? null,
      fileToLinktext: (file: TFile) => file.basename,
    },
    fileManager: {
      trashFile: remove,
      processFrontMatter: async (file: TFile, edit: (fm: Record<string, unknown>) => void) => {
        const fm = fields(file)
        edit(fm)
        store.set(file.path, `---\n${JSON.stringify(fm)}\n---\n`)
      },
    },
  })
  seedDeltaFile(abstractStore, deltaStore, 'device-alpha', '2025-09', [])
  const view = new TaskChuteView({ containerEl: document.createElement('div') } as unknown as WorkspaceLeaf, plugin)
  const service = view.executionLogService
  await service.ensureReconciled()
  const entries = (instanceId?: string): TaskLogEntry[] => {
    const lines = deltaStore.get('LOGS/inbox/device-alpha/2025-09.jsonl')!.trim().split('\n')
    const monthly: TaskLogEntry[] = JSON.parse(store.get('LOGS/2025-09-tasks.json')!).taskExecutions[day]
    const delta = lines.map(line => JSON.parse(line).payload as TaskLogEntry)
      .filter(entry => !instanceId || entry.instanceId === instanceId).at(-1)!
    return [delta, monthly.find(entry => entry.instanceId === delta.instanceId)!]
  }
  const logs = () => {
    const project = (entry: TaskLogEntry) => [entry.project ?? null, entry.project_path ?? null]
    return entries().map(project)
  }
  const project = abstractStore.get(destination) as TFile
  return { plugin, deltaStore, store, project, move, remove, put, setLink, view, app, pathManager, fields, entries, logs }
}

async function start(link: string, destination: string, folder = 'Projects') {
  const board = await projectVault(link, destination, folder)
  const { view, plugin, logs } = board
  const service = view.executionLogService
  const load = async () => (await new RunningTasksService(plugin).resolveTaskDataFromPath(taskPath, 'original'))!
  const inst: TaskInstance = {
    task: await load(), instanceId: 'run', state: 'running', slotKey: 'none', startTime: new Date(2025, 8, 24, 9),
  }
  view.taskInstances = [inst]
  const comment = (text: string) => view['syncRunningCommentToProject']({
    type: 'add', dateKey: day, comment: { instanceId: 'run', text, id: text, at: Date.now(), updatedAt: Date.now() },
  })
  const finish = async () => {
    inst.state = 'done'
    inst.stopTime = new Date()
    await service.saveTaskLog(inst, 3600)
    await service.ensureReconciled()
    const stop = logs()
    jest.setSystemTime(new Date(2025, 8, 24, 10, 1))
    await view.taskCompletionController['saveTaskComment'](inst, { comment: 'Published', focus: 3, energy: 4 })
    await service.ensureReconciled()
    return [stop, logs()]
  }
  return { ...board, inst, load, comment, finish }
}

const literal = 'Projects/Atlas#2.md'

async function dailyBoard(kind: 'task' | 'routine' | 'duplicate' | 'duplicate only' = 'task', legacyCopy = false) {
  const board = await projectVault('[[Atlas]]', shorter)
  const { view, plugin, app, put, deltaStore } = board
  const timers = 'LOGS/running-task.json'
  put(timers, '[]')
  const read = app.vault.read
  app.vault.read = file => file.path === timers ? Promise.resolve(deltaStore.get(timers) ?? '[]') : read(file)
  app.vault.adapter.exists = async path => deltaStore.has(path)
  const duplicate = kind === 'duplicate' || kind === 'duplicate only'
  Object.assign(plugin.dayStateService, {
    loadDay: async () => ({
      duplicatedInstances: duplicate ? [{
        instanceId: 'copy', originalPath: taskPath, originalTaskId: legacyCopy ? undefined : 'original',
        scheduledTime: '11:00', reminderTime: '10:45',
      }] : [],
    }),
  })
  Object.assign(view, {
    currentDate: new Date(), renderTaskList: jest.fn(), startGlobalTimer: jest.fn(),
    restartTimerService: jest.fn(), stopTimers: jest.fn(), saveTaskOrders: jest.fn(), sortTaskInstancesByTimeOrder: jest.fn(),
  })
  const schedule = kind === 'routine' ? 'isRoutine: true\nroutine_type: daily\nroutine_start: "2025-09-01"'
    : `target_date: "${kind === 'duplicate only' ? '2025-10-01' : day}"`
  const edit = (fields: string) => put(taskPath, `---\ntags: [task]\ntaskId: original\n${schedule}\n${fields}\n---\n`)
  const row = () => view.taskInstances.find(item => duplicate ? item.instanceId === 'copy' : item.task.path === taskPath)!
  put(literal)
  edit('project: "[[Atlas]]"')
  await view.loadTasks()
  expect(row().task.projectPath).toBe(shorter)
  return { ...board, edit, row, timers }
}

function omitCachedId(app: TaskChuteView['app'], file: TFile | null) {
  const getCache = app.metadataCache.getFileCache
  app.metadataCache.getFileCache = note => {
    const cache = getCache(note)
    if (note !== file || !cache?.frontmatter) return cache
    const frontmatter = { ...cache.frontmatter }
    delete frontmatter.taskId
    return { frontmatter }
  }
}

test.each([
  ['task', false, false], ['task', true, false], ['routine', true, false],
  ['duplicate', true, false], ['duplicate only', true, false],
  ['task', false, true], ['task', true, true],
] as const)('a %s protects its edited project after play (reload %s, unindexed id %s)', async (kind, reload, unindexed) => {
  const { row, app, remove, edit, put, view, store, logs, timers, deltaStore } = await dailyBoard(kind)
  const file = row().task.file
  if (unindexed) omitCachedId(app, file)
  edit('project: "[[Atlas#2]]"')
  await view.loadTasks()
  const inst = row()
  expect(inst.task.file).toBe(file)
  expect(inst.task).toMatchObject({ projectPath: literal, projectTitle: 'Atlas#2' })
  if (kind.startsWith('duplicate')) expect(inst.task).toMatchObject({ scheduledTime: '11:00', reminder_time: '10:45' })
  await view.startInstance(inst)
  expect(inst.state).toBe('running')
  const [record] = JSON.parse(deltaStore.get(timers)!)
  expect(record.instanceId).toBe(inst.instanceId)
  expect(record.taskId).toBe('original')
  remove(app.vault.getAbstractFileByPath(literal) as TFile)
  if (reload) {
    put('Tasks/Another.md', `---\ntags: [task]\ntarget_date: "${day}"\n---\n`)
    await view.reloadTasksAndRestore()
    expect(view.taskInstances.some(item => item.task.path === 'Tasks/Another.md')).toBe(true)
    expect(row()).not.toBe(inst)
  }
  const running = row()
  expect(running).toMatchObject({ instanceId: inst.instanceId, state: 'running' })
  await view['syncRunningCommentToProject']({
    type: 'add', dateKey: day,
    comment: { instanceId: running.instanceId, text: 'Private', id: 'first', at: Date.now(), updatedAt: Date.now() },
  })
  const afterComment = running.task.projectPath
  jest.setSystemTime(new Date(2025, 8, 24, 10, 10))
  await view.stopInstance(running)
  await view.executionLogService.ensureReconciled()
  expect(running.state).toBe('done')
  const stop = logs()
  jest.setSystemTime(new Date(2025, 8, 24, 10, 11))
  await view.taskCompletionController['saveTaskComment'](running, { comment: 'Published', focus: 3, energy: 4 })
  await view.executionLogService.ensureReconciled()
  expect({ afterComment, content: store.get(shorter), stop, completion: logs() }).toEqual({
    afterComment: undefined, content: '# Project',
    stop: [[null, null], [null, null]], completion: [[null, null], [null, null]],
  })
})

async function commentAndStop(board: Awaited<ReturnType<typeof dailyBoard>>, inst: TaskInstance) {
  const { view, entries } = board
  expect(inst.state).toBe('running')
  await view['syncRunningCommentToProject']({
    type: 'add', dateKey: day,
    comment: { instanceId: inst.instanceId, text: 'Private', id: 'first', at: Date.now(), updatedAt: Date.now() },
  })
  const pair = () => entries(inst.instanceId).map(entry => ({
    id: entry.instanceId, task: entry.taskId, project: entry.project ?? null,
    path: entry.project_path ?? null, comment: entry.executionComment ?? '',
  }))
  jest.setSystemTime(new Date(2025, 8, 24, 10, 20))
  await view.stopInstance(inst)
  await view.executionLogService.ensureReconciled()
  const stop = pair()
  jest.setSystemTime(new Date(2025, 8, 24, 10, 21))
  await view.taskCompletionController['saveTaskComment'](inst, { comment: 'Published', focus: 3, energy: 4 })
  await view.executionLogService.ensureReconciled()
  return { stop, completion: pair() }
}

function unlinkedRun(id: string, legacy = false) {
  const row = { id, task: legacy ? undefined : 'original', project: null, path: null, comment: '' }
  const commented = { ...row, comment: 'Published' }
  return { stop: [row, row], completion: [commented, commented] }
}

test.each(['current', 'unindexed', 'legacy'])('recreating the task before reload preserves its missing destination (%s)', async mode => {
  const board = await dailyBoard()
  const { view, row, edit, app, put, remove, store, timers, deltaStore } = board
  edit('project: "[[Atlas#2]]"')
  const legacy = mode === 'legacy'
  if (legacy) put(taskPath, store.get(taskPath)!.replace('taskId: original\n', ''))
  const content = store.get(taskPath)!
  await view.loadTasks()
  const inst = row()
  expect(inst.task.projectPath).toBe(literal)
  await view.startInstance(inst)
  const [timer] = JSON.parse(deltaStore.get(timers)!)
  expect(timer.taskId).toBe(legacy ? undefined : 'original')

  remove(app.vault.getAbstractFileByPath(literal) as TFile)
  remove(inst.task.file!)
  put(taskPath, content)
  const recreated = app.vault.getAbstractFileByPath(taskPath) as TFile
  expect(recreated).not.toBe(inst.task.file)
  if (mode === 'unindexed') omitCachedId(app, recreated)
  put('Tasks/Another.md', `---\ntags: [task]\ntarget_date: "${day}"\n---\n`)
  await view.reloadTasksAndRestore()
  expect(view.taskInstances.some(item => item.task.path === 'Tasks/Another.md')).toBe(true)
  const running = row()
  expect(running).not.toBe(inst)
  expect(running.task.file).toBe(recreated)
  expect(running.instanceId).toBe(timer.instanceId)
  const path = running.task.projectPath
  const results = await commentAndStop(board, running)
  expect({ path, results, note: store.get(shorter) }).toEqual({
    path: undefined, results: unlinkedRun(timer.instanceId, legacy), note: '# Project',
  })
})

test('the same link can refer to a heading in another vault, task path or task ID', async () => {
  const { app, plugin, project, remove, put, store } = await start('[[Atlas#2]]', literal)
  remove(project)
  const other = await start('[[Atlas#2]]', shorter)
  expect(other.inst.task.projectPath).toBe(shorter)
  const service = new RunningTasksService(plugin)
  const content = store.get(taskPath)!
  put('Tasks/Copy.md', content)
  expect((await service.resolveTaskDataFromPath('Tasks/Copy.md', 'original'))?.projectPath).toBe(shorter)
  expect((await service.resolveTaskDataFromPath(taskPath, 'original'))?.projectPath).toBeUndefined()
  const file = app.vault.getAbstractFileByPath(taskPath)
  put(taskPath, content.replace('taskId: original', 'taskId: other'))
  expect(app.vault.getAbstractFileByPath(taskPath)).toBe(file)
  expect((await service.resolveTaskDataFromPath(taskPath, 'other'))?.projectPath).toBe(shorter)
})

test('a changed link and an explicit unlink supersede the destination of a recreated task', async () => {
  const { inst, project, remove, put, setLink, load, view } = await start('[[Atlas#2]]', literal)
  remove(project)
  remove(inst.task.file!)
  put('Projects/New.md')
  setLink('[[New]]')
  const current = await load()
  expect(current.projectPath).toBe('Projects/New.md')
  await view.projectController.setProjectForTask(current, '')
  remove(current.file!)
  setLink('[[New]]')
  remove(view.app.vault.getAbstractFileByPath('Projects/New.md') as TFile)
  put('Projects/Sub/New.md')
  expect((await load()).projectPath).toBe('Projects/Sub/New.md')
})

test.each(['remeasure', 'existing duplicate'])('a completed row protects a new run from a deleted project (%s)', async mode => {
  const board = await dailyBoard(mode === 'remeasure' ? 'task' : 'duplicate')
  const { view, edit, row, app, remove, entries, store } = board
  const base = view.taskInstances.find(item => !item.isDuplicate)!
  await view.startInstance(base)
  jest.setSystemTime(new Date(2025, 8, 24, 10, 5))
  await view.stopInstance(base)
  await view.executionLogService.ensureReconciled()
  const previous = entries(base.instanceId)
  for (const entry of previous) {
    expect(entry).toMatchObject({ instanceId: base.instanceId, taskId: 'original', project_path: shorter, project: '[[Atlas]]' })
  }

  edit('project: "[[Atlas#2]]"')
  await view.loadTasks()
  const done = view.taskInstances.find(item => item.instanceId === base.instanceId)!
  expect(done.state).toBe('done')
  expect(done.task.projectPath).toBe(literal)
  jest.setSystemTime(new Date(2025, 8, 24, 10, 10))
  if (mode === 'remeasure') await view['duplicateAndStartInstance'](done)
  else await view.startInstance(row())
  const running = view.taskInstances.find(item => item.state === 'running')!
  expect(running.instanceId).not.toBe(base.instanceId)
  expect(running.task.projectPath).toBe(literal)
  remove(app.vault.getAbstractFileByPath(literal) as TFile)
  const results = await commentAndStop(board, running)
  expect(entries(base.instanceId)).toEqual(previous)
  expect({ results, note: store.get(shorter) }).toEqual({ results: unlinkedRun(running.instanceId), note: '# Project' })
})

test.each([
  ['task', false], ['task', true], ['routine', true], ['duplicate only', false],
] as const)('a fresh %s timer binds the body ID before the cache has it (reload %s)', async (kind, reload) => {
  const board = await dailyBoard(kind, true)
  const { view, row, app, remove, put, deltaStore, timers, store } = board
  omitCachedId(app, row().task.file)
  await view.loadTasks()
  const inst = row()
  await view.startInstance(inst)
  const [saved] = JSON.parse(deltaStore.get(timers)!)
  remove(inst.task.file!)
  put(taskPath, `---\ntags: [task]\ntaskId: replacement\ntarget_date: "${day}"\nproject: "[[Atlas#2]]"\n---\n`)
  if (reload) await view.reloadTasksAndRestore()
  // The replacement has a row of its own beside the timer.
  const running = view.taskInstances.find(item => item.state === 'running')!
  expect(running.instanceId).toBe(inst.instanceId)
  if (reload) {
    expect(view.taskInstances.filter(item => item !== running)).toEqual([
      expect.objectContaining({ state: 'idle', task: expect.objectContaining({ taskId: 'replacement', projectPath: literal }) }),
    ])
  }
  const results = await commentAndStop(board, running)
  expect({ id: saved.taskId, results, note: store.get(literal) }).toEqual({
    id: 'original', results: unlinkedRun(inst.instanceId), note: '# Project',
  })
})

test('a duplicate keeps its recorded ID when another task takes the original path', async () => {
  const board = await dailyBoard('duplicate')
  const { view, row, remove, put, deltaStore, timers, store } = board
  remove(row().task.file!)
  put(taskPath, `---\ntags: [task]\ntaskId: replacement\ntarget_date: "${day}"\nproject: "[[Atlas#2]]"\n---\n`)
  await view.loadTasks()
  const copy = row()
  await view.startInstance(copy)
  const [saved] = JSON.parse(deltaStore.get(timers)!)
  const results = await commentAndStop(board, copy)
  expect({ id: saved.taskId, results, note: store.get(literal) }).toEqual({
    id: 'original', results: unlinkedRun(copy.instanceId), note: '# Project',
  })
})

test('a stale cache cannot combine a previous project_path with a newly written link', async () => {
  const { row, edit, app, view, remove, logs } = await dailyBoard()
  const cached = { ...row().task.frontmatter, project_path: shorter }
  app.metadataCache.getFileCache = () => ({ frontmatter: cached })
  edit('project: "[[Atlas#2]]"')
  await view.loadTasks()
  const inst = row()
  expect(inst.task).toMatchObject({ project: '[[Atlas#2]]', projectPath: literal })
  expect(inst.task.frontmatter).not.toHaveProperty('project_path')
  expect(cached.project_path).toBe(shorter)
  await view.startInstance(inst)
  remove(app.vault.getAbstractFileByPath(literal) as TFile)
  await view.reloadTasksAndRestore()
  expect(row().task.projectPath).toBeUndefined()
  await view.stopInstance(row())
  await view.executionLogService.ensureReconciled()
  expect(logs()).toEqual([[null, null], [null, null]])
})

test('a failed first comment read cannot release a destination verified on the daily list', async () => {
  const { row, edit, app, view, remove, store } = await dailyBoard()
  edit('project: "[[Atlas#2]]"')
  await view.loadTasks()
  const inst = row()
  await view.startInstance(inst)
  remove(app.vault.getAbstractFileByPath(literal) as TFile)
  const read = app.vault.read
  const comment = (text: string) => view['syncRunningCommentToProject']({
    type: 'add', dateKey: day, comment: { instanceId: inst.instanceId, text, id: text, at: Date.now(), updatedAt: Date.now() },
  })
  app.vault.read = async file => {
    if (file.path === taskPath) throw new Error('unavailable')
    return read(file)
  }
  await comment('First')
  app.vault.read = read
  await comment('Second')
  expect(store.get(shorter)).toBe('# Project')
})

test('a daily list change, unlink and reselection intentionally reset the verified target', async () => {
  const { row, edit, app, view, remove, put } = await dailyBoard()
  for (const [fields, expected] of [
    ['project: "[[Atlas#2]]"', literal],
    ['project_path: Projects/Atlas.md', shorter],
    ['', undefined],
  ] as const) {
    edit(fields)
    await view.loadTasks()
    expect(row().task.projectPath).toBe(expected)
  }
  remove(app.vault.getAbstractFileByPath(shorter) as TFile)
  put('Projects/New/Atlas.md')
  edit('project: "[[Atlas]]"')
  await view.loadTasks()
  expect(row().task.projectPath).toBe('Projects/New/Atlas.md')
})

test.each([
  ['[[Atlas#2]]', 'Projects/Atlas#2.md'],
  ['[[Projects/Atlas#2|Choice]]', 'Projects/Atlas#2.md'],
  ['[[Atlas.md]]', 'Projects/Atlas.md.md'],
  ['[[Projects/Atlas.md]]', 'Projects/Atlas.md.md'],
  ['[[Atlas]]', 'Projects/Sub/Atlas.md'],
])('an unchanged %s cannot send comments or logs to a different note after deletion', async (link, path) => {
  const { inst, store, load, comment, finish, project, remove, put } = await start(link, path)
  expect(inst.task.projectPath).toBe(path)
  remove(project)
  if (!store.has(shorter)) put(shorter)
  await comment('Draft')
  const afterComment = inst.task.projectPath
  inst.task = await load()
  const afterReload = inst.task.projectPath
  const logs = await finish()
  expect({ afterComment, afterReload, content: store.get(shorter), logs }).toEqual({
    afterComment: undefined, afterReload: undefined, content: '# Project',
    logs: Array(2).fill([[null, null], [null, null]]),
  })
  if (path !== 'Projects/Sub/Atlas.md') {
    put(path)
    expect((await load()).projectPath).toBe(path)
  }
})

test('the same row stays unlinked across a comment, completion and another stop until the literal file returns', async () => {
  const path = 'Projects/Atlas#2.md'
  const { inst, store, comment, project, remove, view, logs, put } = await start('[[Atlas#2]]', path)
  remove(project)
  await comment('Draft')
  inst.state = 'done'
  inst.stopTime = new Date()
  await view.taskCompletionController['saveTaskComment'](inst, { comment: 'Published', focus: 3, energy: 4 })
  await view.executionLogService.ensureReconciled()
  const completed = logs()
  jest.setSystemTime(new Date(2025, 8, 24, 10, 1))
  await view.executionLogService.saveTaskLog(inst, 3600)
  await view.executionLogService.ensureReconciled()
  expect([completed, logs()]).toEqual(Array(2).fill([[null, null], [null, null]]))
  put(path)
  await view.taskCompletionController['saveTaskComment'](inst, { comment: 'New', focus: 3, energy: 4 })
  expect(store.get(path)).toContain('✓ New')
  expect(store.get(shorter)).toBe('# Project')
})

test.each(['[[#Projects/Atlas]]', '[[#Projects/Atlas|Choice]]', '[[#Projects/Atlas#Details|Choice]]'])('an actual folder in %s may start with #', async link => {
  const path = '#Projects/Atlas.md'
  const { inst, store, comment, finish } = await start(link, path, '#Projects')
  const initial = inst.task.projectPath
  await comment('Draft')
  const logs = await finish()
  const pair = ['[[Atlas]]', path]
  expect({ initial, logs }).toEqual({ initial: path, logs: Array(2).fill([pair, pair]) })
  expect(store.get(path)).toContain('Draft')
  expect(store.get(path)).toContain('✓ Published')
})

test.each(['Atlas#2', 'Atlas.md'])('deleting %s on the board unlinks only its own tasks', async name => {
  const { app, pathManager, fields, inst, put, project, store, comment } = await start(`[[${name}]]`, `Projects/${name}.md`)
  put('Tasks/Other.md', '---\nproject: "[[Atlas]]"\n---\n')
  expect(await confirmAndDeleteProject(app, pathManager, project, name)).toBe(true)
  await comment('Private')
  expect(fields(inst.task.file!)).not.toHaveProperty('project')
  expect(store.get(shorter)).toBe('# Project')
  expect(store.get('Tasks/Other.md')).toContain('[[Atlas]]')
})

test('deleting the shorter name on the board leaves the literal name intact', async () => {
  const { app, pathManager, fields, inst } = await start('[[Atlas#2]]', 'Projects/Atlas#2.md')
  const file = app.vault.getAbstractFileByPath(shorter) as TFile
  expect(await confirmAndDeleteProject(app, pathManager, file, 'Atlas')).toBe(true)
  expect(fields(inst.task.file!)).toMatchObject({ project: '[[Atlas#2]]' })
})

test('deleting a project cannot clear a task reassigned during confirmation', async () => {
  const { app, pathManager, project, put, setLink, fields, inst } = await start('[[Atlas]]', shorter)
  put('Projects/New.md')
  jest.mocked(showConfirmModal).mockImplementationOnce(async () => {
    setLink('[[New]]')
    return true
  })
  expect(await confirmAndDeleteProject(app, pathManager, project, 'Atlas')).toBe(true)
  expect(fields(inst.task.file!)).toMatchObject({ project: '[[New]]' })
})

test('deleting the literal name also clears the link before the metadata cache has indexed the task', async () => {
  const { app, pathManager, fields, inst, project } = await start('[[Atlas#2]]', 'Projects/Atlas#2.md')
  app.metadataCache.getFileCache = () => null
  expect(await confirmAndDeleteProject(app, pathManager, project, 'Atlas#2')).toBe(true)
  expect(fields(inst.task.file!)).not.toHaveProperty('project')
})

test('an explicit change, unlink, and picker reassignment can replace a missing destination', async () => {
  const { inst, project, remove, put, view, store, setLink, comment } = await start('[[Atlas]]', 'Projects/Sub/Atlas.md')
  remove(project)
  put(shorter)
  await comment('Private')
  await view.projectController.setProjectForTask(inst.task, shorter)
  await comment('Reassigned')
  await view.projectController.setProjectForTask(inst.task, '')
  await comment('Unlinked')
  put('Projects/New.md')
  setLink('[[New]]')
  await comment('Changed')
  expect(store.get(shorter)).not.toMatch(/Private|Unlinked|Changed/)
  expect(store.get(shorter)).toContain('Reassigned')
  expect(store.get('Projects/New.md')).toContain('Changed')
})

test('a reassignment read on reload is protected before the next comment', async () => {
  const { inst, load, remove, put, store, app, setLink, comment } = await start('[[Atlas]]', shorter)
  const path = 'Projects/Atlas#2.md'
  put(path)
  setLink('[[Atlas#2]]')
  inst.task = await load()
  expect(inst.task.projectPath).toBe(path)
  remove(app.vault.getAbstractFileByPath(path) as TFile)
  await comment('Private')
  expect(store.get(shorter)).toBe('# Project')
})

test('a known destination survives replacement of the task file with the same id and link', async () => {
  const { inst, project, store, remove, setLink, comment } = await start('[[Atlas#2]]', 'Projects/Atlas#2.md')
  remove(project)
  remove(inst.task.file!)
  setLink('[[Atlas#2]]')
  await comment('First')
  await comment('Second')
  expect(store.get(shorter)).toBe('# Project')
})

test.each([false, true])('moving the linked file between subfolders preserves the link (restored %s)', async restored => {
  const { app, project, move, remove, store, put, comment } = await start('[[Atlas]]', 'Projects/Sub/Atlas.md')
  if (restored) {
    remove(project)
    await comment('Missing')
    put(project.path)
    await comment('Restored')
  }
  const file = app.vault.getAbstractFileByPath(project.path) as TFile
  move(file)
  await comment('Transferred')
  expect(store.get(file.path)).toContain('Transferred')
})

test('a legacy task whose last YAML was removed drops its project on reload, even while the cache is stale', async () => {
  const { view, app, put, store } = await projectVault('[[Atlas]]', shorter)
  Object.assign(view, {
    currentDate: new Date(), renderTaskList: jest.fn(), startGlobalTimer: jest.fn(),
    restartTimerService: jest.fn(), stopTimers: jest.fn(), saveTaskOrders: jest.fn(), sortTaskInstancesByTimeOrder: jest.fn(),
  })
  Object.assign(view.plugin.dayStateService, { loadDay: async () => ({ duplicatedInstances: [] }) })
  // A legacy note: #task in the body, no task ID.
  put(taskPath, `---\ntarget_date: "${day}"\nproject: "[[Atlas]]"\n---\n#task\n`)
  const row = () => view.taskInstances.find(item => item.task.path === taskPath)!
  await view.loadTasks()
  expect(row().task.projectPath).toBe(shorter)

  // The project and with it the whole YAML block are removed; the cache has not caught up.
  const stale = { frontmatter: { target_date: day, project: '[[Atlas]]' } }
  const getCache = app.metadataCache.getFileCache
  app.metadataCache.getFileCache = file => (file.path === taskPath ? stale : getCache(file))
  store.set(taskPath, '#task\n')
  await view.loadTasks()
  expect(row().task.projectPath).toBeUndefined()
  expect(row().task.projectTitle).toBeUndefined()
})
