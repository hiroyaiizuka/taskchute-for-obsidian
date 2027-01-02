import { Notice, TFile, TFolder } from 'obsidian'
import * as goalLinks from '@/features/goal/GoalLinks'
import { GoalPickerModal } from '@/features/goal/ui/GoalPickerModal'
import RecipeManagerModal from '@/features/recipe/modals/RecipeManagerModal'
import { RecipeSelectModal } from '@/features/recipe/modals/RecipeSelectModal'
import { ensureRequiredFolders, initializeServices } from '@/app/serviceFactory'
import * as notes from '@/services/observedRename'
import NavigationRoutineController from '@/ui/navigation/NavigationRoutineController'
import { getCurrentLocale } from '@/i18n'
import { setObsidianLanguage } from '@tests/utils/locale'
import type { DayStatePersistenceService } from '@/services/DayStatePersistenceService'
import type { PathService } from '@/services/PathService'
import { TaskIdManager } from '@/services/TaskIdManager'
import { parseFrontmatterFromContent } from '@/utils/taskFrontmatter'
import { matchesAiTaskBoardView } from '@/features/ai-task/services/BoardViewFilter'
import { AiRequestHandler } from '@/features/ai-task/uri/AiRequestHandler'
import { createAiRequestHost } from '@/features/ai-task/uri/aiRequestHost'
import { changeTaskTimer } from '@/features/core/services/changeTaskTimer'
import { isDetachedTimer, type RunningTaskRecord } from '@/features/core/services/RunningTasksService'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { stopTaskOfRun, type SessionTaskEndPlugin } from '@/features/goal/sessionTaskEnd'
import { readTaskCards } from '@/features/project/board/readTaskCards'
import { createRecipeProgressKeyForInstance } from '@/features/recipe/services/RecipeService'
import * as chooser from '@/ui/modals/ChooseFolderModal'
import { createFakeLicenseManager } from '@tests/features/license/fakeLicenseManager'
import { Obsidian, TASKS } from '@tests/features/ai-task/renamedNoteHarness'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'

/**
 * Obsidian's index (the metadata cache) can lag behind a note, and a synced timer can
 * arrive before the ID in its note. Neither says that the note is now another task.
 */

const PATH = `${TASKS}/Work.md`
const PROJECT = 'TaskChute/Project/Atlas.md'
const OTHER_PROJECT = 'TaskChute/Project/Other.md'
const LINK = '"[[TaskChute/Project/Atlas]]"'

/** The note of a timer cannot be given an ID, as when it is read-only. */
const refuseIds = () => jest.spyOn(TaskIdManager.prototype, 'ensureIdInNote').mockRejectedValue(new Error('EPERM'))
const ids = ['given', 'refused'] as const

type Views = { app: Obsidian; dispose: () => void }
const opened: Views[] = []

afterEach(() => {
  for (const { app, dispose } of opened.splice(0)) {
    app.closeViews()
    dispose()
  }
  jest.useRealTimers()
  jest.restoreAllMocks()
})

function noteText(id: string | undefined, more = `project: ${LINK}`): string {
  const today = '2026-12-16'
  return ['---', 'tags: [task]', `target_date: "${today}"`, ...(id ? [`taskId: ${id}`] : []), more, '---', '## Prompt', ''].join('\n')
}

async function board({ twoLogs = false, before, settings = {} }: {
  twoLogs?: boolean
  before?: (app: Obsidian) => void
  settings?: Partial<Obsidian['plugin']['settings']>
} = {}) {
  const app = new Obsidian()
  const log = twoLogs ? 'TaskChute/Logs' : 'TaskChute/Log'
  app.vault.put('TaskChute/Log/seed.json', '{}')
  if (twoLogs) app.vault.put('TaskChute/Logs/seed.json', '{}')
  app.vault.put(PROJECT, '# Atlas')
  app.vault.put(OTHER_PROJECT, '# Other')
  app.vault.put('TaskChute/Review/seed.md', '')
  app.vault.put(PATH, noteText('tc-A'))
  before?.(app)
  Object.assign(app.plugin.settings, settings)

  /** What the index says instead of the note: another ID, or none. */
  const lagging = new Map<string, string | undefined>()
  const unreadable = new Set<string>()
  const failing = new Set<string>()
  const { vault, metadataCache } = app.plugin.app
  const get = vault.getAbstractFileByPath.bind(vault)
  const folders = new Map<string, TFolder>()
  vault.getAbstractFileByPath = (path) => {
    const file = get(path)
    if (!file || file instanceof TFile) return file
    // Obsidian keeps one object for a folder and updates its children.
    const folder = Object.assign(folders.get(path) ?? (Object.create(TFolder.prototype) as TFolder), file)
    folders.set(path, folder)
    return folder
  }
  const read = vault.read.bind(vault)
  vault.read = async (file) => {
    if (failing.has(file.path)) throw new Error('EBUSY')
    if (unreadable.has(file.path)) return '---\ntags: [task\n---\n'
    return read(file)
  }
  const indexed = metadataCache.getFileCache.bind(metadataCache)
  metadataCache.getFileCache = (file) => {
    const found = indexed(file)
    if (!found?.frontmatter || !lagging.has(file.path)) return found
    return { ...found, frontmatter: { ...found.frontmatter, taskId: lagging.get(file.path) } }
  }
  // As in Obsidian, what is not changed stays as it was written.
  app.plugin.app.fileManager.processFrontMatter = async (file: TFile, change: (fields: Record<string, unknown>) => void) => {
    const entry = app.vault.files.get(file.path)
    if (!entry) throw new Error('ENOENT')
    const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(entry.text) ?? ['', '', entry.text]
    const fields: Record<string, unknown> = { ...parseFrontmatterFromContent(entry.text) }
    const old = { ...fields }
    change(fields)
    const kept = head.split('\n').filter((line) => line && fields[line.split(':')[0]] === old[line.split(':')[0]])
    const changed = Object.keys(fields).filter((key) => fields[key] !== old[key]).map((key) => `${key}: ${JSON.stringify(fields[key])}`)
    entry.text = ['---', ...kept, ...changed, '---', body].join('\n')
  }
  const made = new Map<string, number>()
  const stat = vault.adapter.stat.bind(vault.adapter)
  vault.adapter.stat = async (path) => {
    const found = await stat(path)
    return found && { ...found, ctime: made.get(path) ?? found.ctime }
  }
  metadataCache.getFirstLinkpathDest = (path) =>
    app.vault.files.get(path)?.file ?? app.vault.files.get(`${path}.md`)?.file ?? null
  metadataCache.fileToLinktext = (file) => file.path.replace(/\.md$/, '')

  const forgotten: Array<(file: TFile, cache: unknown) => void> = []
  metadataCache.on = ((name: string, listener: (typeof forgotten)[number]) => {
    if (name === 'deleted') forgotten.push(listener)
    return {}
  }) as unknown as typeof metadataCache.on
  notes.watchNoteIds(Object.assign(app.plugin, { registerEvent: () => undefined }) as unknown as Parameters<typeof notes.watchNoteIds>[0])

  Object.assign(app.plugin.app.workspace, { layoutReady: true })
  const services = await initializeServices(app.plugin as Parameters<typeof initializeServices>[0])
  Object.assign(app.plugin, services)
  opened.push({ app, dispose: () => services.pathManager.dispose() })
  if (twoLogs) jest.spyOn(chooser, 'showChooseFolderModal').mockResolvedValue('Logs')
  await ensureRequiredFolders(services.pathManager)

  const id = `${PATH}_${app.today}_base`
  const timers = `${log}/running-task.json`
  const json = (path: string) => JSON.parse(app.vault.files.get(path)?.text ?? '[]')
  const saveTimer = (taskId: string | undefined, more = {}) => app.vault.put(timers, JSON.stringify([{
    date: app.today, taskTitle: 'Work', taskPath: PATH, instanceId: id,
    startTime: new Date().toISOString(), ...(taskId ? { taskId } : {}), ...more,
  }]))
  const reload = async (view: TaskChuteView) => {
    await view.reloadTasksAndRestore()
    await flush()
  }
  const rows = (view: TaskChuteView) => view.taskInstances
    .filter((row) => row.task.path === PATH)
    .map((row) => [row.task.taskId, row.state, row.task.file ? 'note' : 'no note'])
    .sort((a, b) => String(a[1]).localeCompare(String(b[1])))
  const running = (view: TaskChuteView) => {
    const found = view.taskInstances.filter((row) => row.state === 'running')
    expect(found).toHaveLength(1)
    return found[0]
  }
  const stop = async (view: TaskChuteView) => {
    app.wait(10)
    await view['createTaskListRendererHost']().stopInstance(running(view))
    await flush()
    await view.executionLogService.ensureReconciled()
    return json(`${log}/${app.today.slice(0, 7)}-tasks.json`).taskExecutions[app.today]
  }
  const start = async () => {
    const view = await app.openView()
    await view.startInstance(app.row(PATH))
    await flush()
    return view
  }
  const text = (path = PATH) => app.vault.files.get(path)?.text
  /** As Obsidian does it: the index says what the note was, if it still knows. */
  const remove = (known = true, path = PATH) => {
    const entry = app.vault.files.get(path)
    if (!entry) throw new Error('No note')
    const cache = metadataCache.getFileCache(entry.file)
    app.vault.files.delete(path)
    for (const listener of forgotten) listener(entry.file, known ? cache : null)
  }
  return {
    app, id, lagging, unreadable, failing, pm: services.pathManager, saveTimer, reload, rows, running, stop, start, text, remove,
    timers: () => json(timers) as RunningTaskRecord[],
    runs: (day = app.today) => (json(`${log}/${app.today.slice(0, 7)}-tasks.json`).taskExecutions?.[day] ?? []) as Array<{
      taskId?: string; instanceId: string; durationSec: number
    }>,
    make: (taskId: string | undefined) => {
      app.wait(1)
      app.vault.put(PATH, noteText(taskId))
      made.set(PATH, Date.now())
    },
    /** The note goes away and another one takes its name. */
    replace: (taskId: string | undefined) => {
      remove()
      app.vault.put(PATH, noteText(taskId))
    },
  }
}

describe('a timer started before the upgrade', () => {
  const legacy = async () => {
    const b = await board({ before: app => {
      jest.spyOn(app.plugin.app.vault, 'on')
      app.vault.put(PATH, noteText(undefined, `project: ${LINK}\nai_task: true\nai_task_host: claude`))
    } })
    const { adapter } = b.app.plugin.app.vault
    adapter.process = async (path, change) => {
      const next = change(await adapter.read(path))
      await adapter.write(path, next)
      return next
    }
    b.saveTimer(undefined, { isRoutine: false })
    return b
  }

  const createEvent = (b: Board, ready: boolean) => {
    const { vault, workspace } = b.app.plugin.app
    const calls = jest.mocked(vault.on).mock.calls as unknown as [string, (file: TFile) => void][]
    const create = calls.find(([event]) => event === 'create')![1]
    Object.assign(workspace, { layoutReady: ready })
    create(b.app.vault.files.get(PATH)!.file)
    Object.assign(workspace, { layoutReady: true })
  }

  test('the vault reports an existing note as created before layout is ready', async () => {
    const b = await legacy()
    b.app.wait(1)
    createEvent(b, false)
    await new TaskIdManager(b.app.plugin).ensureAllTaskIds()
    const view = await b.app.openView()
    expect(b.rows(view)).toEqual([[expect.any(String), 'running', 'note']])
    expect(b.timers()[0].taskId).toBe(b.running(view).task.taskId)
    expect(await b.stop(view)).toEqual([expect.objectContaining({ project_path: PROJECT })])
  })

  test.each(['before', 'after'])('a rename reported %s assignment completes keeps earlier runs with the note', async when => {
    const b = await legacy()
    const day = '2026-12-15'
    const moved = `${TASKS}/Moved.md`
    b.app.vault.put('TaskChute/Log/2026-12-tasks.json', JSON.stringify({ taskExecutions: { [day]: [{
      taskPath: PATH, taskTitle: 'Work', instanceId: 'past', startTime: '07:00:00', stopTime: '07:10:00', durationSec: 600,
    }] } }))
    const open = when === 'before' ? await b.app.openView() : undefined
    const manager = b.app.plugin.app.fileManager
    const write = manager.processFrontMatter.bind(manager)
    jest.spyOn(manager, 'processFrontMatter').mockImplementationOnce(async (file, change) => {
      await write(file, change)
      await b.app.vault.rename(PATH, moved)
    })
    await new TaskIdManager(b.app.plugin).ensureAllTaskIds()
    const view = open ?? await b.app.openView()
    if (!open) await view['handleFileRename'](b.app.vault.files.get(moved)!.file, PATH)
    await settled(view)
    expect(b.runs(day)).toEqual([expect.objectContaining({ taskPath: moved })])
    const id = parseFrontmatterFromContent(b.text(moved)!)?.taskId
    expect(id).toEqual(expect.any(String))
    expect(b.timers()).toEqual([expect.objectContaining({ taskPath: moved, taskId: id })])
  })

  const changedAfterStart = (b: Board, ...changed: string[]) => {
    const { adapter } = b.app.plugin.app.vault
    const stat = adapter.stat.bind(adapter)
    jest.spyOn(adapter, 'stat').mockImplementation(async path => {
      const original = await stat(path)
      return original && changed.includes(path) ? { ...original, mtime: Date.now() } : original
    })
  }

  test('editing the running note before upgrading keeps one linked row', async () => {
    const b = await legacy()
    b.app.wait(1)
    b.app.vault.put(PATH, b.text() + 'Meeting notes\n')
    changedAfterStart(b, PATH, '/')
    await new TaskIdManager(b.app.plugin).ensureAllTaskIds()
    const view = await b.app.openView()
    expect(b.rows(view)).toEqual([[expect.any(String), 'running', 'note']])
    expect(b.timers()[0].taskId).toBe(b.running(view).task.taskId)
    expect(b.text()).toContain('Meeting notes')
  })

  test.each([['Current', TASKS], ['Task', 'TaskChute']])(
    'replacing the %s folder while closed leaves the timer off the backup note', async (_, parent) => {
      const b = await legacy()
      const taskPath = `${TASKS}/Current/Notes/Work.md`
      b.saveTimer(undefined, { taskPath, instanceId: `${taskPath}_${b.app.today}_base`, isRoutine: false })
      b.app.wait(1)
      b.app.vault.put(taskPath, noteText(undefined, 'project: "[[TaskChute/Project/Other]]"'))
      changedAfterStart(b, parent)
      await new TaskIdManager(b.app.plugin).ensureAllTaskIds()
      expect(parseFrontmatterFromContent(b.text(taskPath)!)?.taskId).toEqual(expect.any(String))
      expect(b.timers()[0].taskId).toBeUndefined()
    })

  test.each(['Other/Task', '/'])('a note in %s shares no top-level folder with the timer', async folder => {
    const b = await legacy()
    const taskPath = folder === '/' ? 'Work.md' : `${folder}/Work.md`
    const file = b.app.vault.put(taskPath, noteText(undefined))
    if (folder === '/') {
      Object.assign(b.app.plugin.app.vault, { getRoot: () => Object.assign(new TFolder(), { path: '/', children: [file] }) })
    }
    const peek = b.pm.peekGroupFolderPath.bind(b.pm)
    jest.spyOn(b.pm, 'peekGroupFolderPath').mockImplementation(kind => kind === 'task' ? folder : peek(kind))
    b.saveTimer(undefined, { taskPath, instanceId: `${taskPath}_${b.app.today}_base`, isRoutine: false })
    await new TaskIdManager(b.app.plugin).ensureAllTaskIds()
    expect(parseFrontmatterFromContent(b.text(taskPath)!)?.taskId).toEqual(expect.any(String))
    expect(b.timers()[0].taskId).toBeUndefined()
  })

  test.each(['create after layout', 'later folder change', 'different routine'])(
    'an older replacement is kept separate on evidence of a %s', async when => {
      const b = await legacy()
      b.app.wait(1)
      b.app.vault.files.delete(PATH)
      b.app.vault.put(PATH, noteText(undefined, `isRoutine: ${when === 'different routine'}`))
      if (when === 'create after layout') createEvent(b, true)
      if (when === 'later folder change') changedAfterStart(b, TASKS)
      await new TaskIdManager(b.app.plugin).ensureAllTaskIds()
      expect(b.timers()[0].taskId).toBeUndefined()
      const view = await b.app.openView()
      expect(b.running(view).task.file).toBeNull()
    })

  // The folder then looks the same as after a replacement of the running note.
  test.each([
    ['tc-A', [['tc-A', 'running', 'note']]],
    [undefined, [[expect.any(String), 'idle', 'note'], [undefined, 'running', 'no note']]],
  ])('another note added after the start leaves the timer running, which had the ID %s, and it is logged once', async (id, shown) => {
    const b = await legacy()
    b.app.vault.put(PATH, noteText(id))
    b.saveTimer(id, { isRoutine: false })
    const [{ startTime }] = b.timers()
    b.app.wait(1)
    b.app.vault.put(`${TASKS}/Added.md`, noteText(undefined))
    changedAfterStart(b, TASKS)
    await new TaskIdManager(b.app.plugin).ensureAllTaskIds()

    const view = await b.app.openView()

    expect(b.rows(view)).toEqual(shown)
    expect(b.running(view).startTime?.toISOString()).toBe(startTime)
    expect(b.running(view).task.name).toBe('Work')
    expect(matchesAiTaskBoardView(b.running(view), 'human')).toBe(true)
    expect(await b.stop(view)).toEqual([expect.objectContaining({ taskPath: PATH, durationSec: 11 * 60 })])
    expect(b.timers()).toEqual([])
  })

  test('the startup ID keeps one running row through a rename and stop', async () => {
    const b = await legacy()
    await new TaskIdManager(b.app.plugin).ensureAllTaskIds()
    const id = parseFrontmatterFromContent(b.text()!)?.taskId
    expect(id).toEqual(expect.any(String))
    const view = await b.app.openView()
    expect(b.rows(view)).toEqual([[id, 'running', 'note']])
    expect(b.running(view).task.projectPath).toBe(PROJECT)
    expect(matchesAiTaskBoardView(b.running(view), 'ai')).toBe(true)
    const moved = `${TASKS}/Moved.md`
    await b.app.vault.rename(PATH, moved)
    await b.reload(view)
    expect(b.running(view).task.path).toBe(moved)
    expect(await b.stop(view)).toEqual([expect.objectContaining({ taskPath: moved, taskId: id, project_path: PROJECT })])
    expect(b.timers()).toEqual([])
    await b.reload(view)
    expect(matchesAiTaskBoardView(b.app.row(moved, view), 'ai')).toBe(true)
  })

  test('earlier unnumbered runs keep their project and AI board', async () => {
    const b = await legacy()
    const day = '2026-12-15'
    b.app.vault.put('TaskChute/Log/2026-12-tasks.json', JSON.stringify({ taskExecutions: { [day]: [{
      taskPath: PATH, taskTitle: 'Work', instanceId: 'past', startTime: '07:00:00', stopTime: '07:10:00', durationSec: 600,
    }] } }))
    await new TaskIdManager(b.app.plugin).ensureAllTaskIds()
    await b.app.openView()
    const past = await b.app.openView(new Date(2026, 11, 15, 10))
    const done = past.taskInstances.find(row => row.state === 'done')!
    expect(done.task.projectPath).toBe(PROJECT)
    expect(matchesAiTaskBoardView(done, 'ai')).toBe(true)
    expect(b.runs(day)[0].taskId).toBeUndefined()
  })

  test('two timers on the same note keep their own starts and the same new ID', async () => {
    const b = await legacy()
    const [first] = b.timers()
    const second = { ...first, instanceId: 'copy', startTime: new Date(Date.now() - 60000).toISOString() }
    b.app.vault.put('TaskChute/Log/running-task.json', JSON.stringify([first, second]))
    await new TaskIdManager(b.app.plugin).ensureAllTaskIds()
    const id = parseFrontmatterFromContent(b.text()!)?.taskId
    expect(id).toEqual(expect.any(String))
    expect(b.timers()).toEqual([{ ...first, taskId: id }, { ...second, taskId: id }])
  })

  test('a view reading the timer during assignment can still stop it after reload', async () => {
    const b = await legacy()
    const view = await b.app.openView()
    const manager = b.app.plugin.app.fileManager
    const write = manager.processFrontMatter.bind(manager)
    jest.spyOn(manager, 'processFrontMatter').mockImplementationOnce(async (file, change) => {
      await write(file, change)
      await b.reload(view)
    })
    await new TaskIdManager(b.app.plugin).ensureAllTaskIds()
    await b.reload(view)
    expect(b.rows(view)).toEqual([[expect.any(String), 'running', 'note']])
    expect(await b.stop(view)).toEqual([expect.objectContaining({ project_path: PROJECT })])
  })

  test('a timer replaced during assignment stays untouched', async () => {
    const b = await legacy()
    const manager = b.app.plugin.app.fileManager
    const write = manager.processFrontMatter.bind(manager)
    const newer = { ...b.timers()[0], startTime: new Date(Date.now() + 60000).toISOString() }
    jest.spyOn(manager, 'processFrontMatter').mockImplementationOnce(async (file, change) => {
      await write(file, change)
      b.saveTimer(undefined, newer)
    })
    await new TaskIdManager(b.app.plugin).ensureAllTaskIds()
    expect(b.timers()).toEqual([newer])
  })

  test.each(['numbered', 'newer', 'observed deletion', 'during assignment'])('the replacement cannot inherit the timer (%s)', async when => {
    const b = await legacy()
    if (when === 'numbered') b.replace('tc-B')
    if (when === 'observed deletion') b.replace(undefined)
    if (when === 'newer') {
      b.app.vault.files.delete(PATH)
      b.make(undefined)
    }
    if (when === 'during assignment') {
      const manager = b.app.plugin.app.fileManager
      const write = manager.processFrontMatter.bind(manager)
      jest.spyOn(manager, 'processFrontMatter').mockImplementationOnce(async (file, change) => {
        await write(file, change)
        b.replace(undefined)
      })
    }
    await new TaskIdManager(b.app.plugin).ensureAllTaskIds()
    const view = await b.app.openView()
    expect(b.running(view).task.file).toBeNull()
    expect(b.running(view).task.projectPath).toBeUndefined()
    expect(b.timers()[0].noteId).toBeUndefined()
    expect(b.timers()[0].taskId).toBeUndefined()
  })
})

test('a legacy timer stays visible on the AI board without taking control of the note or its new timer', async () => {
  const b = await board({ before: app => { app.aiTask('Work', 'tc-A') } })
  const yesterday = new Date(2026, 11, 15, 10)
  const day = '2026-12-15'
  b.saveTimer(undefined, { date: day, instanceId: 'old', startTime: yesterday.toISOString() })
  const current = { taskPath: PATH, taskTitle: 'Work', date: b.app.today, instanceId: b.id, taskId: 'tc-A', startTime: new Date().toISOString() }
  b.app.vault.put('TaskChute/Log/running-task.json', JSON.stringify([...b.timers(), current]))
  const first = await b.app.openView(yesterday)
  const second = await b.app.openView(yesterday)
  await b.reload(second)
  const old = b.running(second)
  expect(isDetachedTimer(old)).toBe(true)
  expect(old.task.file).toBeNull()
  expect(old.task.frontmatter).toEqual({})
  // On one board only, so it is not counted among the tasks of the other.
  const boards = (['human', 'ai', 'mixed'] as const).map(shown => second.taskInstances.filter(row => matchesAiTaskBoardView(row, shown) && row === old).length)
  expect(boards).toEqual([0, 1, 1])
  await second['createTaskListRendererHost']().stopInstance(old)
  await settled(second)
  expect(old.state).toBe('done')
  expect(b.runs(day)).toEqual([expect.objectContaining({ instanceId: 'old' })])
  expect(b.timers()).toEqual([current])
  expect(matchesAiTaskBoardView(b.running(first), 'ai')).toBe(true)
  expect(matchesAiTaskBoardView(old, 'ai')).toBe(true)
})

