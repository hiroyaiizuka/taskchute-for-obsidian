import { Notice, TFile } from 'obsidian'
import { Obsidian } from '@tests/features/ai-task/renamedNoteHarness'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { CommentStore } from '@/features/comments/CommentsController'
import type { DayState, TaskInstance } from '@/types'

const TODAY = '2026-12-16'
const OTHER_DAY = '2026-12-15'
const PATH = 'TaskChute/Log/2026-12-state.json'

type Month = { days: Record<string, DayState>; metadata: { version: string } }
type Internals = {
  duplicateInstance(inst: TaskInstance, quiet: boolean): Promise<TaskInstance | undefined>
  deleteTask(inst: TaskInstance): Promise<void>
  taskMutationService: { moveInstanceToSlot(inst: TaskInstance, slot: string): Promise<void> }
  taskReloadCoordinator: { checkBoundaryTasks(): Promise<void> }
  taskScheduleController: { moveTaskToDate(inst: TaskInstance, date: string): Promise<unknown> }
  dayStateFiles: { recoverMonth(month: string, redraw: () => Promise<void>): Promise<void> | undefined }
  timerService: unknown
  setupEventListeners(): void
  commentsController: { host: { store: CommentStore } }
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

const openViews = async (count: number, date?: Date) => {
  const path = app.humanTask('Work', 'tc-work')
  const views: TaskChuteView[] = []
  for (let i = 0; i < count; i += 1) {
    const view = await app.openView(date)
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

describe('a view left with an old month, whose file is whole again', () => {
  const TOMORROW = '2026-12-17'
  const LATER = '16:00-0:00'
  const ROUTINE = 'TaskChute/Task/Routine.md'
  const copy = (instanceId: string) => ({ instanceId, originalPath: ROUTINE, slotKey: 'none', timestamp: 1, createdMillis: 1, originalTaskId: 'tc-r' })
  const notices = () => (Notice as unknown as jest.Mock).mock.calls.map(([message]) => String(message))

  /** The view holds good days; then another one cannot read the month, once. */
  const openOldView = async (days: Record<string, DayState>, options: { routine?: boolean; shown?: Date } = {}) => {
    unreadable = false
    app.vault.put(PATH, file(days))
    if (options.routine) {
      app.vault.note(ROUTINE, {
        tags: ['task'], taskId: 'tc-r', isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: OTHER_DAY,
      })
    }
    const { views: [view, other] } = await openViews(2, options.shown)
    unreadable = true
    other.dayStateManager.clear()
    await other.dayStateManager.ensure(TODAY)
    unreadable = false
    ;(Notice as unknown as jest.Mock).mockClear()
    return { view, other }
  }

  /** Runs `during` once, while the list is next loaded, which then takes a while. */
  const whileLoading = (view: TaskChuteView, during: () => void) => {
    const load = view.loadTasks.bind(view)
    jest.spyOn(view, 'loadTasks').mockImplementationOnce(async (options) => {
      during()
      await new Promise((resolve) => setTimeout(resolve, 20))
      await load(options)
    })
  }

  const showTomorrow = (view: TaskChuteView) => {
    view.currentDate = new Date(2026, 11, 17)
    return view.reloadTasksAndRestore({ runBoundaryCheck: true })
  }

  const rowOf = (view: TaskChuteView, duplicated: boolean) =>
    view.taskInstances.find((inst) => inst.task.path === ROUTINE && inst.instanceId.startsWith('copy-') === duplicated)!

  const changes = {
    duplicate: {
      run: (view: TaskChuteView) => internals(view).duplicateInstance(rowOf(view, false), true),
      count: (state: DayState) => state.duplicatedInstances.length - 1,
    },
    'delete a routine': {
      run: (view: TaskChuteView) => internals(view).deleteTask(rowOf(view, false)),
      count: (state: DayState) => state.hiddenRoutines.length,
    },
    'delete a duplicated row': {
      run: (view: TaskChuteView) => internals(view).deleteTask(rowOf(view, true)),
      count: (state: DayState) => 1 - state.duplicatedInstances.length,
    },
    reorder: {
      run: (view: TaskChuteView) => internals(view).taskMutationService.moveInstanceToSlot(rowOf(view, false), LATER),
      count: (state: DayState) => Object.keys(state.orders).filter((key) => key.endsWith(LATER)).length,
    },
  }
  const names = Object.keys(changes) as Array<keyof typeof changes>
  const threeDays = () => ({
    [OTHER_DAY]: day('other day'),
    [TODAY]: day('today', { duplicatedInstances: [copy('copy-16')] }),
    [TOMORROW]: day('tomorrow', { duplicatedInstances: [copy('copy-17')] }),
  })

  it.each(names)('takes "%s" once on the day it was made', async (name) => {
    const { view } = await openOldView(threeDays(), { routine: true })
    await changes[name].run(view)
    await flush()
    expect([TODAY, TOMORROW].map((key) => changes[name].count(saved()[key]))).toEqual([1, 0])
    expect([OTHER_DAY, TODAY, TOMORROW].map(comments)).toEqual([['other day'], ['today'], ['tomorrow']])
  })

  it.each(names)('writes "%s" on no day when another day is shown meanwhile, and once there when made again', async (name) => {
    const { view } = await openOldView(threeDays(), { routine: true })
    const before = text()
    let shown: Promise<void> | undefined
    whileLoading(view, () => { shown = showTomorrow(view) })

    await changes[name].run(view)
    await shown
    await flush()

    expect(text()).toBe(before)
    expect(app.vault.files.has(ROUTINE)).toBe(true)
    expect(notices()).toEqual([expect.stringMatching(/^Failed to (duplicate|delete|move) task$/)])

    await changes[name].run(view)
    await flush()
    expect([TODAY, TOMORROW].map((key) => changes[name].count(saved()[key]))).toEqual([0, 1])
    expect([OTHER_DAY, TODAY, TOMORROW].map(comments)).toEqual([['other day'], ['today'], ['tomorrow']])
  })

  it('keeps the note of a duplicated row when another day is shown meanwhile', async () => {
    const path = app.humanTask('Work', 'tc-work')
    const { view } = await openOldView({
      [TODAY]: day('today', { duplicatedInstances: [{ ...copy('copy-16'), originalPath: path, originalTaskId: 'tc-work' }] }),
    })
    const before = text()
    let shown: Promise<void> | undefined
    whileLoading(view, () => { shown = showTomorrow(view) })

    await internals(view).deleteTask(view.taskInstances.find((inst) => inst.instanceId === 'copy-16')!)
    await shown
    await flush()

    expect(app.vault.files.has(path)).toBe(true)
    expect(text()).toBe(before)
  })

  it('stops a task on its own day only when another day is shown meanwhile', async () => {
    const path = app.humanTask('Work', 'tc-work')
    const { view, other } = await openOldView(threeDays(), { routine: true })
    await app.play(path, view)
    app.wait(5)
    unreadable = true
    other.dayStateManager.clear()
    await other.dayStateManager.ensure(TODAY)
    unreadable = false
    const before = text()
    let shown: Promise<void> | undefined
    whileLoading(view, () => { shown = showTomorrow(view) })

    await view.stopInstance(app.row(path, view))
    await shown
    await flush()

    expect(text()).toBe(before)
    expect([app.log(TODAY).map((entry) => entry.taskPath), app.log(TOMORROW), app.timers()]).toEqual([[path], [], []])
  })

  it('starts a duplicated row of a past day today, though another day is shown meanwhile', async () => {
    const { view } = await openOldView(
      { [OTHER_DAY]: day('other day', { duplicatedInstances: [copy('copy-15')] }), [TODAY]: day('today'), [TOMORROW]: day('tomorrow') },
      { routine: true, shown: new Date(2026, 11, 15) },
    )
    let shown: Promise<void> | undefined
    whileLoading(view, () => { shown = showTomorrow(view) })

    await view.startInstance(rowOf(view, true))
    await shown
    await flush()

    expect(app.timers()).toMatchObject([{ date: TODAY, instanceId: 'copy-15' }])
    expect([OTHER_DAY, TODAY, TOMORROW].map((key) => saved()[key].duplicatedInstances.map((d) => d.instanceId))).toEqual([[], ['copy-15'], []])
  })

  it('leaves a duplicated row on its day when another day is shown while it is moved to a third', async () => {
    const { view } = await openOldView(threeDays(), { routine: true })
    const before = text()
    let shown: Promise<void> | undefined
    whileLoading(view, () => { shown = showTomorrow(view) })

    await internals(view).taskScheduleController.moveTaskToDate(rowOf(view, true), '2026-12-20').catch(() => undefined)
    await shown
    await flush()

    expect(text()).toBe(before)
  })

  it('shows a row that another device put back without its old start', async () => {
    const path = app.humanTask('Work', 'tc-work')
    const { view, other } = await openOldView(threeDays(), { routine: true })
    await app.play(path, view)
    expect(app.row(path, view).startTime).toBeDefined()
    unreadable = true
    other.dayStateManager.clear()
    await other.dayStateManager.ensure(TODAY)
    unreadable = false
    app.vault.put('TaskChute/Log/running-task.json', '[]')

    await changes.duplicate.run(view)

    expect(app.row(path, view)).toMatchObject({ state: 'idle' })
    expect(app.row(path, view).startTime).toBeUndefined()
  })

  it('writes nothing and leaves no timer when the view is closed meanwhile', async () => {
    const { view } = await openOldView(threeDays(), { routine: true })
    const before = text()
    // The mocked ItemView puts its own onClose on every view.
    whileLoading(view, () => void TaskChuteView.prototype.onClose.call(view))

    await changes.duplicate.run(view)
    await flush()

    expect(text()).toBe(before)
    expect([view.boundaryCheckTimeout, internals(view).timerService]).toEqual([null, null])
  })

  const planned = (slot: string) => day('today', {
    slotOverrides: { 'tc-work': slot }, slotOverridesMeta: { 'tc-work': { slotKey: slot, updatedAt: 1 } },
    orders: { [`tc-work::${slot}`]: 300 }, ordersMeta: { [`tc-work::${slot}`]: { order: 300, updatedAt: 1 } },
  })

  it('carries an idle task over each boundary, on screen and in the file', async () => {
    const path = app.humanTask('Work', 'tc-work')
    const { view, other } = await openOldView({ [OTHER_DAY]: day('other day'), [TODAY]: planned('8:00-12:00') })
    for (const [hour, slot] of [[12, '12:00-16:00'], [16, LATER]] as const) {
      jest.setSystemTime(new Date(2026, 11, 16, hour, 0, 1))
      await internals(view).taskReloadCoordinator.checkBoundaryTasks()
      await flush()
      expect(app.row(path, view).slotKey).toBe(slot)
      expect(saved()[TODAY].slotOverrides).toEqual({ 'tc-work': slot })
      expect(Object.keys(saved()[TODAY].orders)).toEqual([`tc-work::${slot}`])
      unreadable = true
      other.dayStateManager.clear()
      await other.dayStateManager.ensure(TODAY)
      unreadable = false
    }
    expect([OTHER_DAY, TODAY].map(comments)).toEqual([['other day'], ['today']])
  })

  it('carries an idle task over a boundary on screen only while the file still cannot be read', async () => {
    const path = app.humanTask('Work', 'tc-work')
    const { view } = await openOldView({ [TODAY]: planned('8:00-12:00') })
    const before = text()
    unreadable = true
    jest.setSystemTime(new Date(2026, 11, 16, 12, 0, 1))
    await internals(view).taskReloadCoordinator.checkBoundaryTasks()
    await flush()
    expect(app.row(path, view).slotKey).toBe('12:00-16:00')
    expect(text()).toBe(before)
  })

  it.each([false, true])('never saves what was refused while the list was loading (told of the file %s)', async (told) => {
    const path = app.humanTask('Work', 'tc-work')
    const { view } = await openOldView({ [OTHER_DAY]: day('other day'), [TODAY]: planned('8:00-12:00') })
    unreadable = true
    whileLoading(view, () => undefined)
    const loading = view.reloadTasksAndRestore({ clearDayStateCache: 'none' })
    view.dayStateManager.beginWriteBarrier()
    await view.dayStateManager.addCommentTo(TODAY, { text: 'refused' })
    const state = view.dayStateManager.getStateFor(TODAY)
    state.slotOverrides['tc-work'] = 'none'
    state.slotOverridesMeta = { 'tc-work': { slotKey: 'none', updatedAt: Date.now() + 1000 } }
    state.orders = { 'tc-work::none': 5 }
    state.ordersMeta = { 'tc-work::none': { order: 5, updatedAt: Date.now() + 1000 } }
    await view.persistDayState(TODAY)
    await view.dayStateManager.endWriteBarrier().catch(() => undefined)
    await loading
    expect(writes).toEqual([])

    unreadable = false
    app.vault.put(PATH, file({ [OTHER_DAY]: day('other day'), [TODAY]: planned('12:00-16:00') }))
    if (told) await notify([view])
    await duplicate(view, path)
    await flush()

    expect(saved()[TODAY].duplicatedInstances).toHaveLength(1)
    expect(saved()[TODAY].slotOverrides).toEqual({ 'tc-work': '12:00-16:00' })
    expect(saved()[TODAY].orders).toMatchObject({ 'tc-work::12:00-16:00': 300 })
    expect(saved()[TODAY].orders).not.toHaveProperty('tc-work::none')
    expect([OTHER_DAY, TODAY].map(comments)).toEqual([['other day'], ['today']])
  })

  describe('and a comment is changed', () => {
    const openComments = async () => {
      const { view } = await openOldView({ [OTHER_DAY]: day('other day'), [TODAY]: day('today'), [TOMORROW]: day('tomorrow') })
      internals(view).mountComments(document.createElement('div'), document.createElement('div'))
      return { view, store: internals(view).commentsController.host.store }
    }
    const today = () => saved()[TODAY].comments!

    it.each([
      ['edited', (store: CommentStore) => store.updateComment('today', 'mine', TODAY), [['mine', false]]],
      ['deleted', (store: CommentStore) => store.deleteComment('today', TODAY), [['today', true]]],
    ] as const)('is %s once', async (_name, change, expected) => {
      const { store } = await openComments()
      await store.ready?.(TODAY)
      change(store)
      await flush()
      expect(today().map((c) => [c.text, c.deletedAt !== undefined])).toEqual(expected)
      expect(writes).toHaveLength(1)
      expect(comments(OTHER_DAY)).toEqual(['other day'])
    })

    it('is brought back once', async () => {
      const { store } = await openComments()
      const deleted = day('today')
      deleted.comments![0].deletedAt = deleted.comments![0].updatedAt = 2000
      app.vault.put(PATH, file({ [TODAY]: deleted }))
      await store.ready?.(TODAY)
      store.restoreComment('today', TODAY)
      await flush()
      expect(today().map((c) => [c.text, c.deletedAt])).toEqual([['today', undefined]])
      expect(writes).toHaveLength(1)
    })

    it('stays as another device left it when that device deleted it', async () => {
      const { store } = await openComments()
      const deleted = day('today')
      deleted.comments![0].deletedAt = deleted.comments![0].updatedAt = 2000
      app.vault.put(PATH, file({ [TODAY]: deleted }))
      await store.ready?.(TODAY)
      expect(store.updateComment('today', 'mine', TODAY)).toBeNull()
      expect(store.deleteComment('today', TODAY)).toBeNull()
      await flush()
      expect(today()).toEqual(deleted.comments)
      expect(writes).toEqual([])
    })

    it('stays gone when the file no longer holds it', async () => {
      const { store } = await openComments()
      app.vault.put(PATH, file({ [TODAY]: day('another') }))
      await store.ready?.(TODAY)
      expect(store.updateComment('today', 'mine', TODAY)).toBeNull()
      await flush()
      expect(comments(TODAY)).toEqual(['another'])
      expect(writes).toEqual([])
    })

    it('keeps its own day when another day is shown meanwhile', async () => {
      const { view, store } = await openComments()
      let shown: Promise<void> | undefined
      whileLoading(view, () => { shown = showTomorrow(view) })
      await store.ready?.(TODAY)
      store.updateComment('today', 'mine', TODAY)
      await shown
      await flush()
      expect([OTHER_DAY, TODAY, TOMORROW].map(comments)).toEqual([['other day'], ['mine'], ['tomorrow']])
      expect(view.getCurrentDayState().comments!.map((c) => c.text)).toEqual(['tomorrow'])
    })

    it('is refused, and shown, while the file still cannot be read', async () => {
      const { store } = await openComments()
      const before = text()
      unreadable = true
      await store.ready?.(TODAY)
      store.updateComment('today', 'mine', TODAY)
      await flush()
      expect(text()).toBe(before)
      expect(store.getComments({ dateKey: TODAY }).map((c) => c.text)).toEqual(['mine'])
      expect(notices()).toEqual([expect.stringContaining('this change was not saved')])
    })

    it('keeps the later of two edits when the second is made during the wait', async () => {
      const { view, store } = await openComments()
      const edit = async (written: string) => {
        await store.ready?.(TODAY)
        store.updateComment('today', written, TODAY)
      }
      let second: Promise<void> | undefined
      whileLoading(view, () => { second = edit('second') })
      await edit('first')
      await second
      await flush()
      expect(comments(TODAY)).toEqual(['second'])
      expect(store.getComments({ dateKey: TODAY }).map((c) => c.text)).toEqual(['second'])
    })

    it('is refused, and shown, when reading the month again breaks down', async () => {
      const { view, store } = await openComments()
      const before = text()
      jest.spyOn(internals(view).dayStateFiles, 'recoverMonth').mockRejectedValueOnce(new Error('broken'))
      await store.ready?.(TODAY)
      store.updateComment('today', 'mine', TODAY)
      await flush()
      expect(text()).toBe(before)
      expect(store.getComments({ dateKey: TODAY }).map((c) => c.text)).toEqual(['mine'])
    })

    it('has nothing to wait for once the month was read', async () => {
      const { store } = await openComments()
      await store.ready?.(TODAY)
      expect(store.ready?.(TODAY)).toBeUndefined()
    })
  })
})
