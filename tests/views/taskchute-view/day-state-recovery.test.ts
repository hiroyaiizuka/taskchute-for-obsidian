import { TFile } from 'obsidian'
import { Obsidian } from '@tests/features/ai-task/renamedNoteHarness'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { DayState, TaskInstance } from '@/types'

const TODAY = '2026-12-16'
const OTHER_DAY = '2026-12-15'
const PATH = 'TaskChute/Log/2026-12-state.json'

type Month = { days: Record<string, DayState>; metadata: { version: string } }
type Internals = {
  duplicateInstance(inst: TaskInstance, quiet: boolean): Promise<TaskInstance | undefined>
  deleteTask(inst: TaskInstance): Promise<void>
  setupEventListeners(): void
  commentsController: { host: { store: { addCommentTo(date: string, input: { text: string }): Promise<unknown> } } }
  mountComments(root: HTMLElement, list: HTMLElement): void
  taskKeyboardController: { initialize: () => void }
}
const internals = (view: TaskChuteView) => view as unknown as Internals

const day = (text: string, more: Partial<DayState> = {}): DayState => ({
  hiddenRoutines: [],
  deletedInstances: [],
  duplicatedInstances: [],
  slotOverrides: {},
  orders: {},
  comments: [{ id: text, at: 1000, text, updatedAt: 1000 }],
  ...more,
})
const file = (days: Record<string, DayState>) => JSON.stringify({ days, metadata: { version: '1.0' } } satisfies Month, null, 2)
const whole = () => file({
  [OTHER_DAY]: day('other day'),
  [TODAY]: day('today', { orders: { 'tc-far::none': 700 }, ordersMeta: { 'tc-far::none': { order: 700, updatedAt: 1 } } }),
})

let app: Obsidian
let unreadable: boolean
let writes: string[]
let onWrite: ((text: string) => void) | undefined
let listeners: Array<(file: TFile) => void>

beforeEach(() => {
  app = new Obsidian()
  unreadable = true
  writes = []
  onWrite = undefined
  listeners = []
  app.vault.put(PATH, whole())
  const read = app.vault.adapter.read
  app.vault.adapter.read = async (path) => {
    if (path === PATH && unreadable) throw new Error('temporary read failure')
    return read(path)
  }
  const vault = app.vault.app.vault as unknown as {
    modify: (file: TFile, text: string) => Promise<TFile>
    on: (name: string, listener: (file: TFile) => void) => unknown
  }
  const modify = vault.modify
  vault.modify = async (target, text) => {
    if (target.path === PATH) {
      onWrite?.(text)
      writes.push(text)
    }
    return modify(target, text)
  }
  const on = vault.on
  vault.on = (name, listener) => {
    if (name === 'modify') listeners.push(listener)
    return on(name, listener)
  }
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  app.closeViews()
  jest.useRealTimers()
  jest.restoreAllMocks()
})

const text = () => app.vault.files.get(PATH)!.text
const saved = () => (JSON.parse(text()) as Month).days
const comments = (dateKey: string) => (saved()[dateKey]?.comments ?? []).map((c) => c.text).sort()
const duplicate = (view: TaskChuteView, path: string) => internals(view).duplicateInstance(app.row(path, view), true)

const openViews = async (count: number) => {
  const path = app.humanTask('Work', 'tc-work')
  const views: TaskChuteView[] = []
  for (let i = 0; i < count; i += 1) {
    const view = await app.openView()
    // Drawing the list also puts the saved orders on its rows.
    view.renderTaskList = () => view.sortTaskInstancesByTimeOrder()
    views.push(view)
  }
  return { path, views }
}

/** Tells every view of the file, as Obsidian does, and waits out the merge. */
const notify = async (views: TaskChuteView[]) => {
  for (const view of views) {
    internals(view).taskKeyboardController.initialize = jest.fn()
    const count = listeners.length
    internals(view).setupEventListeners()
    listeners[count](app.vault.files.get(PATH)!.file)
  }
  await new Promise((resolve) => setTimeout(resolve, 550))
  await flush()
}