test.each(['disable', 'close'])('a boundary move interrupted by %s is saved on the next open', async action => {
  const b = await board({ before: app => app.vault.put(PATH, noteText('tc-A', 'scheduled_time: "07:00"')) })
  const file = 'TaskChute/Log/2026-12-state.json'
  const view = await b.app.openView()
  const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  const save = jest.spyOn(view, 'saveTaskOrders')
  const before = b.text(file)
  const restore = view.restoreRunningTaskState.bind(view)
  jest.spyOn(view, 'restoreRunningTaskState').mockImplementationOnce(async () => {
    await restore()
    if (action === 'disable') b.pm.dispose()
    else await TaskChuteView.prototype.onClose.call(view)
  })
  await view.reloadTasksAndRestore({ runBoundaryCheck: true })
  const after = b.text(file)
  const interrupted = b.app.row(PATH, view).slotKey
  const scheduled = view.boundaryCheckTimeout

  if (action === 'disable') {
    await TaskChuteView.prototype.onClose.call(view)
    const services = await initializeServices(b.app.plugin as Parameters<typeof initializeServices>[0])
    Object.assign(b.app.plugin, services)
    opened.push({ app: b.app, dispose: () => services.pathManager.dispose() })
    await ensureRequiredFolders(services.pathManager)
  }
  const next = await b.app.openView()
  await next.reloadTasksAndRestore({ runBoundaryCheck: true })
  const stored = JSON.parse(b.text(file) ?? '{}').days[b.app.today]
  expect(stored.slotOverrides['tc-A']).toBe('8:00-12:00')
  expect(stored.orders).toEqual({ 'tc-A::8:00-12:00': 100 })
  await b.reload(next)
  expect(b.app.row(PATH, next).slotKey).toBe('8:00-12:00')
  expect(errors).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  expect(after).toBe(before)
  expect(interrupted).toBe('0:00-8:00')
  expect(scheduled).toBeNull()
})

type Board = Awaited<ReturnType<typeof board>>

const settled = async (view: TaskChuteView) => {
  await flush()
  await view.executionLogService.ensureReconciled()
}
const deleteDone = async (view: TaskChuteView) => {
  const done = view.taskInstances.find((row) => row.state === 'done')
  if (!done) throw new Error('No finished row')
  await view['deleteTask'](done)
  await settled(view)
}
/** The new note is there on every load, can be timed, and its run is logged as its own. */
const usable = async (b: Board, view: TaskChuteView, id?: string) => {
  const own = () => view.taskInstances.filter((row) => row.task.file && row.task.path === PATH)
  for (let load = 0; load < 2; load++) {
    await b.reload(view)
    expect(own()).toEqual([expect.objectContaining({ state: 'idle' })])
  }
  const { instanceId } = own()[0]
  await view.startInstance(own()[0])
  await settled(view)
  await b.reload(view)
  expect(own()).toEqual([expect.objectContaining({ state: 'running', instanceId })])
  const noteId = id ?? b.timers().find(timer => timer.instanceId === instanceId)?.noteId
  const runs = await b.stop(view)
  expect(runs).toContainEqual(expect.objectContaining({ instanceId, durationSec: 600 }))
  expect(runs.find((run: { instanceId: string }) => run.instanceId === instanceId).taskId).toBe(noteId)
  await b.reload(view)
  expect(own()).toEqual([expect.objectContaining({ state: 'done', instanceId })])
  expect(b.text()).toContain('tags: [task]')
}

const attached = [['tc-A', 'running', 'note']]
const separated = [['tc-B', 'idle', 'note'], ['tc-A', 'running', 'no note']]
/** The index still has the ID of before, or has none yet. */
const lags = [['an old ID', 'tc-old'], ['no ID', undefined]] as const

// An up-to-date index is the control.
describe.each([...lags, ['the right ID', 'tc-A']] as const)('while the index has %s for the note of a running task', (_name, stale) => {
  test('a reload keeps the task as one row with its note, and the run is logged once', async () => {
    const { app, lagging, start, reload, rows, stop } = await board()
    const view = await start()
    lagging.set(PATH, stale)
    await reload(view)
    expect(rows(view)).toEqual(attached)
    lagging.clear()
    await reload(view)
    expect(rows(view)).toEqual(attached)
    app.closeViews()
    const again = await app.openView()
    expect(rows(again)).toEqual(attached)
    expect(await stop(again)).toEqual([
      expect.objectContaining({ taskId: 'tc-A', durationSec: 600, project_path: PROJECT }),
    ])
    await reload(again)
    expect(rows(again)).toEqual([['tc-A', 'done', 'note']])
  })

  test('a running copy keeps its scheduled time and reminder', async () => {
    const { app, lagging, reload, running } = await board()
    const view = await app.openView()
    const copy = (await view['duplicateInstance'](app.row(PATH), true, undefined, {
      scheduledTime: '12:30', reminderTime: '12:15',
    })) as ReturnType<typeof running>
    await view.startInstance(copy)
    await flush()
    const times = { scheduledTime: '12:30', reminder_time: '12:15' }
    for (const lag of [true, false]) {
      if (lag) lagging.set(PATH, stale)
      else lagging.clear()
      await reload(view)
      expect(view.taskInstances).toHaveLength(2)
      expect(running(view)).toMatchObject({ instanceId: copy.instanceId, task: { taskId: 'tc-A', ...times } })
      expect(running(view).task.file?.path).toBe(PATH)
    }
  })

  test('a change of project is saved in the note', async () => {
    const { lagging, start, reload, running, text } = await board()
    const view = await start()
    lagging.set(PATH, stale)
    await reload(view)
    await view.projectController.setProjectForTask(running(view).task, OTHER_PROJECT)
    expect(text()).toContain('Other')
    expect(text()).not.toContain('Atlas')
    expect(text()).toContain('tc-A')
  })

  test('the running row can be deleted', async () => {
    const { lagging, start, reload, rows, running, timers } = await board()
    const view = await start()
    lagging.set(PATH, stale)
    await reload(view)
    await view['deleteTask'](running(view))
    await flush()
    expect(timers()).toEqual([])
    await reload(view)
    expect(rows(view)).toEqual([])
  })

  test('a rename takes the timer along', async () => {
    const { app, lagging, start, running, timers } = await board()
    const view = await start()
    const renamed = `${TASKS}/Renamed.md`
    lagging.set(PATH, stale)
    lagging.set(renamed, stale)
    await app.vault.rename(PATH, renamed)
    expect(timers()).toEqual([expect.objectContaining({ taskId: 'tc-A', taskPath: renamed })])
    expect(view.taskInstances).toHaveLength(1)
    expect(running(view).task).toMatchObject({ taskId: 'tc-A', path: renamed })
    expect(running(view).task.file).toBeInstanceOf(TFile)
  })

  test('the project board shows the timer, and reading it separates nothing', async () => {
    const { app, lagging, start, reload, rows } = await board()
    const view = await start()
    lagging.set(PATH, stale)
    const cards = await readTaskCards(app.plugin, view.executionLogService, PROJECT, new Date())
    expect(cards.map((card) => card.column)).toEqual(['running'])
    lagging.clear()
    await reload(view)
    expect(rows(view)).toEqual(attached)
  })

  test('a finished run keeps its note', async () => {
    const { lagging, start, stop, reload, rows } = await board()
    const view = await start()
    await stop(view)
    lagging.set(PATH, stale)
    await reload(view)
    expect(rows(view)).toEqual([['tc-A', 'done', 'note']])
  })
})

test('a timer started before its ID is indexed is found on screen', async () => {
  const { app, lagging } = await board()
  lagging.set(PATH, undefined)
  const view = await app.openView()
  await view.startInstance(app.row(PATH))
  await flush()
  expect(view.hasRunningTimerOnScreen(PATH)).toBe(true)
  await view.stopTaskTimersForRequest(PATH)
  expect(view.hasRunningTimerOnScreen(PATH)).toBe(false)
})

describe('when the ID reaches the note after its timer', () => {
  test('a timer synced first waits in one row, then has its note back', async () => {
    const { app, saveTimer, reload, rows, running, timers, text } = await board({
      before: (app) => app.vault.put(PATH, noteText(undefined)),
    })
    const view = await app.openView()
    saveTimer('tc-A')
    await reload(view)
    expect(rows(view)).toEqual([['tc-A', 'running', 'no note']])
    const before = text()
    await view.projectController.setProjectForTask(running(view).task, OTHER_PROJECT)
    expect(text()).toBe(before)

    app.vault.put(PATH, noteText('tc-A'))
    await reload(view)
    expect(rows(view)).toEqual(attached)
    await view['deleteTask'](running(view))
    await flush()
    expect(timers()).toEqual([])
  })

  test('a task that comes back to its name has its timer back', async () => {
    const { start, replace, reload, rows } = await board()
    const view = await start()
    replace('tc-B')
    await reload(view)
    expect(rows(view)).toEqual(separated)
    replace('tc-A')
    await reload(view)
    expect(rows(view)).toEqual(attached)
  })
})

describe.each(lags)('while the note cannot be read and the index has %s', (_name, stale) => {
  test('nothing is decided or written, and the right note has its timer back', async () => {
    const { lagging, unreadable, start, reload, rows, running, text } = await board()
    const view = await start()
    lagging.set(PATH, stale)
    unreadable.add(PATH)
    for (let load = 0; load < 2; load++) {
      await reload(view)
      expect(rows(view)).toEqual([['tc-A', 'running', 'no note']])
    }
    const before = text()
    await view.projectController.setProjectForTask(running(view).task, OTHER_PROJECT)
    expect(text()).toBe(before)

    unreadable.clear()
    await reload(view)
    expect(rows(view)).toEqual(attached)
  })

  test('another note under the name gets neither the run nor a project, and is a row of its own once read', async () => {
    const { lagging, unreadable, start, replace, reload, rows, running, text } = await board()
    const view = await start()
    replace('tc-B')
    lagging.set(PATH, stale)
    unreadable.add(PATH)
    await reload(view)
    const before = text()
    expect(isDetachedTimer(running(view))).toBe(true)
    await view.projectController.setProjectForTask(running(view).task, OTHER_PROJECT)
    expect(text()).toBe(before)

    unreadable.clear()
    await reload(view)
    lagging.clear()
    await reload(view)
    expect(rows(view)).toEqual(separated)
  })

  test('a timer stopped meanwhile is logged for its own task only', async () => {
    const { lagging, unreadable, start, replace, reload, stop, rows, text } = await board()
    const view = await start()
    replace('tc-B')
    lagging.set(PATH, stale)
    unreadable.add(PATH)
    await reload(view)
    const before = text()
    const [run, ...others] = await stop(view)
    expect(others).toEqual([])
    expect(run).toMatchObject({ taskId: 'tc-A', taskTitle: 'Work', durationSec: 600 })
    expect(run.project_path ?? null).toBeNull()
    expect(text()).toBe(before)

    unreadable.clear()
    lagging.clear()
    await reload(view)
    expect(rows(view)).toEqual([['tc-A', 'done', 'no note'], ['tc-B', 'idle', 'note']])
  })

  test('a rename loses no timer', async () => {
    const { app, lagging, unreadable, start, reload, running } = await board()
    const view = await start()
    const renamed = `${TASKS}/Renamed.md`
    for (const path of [PATH, renamed]) {
      lagging.set(path, stale)
      unreadable.add(path)
    }
    await app.vault.rename(PATH, renamed)
    expect(running(view).task).toMatchObject({ taskId: 'tc-A', file: null })

    unreadable.clear()
    lagging.clear()
    await reload(view)
    expect(view.taskInstances).toHaveLength(1)
    expect(running(view).task).toMatchObject({ taskId: 'tc-A', path: renamed })
    expect(running(view).task.file).toBeInstanceOf(TFile)
  })
})

test('a read that fails decides nothing either', async () => {
  const { lagging, failing, start, reload, rows } = await board()
  const view = await start()
  lagging.set(PATH, undefined)
  failing.add(PATH)
  await reload(view)
  expect(rows(view)).toEqual([['tc-A', 'running', 'no note']])
  failing.clear()
  await reload(view)
  expect(rows(view)).toEqual(attached)
})

test.each(['the ID', 'the ID, then a new name', 'a new name, then the ID'])(
  'a timer started before its note had an ID keeps the note, which gets %s', async (order) => {
    const { app, id, start, reload, running, stop } = await board({ before: (o) => o.vault.put(PATH, noteText(undefined)) })
    const view = await start()
    const path = order === 'the ID' ? PATH : `${TASKS}/Renamed.md`
    if (order.startsWith('the ID')) app.vault.put(PATH, noteText('tc-A'))
    if (path !== PATH) await app.vault.rename(PATH, path)
    if (order.startsWith('a new name')) app.vault.put(path, noteText('tc-A'))
    await flush()
    await reload(view)
    expect(view.taskInstances.map((row) => [row.task.path, row.task.taskId, row.state, row.task.file?.path]))
      .toEqual([[path, 'tc-A', 'running', path]])
    expect(isDetachedTimer(running(view))).toBe(false)
    expect(await stop(view)).toEqual([expect.objectContaining({ instanceId: id, taskPath: path })])
  })

test.each(ids)('a timer started before its note had an ID is not taken by another note under the name (ID %s)', async (how) => {
  if (how === 'refused') refuseIds()
  const { start, replace, reload, rows, timers } = await board({ before: (o) => o.vault.put(PATH, noteText(undefined)) })
  const view = await start()
  const { noteId } = timers()[0]
  expect(noteId).toEqual(how === 'given' ? expect.any(String) : undefined)
  replace('tc-B')
  await reload(view)
  expect(rows(view)).toEqual([['tc-B', 'idle', 'note'], [noteId, 'running', 'no note']])
})

describe('what stays apart', () => {
  test('another note under the name of a running task, also after the index and the view are renewed', async () => {
    const { app, start, replace, reload, rows, running, stop, text } = await board()
    const view = await start()
    replace('tc-B')
    const before = text()
    await reload(view)
    expect(rows(view)).toEqual(separated)
    app.closeViews()
    const again = await app.openView()
    expect(rows(again)).toEqual(separated)
    await again.projectController.setProjectForTask(running(again).task, OTHER_PROJECT)
    const [run] = await stop(again)
    expect(run).toMatchObject({ taskId: 'tc-A' })
    expect(run.project_path ?? null).toBeNull()
    expect(text()).toBe(before)
    await reload(again)
    expect(rows(again)).toEqual([['tc-A', 'done', 'no note'], ['tc-B', 'idle', 'note']])
  })

  const COPY = `${TASKS}/Copy.md`
  const twoNotes = async (copyId: string | undefined, prepare: (b: Awaited<ReturnType<typeof board>>) => void = () => undefined) => {
    const b = await board({ twoLogs: true, before: (app) => app.vault.put(COPY, noteText(copyId, 'title: Copy')) })
    b.saveTimer('tc-A')
    prepare(b)
    await b.pm.requireGroupFolderPath('log')
    return { ...b, view: await b.app.openView() }
  }

  test('the timer and both notes when two notes have its ID', async () => {
    const { view, rows, reload, running, text } = await twoNotes('tc-A')
    const before = text()
    for (let load = 0; load < 2; load++) {
      await reload(view)
      expect(rows(view)).toEqual([['tc-A', 'idle', 'note'], ['tc-A', 'running', 'no note']])
      await view.projectController.setProjectForTask(running(view).task, OTHER_PROJECT)
      expect(text()).toBe(before)
    }
  })

  test('nothing when only the index still has one ID for two notes', async () => {
    const { view, rows } = await twoNotes('tc-C', ({ lagging }) => lagging.set(COPY, 'tc-A'))
    expect(rows(view)).toEqual(attached)
  })

  test.each([['tc-A', false], ['tc-C', true]])(
    'the timer until a second note that could not be read turns out to have the ID %s', async (copyId, linked) => {
      const { view, rows, reload, lagging, unreadable } = await twoNotes(copyId, (b) => {
        b.lagging.set(COPY, 'tc-A')
        b.unreadable.add(COPY)
      })
      expect(rows(view)).toContainEqual(['tc-A', 'running', 'no note'])
      unreadable.clear()
      lagging.clear()
      await reload(view)
      if (linked) expect(rows(view)).toEqual(attached)
      else expect(rows(view)).toEqual([['tc-A', 'idle', 'note'], ['tc-A', 'running', 'no note']])
    },
  )
})

describe('when a note without an ID takes the name of a task', () => {
  const idless = [undefined, 'idle', 'note']

  test('it has a row of its own beside the timer, and outlives the finished run', async () => {
    const b = await board()
    const view = await b.start()
    b.replace(undefined)
    await b.reload(view)
    expect(b.rows(view)).toEqual([idless, ['tc-A', 'running', 'no note']])
    expect(await b.stop(view)).toEqual([expect.objectContaining({ taskId: 'tc-A', durationSec: 600 })])
    await b.reload(view)
    expect(b.rows(view)).toEqual([['tc-A', 'done', 'no note'], idless])
    await deleteDone(view)
    await b.reload(view)
    // The name is in dispute, so the deletion is refused and the run stays.
    expect(b.rows(view)).toEqual([['tc-A', 'done', 'no note'], idless])
    expect(b.runs()).toEqual([expect.objectContaining({ taskId: 'tc-A' })])
    await usable(b, view)
  })

  test('it has a row of its own also when Obsidian does not say what the old note was', async () => {
    const b = await board()
    const view = await b.start()
    b.remove(false)
    b.app.vault.put(PATH, noteText(undefined))
    await b.reload(view)
    expect(b.rows(view)).toEqual([idless, ['tc-A', 'running', 'no note']])
  })

  test('the index that still has the old ID changes nothing', async () => {
    const b = await board()
    const view = await b.start()
    b.replace(undefined)
    b.lagging.set(PATH, 'tc-A')
    await b.reload(view)
    expect(b.rows(view)).toContainEqual(['tc-A', 'running', 'no note'])
    expect(view.taskInstances.filter((row) => row.task.file)).toHaveLength(1)
  })

  test.each(['deleted', 'renamed'])('also when the old note was %s while no view was open', async (how) => {
    const b = await board()
    b.saveTimer('tc-A')
    if (how === 'deleted') b.remove()
    else await b.app.vault.rename(PATH, `${TASKS}/Elsewhere.md`)
    b.app.vault.put(PATH, noteText(undefined))
    expect(b.rows(await b.app.openView())).toEqual([idless, ['tc-A', 'running', 'no note']])
  })

  test('the note that comes back with its ID has its timer back', async () => {
    const b = await board()
    const view = await b.start()
    b.replace(undefined)
    await b.reload(view)
    expect(b.rows(view)).toHaveLength(2)
    b.app.vault.put(PATH, noteText('tc-A'))
    await b.reload(view)
    expect(b.rows(view)).toEqual(attached)
    expect(await b.stop(view)).toHaveLength(1)
  })
})

describe.each(([
  ['tc-A', 'tc-B'], ['tc-A', undefined], [undefined, 'tc-B'], [undefined, undefined],
] as const).flatMap(([mine, other]) => ids.map((how) => [mine, other, how] as const)))('a task with the ID %s, then another note with the ID %s under its name (an ID at the start is %s)', (mine, other, how) => {
  beforeEach(() => { if (how === 'refused') refuseIds() })
  const open = () => board({ before: (app) => app.vault.put(PATH, noteText(mine)) })
  const note = [other, 'idle', 'note']
  /** The task ran, and its note is gone. */
  const finished = async () => {
    const b = await open()
    const view = await b.start()
    const id = mine ?? b.timers()[0].noteId
    await b.stop(view)
    b.remove()
    await b.reload(view)
    expect(b.rows(view)).toEqual([[id, 'done', 'no note']])
    return { b, view }
  }

  test('a run stopped after the change is logged once, and deleting its row spares the note', async () => {
    const b = await open()
    const view = await b.start()
    const id = mine ?? b.timers()[0].noteId
    b.replace(other)
    const before = b.text()
    await b.reload(view)
    expect(b.rows(view)).toEqual([note, [id, 'running', 'no note']])
    const [run, ...more] = await b.stop(view)
    expect(more).toEqual([])
    expect(run).toMatchObject({ instanceId: b.id, durationSec: 600 })
    expect(run.taskId).toBe(id)
    await b.reload(view)
    // Nothing tells whose run it is once neither has an ID: it is shown as one row, as before.
    if (!id && !other) return expect(b.rows(view)).toEqual([[undefined, 'done', 'note']])
    const apart = [[id, 'done', 'no note'], note]
    expect(b.rows(view)).toEqual(apart)
    await deleteDone(view)
    await b.reload(view)
    // The name is in dispute, so the deletion is refused and the run stays.
    expect(b.rows(view)).toEqual(apart)
    expect(b.runs()).toHaveLength(1)
    expect(b.text()).toBe(before)
  })

  test('the deleted run of a lost note stays away, and a note made later is on the list', async () => {
    const { b, view } = await finished()
    await deleteDone(view)
    for (let load = 0; load < 2; load++) {
      await b.reload(view)
      expect(b.rows(view)).toEqual([])
    }
    expect(b.runs()).toEqual([])
    b.make(other)
    await usable(b, view, other)
  })

  test('the run of a lost note is deleted alone when the note was made before the list was read again', async () => {
    const { b, view } = await finished()
    b.make(other)
    await deleteDone(view)
    await b.reload(view)
    expect(b.rows(view)).toEqual([note])
    expect(b.runs()).toEqual([])
    await usable(b, view, other)
  })
})

test.each(['tc-A', undefined])('a running copy keeps its scheduled time and reminder without its note, which had the ID %s', async (id) => {
  const b = await board({ before: (app) => app.vault.put(PATH, noteText(id)) })
  const view = await b.app.openView()
  const copy = (await view['duplicateInstance'](b.app.row(PATH), true, undefined, {
    scheduledTime: '12:30', reminderTime: '12:15',
  })) as ReturnType<typeof b.running>
  await view.startInstance(copy)
  await flush()
  b.remove()
  await b.reload(view)
  expect(b.running(view)).toMatchObject({
    instanceId: copy.instanceId, task: { file: null, scheduledTime: '12:30', reminder_time: '12:15' },
  })
})

/**
 * Obsidian was closed when another note took the name, and that note has no ID yet. A note
 * whose ID is still to be synced looks the same, so the list keeps one row for both.
 */
