import { TFile, TFolder } from 'obsidian'
import { ensureRequiredFolders, initializeServices } from '@/app/serviceFactory'
import { watchNoteIds } from '@/services/observedRename'
import { TaskIdManager } from '@/services/TaskIdManager'
import { parseFrontmatterFromContent } from '@/utils/taskFrontmatter'
import { isDetachedTimer, type RunningTaskRecord } from '@/features/core/services/RunningTasksService'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { readTaskCards } from '@/features/project/board/readTaskCards'
import * as chooser from '@/ui/modals/ChooseFolderModal'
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
  watchNoteIds(Object.assign(app.plugin, { registerEvent: () => undefined }) as unknown as Parameters<typeof watchNoteIds>[0])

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
  const remove = (known = true) => {
    const entry = app.vault.files.get(PATH)
    if (!entry) throw new Error('No note')
    const cache = metadataCache.getFileCache(entry.file)
    app.vault.files.delete(PATH)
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
  const runs = await b.stop(view)
  expect(runs).toContainEqual(expect.objectContaining({ instanceId, durationSec: 600 }))
  expect(runs.find((run: { instanceId: string }) => run.instanceId === instanceId).taskId).toBe(id)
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
    await b.stop(view)
    b.remove()
    await b.reload(view)
    expect(b.rows(view)).toEqual([[mine, 'done', 'no note']])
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
      expect(own.taskId).toBeUndefined()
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
    app.vault.put(PATH, noteText('tc-A'))
    expect(await stop(view)).toEqual([expect.objectContaining({ instanceId: id, durationSec: 600 })])
    expect(timers()).toEqual([])
    await reload(view)
    expect(rows(view)).toEqual([['tc-A', 'done', 'note']])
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