describe('the change made after a month that could not be read is whole again', () => {
  it.each([
    [1, false], [1, true], [2, false], [2, true],
  ])('is applied once on what the file holds (%s views, told of the file %s)', async (count, told) => {
    const { path, views } = await openViews(count)
    for (const view of views) expect(await duplicate(view, path)).toBeUndefined()
    expect(writes).toEqual([])

    unreadable = false
    if (told) await notify(views)
    const made = []
    // A told view is up to date and does not read the file again, so only the last one makes the change.
    for (const view of told ? views.slice(-1) : views) made.push(await duplicate(view, path))

    expect(saved()[TODAY].duplicatedInstances.map((d) => d.instanceId)).toEqual(made.map((inst) => inst!.instanceId))
    expect(comments(TODAY)).toEqual(['today'])
    expect(comments(OTHER_DAY)).toEqual(['other day'])
  })

  it.each([false, true])('does not send a refused comment again on a day the file does not hold (told %s)', async (told) => {
    const { path, views: [view] } = await openViews(1)
    app.vault.put(PATH, file({ [OTHER_DAY]: day('other day') }))
    await view.dayStateManager.addCommentTo(TODAY, { text: 'refused' })
    await flush()

    unreadable = false
    if (told) await notify([view])
    const made = await duplicate(view, path)

    expect(saved()[TODAY].duplicatedInstances.map((d) => d.instanceId)).toEqual([made!.instanceId])
    expect(comments(TODAY)).toEqual([])
    expect(comments(OTHER_DAY)).toEqual(['other day'])
  })

  it('stays refused, and writes nothing, while the file still cannot be read', async () => {
    const { path, views: [view] } = await openViews(1)
    expect(await duplicate(view, path)).toBeUndefined()
    expect(await duplicate(view, path)).toBeUndefined()
    expect({ writes, same: text() === whole() }).toEqual({ writes: [], same: true })
  })

  it('stays refused when the file changes while it is read again, and then lands beside that change', async () => {
    const { path, views: [view] } = await openViews(1)
    unreadable = false
    const later = file({ [OTHER_DAY]: day('other day, later'), [TODAY]: day('today, later') })
    const load = view.loadTasks.bind(view)
    const loading = jest.spyOn(view, 'loadTasks').mockImplementationOnce(async (options) => {
      await load(options)
      app.vault.put(PATH, later)
    })

    expect(await duplicate(view, path)).toBeUndefined()
    expect(loading).toHaveBeenCalled()
    expect(text()).toBe(later)

    const made = await duplicate(view, path)
    expect(saved()[TODAY].duplicatedInstances.map((d) => d.instanceId)).toEqual([made!.instanceId])
    expect(comments(TODAY)).toEqual(['today', 'today, later'])
    expect(comments(OTHER_DAY)).toEqual(['other day', 'other day, later'])
  })

  it('stays refused when the list cannot be drawn again', async () => {
    const { path, views: [view] } = await openViews(1)
    unreadable = false
    jest.spyOn(view, 'loadTasks').mockRejectedValueOnce(new Error('no list'))

    expect(await duplicate(view, path)).toBeUndefined()
    expect(text()).toBe(whole())

    expect(await duplicate(view, path)).toBeDefined()
    expect(saved()[TODAY].duplicatedInstances).toHaveLength(1)
  })

  it('deletes the task whose row was held, not a copy beside it', async () => {
    const { path, views: [view] } = await openViews(1)
    unreadable = false

    await internals(view).deleteTask(app.row(path, view))

    expect(saved()[TODAY].deletedInstances).toMatchObject([{ path, deletionType: 'permanent', taskId: 'tc-work' }])
    expect(app.rows(view)).toEqual([])
    expect(comments(TODAY)).toEqual(['today'])
  })

  it('stops a task with the orders another device saved in place', async () => {
    const { path, views: [view] } = await openViews(1)
    const far = app.humanTask('Far', 'tc-far')
    await view.reloadTasksAndRestore({ runBoundaryCheck: false })
    await view.startInstance(app.row(path, view))
    unreadable = false

    await view.stopInstance(app.row(path, view))

    expect(app.row(path, view).state).toBe('done')
    expect(app.row(far, view).order).toBe(700)
    expect(saved()[TODAY].orders['tc-far::none']).toBe(700)
    expect(comments(TODAY)).toEqual(['today'])
  })

  it('takes a comment, and a reused task', async () => {
    const { views: [view] } = await openViews(1)
    const path = app.humanTask('Again', 'tc-again')
    internals(view).mountComments(document.createElement('div'), document.createElement('div'))
    const { store } = internals(view).commentsController.host
    await store.addCommentTo(TODAY, { text: 'refused' })
    await flush()

    unreadable = false
    await store.addCommentTo(TODAY, { text: 'mine' })
    await flush()
    expect(comments(TODAY)).toEqual(['mine', 'today'])

    unreadable = true
    view.dayStateManager.clear()
    await view.dayStateManager.ensure(TODAY)
    unreadable = false
    await view.taskReuseService.reuseTaskAtDate(path, TODAY)
    expect(saved()[TODAY].duplicatedInstances.map((d) => d.originalPath)).toEqual([path])
    expect(comments(TODAY)).toEqual(['mine', 'today'])
  })
})