describe('while nothing tells whose note without an ID it is', () => {
  const OTHER = [undefined, 'idle', 'note']
  const reopened = async (state: string, more?: string) => {
    const b = await board({ before: (app) => app.vault.put(PATH, noteText(undefined, more)) })
    if (state === 'running') b.saveTimer('tc-A')
    else {
      b.app.vault.put(`TaskChute/Log/${b.app.today.slice(0, 7)}-tasks.json`, JSON.stringify({ taskExecutions: { [b.app.today]: [{
        taskPath: PATH, taskTitle: 'Work', taskId: 'tc-A', instanceId: b.id, startTime: '07:00:00', stopTime: '07:10:00', durationSec: 600,
      }] } }))
    }
    const view = await b.app.openView()
    expect(b.rows(view)).toEqual([['tc-A', state, 'no note']])
    return { ...b, view, row: view.taskInstances[0], note: b.app.vault.files.get(PATH)!.file }
  }
  const states = ['running', 'done']

  test.each(states)('a comment, a project and a reminder of the %s row are not written into the note', async (state) => {
    const { view, row, text } = await reopened(state)
    const before = text()
    await view['taskCompletionController']['saveTaskComment'](row, { comment: 'mine', energy: 3, focus: 3 })
    await view.projectController.setProjectForTask(row.task, OTHER_PROJECT)
    await view['updateTaskReminderTime'](row, '08:00')
    await settled(view)
    expect(text()).toBe(before)
  })

  test.each(states.flatMap((state) => ['the project board', 'a request from outside'].flatMap((by) => ids.map((how) => [state, by, how]))))(
    'beside the %s row the note can be started from the project board, and stopped by %s (ID %s)', async (state, by, how) => {
      if (how === 'refused') refuseIds()
      const { app, id, view, note, reload, rows, runs, timers } = await reopened(state)
      const mine = timers()
      expect(await view.changeTaskTimerForRequest(note, { kind: 'start' })).toBe('changed')
      await reload(view)
      expect(rows(view)).toContainEqual(['tc-A', state, 'no note'])
      const given = how === 'given' ? expect.any(String) : undefined
      expect(rows(view)).toContainEqual([given, 'running', 'note'])
      app.wait(10)
      if (by === 'the project board') expect(await view.changeTaskTimerForRequest(note, { kind: 'stop' })).toBe('changed')
      else await view.stopTaskTimersForRequest(PATH)
      await settled(view)
      expect(timers()).toEqual(mine)
      const [own] = runs().filter((run) => run.instanceId !== id)
      expect(own).toMatchObject({ durationSec: 600 })
      expect(own.taskId).toEqual(given)
      expect(runs()).toHaveLength(state === 'done' ? 2 : 1)
      await reload(view)
      expect(rows(view)).toEqual(expect.arrayContaining([[given, 'done', 'note'], ['tc-A', state, 'no note']]))
    },
  )

  test('the note is on the list once it gets an ID, or the finished row is deleted', async () => {
    for (const change of ['an ID', 'deletion']) {
      const { app, view, row, reload, rows, text } = await reopened('done')
      if (change === 'an ID') app.vault.put(PATH, noteText('tc-B'))
      else await view['deleteTask'](row)
      await settled(view)
      await reload(view)
      expect(rows(view)).toEqual(change === 'an ID' ? [['tc-A', 'done', 'no note'], ['tc-B', 'idle', 'note']] : [OTHER])
      expect(text()).toBeDefined()
    }
  })

  test.each(states)('the note is on the list of the next day beside the %s row of the day before', async (state) => {
    const daily = 'isRoutine: true\nroutine_type: daily\nroutine_interval: 1\nroutine_enabled: true\nroutine_start: "2026-12-01"'
    const { app, view, reload, rows } = await reopened(state, daily)
    app.wait(24 * 60)
    view.currentDate = new Date()
    await reload(view)
    expect(rows(view)).toEqual([OTHER])
  })
})

describe('with two log folders and a note without an ID', () => {
  const rowsApart = [[undefined, 'done', 'no note'], [undefined, 'idle', 'note']]
  const run = (id: string) => ({ taskPath: PATH, taskTitle: 'Work', instanceId: id, startTime: '07:00:00', stopTime: '07:10:00', durationSec: 600 })

  test.each(['the folder was chosen', 'Obsidian was restarted'])('its old run and the note stay apart after %s', async (when) => {
    const lose = (app: Obsidian) => void app.vault.files.delete(PATH)
    let b = await board({ twoLogs: true, before: lose })
    await b.pm.requireGroupFolderPath('log')
    if (when === 'Obsidian was restarted') {
      const { files } = b.app.vault
      b = await board({
        twoLogs: true,
        settings: { folderNames: { ...b.app.plugin.settings.folderNames } },
        before: (app) => {
          lose(app)
          for (const [path, { text }] of files) app.vault.put(path, text)
        },
      })
    }
    b.app.vault.put(PATH, noteText(undefined))
    b.app.vault.put(`TaskChute/Logs/${b.app.today.slice(0, 7)}-tasks.json`, JSON.stringify({ taskExecutions: { [b.app.today]: [run(b.id)] } }))
    const view = await b.app.openView()
    expect(b.rows(view)).toEqual(rowsApart)
    const done = view.taskInstances.find((row) => row.state === 'done')
    if (!done) throw new Error('No finished row')
    await view['deleteTask'](done)
    await flush()
    await b.reload(view)
    expect(b.rows(view)).toEqual(rowsApart)
    expect(b.text()).toBeDefined()
    expect(b.runs()).toEqual([run(b.id)])
  })
})

describe('a timer whose note got its ID after the start', () => {
  const startIdless = async () => {
    const b = await board({ before: (app) => app.vault.put(PATH, noteText(undefined)) })
    return { ...b, view: await b.start() }
  }
  const nextDay = async (b: Awaited<ReturnType<typeof startIdless>>) => {
    const day = b.app.today
    b.app.wait(24 * 60)
    b.view.currentDate = new Date()
    await b.reload(b.view)
    return day
  }
  const ask = async (b: Awaited<ReturnType<typeof startIdless>>, by: string) => {
    const { file } = b.app.vault.files.get(PATH) ?? {}
    if (!file) throw new Error('No note')
    if (by === 'a request from outside') await b.view.stopTaskTimersForRequest(PATH)
    else await b.view.changeTaskTimerForRequest(file, { kind: 'stop' })
    await flush()
    await b.view.executionLogService.ensureReconciled()
  }
  const from = ['a request from outside', 'the project board']

  test('stops at the first try before the list is read again', async () => {
    const { app, id, view, stop, timers, reload, rows } = await startIdless()
    const original = timers()[0].noteId
    expect(original).toBeDefined()
    expect(app.vault.put(PATH, noteText('tc-A'))).toBe(app.row(PATH).task.file)
    const runs = await stop(view)
    expect(runs).toEqual([expect.objectContaining({ instanceId: id, durationSec: 600 })])
    expect(timers()).toEqual([])
    await reload(view)
    expect(rows(view)).toEqual([['tc-A', 'done', 'note']])
    expect(runs[0].taskId).toBe('tc-A')
  })

  test.each(from)('stops at the first try the day after by %s', async (by) => {
    const b = await startIdless()
    b.app.vault.put(PATH, noteText('tc-A'))
    const day = await nextDay(b)
    await ask(b, by)
    expect(b.runs(day)).toEqual([expect.objectContaining({ instanceId: b.id })])
    expect(b.timers()).toEqual([])
  })

  test.each(from)('stops the day after by %s together with a second timer of the note only', async (by) => {
    const b = await startIdless()
    const second = await b.app.duplicate(PATH)
    await b.view.startInstance(second)
    await flush()
    const other = { ...b.timers()[0], taskPath: `${TASKS}/Else.md`, instanceId: 'else', taskId: 'tc-E' }
    b.app.vault.put('TaskChute/Log/running-task.json', JSON.stringify([...b.timers(), other]))
    b.app.vault.put(PATH, noteText('tc-A'))
    const day = await nextDay(b)
    await ask(b, by)
    expect(b.runs(day).map((run) => run.instanceId).sort()).toEqual([b.id, second.instanceId].sort())
    expect(b.timers()).toEqual([other])
  })

  test.each(from.flatMap((by) => [[by, undefined], [by, 'tc-B']] as const))(
    'is not stopped the day after by %s for another note with the ID %s', async (by, id) => {
      const b = await startIdless()
      const before = b.timers()
      b.replace(id)
      const day = await nextDay(b)
      await ask(b, by)
      expect(b.runs(day)).toEqual([])
      expect(b.timers()).toEqual(before)
    },
  )
})

/**
 * A timer is known by the file it was started on until Obsidian closes. The ID its note
 * gets at the start is kept with the timer for the time after that.
 */
describe('a note without an ID gets one when its timer starts', () => {
  const TIMERS = 'TaskChute/Log/running-task.json'
  const idless = (more?: string) => board({ before: (app) => app.vault.put(PATH, noteText(undefined, more)) })
  const inNote = (b: Board) => /^taskId: "?([^"\n]+)/m.exec(b.text() ?? '')?.[1]
  /** Obsidian is closed and opened again: only the files are left. */
  const restart = async (b: Board, meanwhile: (app: Obsidian) => void = () => undefined) => {
    b.app.closeViews()
    const { files } = b.app.vault
    const again = await board({
      before: (app) => {
        app.vault.files.clear()
        for (const [path, { text }] of files) app.vault.put(path, text)
        meanwhile(app)
      },
    })
    return { b: again, view: await again.app.openView() }
  }
  /** The note is written only once `release` is called. */
  const held = async () => {
    const b = await idless()
    const { fileManager } = b.app.plugin.app
    const write = fileManager.processFrontMatter.bind(fileManager)
    let release = () => undefined as void
    const gate = new Promise<void>((resolve) => { release = resolve })
    fileManager.processFrontMatter = async (...args) => {
      await gate
      await write(...args)
    }
    const view = await b.start()
    expect(b.running(view).task.path).toBe(PATH)
    expect(b.timers()).toEqual([expect.objectContaining({ instanceId: b.id })])
    expect(b.timers()[0].noteId).toBeUndefined()
    return { b, view, release: async () => { release(); await settled(view) } }
  }

  test('the timer has its note again after Obsidian is opened again, and is logged once', async () => {
    const first = await idless()
    await first.start()
    const id = inNote(first)
    expect(id).toBeDefined()
    expect(first.timers()).toEqual([expect.objectContaining({ noteId: id })])
    const { b, view } = await restart(first)
    expect(b.rows(view)).toEqual([[id, 'running', 'note']])
    expect(await b.stop(view)).toEqual([expect.objectContaining({ taskId: id, durationSec: 600 })])
    expect(b.timers()).toEqual([])
    await b.reload(view)
    expect(b.rows(view)).toEqual([[id, 'done', 'note']])
  })

  test.each([undefined, 'tc-B'])('it does not go to another note with the ID %s that took the name while Obsidian was closed', async (other) => {
    const first = await idless()
    await first.start()
    const id = inNote(first)
    const { b, view } = await restart(first, (app) => {
      app.vault.files.delete(PATH)
      app.vault.put(PATH, noteText(other))
    })
    const before = b.text()
    expect(b.rows(view)).toContainEqual([id, 'running', 'no note'])
    expect(await b.stop(view)).toEqual([expect.objectContaining({ taskId: id })])
    expect(b.text()).toBe(before)
  })

  test('a rename after that takes the timer along', async () => {
    const first = await idless()
    await first.start()
    const { b, view } = await restart(first)
    await b.app.vault.rename(PATH, `${TASKS}/Renamed.md`)
    expect(b.timers()).toEqual([expect.objectContaining({ taskPath: `${TASKS}/Renamed.md` })])
    expect(b.running(view).task.file?.path).toBe(`${TASKS}/Renamed.md`)
  })

  test.each(['with its ID', 'without an ID'])('the note made anew %s while it is timed', async (how) => {
    const b = await idless()
    const view = await b.start()
    const text = b.text() ?? ''
    const id = inNote(b)
    // Obsidian need not know what the old note was.
    b.remove(false)
    b.app.vault.put(PATH, how === 'with its ID' ? text : noteText(undefined))
    await b.reload(view)
    if (how === 'without an ID') {
      expect(b.rows(view)).toEqual([[undefined, 'idle', 'note'], [id, 'running', 'no note']])
      b.app.vault.put(PATH, text)
      await b.reload(view)
    }
    expect(b.rows(view)).toEqual([[id, 'running', 'note']])
    await view.stopTaskTimersForRequest(PATH)
    await settled(view)
    expect(b.runs()).toEqual([expect.objectContaining({ taskId: id })])
    expect(b.timers()).toEqual([])
  })

  test.each(['is refused', 'never ends'])('the start and the log do not depend on it when it %s', async (how) => {
    const b = await idless()
    const before = b.text()
    const give = jest.spyOn(b.app.plugin.app.fileManager, 'processFrontMatter')
    if (how === 'is refused') give.mockRejectedValue(new Error('EPERM'))
    else give.mockReturnValue(new Promise<void>(() => undefined))
    const view = await b.start()
    expect(give).toHaveBeenCalledTimes(1)
    expect(b.timers()).toEqual([expect.objectContaining({ instanceId: b.id })])
    expect(b.timers()[0].noteId).toBeUndefined()
    await b.reload(view)
    expect(b.rows(view)).toEqual([[undefined, 'running', 'note']])
    expect(await b.stop(view)).toEqual([expect.objectContaining({ instanceId: b.id, durationSec: 600 })])
    expect(b.timers()).toEqual([])
    expect(b.text()).toBe(before)
    give.mockRestore()
    await new TaskIdManager(b.app.plugin).ensureAllTaskIds()
    expect(inNote(b)).toBeDefined()
  })

  test('what is written into the note meanwhile stays', async () => {
    const { b, release } = await held()
    b.app.vault.put(PATH, noteText(undefined, 'mine: kept') + 'typed just now')
    await release()
    expect(b.text()).toContain('mine: kept')
    expect(b.text()).toContain('typed just now')
    expect(b.timers()).toEqual([expect.objectContaining({ noteId: inNote(b) })])
    expect(inNote(b)).toBeDefined()
  })

  test.each([undefined, 'tc-old'])('the ID that a sync brings meanwhile is the one of the timer, also when the index says %s', async (stale) => {
    const { b, release } = await held()
    b.app.vault.put(PATH, noteText('tc-S'))
    b.lagging.set(PATH, stale)
    await release()
    expect(b.text()).toBe(noteText('tc-S'))
    expect(b.timers()).toEqual([expect.objectContaining({ noteId: 'tc-S' })])
  })

  test.each([undefined, 'tc-old'])('the note is asked for its ID when the index says %s, and is not written', async (stale) => {
    const b = await board()
    b.lagging.set(PATH, stale)
    const give = jest.spyOn(b.app.plugin.app.fileManager, 'processFrontMatter')
    const { file } = b.app.vault.files.get(PATH) ?? {}
    if (!file) throw new Error('No note')
    expect(await new TaskIdManager(b.app.plugin).ensureIdInNote(file, () => true)).toBe('tc-A')
    b.lagging.set(PATH, undefined)
    const view = await b.app.openView()
    b.lagging.set(PATH, stale)
    await view.startInstance(b.app.row(PATH))
    await settled(view)
    expect(b.timers().map((timer) => timer.taskId ?? timer.noteId)).toEqual(['tc-A'])
    expect(give).not.toHaveBeenCalled()
    expect(b.text()).toBe(noteText('tc-A'))
  })

  test('there is one ID when it is started twice in a row, and for a second timer of the note', async () => {
    const b = await idless()
    const view = await b.app.openView()
    const row = b.app.row(PATH)
    await Promise.all([view.startInstance(row), view.startInstance(row)])
    await settled(view)
    expect(b.timers()).toHaveLength(1)
    const id = inNote(b)
    await view.startInstance(await b.app.duplicate(PATH))
    await settled(view)
    expect(b.text()?.match(/^taskId:/gm)).toHaveLength(1)
    expect(inNote(b)).toBe(id)
    expect(b.timers().map((timer) => timer.taskId ?? timer.noteId)).toEqual([id, id])
  })

  test.each([undefined, 'tc-B'])('another note with the ID %s that takes the name meanwhile is not written', async (other) => {
    const { b, release } = await held()
    b.replace(other)
    await release()
    expect(b.text()).toBe(noteText(other))
    expect(b.timers()).toEqual([expect.objectContaining({ instanceId: b.id })])
    expect(b.timers()[0].noteId).toBeUndefined()
  })

  test('a note outside the task folder is left alone', async () => {
    const b = await idless()
    const file = b.app.vault.put('Elsewhere/Work.md', noteText(undefined))
    expect(await new TaskIdManager(b.app.plugin).ensureIdInNote(file, () => true)).toBeUndefined()
    expect(b.text('Elsewhere/Work.md')).toBe(noteText(undefined))
  })

  describe('while the ID is on its way', () => {
    test('■ logs one run, and the timer does not come back', async () => {
      const { b, view, release } = await held()
      expect(await b.stop(view)).toHaveLength(1)
      await release()
      await b.reload(view)
      expect(b.timers()).toEqual([])
      expect(b.runs()).toHaveLength(1)
      expect(b.rows(view)).toEqual([[inNote(b), 'done', 'note']])
    })

    test('a deleted row does not come back', async () => {
      const { b, view, release } = await held()
      await view['deleteTask'](b.running(view))
      await release()
      await b.reload(view)
      expect(b.timers()).toEqual([])
      expect(b.runs()).toEqual([])
      expect(b.rows(view)).toEqual([])
    })

    test('a copy and the timer of another note stay as they are', async () => {
      const { b, view, release } = await held()
      b.app.vault.put(`${TASKS}/Else.md`, noteText('tc-E'))
      const copy = await b.app.duplicate(PATH)
      await b.reload(view)
      await view.startInstance(b.app.row(`${TASKS}/Else.md`))
      await release()
      const id = inNote(b)
      expect(b.timers().map((timer) => [timer.instanceId, timer.taskId, timer.noteId]))
        .toEqual([[b.id, undefined, id], [expect.any(String), 'tc-E', undefined]])
      await b.reload(view)
      expect(view.taskInstances.find((row) => row.instanceId === copy.instanceId)).toMatchObject({ state: 'idle' })
      await view.stopTaskTimersForRequest(PATH)
      await settled(view)
      expect(b.runs()).toHaveLength(1)
      expect(b.timers()).toHaveLength(1)
    })

    test('a timer stopped and put back is one timer with the ID', async () => {
      const { b, view, release } = await held()
      await b.stop(view)
      const [row] = view.taskInstances
      await view.taskTimeController.resumeDone(row)
      await release()
      expect(b.timers()).toEqual([expect.objectContaining({ instanceId: b.id, noteId: inNote(b) })])
      expect(await b.stop(view)).toHaveLength(1)
      expect(b.timers()).toEqual([])
    })

    test('Obsidian closed before that leaves one timer, which is logged once', async () => {
      const first = await held()
      const { b, view } = await restart(first.b)
      expect(await b.stop(view)).toHaveLength(1)
      expect(b.timers()).toEqual([])
      expect(b.app.vault.files.get(TIMERS)?.text).toBe('[]')
    })
  })
})

describe('a timer started before its note had an ID, saved again by another device', () => {
  const TIMERS = 'TaskChute/Log/running-task.json'
  const aiText = (id?: string) => noteText(id, 'ai_task: true\nai_task_host: claude') + 'Do the thing'
  const ways = ['■', 'the project board', 'the board on a list not read again', 'a request from outside'] as const
  type Way = (typeof ways)[number]
  const change = (b: Board, edit: (timer: RunningTaskRecord) => RunningTaskRecord) =>
    b.app.vault.put(TIMERS, JSON.stringify(b.timers().map(edit)))
  /** The other device does not know the file, so there the ID is the timer's own. */
  const saveElsewhere = (b: Board) => change(b, ({ noteId, ...timer }) => ({ ...timer, taskId: timer.taskId ?? noteId }))
  const later = (timer: RunningTaskRecord) =>
    ({ ...timer, startTime: new Date(Date.parse(timer.startTime) + 60_000).toISOString() })
  const viewsOf = (b: Board) => ({
    getViews: () => b.app.views,
    createBackgroundView: async () => {
      const shown = [...b.app.views]
      const view = await b.app.openView()
      b.app.views = shown
      return { view, close: () => undefined }
    },
  }) as unknown as Parameters<typeof createAiRequestHost>[1]
  const timed = async () => {
    const b = await board({ before: (app) => app.vault.put(PATH, aiText()) })
    const view = await b.start()
    await b.reload(view)
    const id = b.timers()[0].noteId
    expect(id).toBeDefined()
    return { b, view, id }
  }
  const notice = Notice as unknown as jest.Mock
  const said = () => notice.mock.calls.map(([text]) => String(text))
  const by = async (way: Way, b: Board, view: TaskChuteView, taskId = b.timers()[0].taskId) => {
    const reload = jest.spyOn(view, 'reloadTasksAndRestore')
    notice.mockClear()
    b.app.wait(10)
    const file = b.app.vault.files.get(PATH)?.file
    if (!file) throw new Error('No note')
    let answer: unknown
    if (way === '■') await view['createTaskListRendererHost']().stopInstance(b.running(view))
    else if (way === 'the project board') answer = await changeTaskTimer(viewsOf(b), file, { kind: 'stop' })
    else if (way === 'the board on a list not read again') answer = await view.changeTaskTimerForRequest(file, { kind: 'stop' })
    else {
      const host = createAiRequestHost(b.app.plugin, viewsOf(b))
      answer = await new AiRequestHandler({ ...host, unavailableReason: () => null })
        .handle({ requestId: 'request', op: 'stop-timer', taskId: String(taskId) })
    }
    await settled(view)
    const reloads = reload.mock.calls.length
    reload.mockRestore()
    return { answer, reloads }
  }

  test.each(ways)('stops by %s, and is logged once', async (way) => {
    const { b, view, id } = await timed()
    saveElsewhere(b)
    const { answer, reloads } = await by(way, b, view)
    expect(b.timers()).toEqual([])
    expect(b.runs()).toEqual([expect.objectContaining({ instanceId: b.id, durationSec: 600 })])
    if (way === 'a request from outside') expect(answer).toMatchObject({ ok: true, timers: [expect.anything()] })
    else if (way !== '■') expect(answer).toBe('changed')
    expect(said()).not.toContain('Failed to stop task')
    // The project board always reads the list before it changes anything.
    expect(reloads).toBe(way === 'the project board' ? 1 : 0)
    expect(b.app.manager.getRuns().map((run) => run.status)).not.toContain('running')
    await b.reload(view)
    expect(b.rows(view)).toEqual([[id, 'done', 'note']])
  })

  test.each(ways)('is not stopped by %s once another note has taken the name', async (way) => {
    const { b, view, id } = await timed()
    saveElsewhere(b)
    b.remove()
    b.app.vault.put(PATH, aiText('tc-B'))
    const { answer, reloads } = await by(way, b, view, 'tc-B')
    expect(b.timers()).toEqual([expect.objectContaining({ taskId: id, instanceId: b.id })])
    expect(b.runs()).toEqual([])
    if (way === 'a request from outside') expect(answer).toMatchObject({ ok: false, reason: 'stop_failed', timers: [] })
    else if (way !== '■') expect(answer).toBe('unchanged')
    if (!way.includes('board')) expect(said()).toEqual(['Failed to stop task'])
    expect(reloads).toBe(way === 'the board on a list not read again' ? 0 : 1)
    await b.reload(view)
    expect(b.rows(view)).toEqual([['tc-B', 'idle', 'note'], [id, 'running', 'no note']])
    expect(b.text()).toBe(aiText('tc-B'))
  })

  test.each(['a session whose AI ended', 'another run of the name'])('is not stopped by %s once another note has taken the name', async (what) => {
    const { b, view, id } = await timed()
    const [run] = b.app.manager.getRuns()
    saveElsewhere(b)
    b.remove()
    b.app.vault.put(PATH, aiText('tc-B'))
    b.app.wait(10)
    if (what === 'another run of the name') {
      const plugin = Object.assign(b.app.plugin, { taskChuteViews: viewsOf(b) }) as unknown as SessionTaskEndPlugin
      await stopTaskOfRun(plugin, { ...run, id: 'another', instanceId: 'another', taskId: 'tc-B', status: 'succeeded' })
    } else await view.stopTaskTimersForRequest(PATH, new Date())
    await settled(view)
    expect(b.timers()).toEqual([expect.objectContaining({ taskId: id, instanceId: b.id })])
    expect(b.runs()).toEqual([])
  })

  test.each(ways)('says so and reads the list again, once, when %s cannot stop it', async (way) => {
    const { b, view, id } = await timed()
    // The start was changed there, so this may be another timer.
    saveElsewhere(b)
    change(b, later)
    const { answer, reloads } = await by(way, b, view)
    expect(reloads).toBe(1)
    if (way === 'the project board') {
      expect(answer).toBe('changed')
      expect(b.timers()).toEqual([])
      return
    }
    expect(said()).toEqual(['Failed to stop task'])
    expect(b.timers()).toHaveLength(1)
    expect(b.runs()).toEqual([])
    if (way === 'a request from outside') expect(answer).toMatchObject({ ok: false, reason: 'stop_failed' })
    else if (way !== '■') expect(answer).toBe('failed')
    expect(b.app.manager.getRuns().map((run) => run.status)).toEqual(['running'])
    // The row is that of the saved timer now.
    await by(way, b, view, id)
    expect(b.timers()).toEqual([])
    expect(b.runs()).toHaveLength(1)
  })

  test.each(['■', 'a request from outside'] as const)('is not stopped by %s when it came back with an ID its note never had', async (way) => {
    const { b, view, id } = await timed()
    change(b, (timer) => ({ ...timer, noteId: undefined, taskId: 'tc-X' }))
    const { reloads } = await by(way, b, view, id)
    expect(b.timers()).toEqual([expect.objectContaining({ taskId: 'tc-X' })])
    expect(b.runs()).toEqual([])
    expect(said()).toContain('Failed to stop task')
    expect(reloads).toBe(1)
  })

  test('goes on with its AI when the stop cannot be saved, and stops at the next ■', async () => {
    const { b, view } = await timed()
    const { adapter } = b.app.plugin.app.vault
    const write = adapter.write.bind(adapter)
    adapter.write = async (path, text) => {
      if (path === TIMERS) throw new Error('EBUSY')
      await write(path, text)
    }
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const { reloads } = await by('■', b, view)
    expect(reloads).toBe(1)
    expect(said()).toEqual(['Failed to stop task'])
    expect(b.timers()).toHaveLength(1)
    expect(b.runs()).toEqual([])
    expect(b.app.manager.getRuns().map((run) => run.status)).toEqual(['running'])
    adapter.write = write
    await by('■', b, view)
    expect(b.timers()).toEqual([])
    expect(b.runs()).toEqual([expect.objectContaining({ instanceId: b.id, durationSec: 1200 })])
  })

  test.each(ways.slice(1))('one of two timers that cannot be stopped is told by %s', async (way) => {
    const { b, view } = await timed()
    await view.startInstance(await b.app.duplicate(PATH))
    await settled(view)
    await b.reload(view)
    saveElsewhere(b)
    change(b, (timer) => timer.instanceId === b.id ? later(timer) : timer)
    const { answer, reloads } = await by(way, b, view)
    if (way === 'the project board') {
      expect(answer).toBe('changed')
      expect(b.timers()).toEqual([])
      return
    }
    expect(b.runs()).toEqual([expect.not.objectContaining({ instanceId: b.id })])
    expect(b.timers()).toEqual([expect.objectContaining({ instanceId: b.id })])
    expect(said()).toContain('Failed to stop task')
    expect(reloads).toBe(1)
    if (way === 'a request from outside') {
      expect(answer).toMatchObject({ ok: false, reason: 'stop_failed', timers: [expect.anything()] })
    } else expect(answer).toBe('failed')
  })
})

