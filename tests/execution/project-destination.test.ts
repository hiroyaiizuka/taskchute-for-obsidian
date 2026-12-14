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
  const logs = () => {
    const lines = deltaStore.get('LOGS/inbox/device-alpha/2025-09.jsonl')!.trim().split('\n')
    const monthly = JSON.parse(store.get('LOGS/2025-09-tasks.json')!).taskExecutions[day]
    const project = (entry: TaskLogEntry) => [entry.project ?? null, entry.project_path ?? null]
    return [project(JSON.parse(lines.at(-1)!).payload), project(monthly[0])]
  }
  const project = abstractStore.get(destination) as TFile
  return { plugin, deltaStore, store, project, move, remove, put, setLink, view, app, pathManager, fields, logs }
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

async function dailyBoard(kind: 'task' | 'routine' | 'duplicate' | 'duplicate only' = 'task') {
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
        instanceId: 'copy', originalPath: taskPath, originalTaskId: 'original', scheduledTime: '11:00', reminderTime: '10:45',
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

test.each([
  ['task', false, false], ['task', true, false], ['routine', true, false],
  ['duplicate', true, false], ['duplicate only', true, false],
  ['task', false, true], ['task', true, true],
] as const)('a %s protects its edited project after play (reload %s, unindexed id %s)', async (kind, reload, unindexed) => {
  const { row, app, remove, edit, put, view, store, logs, timers, deltaStore } = await dailyBoard(kind)
  const file = row().task.file
  if (unindexed) {
    const getCache = app.metadataCache.getFileCache
    app.metadataCache.getFileCache = note => {
      const cache = getCache(note)
      if (note !== file || !cache?.frontmatter) return cache
      const frontmatter = { ...cache.frontmatter }
      delete frontmatter.taskId
      return { frontmatter }
    }
  }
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
  expect(record.taskId).toBe(unindexed ? undefined : 'original')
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