describe('a confirmed save made just before the month could not be read', () => {
  /** One view saves a comment while the other one's read of the month runs, which then fails. */
  const saveBeforeFailedRead = async () => {
    unreadable = false
    const { path, views } = await openViews(2)
    const [view, background] = views
    const read = app.vault.adapter.read
    let fail = () => undefined as void
    app.vault.adapter.read = (target) => {
      if (target !== PATH) return read(target)
      app.vault.adapter.read = read
      return new Promise((_resolve, reject) => {
        fail = () => reject(new Error('temporary read failure'))
      })
    }
    background.dayStateManager.clear()
    const loading = background.dayStateManager.ensure(TODAY)
    await flush()
    await view.dayStateManager.addCommentTo(TODAY, { text: 'mine' })
    await flush()
    expect(comments(TODAY)).toEqual(['mine', 'today'])
    fail()
    await loading
    return { path, view, views }
  }

  it('is merged before the next change, which lands once beside it, when that merge fails to write once', async () => {
    const { path, view, views } = await saveBeforeFailedRead()
    const synced = file({ [OTHER_DAY]: day('other day'), [TODAY]: day('other device'), '2026-12-17': day('tomorrow') })
    app.vault.put(PATH, synced)
    onWrite = () => {
      onWrite = undefined
      throw new Error('temporary write failure')
    }

    expect(await duplicate(view, path)).toBeUndefined()
    expect(text()).toBe(synced)

    const made = await duplicate(view, path)
    expect(saved()[TODAY].duplicatedInstances.map((d) => d.instanceId)).toEqual([made!.instanceId])
    expect([OTHER_DAY, TODAY, '2026-12-17'].map(comments)).toEqual([
      ['other day'], ['mine', 'other device', 'today'], ['tomorrow'],
    ])

    const settled = text()
    await notify(views)
    expect(JSON.parse(text())).toEqual({ ...JSON.parse(settled), metadata: expect.anything() })
  })

  it('stays refused when the file turns back into that save while it is read again', async () => {
    const { path, view } = await saveBeforeFailedRead()
    const mine = text()
    const month = JSON.parse(mine) as Month
    app.vault.put(PATH, file({ ...month.days, '2026-12-17': day('tomorrow') }))
    const load = view.loadTasks.bind(view)
    jest.spyOn(view, 'loadTasks').mockImplementationOnce(async (options) => {
      await load(options)
      app.vault.put(PATH, mine)
    })

    expect(await duplicate(view, path)).toBeUndefined()
    expect(text()).toBe(mine)

    const made = await duplicate(view, path)
    expect(saved()[TODAY].duplicatedInstances.map((d) => d.instanceId)).toEqual([made!.instanceId])
    expect([OTHER_DAY, TODAY].map(comments)).toEqual([['other day'], ['mine', 'today']])
  })
})