describe('what a day keeps under the path of a note without an ID', () => {
  const [FIRST, LAST] = [`${TASKS}/Bbb.md`, `${TASKS}/Ccc.md`]
  const RECIPE = 'TaskChute/Recipe/R.md'
  const DAY_FILE = 'TaskChute/Log/2026-12-state.json'
  const checked = (...checkedStepIds: string[]) => ({ recipePath: RECIPE, checkedStepIds, stepsUpdatedAt: 1, updatedAt: 1 })
  type Kept = { orders: Record<string, number>; ordersMeta: Record<string, unknown>; recipeProgress: Record<string, { checkedStepIds: string[] }> }
  const saved = (b: Board, day = b.app.today) =>
    (JSON.parse(b.app.vault.files.get(DAY_FILE)?.text ?? '{"days":{}}') as { days: Record<string, Kept> }).days[day]
  const keysOf = (b: Board) => [...Object.keys(saved(b).orders), ...Object.keys(saved(b).recipeProgress)]
    .filter((key) => !key.startsWith('tc-b') && !key.startsWith('tc-c'))
  /** Drawing the list sorts it. */
  const sorted = (view: TaskChuteView) => {
    view.renderTaskList = () => view.sortTaskInstancesByTimeOrder()
    view.renderTaskList()
    return view
  }
  const open = async (id: string | undefined) => {
    const b = await board({
      before: (app) => {
        app.vault.put(PATH, noteText(id))
        app.vault.put(FIRST, noteText('tc-b'))
        app.vault.put(LAST, noteText('tc-c'))
        app.plugin.settings.useOrderBasedSort = true
      },
    })
    return { b, view: sorted(await b.app.openView()) }
  }
  const reopen = async (closed: Board) => {
    closed.app.closeViews()
    const { files } = closed.app.vault
    const b = await board({
      before: (app) => {
        app.vault.files.clear()
        for (const [path, { text }] of files) app.vault.put(path, text)
        app.plugin.settings.useOrderBasedSort = true
      },
    })
    return { b, view: sorted(await b.app.openView()) }
  }
  const order = (view: TaskChuteView) => view['sortByOrder'](view.taskInstances).map((row) => row.isDuplicate ? 'copy' : row.task.name)
  const key = (b: Board, view: TaskChuteView) => createRecipeProgressKeyForInstance(b.app.row(PATH, view), RECIPE)
  const checks = (b: Board, view: TaskChuteView) =>
    view['dayStateManager'].getRecipeProgress(view.getCurrentDateString())[key(b, view)]?.checkedStepIds
  /** As its popover does. */
  const check = (b: Board, view: TaskChuteView, day: string, ...steps: string[]) => {
    view['recipeNote'] = b.app.row(PATH, view).task.file
    view['recipeRunPopover']['host'].setProgress(key(b, view), checked(...steps), day)
  }
  const arrange = async (b: Board, view: TaskChuteView) => {
    const { slotKey } = b.app.row(PATH, view)
    await view.taskMutationService.moveInstanceToSlot(b.app.row(FIRST, view), slotKey, 0)
    await view.taskMutationService.moveInstanceToSlot(b.app.row(PATH, view), slotKey, 1)
    check(b, view, b.app.today, 's1', 's2')
    await settled(view)
    await b.reload(view)
    expect(order(view)).toEqual(['Bbb', 'Work', 'Ccc'])
    expect(checks(b, view)).toEqual(['s1', 's2'])
  }
  const startAndPutBack = async (b: Board, view: TaskChuteView, row = b.app.row(PATH, view)) => {
    await view.startInstance(row)
    await settled(view)
    await b.reload(view)
    await view.taskTimeController.resetTaskToIdle(b.running(view))
    await settled(view)
    await b.reload(view)
  }

  test.each([undefined, 'tc-A'])('stays with the note with the ID %s when its timer starts, and after Obsidian is opened again', async (own) => {
    const { b, view } = await open(own)
    await arrange(b, view)
    // When it was put there decides between two devices.
    const placed = saved(b).ordersMeta[`${own ?? PATH}::none`]
    expect(placed).toBeDefined()
    await startAndPutBack(b, view)
    const { taskId } = b.app.row(PATH, view).task
    expect(taskId).toEqual(own ?? expect.any(String))
    expect(saved(b).ordersMeta).toMatchObject({ [`${taskId}::none`]: placed })
    expect(order(view)).toEqual(['Bbb', 'Work', 'Ccc'])
    expect(checks(b, view)).toEqual(['s1', 's2'])
    expect(b.rows(view)).toHaveLength(1)
    expect(keysOf(b)).toEqual([expect.stringMatching(`^${taskId}::`), `task:${taskId}::${RECIPE}`])

    const again = await reopen(b)
    expect(order(again.view)).toEqual(['Bbb', 'Work', 'Ccc'])
    expect(checks(again.b, again.view)).toEqual(['s1', 's2'])
  })

  test('does not take the place of what the ID already has', async () => {
    const { b, view } = await open(undefined)
    await arrange(b, view)
    const path = key(b, view)
    await view.startInstance(b.app.row(PATH, view))
    await flush()
    const id = b.timers()[0].noteId
    view['dayStateManager'].setRecipeProgress(`task:${id}::${RECIPE}`, checked('later'))
    await settled(view)
    await b.reload(view)
    expect(checks(b, view)).toEqual(['later'])
    // Both are there, and there is one row with one set of checks.
    expect(saved(b).recipeProgress[path].checkedStepIds).toEqual(['s1', 's2'])
    expect(b.rows(view)).toHaveLength(1)
  })

  test.each(['checked and read again', 'checked just now', 'there when Obsidian was opened'])('does not go to another note that takes the name (%s)', async (when) => {
    let { b, view } = await open(undefined)
    if (when === 'checked just now') check(b, view, b.app.today, 's1')
    else await arrange(b, view)
    await settled(view)
    if (when === 'there when Obsidian was opened') ({ b, view } = await reopen(b))
    b.replace(undefined)
    await b.reload(view)
    await startAndPutBack(b, view)
    expect(b.app.row(PATH, view).task.taskId).toBeDefined()
    expect(checks(b, view)).toBeUndefined()
    expect(Object.keys(saved(b).recipeProgress)).toEqual([`task:${PATH}::${RECIPE}`])
  })

  test('is of the other note once that one is checked and put in order', async () => {
    const { b, view } = await open(undefined)
    const move = (path: string, to: number) =>
      view.taskMutationService.moveInstanceToSlot(b.app.row(path, view), b.app.row(path, view).slotKey, to)
    // The places of all rows are saved, and the first note was never moved itself.
    await move(FIRST, 0)
    check(b, view, b.app.today, 's1')
    await settled(view)
    await b.reload(view)
    b.replace(undefined)
    await b.reload(view)
    await move(PATH, 2)
    check(b, view, b.app.today, 's3')
    await settled(view)
    expect(order(view)).toEqual(['Bbb', 'Ccc', 'Work'])
    await startAndPutBack(b, view)
    expect(order(view)).toEqual(['Bbb', 'Ccc', 'Work'])
    expect(checks(b, view)).toEqual(['s3'])
  })

  test('the order of a copy stays when the copy is timed', async () => {
    const { b, view } = await open(undefined)
    await arrange(b, view)
    const { instanceId, slotKey } = await b.app.duplicate(PATH)
    const copy = () => {
      const row = view.taskInstances.find((it) => it.instanceId === instanceId)
      if (!row) throw new Error('No copy')
      return row
    }
    await view.taskMutationService.moveInstanceToSlot(copy(), slotKey, 0)
    await settled(view)
    await b.reload(view)
    const before = order(view)
    expect(before[0]).toBe('copy')
    const place = Object.entries(saved(b).orders).find(([name]) => name.startsWith(instanceId))
    expect(place).toBeDefined()
    await startAndPutBack(b, view, copy())
    expect(order(view)).toEqual(before)
    expect(Object.entries(saved(b).orders)).toContainEqual(place)
  })

  test('is there on another day too, once that day is opened', async () => {
    const { b, view } = await open(undefined)
    const other = '2026-12-15'
    await view['dayStateManager'].ensure(other, false)
    check(b, view, other, 's9')
    await settled(view)
    await startAndPutBack(b, view)
    const { taskId } = b.app.row(PATH, view).task
    view.currentDate = new Date(2026, 11, 15)
    await b.reload(view)
    await settled(view)
    expect(saved(b, other).recipeProgress).toEqual({ [`task:${taskId}::${RECIPE}`]: checked('s9') })
  })

  test('stays where it was while it cannot be saved, and follows at the next chance', async () => {
    const { b, view } = await open(undefined)
    await arrange(b, view)
    const before = saved(b)
    const { vault } = b.app.plugin.app
    const modify = vault.modify.bind(vault)
    let refused = 0
    vault.modify = async (file, text) => {
      if (file.path === DAY_FILE) {
        refused++
        throw new Error('EBUSY')
      }
      await modify(file, text)
    }
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    await view.startInstance(b.app.row(PATH, view))
    await settled(view)
    await b.reload(view)
    expect(refused).toBeGreaterThan(0)
    expect(Object.keys(view['dayStateManager'].getRecipeProgress())).toContain(`task:${PATH}::${RECIPE}`)
    expect(saved(b)).toEqual(before)
    // The timer and the list do not depend on it.
    expect(b.rows(view)).toEqual([[expect.any(String), 'running', 'note']])
    expect(checks(b, view)).toEqual(['s1', 's2'])
    expect(await b.stop(view)).toHaveLength(1)
    expect(b.timers()).toEqual([])
    expect(saved(b)).toEqual(before)

    vault.modify = modify
    await b.reload(view)
    await settled(view)
    const { taskId } = b.app.row(PATH, view).task
    expect(keysOf(b)).toEqual([expect.stringMatching(`^${taskId}::`), `task:${taskId}::${RECIPE}`])
    expect(checks(b, view)).toEqual(['s1', 's2'])
    expect(b.rows(view)).toHaveLength(1)
  })

  describe('recipe checks made in a popover', () => {
    const LIST = 'TaskChute/Recipes/R.md'
    const text = (id?: string) => noteText(id, `recipe: ${LIST}`)
    const start = async (b: Board, view: TaskChuteView) => {
      await view.startInstance(b.app.row(PATH, view))
      await settled(view)
    }
    const reload = async (b: Board, view: TaskChuteView) => {
      await b.reload(view)
      await settled(view)
    }
    /** The recipe icon of the row. */
    const popup = async (b: Board, view: TaskChuteView) => {
      view['showRecipeRunPopover'](b.app.row(PATH, view), document.body.appendChild(document.createElement('button')))
      await flush()
    }
    const steps = () => Array.from(document.querySelectorAll('.recipe-run-step'))
    const shown = () => steps().filter((step) => step.querySelector('input')?.checked).map((step) => step.textContent)
    const tick = async (b: Board, view: TaskChuteView, ...names: string[]) => {
      for (const name of names) {
        b.app.wait(1)
        steps().find((step) => step.textContent === name)?.querySelector('input')?.click()
      }
      await settled(view)
    }
    /** What the popover says once opened anew, and how many the row says. */
    const again = async (b: Board, view: TaskChuteView) => {
      await popup(b, view)
      const summary = await view['getRecipeProgressSummary'](b.app.row(PATH, view))
      return [...shown(), summary?.checked]
    }
    const withRecipe = async () => {
      const b = await board({
        before: (app) => {
          app.vault.put(PATH, text())
          app.vault.put(LIST, ['---', 'title: R', '---', '- [ ] a', '- [ ] b', '- [ ] c', ''].join('\n'))
        },
        settings: { recipeFeatureEnabled: true },
      })
      return { b, view: sorted(await b.app.openView()) }
    }
    const when = {
      'after ▶': async (b: Board, view: TaskChuteView) => {
        await start(b, view)
        await popup(b, view)
      },
      'before the project board starts the timer': async (b: Board, view: TaskChuteView) => {
        await popup(b, view)
        const file = b.app.row(PATH, view).task.file
        if (!file) throw new Error('No note')
        const views = { getViews: () => b.app.views } as unknown as Parameters<typeof changeTaskTimer>[0]
        expect(await changeTaskTimer(views, file, { kind: 'start' })).toBe('changed')
        await settled(view)
      },
    }
    type When = keyof typeof when
    const cases = (Object.keys(when) as When[]).flatMap((opened) => [[opened, 'one check'], [opened, 'no check']] as const)

    afterEach(() => document.body.empty())

    test.each(cases)('are kept when it was opened %s, on a note with %s', async (opened, before) => {
      const { b, view } = await withRecipe()
      const first = before === 'one check' ? ['a'] : []
      await popup(b, view)
      await tick(b, view, ...first)
      view['recipeRunPopover'].close()

      await when[opened](b, view)
      expect(b.timers()[0].noteId).toBeDefined()
      expect(shown()).toEqual(first)
      await tick(b, view, 'b')
      expect(shown()).toEqual([...first, 'b'])
      // The list is read again under the open popover.
      await reload(b, view)
      expect(shown()).toEqual([...first, 'b'])
      await tick(b, view, 'c', 'b')
      expect(shown()).toEqual([...first, 'c'])

      expect(await again(b, view)).toEqual([...first, 'c', first.length + 1])
      await reload(b, view)
      expect(await again(b, view)).toEqual([...first, 'c', first.length + 1])
      // The last check can go, too.
      await tick(b, view, ...first, 'c')
      expect(await again(b, view)).toEqual([0])
      await tick(b, view, 'b')

      document.body.empty()
      const later = await reopen(b)
      later.b.app.plugin.settings.recipeFeatureEnabled = true
      expect(await again(later.b, later.view)).toEqual(['b', 1])
    })

    test.each(['one check', 'no check'])('are there at once, before the list is read again (%s)', async (before) => {
      const { b, view } = await withRecipe()
      const first = before === 'one check' ? ['a'] : []
      await popup(b, view)
      await tick(b, view, ...first)
      b.lagging.set(PATH, undefined)
      await start(b, view)
      expect(await again(b, view)).toEqual([...first, first.length])
      await tick(b, view, 'b')
      expect(await again(b, view)).toEqual([...first, 'b', first.length + 1])
      // What is checked now adds to it.
      await tick(b, view, 'c')
      b.lagging.clear()
      await reload(b, view)
      expect(await again(b, view)).toEqual([...first, 'b', 'c', first.length + 2])
    })

    test.each([
      [undefined, 'after ▶'], ['tc-B', 'after ▶'],
      [undefined, 'before the project board starts the timer'], ['tc-B', 'before the project board starts the timer'],
    ] as Array<[string | undefined, When]>)('are of no other note that takes the name (ID %s, opened %s)', async (other, opened) => {
      const { b, view } = await withRecipe()
      await when[opened](b, view)
      const id = String(b.timers()[0].noteId)
      await tick(b, view, 'a')
      await reload(b, view)
      b.remove()
      b.app.vault.put(PATH, text(other))
      await reload(b, view)
      await tick(b, view, 'b')
      const row = () => view.taskInstances.find((it) => it.task.file && it.state === 'idle')
      const next = row()
      if (!next) throw new Error('No row of the other note')
      await view.startInstance(next)
      await settled(view)
      // Also once the other note has an ID of its own.
      await tick(b, view, 'c')
      await reload(b, view)
      const now = b.app.row(PATH, view).task.file && view.taskInstances.find((it) => it.instanceId === next.instanceId)
      if (!now) throw new Error('No timer of the other note')
      expect(now.task.taskId).toEqual(other ?? expect.any(String))
      expect(now.task.taskId).not.toBe(id)
      expect(await view['getRecipeProgressSummary'](now)).toEqual({ total: 3, checked: 0 })
      const kept = saved(b).recipeProgress
      expect(kept[`task:${now.task.taskId}::${LIST}`]).toBeUndefined()
      expect(kept[`task:${id}::${LIST}`].checkedStepIds).toHaveLength(1)
    })

    test('are held when the note is made again with its ID', async () => {
      const { b, view } = await withRecipe()
      await start(b, view)
      const id = String(b.timers()[0].noteId)
      await popup(b, view)
      await tick(b, view, 'a')
      const originalIds = [...saved(b).recipeProgress[`task:${id}::${LIST}`].checkedStepIds]
      expect(originalIds).toEqual(['step-3t3a'])
      const written = String(b.text())
      b.remove()
      b.app.vault.put(PATH, written)
      await reload(b, view)
      expect(steps()).toHaveLength(3)
      jest.mocked(Notice).mockClear()
      await tick(b, view, 'b')
      expect(jest.mocked(Notice).mock.calls.map(([message]) => message)).toEqual([
        expect.stringContaining('original note'),
      ])
      expect(Object.keys(saved(b).recipeProgress)).toEqual([`task:${id}::${LIST}`])
      expect(saved(b).recipeProgress[`task:${id}::${LIST}`].checkedStepIds).toEqual(originalIds)
      await popup(b, view)
      expect(document.querySelector('.recipe-run-hold')?.textContent).toContain('original note')
      expect(shown()).toEqual([])
      expect(await view['getRecipeProgressSummary'](b.app.row(PATH, view))).toEqual({ total: 3, checked: 0 })
    })

    test('are of the day the popover was opened on', async () => {
      const { b, view } = await withRecipe()
      const [today, other] = [b.app.today, '2026-12-15']
      await start(b, view)
      await popup(b, view)
      view.currentDate = new Date(2026, 11, 15)
      await reload(b, view)
      await tick(b, view, 'a')
      expect(saved(b, other)?.recipeProgress ?? {}).toEqual({})
      view.currentDate = new Date(2026, 11, 16)
      await reload(b, view)
      expect(view.getCurrentDateString()).toBe(today)
      expect(await again(b, view)).toEqual(['a', 1])
    })
  })
})

/** What another device changed last wins, also for a note that gets its ID or loses its name to another one. */
describe('what another device saved', () => {
  const DAY_FILE = 'TaskChute/Log/2026-12-state.json'
  const TIMERS = 'TaskChute/Log/running-task.json'
  const TIMES = 'TaskChute/Log/2026-12-tasks.json'
  const [NOON, EVENING] = ['12:00-16:00', '16:00-0:00']
  const owners = [['tc-A', 'tc-B'], ['tc-A', undefined], [undefined, 'tc-B'], [undefined, undefined]] as const
  type Month<Entry> = { days: Record<string, { duplicatedInstances: Entry[] }> }
  type Copy = { instanceId: string; slotKey?: string; scheduledTime?: string; changedAt?: Record<string, number> }
  type Run = ReturnType<Board['runs']>[number] & { executionComment?: string }
  const read = <T>(b: Board, path: string) => JSON.parse(b.app.vault.files.get(path)?.text ?? '{}') as T
  const copies = (b: Board) => read<Month<Copy>>(b, DAY_FILE).days[b.app.today].duplicatedInstances
  const find = (view: TaskChuteView, instanceId: string, state?: string) => {
    const row = view.taskInstances.find((it) => it.instanceId === instanceId && (!state || it.state === state))
    if (!row) throw new Error('No row')
    return row
  }

  test('a copy of a detached timer keeps its ID when a saved copy shares its row key', async () => {
    const b = await board()
    const view = await b.app.openView()
    const { instanceId } = await b.app.duplicate(PATH)
    b.saveTimer('tc-old', { instanceId })
    await b.reload(view)
    const timer = b.running(view)
    expect(isDetachedTimer(timer)).toBe(true)
    const before = b.timers()

    await view['duplicateInstance'](timer)
    await settled(view)

    expect(copies(b)).toMatchObject([
      { instanceId, originalPath: PATH, originalTaskId: 'tc-A' },
      { originalPath: PATH, originalTaskId: 'tc-old' },
    ])
    expect(b.timers()).toEqual(before)
    expect(b.text()).toBe(noteText('tc-A'))
  })

  describe.each(owners)('about a copy of a note with the ID %s, whose name a note with the ID %s takes', (mine, other) => {
    test.each(['the slot and the time', 'the timer'])('%s stays when the copy is stopped', async (what) => {
      const b = await board({ before: (app) => app.vault.put(PATH, noteText(mine)) })
      const view = await b.app.openView()
      const { instanceId } = await b.app.duplicate(PATH)
      await view.taskMutationService.moveInstanceToSlot(find(view, instanceId), EVENING)
      await view.startInstance(find(view, instanceId))
      await settled(view)
      await b.reload(view)
      const id = mine ?? b.timers()[0].noteId
      expect(id).toBeDefined()
      b.replace(other)
      const text = b.text()
      await b.reload(view)

      b.app.wait(1)
      if (what === 'the timer') {
        b.app.vault.put(TIMERS, JSON.stringify(b.timers().map(({ noteId, ...timer }) => ({ ...timer, taskId: timer.taskId ?? noteId }))))
      } else {
        const month = read<Month<Copy>>(b, DAY_FILE)
        const at = Date.now()
        Object.assign(month.days[b.app.today].duplicatedInstances[0], { slotKey: NOON, scheduledTime: '13:00', changedAt: { slotKey: at, scheduledTime: at } })
        b.app.vault.put(DAY_FILE, JSON.stringify(month))
        await (b.app.plugin.dayStateService as DayStatePersistenceService).mergeExternalChange('2026-12')
      }
      await b.reload(view)
      expect(await b.stop(view)).toEqual([expect.objectContaining({ instanceId, taskId: id })])
      await b.reload(view)
      expect(b.timers()).toEqual([])
      expect(find(view, instanceId, 'done').task.file).toBeNull()
      expect(copies(b)).toEqual([expect.objectContaining(what === 'the timer' ? { instanceId, slotKey: EVENING } : { instanceId, slotKey: NOON, scheduledTime: '13:00' })])
      expect(find(view, b.id)).toMatchObject({ state: 'idle', task: { file: expect.any(TFile) } })
      expect(b.text()).toBe(text)
    })
  })

  test.each(['at once', 'when the log folder is chosen'])('stays when a note that took the name of another gets its own: its place follows %s', async (follows) => {
    const NEXT = '2026-12-17'
    const RENAMED = `${TASKS}/Renamed.md`
    const b = await board({ before: (app) => app.vault.put(PATH, noteText(undefined)) })
    const view = await b.app.openView()
    const paths = b.app.plugin.pathManager as PathService
    const place = async (slot: string) => {
      await view.taskMutationService.moveInstanceToSlot(view.taskInstances.find((row) => row.task.path === PATH)!, slot, 0)
      await settled(view)
    }
    await place(EVENING)
    b.app.vault.files.delete(PATH)
    b.app.vault.put(PATH, noteText(undefined, 'note: another').replace(b.app.today, NEXT))
    view.currentDate = new Date(2026, 11, 17)
    await b.reload(view)
    await place('8:00-12:00')

    const month = read<{ days: Record<string, { slotOverrides: Record<string, string>; comments?: unknown[] }> }>
    const theirs = month(b, DAY_FILE)
    theirs.days[NEXT].slotOverrides['tc-E'] = NOON
    theirs.days[NEXT].comments = [{ id: 'c1', at: Date.now(), text: 'theirs', updatedAt: Date.now() }]
    const file = b.app.vault.files.get(PATH)!.file
    const peek = paths.peekGroupFolderPath.bind(paths)
    const held = follows === 'at once' ? undefined : jest.spyOn(paths, 'peekGroupFolderPath')
    held?.mockImplementation((kind) => kind === 'log' ? null : peek(kind))
    if (!held) b.app.vault.put(DAY_FILE, JSON.stringify(theirs))
    await b.app.vault.rename(PATH, RENAMED)
    await view['handleFileRename'](file, PATH)
    if (held) {
      held.mockRestore()
      // A month that is not on screen stays as it was read before.
      await b.app.plugin.dayStateService.loadDay(view.currentDate)
      expect(month(b, DAY_FILE).days[NEXT].slotOverrides).toEqual({ [PATH]: '8:00-12:00' })
      b.app.vault.put(DAY_FILE, JSON.stringify(theirs))
      await paths.chooseFolderName('log', 'Log')
    }
    await settled(view)
    await b.reload(view)

    const day = month(b, DAY_FILE).days[NEXT]
    expect(day.slotOverrides).toEqual({ [RENAMED]: '8:00-12:00', 'tc-E': NOON })
    expect(day.comments).toEqual([expect.objectContaining({ text: 'theirs' })])
    expect(view.taskInstances.map((row) => [row.task.path, row.slotKey])).toEqual([[RENAMED, '8:00-12:00']])
  })

  describe.each(['at once', 'when the log folder is chosen'])('about a note that took the name of another and gets its own: %s', (follows) => {
    const RENAMED = `${TASKS}/Renamed.md`
    const ELSE = `${TASKS}/Else.md`
    const MORNING = '8:00-12:00'
    type Day = { slotOverrides: Record<string, string>; slotOverridesMeta: Record<string, { slotKey: string; updatedAt: number }> }
    const month = (b: Board) => read<{ days: Record<string, Day> }>(b, DAY_FILE)
    const slots = (b: Board) => month(b).days[b.app.today].slotOverrides
    const places = (view: TaskChuteView) => view.taskInstances.map((row) => [row.task.path, row.slotKey])

    /** The first note had its place the day before, the one that took its name has one today. */
    const taken = async () => {
      const on = (b: Pick<Board, 'app'>, day: string, more?: string) => noteText(undefined, more).replace(b.app.today, day)
      const b = await board({ before: (app) => app.vault.put(PATH, on({ app }, '2026-12-15')) })
      const view = await b.app.openView()
      const place = async (day: number, slot: string) => {
        view.currentDate = new Date(2026, 11, day)
        await b.reload(view)
        await view.taskMutationService.moveInstanceToSlot(view.taskInstances.find((row) => row.task.path === PATH)!, slot, 0)
        await settled(view)
      }
      await place(15, EVENING)
      b.app.vault.files.delete(PATH)
      b.app.vault.put(PATH, on(b, b.app.today, 'note: another'))
      await place(16, MORNING)
      expect(slots(b)).toEqual({ [PATH]: MORNING })
      return { b, view, placedAt: Date.now() }
    }
    /** What `come` does happens after the month was last read here, and before the place follows. */
    const rename = async (b: Board, view: TaskChuteView, to: string, come: () => void | Promise<unknown>) => {
      const paths = b.app.plugin.pathManager as PathService
      const peek = paths.peekGroupFolderPath.bind(paths)
      const held = follows === 'at once' ? undefined : jest.spyOn(paths, 'peekGroupFolderPath')
      held?.mockImplementation((kind) => kind === 'log' ? null : peek(kind))
      if (!held) await come()
      // The view listens to the vault, as in Obsidian.
      await b.app.vault.rename(PATH, to)
      await settled(view)
      if (held) {
        held.mockRestore()
        await b.app.plugin.dayStateService.loadDay(view.currentDate)
        await come()
        await paths.chooseFolderName('log', 'Log')
        await settled(view)
      }
    }
    const saveElsewhere = (b: Board, saved: Record<string, string>, updatedAt: number) => {
      const theirs = month(b)
      const day = theirs.days[b.app.today]
      for (const [path, slotKey] of Object.entries(saved)) {
        day.slotOverrides[path] = slotKey
        day.slotOverridesMeta[path] = { slotKey, updatedAt }
      }
      b.app.vault.put(DAY_FILE, JSON.stringify(theirs))
    }

    test('the place it was given elsewhere since goes with it, and again with its next name', async () => {
      const { b, view } = await taken()
      b.app.wait(1)
      await rename(b, view, RENAMED, () => saveElsewhere(b, { [PATH]: NOON }, Date.now()))
      await b.reload(view)
      expect(slots(b)).toEqual({ [RENAMED]: NOON })
      expect(places(view)).toEqual([[RENAMED, NOON]])

      const again = `${TASKS}/Again.md`
      await b.app.vault.rename(RENAMED, again)
      await settled(view)
      await b.reload(view)
      expect(slots(b)).toEqual({ [again]: NOON })
      expect(places(view)).toEqual([[again, NOON]])
    })

    test('a place the name had before does not go with it', async () => {
      const { b, view, placedAt } = await taken()
      b.app.wait(1)
      await rename(b, view, RENAMED, () => saveElsewhere(b, { [PATH]: EVENING }, placedAt - 60_000))
      await b.reload(view)
      expect(slots(b)).toEqual({ [PATH]: EVENING })
      expect(places(view)).toEqual([[RENAMED, 'none']])
    })

    test('a place that is there under the new name stays', async () => {
      const { b, view } = await taken()
      b.app.wait(1)
      await rename(b, view, RENAMED, () => saveElsewhere(b, { [PATH]: NOON, [RENAMED]: EVENING }, Date.now()))
      await b.reload(view)
      expect(slots(b)).toEqual({ [PATH]: NOON, [RENAMED]: EVENING })
    })

    test('a month that came half written is left as it is', async () => {
      const { b, view } = await taken()
      const half = String(b.text(DAY_FILE)).slice(0, -40)
      await rename(b, view, RENAMED, () => {
        b.app.vault.put(DAY_FILE, half)
        return (b.app.plugin.dayStateService as DayStatePersistenceService).mergeExternalChange('2026-12')
      })
      expect(b.text(DAY_FILE)).toBe(half)
      expect(places(view).map(([path]) => path)).toEqual([RENAMED])
    })

    test.each([NOON, MORNING])('the place %s of a note that has the old name by now stays with that name', async (slot) => {
      const { b, view } = await taken()
      b.app.wait(1)
      const arrive = () => {
        b.app.vault.put(PATH, noteText(undefined, 'note: the next'))
        saveElsewhere(b, { [PATH]: slot }, Date.now())
      }
      const store = b.app.plugin.dayStateService as DayStatePersistenceService
      const check = store.isCurrent.bind(store)
      // The name is free only after the rename, so at once it comes while the month is checked.
      if (follows === 'at once') {
        jest.spyOn(store, 'isCurrent').mockImplementationOnce((key) => {
          arrive()
          return check(key)
        })
      }
      await rename(b, view, RENAMED, follows === 'at once' ? () => undefined : arrive)
      await b.reload(view)
      expect(slots(b)).toEqual({ [PATH]: slot })
      expect(view.taskInstances.map((row) => row.task.path).sort()).toEqual([RENAMED, PATH])
    })

    /** The day cannot be written until the returned function is called. */
    const refuseDay = (b: Board) => {
      const { vault } = b.app.plugin.app
      const modify = vault.modify.bind(vault)
      vault.modify = (file, text) => file.path === DAY_FILE ? Promise.reject(new Error('EPERM')) : modify(file, text)
      return () => { vault.modify = modify }
    }

    test('a place that could not be written is as it was, and can be given again', async () => {
      const { b, view } = await taken()
      const before = b.text(DAY_FILE)
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
      let allow = () => undefined as void
      await rename(b, view, RENAMED, () => { allow = refuseDay(b) })
      expect(b.text(DAY_FILE)).toBe(before)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('renamed note'), expect.objectContaining({ message: 'EPERM' }))
      allow()
      await b.reload(view)
      await view.taskMutationService.moveInstanceToSlot(view.taskInstances[0], NOON, 0)
      await settled(view)
      await b.reload(view)
      expect(places(view)).toEqual([[RENAMED, NOON]])
      expect(slots(b)).toEqual({ [PATH]: MORNING, [RENAMED]: NOON })
    })

    const goesOnWithout = async (stop: (b: Board) => void) => {
      const { b, view } = await taken()
      await view.startInstance(view.taskInstances.find((row) => row.task.path === PATH)!)
      await settled(view)
      const [{ noteId }] = b.timers()
      expect(noteId).toEqual(expect.any(String))
      await b.stop(view)
      const start = async () => {
        await b.reload(view)
        const { instanceId } = await b.app.duplicate(PATH)
        await view.startInstance(find(view, instanceId))
        await settled(view)
        return instanceId
      }
      const logged = await start()
      await b.stop(view)
      const timed = await start()
      const before = b.text(DAY_FILE)

      await rename(b, view, RENAMED, () => {
        b.app.vault.put(ELSE, noteText('tc-E'))
        stop(b)
      })
      if (follows === 'at once') expect(view.taskInstances.map((row) => row.task.path)).toContain(ELSE)
      expect(b.timers()).toEqual([expect.objectContaining({ instanceId: timed, taskPath: RENAMED })])
      expect(b.runs()).toContainEqual(expect.objectContaining({ instanceId: logged, taskId: noteId, taskPath: RENAMED }))
      expect(b.text(DAY_FILE)).toBe(before)
    }

    test('the timer and the log go with it, and the list is read again, when the month cannot be read', () =>
      goesOnWithout((b) => { b.failing.add(DAY_FILE) }))

    test('the timer and the log go with it, and the list is read again, when the month cannot be written', () =>
      goesOnWithout(refuseDay))
  })

  describe('while the order and the checks of a note follow it to its new ID', () => {
    const RECIPE = 'TaskChute/Recipe/R.md'
    const ELSE = `${TASKS}/Else.md`
    const checked = (...checkedStepIds: string[]) => ({ recipePath: RECIPE, checkedStepIds, stepsUpdatedAt: Date.now(), updatedAt: Date.now() })
    type Day = {
      duplicatedInstances: Copy[]; orders: Record<string, number>; recipeProgress: Record<string, { checkedStepIds: string[] }>
      comments?: unknown[]; deletedInstances: unknown[]; hiddenRoutines: unknown[]; slotOverrides: Record<string, string>
    }
    const month = (b: Board) => read<{ days: Record<string, Day>; metadata: { lastUpdated: string } }>(b, DAY_FILE)
    const checks = (b: Board, view: TaskChuteView) =>
      view['dayStateManager'].getRecipeProgress()[createRecipeProgressKeyForInstance(find(view, b.id), RECIPE)]?.checkedStepIds
    /** A note without an ID, checked, put in order and timed. The list has not been read since. */
    const timed = async () => {
      const b = await board({
        before: (app) => {
          app.vault.put(PATH, noteText(undefined))
          app.vault.put(ELSE, noteText('tc-E'))
          app.plugin.settings.useOrderBasedSort = true
        },
      })
      const view = await b.app.openView()
      const { instanceId } = await b.app.duplicate(PATH)
      await view.taskMutationService.moveInstanceToSlot(find(view, instanceId), EVENING, 0)
      await view.taskMutationService.moveInstanceToSlot(find(view, b.id), 'none', 0)
      view['recipeRunPopover']['host'].setProgress(`task:${PATH}::${RECIPE}`, checked('mine'), b.app.today)
      await settled(view)
      await b.reload(view)
      await view.startInstance(find(view, b.id))
      await settled(view)
      return { b, view, instanceId, id: String(b.timers()[0].noteId) }
    }
    /** Obsidian tells of a written file a little later, and it is read then. */
    const told = async (b: Board, view: TaskChuteView) => {
      const store = b.app.plugin.dayStateService as DayStatePersistenceService
      if (!store.consumeLocalStateWrite(DAY_FILE, String(b.text(DAY_FILE)), Date.now())) {
        view['scheduleExternalStateChangeProcessing'](DAY_FILE, store)
      }
      await new Promise((done) => setTimeout(done, 600))
      await settled(view)
    }
    const moments = {
      'just before the list is read': (_b: Board, _view: TaskChuteView, come: () => void | Promise<void>) => come(),
      'as soon as the list is read': (_b: Board, view: TaskChuteView, come: () => void | Promise<void>) => {
        const store = view['dayStateManager']
        const end = store.endWriteBarrier.bind(store)
        jest.spyOn(store, 'endWriteBarrier').mockImplementationOnce(async () => {
          await end()
          await come()
        })
      },
      'right after the first save': (b: Board, _view: TaskChuteView, come: () => void | Promise<void>) => {
        const { vault } = b.app.plugin.app
        const modify = vault.modify.bind(vault)
        const followed = () => String(b.text(DAY_FILE)).includes(`"task:${b.timers()[0].noteId}::`)
        vault.modify = async (file, text) => {
          await modify(file, text)
          if (file.path !== DAY_FILE || !followed()) return
          vault.modify = modify
          await come()
        }
      },
    }
    type Moment = keyof typeof moments

    test.each(Object.keys(moments) as Moment[])('nothing of it is lost when it comes %s', async (moment) => {
      const { b, view, instanceId, id } = await timed()
      const theirs = month(b)
      b.app.wait(1)
      const at = Date.now()
      const day = theirs.days[b.app.today]
      Object.assign(day.duplicatedInstances[0], { slotKey: NOON, scheduledTime: '13:00', changedAt: { slotKey: at, scheduledTime: at } })
      day.recipeProgress[`task:${id}::${RECIPE}`] = checked('mine', 'theirs')
      day.comments = [{ id: 'c1', at, text: 'today', updatedAt: at }]
      day.deletedInstances.push({ path: ELSE, taskId: 'tc-E', deletionType: 'permanent', deletedAt: at, timestamp: at })
      theirs.days['2026-12-15'] = {
        duplicatedInstances: [], orders: {}, recipeProgress: {}, deletedInstances: [], hiddenRoutines: [], slotOverrides: {},
        comments: [{ id: 'c0', at, text: 'the day before', updatedAt: at }],
      }
      void moments[moment](b, view, () => { b.app.vault.put(DAY_FILE, JSON.stringify(theirs)) })
      await b.reload(view)
      await told(b, view)
      await b.reload(view)
      await settled(view)

      const { days } = month(b)
      const now = days[b.app.today]
      expect(now.duplicatedInstances).toEqual([expect.objectContaining({ instanceId, slotKey: NOON, scheduledTime: '13:00' })])
      expect(find(view, instanceId)).toMatchObject({ slotKey: NOON, task: { scheduledTime: '13:00' } })
      expect(checks(b, view)).toEqual(['mine', 'theirs'])
      expect(now.recipeProgress[`task:${id}::${RECIPE}`].checkedStepIds).toEqual(['mine', 'theirs'])
      expect(now.comments).toEqual([expect.objectContaining({ text: 'today' })])
      expect(now.deletedInstances).toEqual([expect.objectContaining({ path: ELSE, deletionType: 'permanent' })])
      expect(view.taskInstances.map((row) => row.task.path)).toEqual([PATH, PATH])
      expect(days['2026-12-15'].comments).toEqual([expect.objectContaining({ text: 'the day before' })])
      // The place given here followed, too.
      expect(Object.keys(now.orders)).toContain(`${id}::none`)
    })

    test.each(['Obsidian tells of it', 'the list is read again'])('they follow all the same when it says nothing new, once %s', async (once) => {
      const { b, view, id } = await timed()
      let text = ''
      void moments['as soon as the list is read'](b, view, () => { b.app.vault.put(DAY_FILE, text = JSON.stringify(month(b))) })
      await b.reload(view)
      expect(checks(b, view)).toEqual(['mine'])
      expect(b.text(DAY_FILE)).toBe(text)
      if (once === 'Obsidian tells of it') await told(b, view)
      else await b.reload(view)
      await settled(view)
      const { orders, recipeProgress } = month(b).days[b.app.today]
      expect(Object.keys(recipeProgress)).toEqual([`task:${id}::${RECIPE}`])
      expect(Object.keys(orders)).toContain(`${id}::none`)
      expect(Object.keys(orders).filter((key) => key === `${PATH}::none`)).toEqual([])
      expect(checks(b, view)).toEqual(['mine'])
    })

    test('nothing is written while the month cannot be read, and they follow once it can', async () => {
      const { b, view, id } = await timed()
      const theirs = month(b)
      const at = Date.now()
      theirs.days[b.app.today].comments = [{ id: 'c1', at, text: 'theirs', updatedAt: at }]
      const half = JSON.stringify(theirs).slice(0, -40)
      const store = view['dayStateManager']
      const end = store.endWriteBarrier.bind(store)
      jest.spyOn(store, 'endWriteBarrier').mockImplementationOnce(async () => {
        b.app.vault.put(DAY_FILE, half)
        view['scheduleExternalStateChangeProcessing'](DAY_FILE, b.app.plugin.dayStateService as DayStatePersistenceService)
        await end()
      })
      await b.reload(view)
      await settled(view)
      expect(b.text(DAY_FILE)).toBe(half)

      b.app.vault.put(DAY_FILE, JSON.stringify(theirs))
      await told(b, view)
      await b.reload(view)
      await settled(view)
      const { orders, recipeProgress, comments } = month(b).days[b.app.today]
      expect(Object.keys(recipeProgress)).toEqual([`task:${id}::${RECIPE}`])
      expect(Object.keys(orders)).toContain(`${id}::none`)
      expect(comments).toEqual([expect.objectContaining({ text: 'theirs' })])
      expect(checks(b, view)).toEqual(['mine'])
    })

    test('they follow, too, while a save made here is still being written', async () => {
      const { b, view, id } = await timed()
      const { vault } = b.app.plugin.app
      const modify = vault.modify.bind(vault)
      let writing = () => undefined as void
      const started = new Promise<void>((done) => { writing = done })
      void moments['as soon as the list is read'](b, view, () => {
        vault.modify = async (file, text) => {
          await modify(file, text)
          writing()
          await new Promise((done) => setTimeout(done, 30))
        }
        view['recipeRunPopover']['host'].setProgress('task:tc-E::Else.md', checked('else'), b.app.today)
        return started
      })
      await b.reload(view)
      await new Promise((done) => setTimeout(done, 120))
      await settled(view)
      expect(Object.keys(month(b).days[b.app.today].recipeProgress).sort()).toEqual([`task:${id}::${RECIPE}`, 'task:tc-E::Else.md'].sort())
    })

    test('they follow a note that got a new name since', async () => {
      const { b, view, id } = await timed()
      await b.app.vault.rename(PATH, `${TASKS}/Renamed.md`)
      await settled(view)
      await b.reload(view)
      await settled(view)
      const { orders, recipeProgress } = month(b).days[b.app.today]
      expect(Object.keys(recipeProgress)).toEqual([`task:${id}::${RECIPE}`])
      expect(Object.keys(orders)).toContain(`${id}::none`)
    })
  })

  describe('as a comment', () => {
    afterEach(() => document.body.empty())
    const dialog = async (view: TaskChuteView, instanceId: string) => {
      await view['taskCompletionController'].showTaskCompletionModal(find(view, instanceId, 'done'))
      const input = Array.from(document.querySelectorAll<HTMLTextAreaElement>('.taskchute-comment-setting textarea')).pop()
      if (!input) throw new Error('No dialog')
      return input
    }
    const comment = async (b: Board, view: TaskChuteView, instanceId: string, text: string) => {
      const input = await dialog(view, instanceId)
      b.app.wait(1)
      input.value = text
      Array.from(input.closest('.modal')?.querySelectorAll('button') ?? []).find((it) => it.textContent === 'Save')?.click()
      for (let i = 0; i < 5; i++) await settled(view)
    }
    const comments = (b: Board) => (b.runs() as Run[]).map((run) => [run.instanceId, run.executionComment])
    /** The other device had the run with the comment `had`, not the one saved here since. */
    const saveElsewhere = (b: Board, had: Run, text: string) => {
      b.app.wait(1)
      const log = read<{ taskExecutions: Record<string, unknown[]>; meta: { revision: number } }>(b, TIMES)
      const changed = { ...had, executionComment: text, recordedAt: new Date().toISOString(), deviceId: 'other', entryId: 'other:1' }
      log.taskExecutions[b.app.today][0] = changed
      log.meta.revision += 1
      b.app.vault.put('TaskChute/Log/inbox/other/2026-12.jsonl', `${JSON.stringify({
        schemaVersion: 1, op: 'upsert', entryId: 'other:1', deviceId: 'other', monthKey: '2026-12', dateKey: b.app.today,
        recordedAt: changed.recordedAt, payload: changed,
      })}\n`)
      b.app.vault.put(TIMES, JSON.stringify(log))
    }

    test.each(owners)('it is of the run of the note with the ID %s, not of the note with the ID %s that takes the name', async (mine, other) => {
      const b = await board({ before: (app) => app.vault.put(PATH, noteText(mine)) })
      const view = await b.start()
      // The note has its ID by now.
      await b.reload(view)
      await b.stop(view)
      await comment(b, view, b.id, 'Before')
      const [had] = b.runs()
      await comment(b, view, b.id, 'Went well')
      saveElsewhere(b, had, 'Took too long')
      expect((await dialog(view, b.id)).value).toBe('Took too long')

      const id = had.taskId
      expect(id).toEqual(mine ?? expect.any(String))
      b.replace(other)
      await b.reload(view)
      expect(find(view, b.id, 'done').task.file).toBeNull()
      expect((await dialog(view, b.id)).value).toBe('Took too long')
      await comment(b, view, b.id, 'Split it')
      const next = view.taskInstances.find((row) => row.state === 'idle')
      if (!next) throw new Error('No row of the other note')
      await view.startInstance(next)
      await settled(view)
      await b.reload(view)
      await b.stop(view)
      await comment(b, view, next.instanceId, 'Of the other note')
      const both = [[b.id, 'Split it'], [next.instanceId, 'Of the other note']]
      expect(comments(b)).toEqual(both)
      expect(b.runs()[0].taskId).toBe(id)

      b.app.closeViews()
      const again = await b.app.openView()
      await settled(again)
      expect((await dialog(again, b.id)).value).toBe('Split it')
      expect((await dialog(again, next.instanceId)).value).toBe('Of the other note')
      expect(comments(b)).toEqual(both)
    })
  })
})

describe('note identity across row edits and deletion', () => {
  test.each(ids)('a completed same-day replacement can be deleted after the first ID was %s', async how => {
    if (how === 'refused') refuseIds()
    const b = await board({ before: app => app.vault.put(PATH, noteText(undefined)) })
    const view = await b.start()
    const first = b.timers()[0]
    expect(first.noteId).toEqual(how === 'given' ? expect.any(String) : undefined)
    await b.stop(view)
    await b.reload(view)
    await deleteDone(view)
    expect(b.text()).toBeUndefined()
    expect(b.runs()).toEqual([])

    b.make('tc-new')
    const [deletion] = view.getCurrentDayState().deletedInstances
    expect(await view.restoreDeletedTask(deletion)).toBe(true)
    await b.reload(view)
    expect(b.rows(view)).toEqual([['tc-new', 'idle', 'note']])
    await view.startInstance(b.app.row(PATH))
    await settled(view)
    expect(b.running(view).instanceId).toBe(first.instanceId)
    await b.stop(view)
    await b.reload(view)
    expect(b.rows(view)).toEqual([['tc-new', 'done', 'note']])
    await deleteDone(view)
    expect({ note: b.text(), runs: b.runs() }).toEqual({ note: undefined, runs: [] })
  })

  describe('the clicked completed row and its refusal notice', () => {
    const refusal = '記録とノートの対応が確認できないため、元の記録を保持しています。'
    const locale = getCurrentLocale()
    afterEach(() => {
      setObsidianLanguage(locale)
      document.body.replaceChildren()
    })

    test.each(['en', 'ja'] as const)('a refused estimate explains the mismatch in %s', async language => {
      const b = await board()
      const view = await b.app.openView()
      const row = b.app.row(PATH)
      b.replace('tc-B')
      const before = b.text()
      setObsidianLanguage(language)
      expect(getCurrentLocale()).toBe(language)
      ;(Notice as unknown as jest.Mock).mockClear()
      await view['dayForecastController']['save'](row, 35, Promise.resolve())
      expect(b.text()).toBe(before)
      expect(Notice).toHaveBeenCalledWith(language === 'ja' ? refusal :
        'Could not confirm that this note belongs to the task. The original record was kept.')
    })

    const completedPair = async (routine: boolean, replace: boolean) => {
      refuseIds()
      const fields = routine ? 'isRoutine: true\nroutine_type: daily\nroutine_enabled: true' : 'isRoutine: false'
      const b = await board({ before: app => app.vault.put(PATH, noteText(undefined, fields)) })
      // The first run predates this session. Only the second has local evidence of its file.
      const day = b.app.today
      b.app.vault.put(`TaskChute/Log/${day.slice(0, 7)}-tasks.json`, JSON.stringify({ taskExecutions: { [day]: [{
        taskPath: PATH, taskTitle: 'Work', instanceId: b.id, startTime: '07:00:00', stopTime: '07:10:00', durationSec: 600,
      }] } }))
      const view = await b.app.openView()
      const original = b.app.row(PATH)
      expect(original.state).toBe('done')
      const file = original.task.file
      expect(file).toBeInstanceOf(TFile)
      const copy = await view['duplicateInstance'](original, true)
      if (!copy) throw new Error('No duplicate')
      await view.startInstance(copy)
      await flush()
      await b.stop(view)
      expect(b.runs().map(run => [run.instanceId, run.taskId])).toEqual([[b.id, undefined], [copy.instanceId, undefined]])
      if (replace) {
        b.remove()
        b.app.vault.put(PATH, noteText('tc-B', fields))
      }
      await b.reload(view)
      const rows = view.taskInstances.filter(row => row.state === 'done' && row.task.path === PATH)
      expect(rows.map(row => row.instanceId)).toEqual([b.id, copy.instanceId])
      const [first, second] = rows
      expect(notes.startedNote(b.app.plugin.app, day, first.instanceId)).toBeUndefined()
      expect(notes.startedNote(b.app.plugin.app, day, second.instanceId)).toBe(file)
      if (replace) {
        expect(second.task).toBe(first.task)
        expect(second.task.taskId).toBe('tc-B')
        expect(second.task.file).not.toBe(file)
      }
      return { b, view, second }
    }

    test('the estimate on the second row protects the replacement even when both rows share their task', async () => {
      const { b, view, second } = await completedPair(false, true)
      const before = b.text()
      await view['dayForecastController']['save'](second, 35, Promise.resolve())
      expect(b.text()).toBe(before)
    })

    test.each([
      ['set', true], ['remove', true], ['set', false], ['remove', false],
    ] as const)('%s routine from the second row (file replaced: %s)', async (operation, replace) => {
      setObsidianLanguage('ja')
      const { b, view, second } = await completedPair(operation === 'remove', replace)
      const before = b.text()
      const runs = b.runs()
      const item = document.body.createDiv()
      // ItemView's mock only records listeners. Use the view's DOM fallback for a real click.
      Object.assign(view, { registerDomEvent: undefined })
      const checked = jest.spyOn(notes, 'startedNote')
      view.taskListRenderer['actions'].renderRoutineButton(item, second)
      item.querySelector<HTMLButtonElement>('.routine-button')!.click()
      // The routine button defers opening an existing routine by 50ms on a tap.
      if (operation === 'remove') await new Promise(resolve => setTimeout(resolve, 60))
      const form = document.querySelector<HTMLFormElement>('.routine-edit-modal form')!
      expect(form).not.toBeNull()
      ;(Notice as unknown as jest.Mock).mockClear()
      if (operation === 'remove') form.querySelector<HTMLButtonElement>('.mod-secondary')!.click()
      else {
        form.querySelector<HTMLInputElement>('input[type="time"]')!.value = '08:00'
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      }
      await settled(view)
      expect(b.runs()).toEqual(runs)
      if (replace) {
        expect({ note: b.text(), checkedRow: checked.mock.calls[0]?.[2] }).toEqual({
          note: before, checkedRow: second.instanceId,
        })
        expect(Notice).toHaveBeenCalledWith(refusal)
      } else {
        expect(parseFrontmatterFromContent(b.text()!)?.isRoutine).toBe(operation === 'set')
      }
    })
  })

  describe('editing the note from a row', () => {
    const recipe = 'TaskChute/Recipes/Steps.md'
    const goal = 'Goals/Trip.md'
    const moved = `${TASKS}/Renamed.md`
    const actions = [
      ['schedule', 'scheduled_time', '12:34'],
      ['estimate', 'estimatedMinutes', 35],
      ['goal', 'goal', '[[Goals/Trip]]'],
      ['recipe', 'recipe', `[[${recipe}]]`],
      ['remove recipe', 'recipe', undefined],
      ['move', 'target_date', '2026-12-20'],
      ['start today', 'target_date', '2026-12-17'],
      ['routine', 'isRoutine', true],
      ['detach', 'isRoutine', false],
    ] as const

    const locale = getCurrentLocale()
    beforeEach(() => setObsidianLanguage('ja'))
    afterEach(() => {
      setObsidianLanguage(locale)
      document.body.replaceChildren()
    })

    test('navigation can edit an unnumbered routine without a task list row', async () => {
      const b = await board({ before: app => app.vault.put(PATH, noteText(undefined, 'isRoutine: true\nroutine_type: daily')) })
      const view = await b.app.openView()
      const navigationContent = document.body.createDiv()
      const navigation = new NavigationRoutineController({
        app: b.app.plugin.app, plugin: { pathManager: b.pm }, navigationContent,
        getWeekdayNames: () => [], tv: (_key, fallback) => fallback,
        showRoutineEditModal: view.showRoutineEditModal.bind(view),
      })
      navigation.renderRoutineList()
      navigationContent.querySelector<HTMLButtonElement>('.routine-edit-btn')!.click()
      const form = document.querySelector<HTMLFormElement>('.routine-edit-modal form')!
      form.querySelector<HTMLInputElement>('input[type="time"]')!.value = '08:00'
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await settled(view)
      expect(parseFrontmatterFromContent(b.text()!)?.scheduled_time).toBe('08:00')
    })

    test('Remove recipe in the task settings keeps a replacement linked', async () => {
      const link = `recipe: "[[${recipe}]]"`
      const b = await board({
        settings: { recipeFeatureEnabled: true },
        before: app => {
          app.vault.put(recipe, '# Steps')
          app.vault.put(PATH, noteText('tc-A', link))
        },
      })
      const view = await b.app.openView()
      const open = jest.spyOn(RecipeManagerModal.prototype, 'open').mockImplementation(() => undefined)
      view['showRecipeSelectModal'](b.app.row(PATH))
      const modal = open.mock.contexts[0] as RecipeManagerModal
      b.remove()
      b.app.vault.put(PATH, noteText('tc-B', link))
      ;(Notice as unknown as jest.Mock).mockClear()
      await modal['unassignFromTask']()
      expect(b.text()).toBe(noteText('tc-B', link))
      expect(Notice).toHaveBeenCalledWith('記録とノートの対応が確認できないため、元の記録を保持しています。')
    })

    test.each(['start today', 'routine', 'estimate', 'project'])('a completed row still protects a replacement after ID assignment failed (%s)', async action => {
      refuseIds()
      const b = await board({ before: app => app.vault.put(PATH, noteText(undefined)) })
      const view = await b.start()
      await b.stop(view)
      b.replace('tc-B')
      await b.reload(view)
      expect(b.rows(view)).toEqual([['tc-B', 'done', 'note']])
      const row = b.app.row(PATH)
      const before = b.text()
      const runs = b.runs()
      ;(Notice as unknown as jest.Mock).mockClear()
      if (action === 'start today') {
        b.app.wait(1440)
        await view.startInstance(row)
      } else if (action === 'routine') {
        await view.routineController.setRoutineTaskWithDetails(row.task, document.createElement('button'), '08:00', 'daily', {}, undefined, row)
      } else if (action === 'project') {
        Object.assign(view, { registerDomEvent: undefined })
        const item = document.body.createDiv()
        view.taskListRenderer['actions'].renderProject(item, row)
        item.querySelector<HTMLElement>('.taskchute-project-button')!.click()
        await flush()
        const choices = document.querySelectorAll<HTMLElement>('.taskchute-project-picker .suggestion-item')
        Array.from(choices).find(choice => choice.textContent === 'Other')!.click()
      } else await view['dayForecastController']['save'](row, 35, Promise.resolve())
      await settled(view)
      expect(b.text()).toBe(before)
      expect(b.timers()).toEqual([])
      expect(b.runs('2026-12-16')).toEqual(runs)
      expect(Notice).toHaveBeenCalledWith('記録とノートの対応が確認できないため、元の記録を保持しています。')
    })

    test('a refused move leaves a running timer and its day unchanged', async () => {
      const b = await board()
      const view = await b.start()
      const row = b.running(view)
      b.replace('tc-B')
      const timers = b.timers()
      const state = JSON.stringify(view.getCurrentDayState())
      const before = b.text()
      expect(await view['taskScheduleController'].moveTaskToDate(row, '2026-12-20')).toBe(false)
      await settled(view)
      expect(b.text()).toBe(before)
      expect(b.timers()).toEqual(timers)
      expect(JSON.stringify(view.getCurrentDayState())).toBe(state)
      expect(row.date).toBe(b.app.today)
    })

    describe.each(actions)('%s', (action, key, value) => {
      const prepare = async (id?: string) => {
        const more = action === 'remove recipe' ? `recipe: "[[${recipe}]]"` : action === 'detach' ? 'isRoutine: true' : ''
        const b = await board({ before: app => app.vault.put(PATH, noteText(id, more)) })
        const view = await b.app.openView()
        const row = b.app.row(PATH)
        const app = b.app.plugin.app
        const file = b.app.vault.put(recipe, '# Steps')
        b.app.vault.put(goal, '# Trip')
        if (action === 'start today') b.app.wait(1440)
        if (action === 'schedule') view['showScheduledTimeEditModal'](row)
        if (action === 'goal') {
          Object.assign(b.app.plugin.settings, { goalFeatureEnabled: true, goalsFolder: 'Goals' })
          jest.spyOn(goalLinks, 'waitForIndexed').mockResolvedValue()
          jest.spyOn(GoalPickerModal.prototype, 'open').mockImplementation(() => undefined)
          view['taskGoalController'].showPicker(row)
        }
        const write = async () => {
          switch (action) {
            case 'schedule': {
              const form = document.querySelector<HTMLFormElement>('.scheduled-time-form')!
              form.querySelector('input')!.value = '12:34'
              form.dispatchEvent(new Event('submit', { cancelable: true }))
              break
            }
            case 'estimate': await view['dayForecastController']['save'](row, 35, Promise.resolve()); break
            case 'goal': {
              const picker = jest.mocked(GoalPickerModal.prototype.open).mock.contexts[0] as GoalPickerModal
              await picker['options'].onSubmit(goal)
              break
            }
            case 'recipe':
            case 'remove recipe': {
              const modal = new RecipeSelectModal(app, { instance: row, service: view.recipeService, onAssigned: jest.fn() })
              if (action === 'recipe') await modal['assign']({
                path: recipe, file, title: 'Steps', schemaVersion: 2, goal: '', steps: [], qualityChecks: [], constraints: [],
              })
              else await modal['unassign']()
              break
            }
            case 'move': await view['taskScheduleController'].moveTaskToDate(row, '2026-12-20'); break
            case 'start today': await view.startInstance(row); break
            case 'routine': await view.routineController.setRoutineTaskWithDetails(row.task, document.createElement('button'), '08:00', 'daily', {}, undefined, row); break
            case 'detach': await view.routineController.toggleRoutine(row.task, undefined, row); break
          }
          await settled(view)
        }
        return { b, row, view, write, more }
      }

      test.each(['replaced', 'missing reference', 'changed ID', 'replaced during write', 'both unnumbered'])('refuses to write (%s) without changing the day or timer', async change => {
        const { b, row, view, write, more } = await prepare(change === 'both unnumbered' ? undefined : 'tc-A')
        if (change === 'replaced during write') {
          const manager = b.app.plugin.app.fileManager
          const process = manager.processFrontMatter.bind(manager)
          jest.spyOn(manager, 'processFrontMatter').mockImplementationOnce(async (file, update) => {
            b.remove()
            b.app.vault.put(PATH, noteText('tc-A', more))
            await process(file, update)
          })
        } else if (change !== 'changed ID') b.remove()
        if (change === 'missing reference') row.task.file = null
        const id = change === 'both unnumbered' ? undefined : change.startsWith('replaced') ? 'tc-A' : 'tc-B'
        b.app.vault.put(PATH, noteText(id, more))
        const snapshot = () => JSON.stringify([
          b.text(), b.timers(), b.runs('2026-12-16'), view.getCurrentDayState(),
          row.state, row.date, row.task.frontmatter, row.task.isRoutine, row.slotKey,
        ])
        const before = snapshot()
        ;(Notice as unknown as jest.Mock).mockClear()
        await write()
        expect(snapshot()).toBe(before)
        expect(Notice).toHaveBeenCalledWith('記録とノートの対応が確認できないため、元の記録を保持しています。')
      })

      test.each([['original', undefined], ['renamed', undefined], ['renamed', 'tc-A']] as const)('writes to the %s note (ID %s)', async (change, id) => {
        const { b, write } = await prepare(id)
        if (change === 'renamed') {
          b.app.vault.silence()
          await b.app.vault.rename(PATH, moved)
          b.app.vault.put(PATH, noteText('tc-B'))
        }
        await write()
        if (action === 'start today') expect(b.timers()[0]?.taskPath).toBe(change === 'renamed' ? moved : PATH)
        const fields = parseFrontmatterFromContent(b.text(change === 'renamed' ? moved : PATH)!)
        expect(fields?.[key]).toBe(value)
        if (change === 'renamed') expect(b.text()).toBe(noteText('tc-B'))
      })
    })
  })

  describe('a completed numbered row replaced with the same taskId', () => {
    const recipe = 'TaskChute/Recipes/Steps.md'
    const goal = 'Goals/Trip.md'
    const moved = `${TASKS}/Renamed.md`
    const refusal = 'Could not confirm that this note belongs to the task. The original record was kept.'
    const actions = [
      ['estimate', 'estimatedMinutes', 35],
      ['goal', 'goal', '[[Goals/Trip]]'],
      ['recipe', 'recipe', `[[${recipe}]]`],
      ['remove recipe', 'recipe', undefined],
      ['schedule', 'scheduled_time', '12:34'],
      ['move', 'target_date', '2026-12-20'],
      ['project', 'project', '[[TaskChute/Project/Other]]'],
      ['routine', 'isRoutine', true],
      ['change type', 'ai_task', true],
    ] as const

    const locale = getCurrentLocale()
    beforeEach(() => setObsidianLanguage('en'))
    afterEach(() => {
      setObsidianLanguage(locale)
      document.body.replaceChildren()
    })

    const prepareCompleted = async (action: (typeof actions)[number][0], change: 'replaced' | 'original' | 'renamed') => {
      const more = action === 'remove recipe'
        ? `recipe: "[[${recipe}]]"`
        : `project: ${LINK}`
      const b = await board({
        settings: { recipeFeatureEnabled: true },
        before: app => app.vault.put(PATH, noteText('tc-A', more)),
      })
      const app = b.app.plugin.app
      const recipeFile = b.app.vault.put(recipe, '# Steps')
      b.app.vault.put(goal, '# Trip')
      if (action === 'change type') {
        Object.assign(b.app.plugin, { licenseManager: createFakeLicenseManager(true) })
        app.vault.process = async (file: TFile, update: (data: string) => string) => {
          const entry = b.app.vault.files.get(file.path)
          if (!entry) throw new Error('ENOENT')
          entry.text = update(entry.text)
          return entry.text
        }
      }
      const view = await b.start()
      const originalFile = b.app.vault.files.get(PATH)!.file
      await b.stop(view)
      const replacementText = noteText('tc-A', more).replace('## Prompt\n', '## Prompt\nReplacement body\n')
      let targetPath = PATH
      if (change === 'replaced') {
        b.remove()
        const replacementFile = b.app.vault.put(PATH, replacementText)
        expect(replacementFile).not.toBe(originalFile)
      } else if (change === 'renamed') {
        targetPath = moved
        await b.app.vault.rename(PATH, moved)
      }
      await b.reload(view)
      const row = view.taskInstances.find(inst => inst.state === 'done' && inst.task.path === targetPath)!
      expect(row).toBeDefined()
      expect(row.task.taskId).toBe('tc-A')
      if (change === 'replaced') expect(row.task.file).not.toBe(originalFile)
      else expect(row.task.file).toBe(originalFile)

      if (action === 'schedule') view['showScheduledTimeEditModal'](row)
      if (action === 'goal') {
        Object.assign(b.app.plugin.settings, { goalFeatureEnabled: true, goalsFolder: 'Goals' })
        jest.spyOn(goalLinks, 'waitForIndexed').mockResolvedValue()
        jest.spyOn(GoalPickerModal.prototype, 'open').mockImplementation(() => undefined)
        view['taskGoalController'].showPicker(row)
      }
      if (action === 'change type') {
        await view.taskCreationController.showChangeTaskTypeModal(row)
      }

      const write = async () => {
        switch (action) {
          case 'estimate':
            await view['dayForecastController']['save'](row, 35, Promise.resolve())
            break
          case 'goal': {
            const picker = jest.mocked(GoalPickerModal.prototype.open).mock.contexts[0] as GoalPickerModal
            await picker['options'].onSubmit(goal)
            break
          }
          case 'recipe':
          case 'remove recipe': {
            const modal = new RecipeSelectModal(app, { instance: row, service: view.recipeService, onAssigned: jest.fn() })
            if (action === 'recipe') {
              await modal['assign']({
                path: recipe, file: recipeFile, title: 'Steps', schemaVersion: 2, goal: '', steps: [], qualityChecks: [], constraints: [],
              })
            } else {
              await modal['unassign']()
            }
            break
          }
          case 'schedule': {
            const form = document.querySelector<HTMLFormElement>('.scheduled-time-form')!
            form.querySelector('input')!.value = '12:34'
            form.dispatchEvent(new Event('submit', { cancelable: true }))
            break
          }
          case 'move':
            await view['taskScheduleController'].moveTaskToDate(row, '2026-12-20')
            break
          case 'project': {
            Object.assign(view, { registerDomEvent: undefined })
            const item = document.body.createDiv()
            view.taskListRenderer['actions'].renderProject(item, row)
            item.querySelector<HTMLElement>('.taskchute-project-button')!.click()
            await flush()
            const choices = document.querySelectorAll<HTMLElement>('.taskchute-project-picker .suggestion-item')
            Array.from(choices).find(choice => choice.textContent === 'Other')!.click()
            break
          }
          case 'routine':
            await view.routineController.setRoutineTaskWithDetails(row.task, document.createElement('button'), '08:00', 'daily', {}, undefined, row)
            break
          case 'change type': {
            const modal = document.querySelector<HTMLElement>('.modal-container')!
            modal.querySelector<HTMLButtonElement>('.task-type-option[data-task-type="ai"]')!.click()
            const prompt = modal.querySelector<HTMLTextAreaElement>('.ai-task-prompt-input')!
            prompt.value = 'Updated prompt'
            prompt.dispatchEvent(new Event('input', { bubbles: true }))
            modal.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
            break
          }
        }
        await settled(view)
      }
      return { b, targetPath, replacementText, write }
    }

    test.each(actions)('refuses %s on the replacement note without modifying it', async (action) => {
      const { b, targetPath, replacementText, write } = await prepareCompleted(action, 'replaced')
      ;(Notice as unknown as jest.Mock).mockClear()
      await write()
      expect(b.text(targetPath)).toBe(replacementText)
      expect(Notice).toHaveBeenCalledWith(refusal)
    })

    test.each(actions)('allows %s on the original note', async (action, key, value) => {
      const { b, targetPath, write } = await prepareCompleted(action, 'original')
      ;(Notice as unknown as jest.Mock).mockClear()
      await write()
      const fields = parseFrontmatterFromContent(b.text(targetPath)!)
      expect(fields?.[key]).toBe(value)
    })

    test.each(actions)('allows %s on the renamed original note', async (action, key, value) => {
      const { b, targetPath, write } = await prepareCompleted(action, 'renamed')
      ;(Notice as unknown as jest.Mock).mockClear()
      await write()
      const fields = parseFrontmatterFromContent(b.text(targetPath)!)
      expect(fields?.[key]).toBe(value)
    })
  })

  /** Hold the ID write, or the ownership check after the note got its ID. */
  const held = async (minutes = 0, afterNote = false) => {
    const b = await board({ before: app => app.vault.put(PATH, noteText(undefined)) })
    if (minutes) b.app.wait(minutes)
    let release = () => undefined as void
    const gate = new Promise<void>((resolve) => { release = resolve })
    if (afterNote) {
      const settle = notes.settleOwner
      jest.spyOn(notes, 'settleOwner').mockImplementation(async (...args) => {
        if (args[1] === PATH && args[2]) await gate
        return settle(...args)
      })
    } else {
      const { fileManager } = b.app.plugin.app
      const write = fileManager.processFrontMatter.bind(fileManager)
      fileManager.processFrontMatter = async (...args) => {
        await gate
        await write(...args)
      }
    }
    const view = await b.start()
    expect(b.running(view).task.path).toBe(PATH)
    expect(b.timers()).toEqual([expect.objectContaining({ instanceId: b.id })])
    expect(b.timers()[0].noteId).toBeUndefined()
    return { b, view, release: async () => { release(); await settled(view) } }
  }

  describe('deleting from the reloaded timer row', () => {
    const locale = getCurrentLocale()
    const timerPath = 'TaskChute/Log/running-task.json'
    const dayPath = 'TaskChute/Log/2026-12-state.json'
    const refusal = 'Could not confirm that this note belongs to the task. The original record was kept.'

    beforeEach(() => setObsidianLanguage('en'))
    afterEach(() => {
      setObsidianLanguage(locale)
      document.body.replaceChildren()
    })

    async function clickDelete(view: TaskChuteView, row: ReturnType<Board['running']>, permanent = false, rendered?: HTMLElement) {
      // ItemView's mock does not attach listeners. Use the view's native DOM fallback.
      Object.assign(view, { registerDomEvent: undefined })
      const item = rendered ?? document.body.createDiv()
      if (!rendered) view.taskListRenderer['actions'].renderSettingsButton(item, row)
      item.querySelector<HTMLButtonElement>('.settings-task-button')!.click()
      document.querySelector<HTMLElement>('.task-settings-tooltip .delete-item')!.click()
      const modal = document.querySelector<HTMLElement>('.taskchute-confirm-modal')!
      if (row.task.file) expect(modal.textContent).toContain(permanent ? 'cannot be restored' : 'goes to the trash')
      jest.mocked(Notice).mockClear()
      modal.querySelector<HTMLButtonElement>('.mod-warning')!.click()
      await settled(view)
    }

    const editStart = async (b: Board, view: TaskChuteView) => {
      const row = b.running(view)
      const earlier = new Date(row.startTime!.getTime() - 600_000)
      const value = [earlier.getHours(), earlier.getMinutes()].map(n => String(n).padStart(2, '0')).join(':')
      await view.taskTimeController['updateRunningInstanceStartTime'](row, value)
      return earlier.toISOString()
    }

    async function checkDeletion(b: Board, view: TaskChuteView, path: string, replaced: boolean, done = false) {
      const row = view.taskInstances.find(r => r.state === (done ? 'done' : 'running'))!
      const file = b.app.vault.files.get(path)!.file
      expect(row.task.file).toBe(file)
      const saved = () => [b.text(path), b.text(timerPath), b.text(dayPath), b.text('TaskChute/Log/2026-12-tasks.json')]
      const before = saved()
      const trash = jest.spyOn(b.app.plugin.app.fileManager, 'trashFile')
      await clickDelete(view, row)
      const immediate = saved()
      await b.reload(view)
      if (replaced) {
        expect([immediate, saved()]).toEqual([before, before])
        expect(trash).not.toHaveBeenCalled()
        expect(Notice).toHaveBeenCalledWith(refusal)
        expect(view.taskInstances).toContainEqual(expect.objectContaining({ state: row.state, instanceId: row.instanceId }))
      } else {
        expect(trash).toHaveBeenCalledWith(file)
        expect(b.text(path)).toBeUndefined()
        expect(b.timers()).toEqual([])
        expect(view.getCurrentDayState().deletedInstances).toMatchObject([{ path }])
      }
    }

    test.each(['replacement', 'original', 'renamed'])('delete after a normal stop and reload: %s', async which => {
      const b = await board()
      const view = await b.start()
      const file = b.running(view).task.file!
      await b.stop(view)
      expect(b.runs()).toMatchObject([{ taskId: 'tc-A', durationSec: 600 }])
      const path = which === 'renamed' ? `${TASKS}/Moved.md` : PATH
      if (which === 'replacement') {
        const text = b.text()!
        b.remove()
        expect(b.app.vault.put(PATH, text + 'Replacement body\n')).not.toBe(file)
      } else if (which === 'renamed') await b.app.vault.rename(PATH, path)
      await b.reload(view)
      await checkDeletion(b, view, path, which === 'replacement', true)
      if (which !== 'replacement') {
        expect(b.app.plugin.app.fileManager.trashFile).toHaveBeenCalledTimes(1)
        expect(b.app.plugin.app.fileManager.trashFile).toHaveBeenCalledWith(file)
        expect(b.runs()).toEqual([])
      }
    })

    describe('overlapping timer writes', () => {
      test.each([
        ['replacement', true, false, false],
        ['rename then replacement', true, true, false],
        ['original', false, false, false],
        ['renamed original', false, true, false],
        ['replacement and failed edit', true, false, true],
      ] as const)('%s', async (_, replaced, rename, fail) => {
        const { b, view, release } = await held(60, true)
        const row = b.running(view)
        const file = row.task.file!
        const id = notes.lateIds.get(file)
        expect(id).toBeTruthy()
        const [first] = b.timers()
        const path = rename ? `${TASKS}/Moved.md` : PATH
        const replace = () => {
          const text = b.text(path)!
          b.remove(true, path)
          expect(b.app.vault.put(path, text + 'Replacement body\n')).not.toBe(file)
        }
        const { adapter } = b.app.plugin.app.vault
        const write = adapter.write.bind(adapter)
        let resume = () => undefined as void
        const gate = new Promise<void>(resolve => { resume = resolve })
        let pending = false
        const spy = jest.spyOn(adapter, 'write').mockImplementation(async (target, data, options) => {
          if (target === timerPath && !pending) {
            pending = true
            await gate
            if (fail) throw new Error('write failed')
          }
          await write(target, data, options)
        })
        Object.assign(view, { registerDomEvent: undefined })
        const item = document.body.createDiv()
        view.taskListRenderer['rowController'].renderTimeRangeDisplay(item, row)
        item.querySelector<HTMLElement>('.task-time-start')!.click()
        const earlier = new Date(Date.parse(first.startTime) - 600_000)
        const input = document.querySelector<HTMLInputElement>('.taskchute-time-popup-input')!
        input.value = [earlier.getHours(), earlier.getMinutes()].map(n => String(n).padStart(2, '0')).join(':')
        document.querySelector<HTMLButtonElement>('.taskchute-time-popup-btn-save')!.click()
        await flush()
        expect(pending).toBe(true)
        expect(b.timers()).toEqual([first])
        const renamed = rename ? b.app.vault.rename(PATH, path) : undefined
        if (rename) expect(file.path).toBe(path)
        else if (replaced) replace()
        resume()
        await flush()
        await release()
        await renamed
        spy.mockRestore()
        expect(b.timers()).toMatchObject([{
          instanceId: first.instanceId, date: first.date, noteId: id, taskPath: path,
          startTime: fail ? first.startTime : earlier.toISOString(),
        }])
        if (rename && replaced) replace()
        await b.reload(view)
        await checkDeletion(b, view, path, replaced)
      })
    })

    describe.each(['original', 'renamed', 'replacement'])('completed deletion guard (%s)', which => {
      test.each(['moved', 'pending'])('delete after %s stop', async action => {
        const b = await board()
        const view = await b.start()
        Object.assign(view, { registerDomEvent: undefined })
        const original = b.running(view).task.file
        const date = b.app.today
        const path = which === 'renamed' ? `${TASKS}/Moved.md` : PATH
        const header = document.body.createDiv()
        if (action === 'moved') {
          view.taskHeaderController['renderDateNavigation'](header)
          const item = document.body.createDiv()
          view.taskListRenderer['actions'].renderSettingsButton(item, b.running(view))
          item.querySelector<HTMLButtonElement>('.settings-task-button')!.click()
          document.querySelector<HTMLElement>('.tooltip-item[title="Move the task to another date"]')!.click()
          document.querySelector<HTMLButtonElement>('.taskchute-move-calendar__day[data-date="2026-12-17"]')!.click()
          await flush()
          expect(b.timers()[0].date).toBe('2026-12-17')
          // Tomorrow's stop button is disabled until that day arrives.
          b.app.wait(24 * 60)
          header.querySelectorAll<HTMLButtonElement>('.date-nav-arrow')[1].click()
          await flush()
          expect(view.getCurrentDateString()).toBe(b.app.today)
        }
        const replaced = which === 'replacement'
        if (replaced) {
          const text = b.text()!
          b.remove()
          expect(b.app.vault.put(PATH, text + 'Replacement body\n')).not.toBe(original)
        } else if (path !== PATH) await b.app.vault.rename(PATH, path)
        await b.reload(view)
        const row = b.running(view)
        expect(row.task.file).toBe(b.app.vault.files.get(path)!.file)
        if (replaced) {
          await clickDelete(view, row)
          expect(Notice).toHaveBeenCalledWith(refusal)
        }
        b.app.wait(10)
        const item = document.body.createDiv()
        view.taskListRenderer['rowController'].renderPlayStopButton(item, row, view.getCurrentDateString() > b.app.today)
        view.taskListRenderer['actions'].renderSettingsButton(item, row)
        let release = () => undefined as void
        let waiting = false
        if (action === 'pending') {
          const gate = new Promise<void>(resolve => { release = resolve })
          const writer = view.executionLogService['deltaWriter']
          const append = writer.appendEntry.bind(writer)
          jest.spyOn(writer, 'appendEntry').mockImplementationOnce(async (...args) => {
            waiting = true
            await gate
            await append(...args)
          })
        }
        const trash = jest.spyOn(b.app.plugin.app.fileManager, 'trashFile')
        const text = b.text(path)
        jest.mocked(view.renderTaskList).mockClear()
        item.querySelector<HTMLButtonElement>('.play-stop-button.stop')!.click()
        await flush()
        expect(row.state).toBe('done')
        expect(b.timers()).toEqual([])
        if (action === 'pending') {
          expect(waiting).toBe(true)
          expect(b.runs()).toEqual([])
          expect(view.renderTaskList).not.toHaveBeenCalled()
          expect(view.taskInstances).toContain(row)
          expect(item.isConnected).toBe(true)
          item.querySelector<HTMLButtonElement>('.settings-task-button')!.click()
          document.querySelector<HTMLElement>('.task-settings-tooltip .delete-item')!.click()
          jest.mocked(Notice).mockClear()
          document.querySelector<HTMLButtonElement>('.taskchute-confirm-modal .mod-warning')!.click()
          await flush()
          release()
          await settled(view)
        } else {
          await settled(view)
          expect(b.runs(date)).toHaveLength(1)
          header.querySelector<HTMLButtonElement>('.date-nav-arrow')!.click()
          await flush()
          expect(view.getCurrentDateString()).toBe(date)
          const done = view.taskInstances.find(r => r.state === 'done')!
          expect(done.task.file).toBe(row.task.file)
          await clickDelete(view, done)
        }
        const immediate = b.text(path)
        await b.reload(view)
        if (replaced) {
          expect([immediate, b.text(path)]).toEqual([text, text])
          expect(trash).not.toHaveBeenCalled()
          expect(Notice).toHaveBeenCalledWith(refusal)
          expect(b.runs(date)).toMatchObject([{ taskId: 'tc-A', durationSec: action === 'pending' ? 600 : 87000 }])
          expect(view.getCurrentDayState().deletedInstances).toEqual([])
          expect(view.taskInstances.some(r => r.state === 'done')).toBe(true)
        } else {
          expect(trash).toHaveBeenCalledWith(original)
          expect(b.text(path)).toBeUndefined()
          expect(b.runs(date)).toHaveLength(0)
        }
      })
    })

    describe.each(['actions', 'reminder'])('menu edit on a task row: %s', kind => {
      const openSettings = async (view: TaskChuteView, row: TaskChuteView['taskInstances'][number]) => {
        Object.assign(view, { registerDomEvent: undefined })
        const item = document.body.createDiv()
        view.taskListRenderer['actions'].renderSettingsButton(item, row)
        jest.mocked(Notice).mockClear()
        item.querySelector<HTMLButtonElement>('.settings-task-button')!.click()
        const menu = Array.from(document.querySelectorAll<HTMLElement>('.task-settings-tooltip .tooltip-item'))
        menu.find(el => el.textContent?.includes(kind === 'actions' ? 'Actions' : '⏰'))!.click()
        await flush()
        return document.querySelector<HTMLElement>(kind === 'actions' ? '.task-actions-modal' : '.taskchute-reminder-settings-modal')
      }

      test.each([
        'save', 'clear', 'original', 'renamed', 'later timer',
        'edit then replace', 'replace then edit', 'late ID replacement', 'late ID original',
        'late ID edit replacement', 'late ID edit original',
        'late ID failed replacement', 'late ID failed original',
        'late ID lost response replacement', 'late ID lost response original', 'late ID lost response renamed',
        'edit original', 'edit then rename', 'edit then restart',
      ])('reselected completed row: %s', async which => {
        const late = which.startsWith('late ID')
        const body = noteText(late ? undefined : 'tc-A', 'reminder_time: "08:30"\ntask_actions: [{"type":"open_url","url":"https://example.invalid/old"}]')
        const b = await board({ before: app => app.vault.put(PATH, body) })
        Object.assign(b.app.plugin.app.metadataCache, { offref: () => undefined })
        const reminder = jest.fn()
        Object.assign(b.app.plugin, {
          reminderManager: { buildTodaySchedules: jest.fn(), onTaskComplete: jest.fn(), onTaskReminderTimeChanged: reminder },
        })
        const lostResponse = which.startsWith('late ID lost response')
        if (lostResponse) {
          const manager = b.app.plugin.app.fileManager
          const write = manager.processFrontMatter.bind(manager)
          jest.spyOn(manager, 'processFrontMatter').mockImplementationOnce(async (...args) => {
            await write(...args)
            throw new Error('Lost response after saving the note ID')
          })
        }
        const failed = which.startsWith('late ID failed')
        let failedWrite = false
        if (failed) {
          const adapter = b.app.vault.adapter
          const write = adapter.write.bind(adapter)
          jest.spyOn(adapter, 'write').mockImplementation(async (path, data) => {
            if (path === timerPath && data.includes('"noteId"')) {
              failedWrite = true
              throw new Error('Timer ID write failed')
            }
            await write(path, data)
          })
        }
        jest.mocked(Notice).mockClear()
        const view = await b.start()
        const id = late ? parseFrontmatterFromContent(b.text()!)?.taskId : 'tc-A'
        if (late) {
          expect(failedWrite).toBe(failed)
          expect(b.timers()[0].taskId).toBeUndefined()
          expect(b.timers()[0].noteId).toBe(failed || lostResponse ? undefined : id)
          if (lostResponse) expect(notes.lateIds.get(b.running(view).task.file!)).toBeUndefined()
        }
        expect(id).toBeTruthy()
        await b.stop(view)
        expect(Notice).toHaveBeenCalledWith(expect.stringContaining('Completed Work'))
        expect(b.runs()).toMatchObject([{ taskId: id, durationSec: 600 }])
        const replace = () => {
          const original = b.text()!
          b.remove()
          b.app.vault.put(PATH, original + 'Replacement body\n')
        }
        if (which === 'replace then edit') replace()
        if (which.includes('edit')) {
          if (late) expect(view.taskInstances.find(r => r.state === 'done')!.task.taskId).toBeUndefined()
          else await b.reload(view)
          Object.assign(view, { registerDomEvent: undefined })
          view.taskList = document.body.createDiv()
          view.taskListRenderer.render()
          await settled(view)
          jest.mocked(Notice).mockClear()
          view.taskList.querySelector<HTMLElement>('.task-item.completed .task-time-stop')!.click()
          document.querySelector<HTMLInputElement>('.taskchute-time-popup-input')!.value = '09:09'
          document.querySelector<HTMLButtonElement>('.taskchute-time-popup-btn-save')!.click()
          await settled(view)
          expect(b.runs()).toMatchObject([{ taskId: id, durationSec: 540 }])
          expect(Notice).toHaveBeenCalledWith(expect.stringContaining('Updated times'))
        }
        const renamed = which.endsWith('renamed') || which === 'edit then rename'
        const path = renamed ? `${TASKS}/Moved.md` : PATH
        const later = which === 'later timer' || which === 'edit then restart'
        if (later) {
          await view.taskTimeController.resetTaskToIdle(view.taskInstances.find(row => row.state === 'done')!)
          await settled(view)
        }
        const refused = which === 'save' || which === 'clear' || which.includes('replace')
        if (later || (refused && which !== 'replace then edit')) replace()
        if (renamed) await b.app.vault.rename(PATH, path)
        await b.reload(view)
        if (later) {
          await view.startInstance(b.app.row(PATH))
          await flush()
          await b.stop(view)
          await b.reload(view)
        }
        const row = view.taskInstances.find(r => r.state === 'done')!
        expect(row.instanceId).toBe(b.id)
        expect(row.task.file).toBe(b.app.vault.files.get(path)?.file)
        const before = b.text(path)
        const runs = b.runs()
        reminder.mockClear()
        const dialog = await openSettings(view, row)
        const input = dialog!.querySelector<HTMLInputElement>('input')!
        const value = kind === 'actions' ? 'https://example.invalid/new' : '12:34'
        if (which !== 'clear') {
          input.value = value
          input.dispatchEvent(new Event('input'))
        } else if (kind === 'actions') {
          dialog!.querySelector<HTMLButtonElement>('.taskchute-remove-row')!.click()
        }
        const clearTime = which === 'clear' && kind === 'reminder'
        dialog!.querySelector<HTMLButtonElement>(clearTime ? '.form-button.danger' : '.form-button.create')!.click()
        await settled(view)
        await b.reload(view)
        expect(b.runs()).toEqual(runs)
        if (refused) {
          expect(b.text(path)).toBe(before)
          expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/could not confirm/i))
          expect(reminder).not.toHaveBeenCalled()
          if (lostResponse) {
            expect(dialog!.isConnected).toBe(true)
            expect(dialog!.textContent).toMatch(/original note/i)
            expect(input.value).toBe(value)
          }
        } else {
          expect(b.text(path)).toContain(value)
          expect(reminder).toHaveBeenCalledTimes(kind === 'reminder' ? 1 : 0)
        }
      })

      test.each(['original', 'renamed', 'idless', 'startup ID', 'removed', 'replacement', 'same ID', 'no file'])('%s', async which => {
        const b = await board()
        if (['idless', 'startup ID', 'no file'].includes(which)) b.app.vault.put(PATH, noteText(undefined))
        if (which === 'no file') b.saveTimer('tc-A')
        Object.assign(b.app.plugin.app.metadataCache, { offref: () => undefined })
        const view = await b.app.openView()
        const row = view.taskInstances.find(r => r.task.path === PATH)!
        expect(!!row.task.file).toBe(which !== 'no file')
        const dialog = await openSettings(view, row)
        if (which !== 'no file') expect(dialog).toBeTruthy()
        const value = kind === 'actions' ? 'https://example.invalid/task' : '12:34'
        if (dialog) {
          const input = dialog.querySelector<HTMLInputElement>('input')!
          input.value = value
          input.dispatchEvent(new Event('input'))
        }
        const path = which === 'renamed' ? `${TASKS}/Moved.md` : PATH
        if (which === 'startup ID') {
          await new TaskIdManager(b.app.plugin).ensureAllTaskIds()
          expect(b.text()).toContain('taskId:')
        }
        if (which === 'renamed') await b.app.vault.rename(PATH, path)
        if (which === 'removed' || which === 'replacement' || which === 'same ID') {
          b.remove()
          if (which !== 'removed') b.app.vault.put(PATH, noteText(which === 'same ID' ? 'tc-A' : 'tc-B') + 'Replacement body\n')
        }
        const before = b.text(path)
        dialog?.querySelector<HTMLButtonElement>('.form-button.create')!.click()
        await settled(view)
        await b.reload(view)
        if (['original', 'renamed', 'idless'].includes(which)) {
          expect(b.text(path)).toContain(value)
        } else {
          expect(b.text(path)).toBe(before)
          expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/could not confirm|file not found/i))
          expect(Notice).not.toHaveBeenCalledWith(expect.stringContaining('Reminder set'))
          if (which === 'startup ID') {
            expect(dialog!.isConnected).toBe(true)
            expect(dialog!.querySelector('input')?.value).toBe(value)
            expect(dialog!.textContent).toMatch(/note down.*list.*check.*reopen.*again/i)
            expect(dialog!.textContent).toMatch(/original note.*only.*do not retry/i)
            expect(dialog!.querySelector<HTMLButtonElement>('.form-button.create')!.disabled).toBe(true)
          }
        }
      })
    })

    describe.each(['editor', 'second view'])('editing a stopped timer before deletion from %s', source => {
      const cases = ['original', 'renamed', 'replacement', 'replacement with failed write', 'replacement with error after write']
      if (source === 'second view') cases.push('replacement delayed', 'replacement reedited', 'replacement moved')
      test.each(cases)('%s', async which => {
        const b = await board()
        const view = await b.start()
        Object.assign(view, { registerDomEvent: undefined })
        const original = b.running(view).task.file
        const replaced = which.startsWith('replacement')
        let path = which === 'renamed' ? `${TASKS}/Moved.md` : PATH
        if (replaced) {
          b.remove()
          expect(b.app.vault.put(PATH, noteText('tc-A') + 'Replacement body\n')).not.toBe(original)
        } else if (path !== PATH) await b.app.vault.rename(PATH, path)
        await b.reload(view)
        const row = b.running(view)
        if (replaced) {
          await clickDelete(view, row)
          expect(Notice).toHaveBeenCalledWith(refusal)
        }
        const item = document.body.createDiv()
        view.taskListRenderer['rowController'].renderPlayStopButton(item, row, false)
        b.app.wait(10)
        item.querySelector<HTMLButtonElement>('.play-stop-button.stop')!.click()
        await settled(view)
        expect(b.runs()).toMatchObject([{ taskId: 'tc-A', durationSec: 600 }])

        const other = `${TASKS}/Other.md`
        b.app.vault.put(other, noteText('tc-C'))
        await b.reload(view)
        await view.startInstance(b.app.row(other))
        await b.stop(view)
        const separateRun = b.runs().find(r => r.taskId === 'tc-C')
        expect(separateRun).toBeDefined()
        const done = view.taskInstances.find(r => r.instanceId === row.instanceId && r.state === 'done')!
        const second = await b.app.openView()
        const stale = second.taskInstances.find(r => r.instanceId === done.instanceId && r.state === 'done')!
        expect(stale).not.toBe(done)
        expect(stale.task.file).toBe(done.task.file)
        const selector = `.task-item.completed[data-instance-id="${done.instanceId}"]`
        for (const pane of [view, second]) {
          Object.assign(pane, { registerDomEvent: undefined })
          pane.taskList = document.body.createDiv()
          pane.renderTaskList = () => pane.taskListRenderer.render()
          pane.renderTaskList()
          await settled(pane)
        }
        const oldStop = done.stopTime!.getTime()
        const failed = which.endsWith('failed write')
        if (failed) jest.spyOn(view.executionLogService['deltaWriter'], 'appendEntry').mockRejectedValueOnce(new Error('write failed'))
        const lostAck = which.endsWith('error after write')
        const delayed = which === 'replacement delayed'
        const reedited = which === 'replacement reedited'
        const moved = which === 'replacement moved'
        if (lostAck || delayed || reedited || moved) {
          const adapter = b.app.vault.adapter
          const write = adapter.write.bind(adapter)
          jest.spyOn(adapter, 'write').mockImplementationOnce(async (name, data) => {
            await write(name, data)
            throw new Error('write succeeded but acknowledgement failed')
          })
        }
        const vault = b.app.plugin.app.vault
        const modify = vault.modify.bind(vault)
        const month = 'TaskChute/Log/2026-12-tasks.json'
        const previous = b.text(month)
        let blocked = delayed
        if (delayed) jest.spyOn(vault, 'modify').mockImplementation(async (file, data, options) => {
          if (blocked && file.path === month) throw new Error('month unavailable')
          return modify(file, data, options)
        })
        let release = () => undefined as void
        const gate = new Promise<void>(resolve => { release = resolve })
        const service = view.executionLogService
        const read = service.loggedEntry.bind(service)
        let waiting = false
        if (reedited || moved) jest.spyOn(service, 'loggedEntry').mockImplementationOnce(async (...args) => {
          waiting = true
          await gate
          return read(...args)
        })
        const edit = async (time: string) => {
          view.taskList.querySelector<HTMLElement>(selector + ' .task-time-stop')!.click()
          document.querySelector<HTMLInputElement>('.taskchute-time-popup-input')!.value = time
          document.querySelector<HTMLButtonElement>('.taskchute-time-popup-btn-save')!.click()
          await settled(view)
        }
        jest.mocked(Notice).mockClear()
        await edit('09:09')
        if (delayed) {
          expect(b.text(month)).toBe(previous)
          expect(Notice).toHaveBeenCalledWith('Failed to save.')
          expect(Notice).not.toHaveBeenCalledWith(expect.stringContaining('Updated times'))
          blocked = false
          await settled(view)
        }
        if (reedited || moved) {
          expect(waiting).toBe(true)
          if (reedited) await edit('09:08')
          if (moved) {
            path = TASKS + '/Changed.md'
            await b.app.vault.rename(PATH, path)
          }
          release()
          await settled(view)
        }
        expect(b.runs().filter(r => r.taskId === 'tc-A')).toMatchObject([{ durationSec: failed ? 600 : reedited ? 480 : 540 }])
        const saved = () => [b.text(path), b.text(dayPath), b.text(timerPath), b.text('TaskChute/Log/2026-12-tasks.json')]
        if (failed) expect(Notice).toHaveBeenCalledWith('Failed to save.')
        const editNotices = jest.mocked(Notice).mock.calls.slice()
        const before = saved()
        if (!moved) expect(second.taskInstances).toContain(stale)
        expect(stale.stopTime!.getTime()).toBe(oldStop)
        const target = source === 'editor' ? view : second
        const targetRow = target.taskList.querySelector<HTMLElement>(selector)!
        expect(targetRow).toBeTruthy()
        await clickDelete(target, source === 'editor' ? done : stale, false, targetRow)
        const immediate = saved()
        await b.reload(target)
        expect(b.text(other)).toBe(noteText('tc-C'))
        expect(b.runs()).toContainEqual(separateRun)
        if (replaced) {
          expect([immediate, saved()]).toEqual([before, before])
          expect(Notice).toHaveBeenCalledWith(refusal)
          const restored = target.taskInstances.find(r => r.instanceId === row.instanceId && r.state === 'done')!
          await clickDelete(target, restored)
          await b.reload(target)
          expect(saved()).toEqual(before)
          expect(Notice).toHaveBeenCalledWith(refusal)
          if (lostAck) expect(editNotices).toContainEqual(['Updated times for "Work"'])
        } else {
          expect(b.text(path)).toBeUndefined()
          expect(b.runs()).toEqual([separateRun])
        }
      })
    })

    describe('after a refused deletion', () => {
      test.each(['replacement', 'replacement after reload', 'original', 'renamed original', 'later timer'])('stop and delete the %s', async which => {
        const b = await board()
        const view = await b.start()
        const original = b.running(view).task.file
        const replaced = which.startsWith('replacement')
        const path = which === 'renamed original' ? `${TASKS}/Moved.md` : PATH
        if (replaced || which === 'later timer') {
          b.remove()
          expect(b.app.vault.put(PATH, noteText('tc-A') + 'Replacement body\n')).not.toBe(original)
          await b.reload(view)
          const before = [b.text(), b.text(timerPath), b.text(dayPath)]
          await clickDelete(view, b.running(view))
          expect(Notice).toHaveBeenCalledWith(refusal)
          expect([b.text(), b.text(timerPath), b.text(dayPath)]).toEqual(before)
          if (which === 'later timer') {
            b.app.wait(1)
            b.saveTimer('tc-A')
            await b.reload(view)
          }
        } else if (path !== PATH) await b.app.vault.rename(PATH, path)
        b.app.wait(10)
        Object.assign(view, { registerDomEvent: undefined })
        const item = document.body.createDiv()
        view.taskListRenderer['rowController'].renderPlayStopButton(item, b.running(view), false)
        item.querySelector<HTMLButtonElement>('.play-stop-button.stop')!.click()
        await settled(view)
        expect(b.timers()).toEqual([])
        expect(b.runs()).toMatchObject([{ taskId: 'tc-A', durationSec: 600 }])
        if (which !== 'replacement') await b.reload(view)
        await checkDeletion(b, view, path, replaced, true)
      })
    })

    describe.each(['original', 'replacement'])('while the timer awaits its note ID (%s)', which => {
      test.each(['edit', 'rename then edit', 'edit after note write'])('%s', async action => {
        const afterNote = action === 'edit after note write'
        const { b, view, release } = await held(60, afterNote)
        const file = b.running(view).task.file!
        const [first] = b.timers()
        expect(first.taskId).toBeUndefined()
        expect(!!notes.lateIds.get(file)).toBe(afterNote)
        const rename = action === 'rename then edit'
        const path = rename ? `${TASKS}/Moved.md` : PATH
        if (rename) await b.app.vault.rename(PATH, path)
        else await editStart(b, view)
        expect(b.timers()[0].noteId).toBeUndefined()
        await release()
        const id = parseFrontmatterFromContent(b.text(path)!)?.taskId
        expect(id).toBeTruthy()
        expect(b.timers()[0].noteId).toBe(id)
        if (rename) await editStart(b, view)
        expect(b.timers()).toMatchObject([{
          date: first.date, instanceId: first.instanceId, noteId: id, taskPath: path,
          startTime: new Date(Date.parse(first.startTime) - 600_000).toISOString(),
        }])
        expect(b.app.vault.files.get(path)?.file).toBe(file)
        if (which === 'replacement') {
          const text = b.text(path)!
          b.remove(true, path)
          expect(b.app.vault.put(path, text + 'Replacement body\n')).not.toBe(file)
        }
        await b.reload(view)
        const row = b.running(view)
        expect(row.task.file).toBe(b.app.vault.files.get(path)?.file)
        const saved = () => [b.text(path), b.text(timerPath), b.text(dayPath), b.runs()]
        const before = saved()
        const trash = jest.spyOn(b.app.plugin.app.fileManager, 'trashFile')
        await clickDelete(view, row)
        const immediate = saved()
        await b.reload(view)
        if (which === 'replacement') {
          expect([immediate, saved()]).toEqual([before, before])
          expect(trash).not.toHaveBeenCalled()
          expect(Notice).toHaveBeenCalledWith(refusal)
          expect(b.running(view).instanceId).toBe(first.instanceId)
        } else {
          expect(trash).toHaveBeenCalledWith(file)
          expect(b.text(path)).toBeUndefined()
          expect(b.timers()).toEqual([])
          expect(view.getCurrentDayState().deletedInstances).toMatchObject([{ path }])
        }
      })
    })

    describe.each(['existing', 'assigned on start'])('ID %s', how => {
      const start = async (minutes = 0) => {
        const b = await board({ before: app => app.vault.put(PATH, noteText(how === 'existing' ? 'tc-A' : undefined)) })
        if (minutes) b.app.wait(minutes)
        const view = await b.start()
        const [timer] = b.timers()
        const id = how === 'existing' ? timer.taskId : timer.noteId
        expect(id).toBeTruthy()
        expect(parseFrontmatterFromContent(b.text()!)?.taskId).toBe(id)
        return { b, view, id }
      }

      describe.each(['original', 'replacement'])('deleting the %s', which => {
        test.each(['edit before reload', 'edit after reload', 'move day', 'rename after reload'])('after %s', async action => {
          const { b, view } = await start(60)
          const original = b.running(view)
          const date = '2026-12-17'
          let path = PATH
          if (action === 'edit before reload') {
            const edited = await editStart(b, view)
            expect(b.timers()[0].startTime).toBe(edited)
          }
          if (action === 'move day') {
            expect(await view['taskScheduleController'].moveTaskToDate(original, date)).toBe(true)
            expect(b.timers()[0].date).toBe(date)
            view['adjustCurrentDate'](1)
          }
          if (which === 'replacement') {
            const text = b.text()!
            b.remove()
            b.app.vault.put(PATH, text + 'Replacement body\n')
          }
          await b.reload(view)
          const row = b.running(view)
          expect(row.task.file === original.task.file).toBe(which === 'original')
          if (action === 'edit after reload') {
            const edited = await editStart(b, view)
            expect(b.timers()[0].startTime).toBe(edited)
          }
          if (action === 'rename after reload') {
            path = `${TASKS}/Moved.md`
            await b.app.vault.rename(PATH, path)
            expect(b.timers()[0].taskPath).toBe(path)
          }
          const current = b.running(view)
          expect(current.task.file).toBe(b.app.vault.files.get(path)?.file)
          expect(current.task.file).toBeDefined()
          const saved = () => [b.text(path), b.text(timerPath), b.text(dayPath), b.runs(), b.runs(date)]
          const before = saved()
          const trash = jest.spyOn(b.app.plugin.app.fileManager, 'trashFile')
          await clickDelete(view, current)
          const immediate = saved()
          await b.reload(view)
          if (which === 'replacement') {
            expect([immediate, saved()]).toEqual([before, before])
            expect(trash).not.toHaveBeenCalled()
            expect(Notice).toHaveBeenCalledWith(refusal)
            expect(b.running(view).instanceId).toBe(original.instanceId)
          } else {
            expect(b.text(path)).toBeUndefined()
            expect(b.timers()).toEqual([])
            expect(view.getCurrentDayState().deletedInstances).toMatchObject([{ path }])
          }
        })
      })

      test.each(['time edit', 'day move', 'rename'])('a failed %s keeps the evidence at the saved start', async change => {
        const { b, view, id } = await start(60)
        const before = b.text(timerPath)
        const { adapter } = b.app.plugin.app.vault
        const write = adapter.write.bind(adapter)
        const spy = jest.spyOn(adapter, 'write').mockImplementation(async (path, data, options) => {
          if (path === timerPath) throw new Error('write failed')
          await write(path, data, options)
        })
        if (change === 'time edit') await editStart(b, view)
        if (change === 'day move') {
          expect(await view['taskScheduleController'].moveTaskToDate(b.running(view), '2026-12-17')).toBe(false)
        }
        if (change === 'rename') {
          b.replace(id)
          await b.reload(view)
          await b.app.vault.rename(PATH, `${TASKS}/Moved.md`)
        }
        expect(spy.mock.calls.some(([path]) => path === timerPath)).toBe(true)
        spy.mockRestore()
        expect(b.text(timerPath)).toBe(before)
        if (change === 'rename') b.app.vault.put(PATH, noteText(id))
        else b.replace(id)
        await b.reload(view)
        await clickDelete(view, b.running(view))
        await b.reload(view)
        expect(Notice).toHaveBeenCalledWith(refusal)
        expect(b.text()).toBe(noteText(id))
        expect(b.text(timerPath)).toBe(before)
      })

      test('an external path change without a local rename is not evidence of a replacement', async () => {
        const { b, view, id } = await start()
        const path = `${TASKS}/Elsewhere.md`
        b.remove()
        b.app.vault.put(path, noteText(id))
        b.saveTimer(id, { ...b.timers()[0], taskPath: path })
        await b.reload(view)
        await clickDelete(view, b.running(view))
        expect(b.text(path)).toBeUndefined()
        expect(b.timers()).toEqual([])
      })

      test.each(['time', 'date', 'path'])('matching an old %s after editing a different timer does not revive stale evidence', async field => {
        const { b, view, id } = await start(60)
        const first = b.timers()[0]
        b.remove()
        const path = field === 'path' ? `${TASKS}/Other.md` : PATH
        const date = field === 'date' ? '2026-12-17' : first.date
        b.app.vault.put(path, noteText(id).replace(first.date, date))
        const startTime = field === 'time' ? new Date(Date.parse(first.startTime) + 600_000).toISOString() : first.startTime
        b.saveTimer(id, { date, taskPath: path, startTime })
        if (field === 'date') view['adjustCurrentDate'](1)
        await b.reload(view)
        expect(b.timers()[0].instanceId).toBe(first.instanceId)
        if (field === 'time') {
          expect(b.timers()[0].startTime).not.toBe(first.startTime)
          await editStart(b, view)
        } else if (field === 'date') {
          expect(await view['taskScheduleController'].moveTaskToDate(b.running(view), first.date)).toBe(true)
          view['adjustCurrentDate'](-1)
        } else await b.app.vault.rename(path, PATH)
        expect(b.timers()[0]).toMatchObject({ startTime: first.startTime, taskPath: PATH, date: first.date })
        await b.reload(view)
        await clickDelete(view, b.running(view))
        expect(b.text()).toBeUndefined()
        expect(b.timers()).toEqual([])
      })

      test.each([[false, false], [false, true], [true, false], [true, true]])(
        'keeps the same-ID replacement (permanent: %s, old row refused first: %s)', async (permanent, retry) => {
          const { b, view, id } = await start()
          if (permanent) Object.assign(b.app.plugin.app.vault, { getConfig: (key: string) => key === 'trashOption' ? 'none' : undefined })
          const trash = jest.spyOn(b.app.plugin.app.fileManager, 'trashFile')
          const old = b.running(view)
          b.remove()
          const text = noteText(id, 'title: Replacement') + 'Keep this body\n'
          const replacement = b.app.vault.put(PATH, text)
          expect(replacement).not.toBe(old.task.file)
          const saved = () => [b.text(), b.text(timerPath), b.text(dayPath), b.runs(), view.getCurrentDayState().deletedInstances.slice()]
          const before = saved()
          if (retry) {
            await clickDelete(view, old, permanent)
            expect(Notice).toHaveBeenCalledWith(refusal)
            expect(saved()).toEqual(before)
          }
          await b.reload(view)
          const current = b.running(view)
          expect(current).not.toBe(old)
          expect(current.task.file).toBe(replacement)
          expect(current.task.taskId).toBe(id)
          await clickDelete(view, current, permanent)
          expect(saved()).toEqual(before)
          expect(trash).not.toHaveBeenCalled()
          expect(Notice).toHaveBeenCalledWith(refusal)
          await b.reload(view)
          expect(saved()).toEqual(before)
          expect(b.running(view).instanceId).toBe(old.instanceId)
        },
      )

      test.each(['original', 'renamed', 'later start'])('allows deletion of the %s', async change => {
        const { b, view, id } = await start()
        const path = change === 'renamed' ? `${TASKS}/Moved.md` : PATH
        if (change === 'renamed') await b.app.vault.rename(PATH, path)
        if (change === 'later start') {
          b.replace(id)
          b.app.wait(10)
          b.saveTimer(id)
        }
        await b.reload(view)
        const row = b.running(view)
        expect(row.task.file).toBe(b.app.vault.files.get(path)?.file)
        await clickDelete(view, row)
        expect(b.text(path)).toBeUndefined()
        expect(b.timers()).toEqual([])
        await b.reload(view)
        expect(view.getCurrentDayState().deletedInstances).toMatchObject([{ path }])
      })
    })

    test('a different ID keeps its own idle row and the original timer separate', async () => {
      const b = await board()
      const view = await b.start()
      b.replace('tc-B')
      await b.reload(view)
      const timer = b.timers()
      expect(isDetachedTimer(b.running(view))).toBe(true)
      await clickDelete(view, b.running(view))
      expect(Notice).toHaveBeenCalledWith(refusal)
      await b.reload(view)
      expect(b.text()).toBe(noteText('tc-B'))
      expect(b.timers()).toEqual(timer)
      expect(b.rows(view)).toContainEqual(['tc-B', 'idle', 'note'])
    })

    test('the same timer key in a different log folder can delete its own note', async () => {
      const b = await board({ twoLogs: true, settings: { folderNames: { log: 'Logs' } } })
      const view = await b.start()
      const first = b.timers()
      b.replace('tc-A')
      b.app.vault.put(timerPath, JSON.stringify(first))
      await b.pm.chooseFolderName('log', 'Log')
      await b.reload(view)
      expect(b.pm.getLogDataPath()).toBe('TaskChute/Log')
      await clickDelete(view, b.running(view))
      expect(b.text()).toBeUndefined()
      expect(JSON.parse(b.text(timerPath)!)).toEqual([])
      expect(b.timers()).toEqual(first)
    })
  })

  describe('deleting a row after the note changed', () => {
    const refusal = 'Could not confirm that this note belongs to the task. The original record was kept.'
    beforeEach(() => { (Notice as unknown as jest.Mock).mockClear() })

    test.each(['tc-B', 'tc-A', undefined])('the old row cannot trash a replacement with ID %s', async (id) => {
      const b = await board()
      const view = await b.app.openView()
      const row = b.app.row(PATH)
      b.remove()
      const other = noteText(id, 'title: A different task')
      const file = b.app.vault.put(PATH, other)
      expect(file).not.toBe(row.task.file)
      await view['deleteTask'](row)
      await settled(view)
      expect(b.text()).toBe(other)
      expect(view.getCurrentDayState().deletedInstances).toHaveLength(0)
      expect(Notice).toHaveBeenCalledWith(refusal)
    })

    test('a running row keeps its timer if the note is replaced before deletion', async () => {
      const b = await board()
      const view = await b.start()
      const timer = b.timers()
      b.replace('tc-B')
      const other = b.text()
      await view['deleteTask'](b.running(view))
      await settled(view)
      expect(b.text()).toBe(other)
      expect(b.timers()).toEqual(timer)
      expect(Notice).toHaveBeenCalledWith(refusal)
    })

    test.each(['nothing', 'a newer start', 'an unrelated timer'])('a replacement during timer removal spares the note and timer (another device wrote %s)', async change => {
      const b = await board()
      const view = await b.start()
      const timer = b.timers()
      const incoming = change === 'an unrelated timer'
        ? { ...timer[0], instanceId: 'else', taskPath: `${TASKS}/Else.md`, taskId: 'tc-E', taskTitle: 'Else' }
        : { ...timer[0], startTime: '2026-12-16T00:10:00.000Z' }
      const { adapter } = b.app.plugin.app.vault
      const write = adapter.write.bind(adapter)
      jest.spyOn(adapter, 'write').mockImplementation(async (path, data, options) => {
        await write(path, data, options)
        if (path === 'TaskChute/Log/running-task.json' && data.trim() === '[]') {
          b.replace('tc-B')
          if (change !== 'nothing') b.app.vault.put(path, JSON.stringify([incoming]))
        }
      })
      await view['deleteTask'](b.running(view))
      await settled(view)
      expect(b.text()).toBe(noteText('tc-B'))
      expect(b.timers()).toEqual(change === 'nothing' ? timer : change === 'a newer start' ? [incoming] : [incoming, ...timer])
      expect(view.getCurrentDayState().deletedInstances).toEqual([])
      expect(Notice).toHaveBeenCalledWith(refusal)
    })

    test.each(['tc-A', undefined])('a running row still deletes its own note (initial ID %s)', async id => {
      const b = await board({ before: app => app.vault.put(PATH, noteText(id)) })
      const view = await b.start()
      await view['deleteTask'](b.running(view))
      await settled(view)
      expect(b.text()).toBeUndefined()
      expect(b.timers()).toEqual([])
    })

    test.each([false, true])('a replacement during the day save survives and is not hidden on disk (reload: %s)', async reload => {
      const b = await board()
      const view = await b.app.openView()
      const persist = view.persistDayState.bind(view)
      jest.spyOn(view, 'persistDayState').mockImplementationOnce(async day => {
        await persist(day)
        b.replace('tc-B')
        if (reload) await b.reload(view)
      })
      await view['deleteTask'](b.app.row(PATH))
      await settled(view)
      const saved = JSON.parse(b.text('TaskChute/Log/2026-12-state.json') ?? '{}')
      expect({ text: b.text(), deleted: saved.days[b.app.today].deletedInstances })
        .toEqual({ text: noteText('tc-B'), deleted: [] })
      expect(Notice).toHaveBeenCalledWith(refusal)
      await b.reload(view)
      expect(b.rows(view)).toEqual([['tc-B', 'idle', 'note']])
    })

    test('an unreadable note is left as it is', async () => {
      const b = await board()
      const view = await b.app.openView()
      b.failing.add(PATH)
      await view['deleteTask'](b.app.row(PATH))
      await settled(view)
      expect(b.text()).toBe(noteText('tc-A'))
      expect(Notice).toHaveBeenCalledWith(refusal)
    })

    test('the same file can have a different task in it before the index catches up', async () => {
      const b = await board()
      const view = await b.app.openView()
      const row = b.app.row(PATH)
      const other = noteText('tc-B')
      expect(b.app.vault.put(PATH, other)).toBe(row.task.file)
      b.lagging.set(PATH, 'tc-A')
      await view['deleteTask'](row)
      await settled(view)
      expect(b.text()).toBe(other)
    })

    test('deleting a finished row spares the note that took its name after stop', async () => {
      const b = await board({ before: app => app.vault.put(PATH, noteText(undefined)) })
      const view = await b.start()
      const id = b.timers()[0].noteId
      expect(id).toBeTruthy()
      await b.stop(view)
      const logged = b.runs()[0].taskId
      b.replace('tc-B')
      const other = b.text()
      await b.reload(view)
      const rows = b.rows(view)
      await deleteDone(view)
      expect({ text: b.text(), rows, logged }).toEqual({
        text: other, rows: [[id, 'done', 'no note'], ['tc-B', 'idle', 'note']], logged: id,
      })
    })

    test.each([['before', undefined], ['after', undefined], ['after', 'tc-B']] as const)(
      'when assigning an ID fails, a replacement %s stop still survives (ID %s)', async (when, replacementId) => {
        refuseIds()
        const b = await board({ before: app => app.vault.put(PATH, noteText(undefined)) })
        const view = await b.start()
        if (when === 'before') {
          b.replace(undefined)
          await b.reload(view)
        }
        await b.stop(view)
        if (when === 'after') b.replace(replacementId)
        const other = b.text()
        await b.reload(view)
        if (replacementId) expect(b.rows(view)).toEqual([[replacementId, 'done', 'note']])
        await deleteDone(view)
        expect(b.text()).toBe(other)
        expect(Notice).toHaveBeenCalledWith(refusal)
      },
    )

    test('a finished row still deletes its own note when assigning an ID failed', async () => {
      refuseIds()
      const b = await board({ before: app => app.vault.put(PATH, noteText(undefined)) })
      const view = await b.start()
      await b.stop(view)
      await b.reload(view)
      await deleteDone(view)
      expect(b.text()).toBeUndefined()
    })

    test.each(['tc-A', undefined])('the original note with ID %s can still be deleted just after rename', async (id) => {
      const b = await board({ before: app => app.vault.put(PATH, noteText(id)) })
      const view = await b.app.openView()
      const row = b.app.row(PATH)
      const renamed = `${TASKS}/Renamed.md`
      // The file moved before the view received its rename event.
      b.app.vault.silence()
      await b.app.vault.rename(PATH, renamed)
      b.app.vault.put(PATH, noteText('tc-B'))
      expect(b.app.vault.files.get(renamed)?.file).toBe(row.task.file)
      await view['deleteTask'](row)
      await settled(view)
      expect(b.text(renamed)).toBeUndefined()
      expect(b.text()).toBe(noteText('tc-B'))
      expect(view.getCurrentDayState().deletedInstances).toMatchObject([{ path: renamed }])
    })
  })
})
