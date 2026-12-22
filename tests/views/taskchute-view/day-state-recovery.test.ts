import { Notice, TFile } from 'obsidian'
import { Obsidian } from '@tests/features/ai-task/renamedNoteHarness'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'
import type { RunningTasksService } from '@/features/core/services/RunningTasksService'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { CommentStore } from '@/features/comments/CommentsController'
import { ProjectNoteSyncService } from '@/features/project/services/ProjectNoteSyncService'
import type { DayComment, DayState, DeletedInstance, TaskInstance } from '@/types'

const TODAY = '2026-12-16'
const OTHER_DAY = '2026-12-15'
const PATH = 'TaskChute/Log/2026-12-state.json'

type Month = { days: Record<string, DayState>; metadata: { version: string } }
type Internals = {
  duplicateInstance(inst: TaskInstance, quiet: boolean): Promise<TaskInstance | undefined>
  deleteTask(inst: TaskInstance): Promise<void>
  updateTaskScheduledTime(inst: TaskInstance, time: string): Promise<boolean>
  updateTaskReminderTime(inst: TaskInstance, time: string): Promise<void>
  restoreDeletedTaskCandidate(candidate: { entry: DeletedInstance; displayTitle: string; fileExists: boolean }): Promise<boolean>
  taskMutationService: { moveInstanceToSlot(inst: TaskInstance, slot: string): Promise<void>; persistSlotAssignment(inst: TaskInstance): void }
  taskReloadCoordinator: { scheduleBoundaryCheck(): void }
  taskScheduleController: { moveTaskToDate(inst: TaskInstance, date: string): Promise<unknown> }
  taskTimeController: {
    showScheduledTimeEditModal(inst: TaskInstance): void
    transitionToRunningWithStart(inst: TaskInstance, start: string): Promise<void>
  }
  resetTaskToIdle(inst: TaskInstance): Promise<void>
  stopInstanceFor(cause: 'settling' | 'cli-ended', inst: TaskInstance, stopTime?: Date): Promise<void>
  stopLinkedAiTask(inst: TaskInstance, cause: 'settling' | 'user'): Promise<boolean>
  runningTasksService: RunningTasksService
  leaving: Set<string>
  settling?: WeakSet<TaskInstance>
  commentsReady?: Promise<void>
  dayStateFiles: {
    recovery?: Promise<void>
    recoverMonth(month: string, redraw: () => Promise<void>): Promise<void> | undefined
    loadDay(date: Date): Promise<DayState>
  }
  timerService: unknown
  reconcileInterruptedAiRunTasks(): Promise<void>
  completeLinkedAiRunTimers(instances: TaskInstance[]): Promise<void>
  setupEventListeners(): void
  commentsController: {
    host: { store: CommentStore }
    startEdit(comment: DayComment): void
    saveEdit(comment: DayComment, text: string): Promise<void>
  }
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

/** What a view still holds as under way. */
const marks = (view: TaskChuteView, rows: TaskInstance[] = []) => {
  const { settling, leaving, commentsReady, dayStateFiles } = internals(view)
  const { waiting } = view.taskExecutionService as unknown as { waiting?: Set<unknown> }
  return [
    ...[...rows, ...view.taskInstances].filter((row) => settling?.has(row)).map(() => 'settling'),
    ...[...leaving].map(() => 'leaving'), ...[...(waiting ?? [])].map(() => 'waiting'),
    ...(commentsReady ? ['comments'] : []), ...(dayStateFiles.recovery ? ['recovery'] : []),
  ]
}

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
  const GONE: DeletedInstance = { path: ROUTINE, taskId: 'tc-r', deletionType: 'temporary', instanceId: 'gone', deletedAt: 9, timestamp: 9 }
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
    view.taskInstances.find((inst) => inst.task.path === ROUTINE && (duplicated ? inst.instanceId.startsWith('copy-') : inst.instanceId.endsWith('_base')))!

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

  const edits = {
    'a scheduled time': {
      run: (view: TaskChuteView) => internals(view).updateTaskScheduledTime(rowOf(view, true), '13:00'),
      count: (state: DayState) => state.duplicatedInstances.filter((entry) => entry.scheduledTime === '13:00').length,
    },
    'a reminder': {
      run: (view: TaskChuteView) => internals(view).updateTaskReminderTime(rowOf(view, true), '12:55'),
      count: (state: DayState) => state.duplicatedInstances.filter((entry) => entry.reminderTime === '12:55').length,
    },
    'a deleted task put back': {
      run: (view: TaskChuteView) => internals(view).restoreDeletedTaskCandidate({ entry: GONE, displayTitle: 'Routine', fileExists: true }),
      count: (state: DayState) => state.deletedInstances.filter((entry) => entry.restoredAt).length,
    },
  }
  it.each((Object.keys(edits) as Array<keyof typeof edits>).flatMap((name) => [[name, false], [name, true]] as const))(
    'saves %s once, or on no day when another day is shown meanwhile (%s)', async (name, navigates) => {
      const days = threeDays()
      Object.values(days).forEach((state) => { state.deletedInstances = [GONE] })
      const { view } = await openOldView(days, { routine: true })
      const before = text()
      let shown: Promise<void> | undefined
      if (navigates) whileLoading(view, () => { shown = showTomorrow(view) })
      await edits[name].run(view).catch(() => undefined)
      await shown
      await flush()
      expect([TODAY, TOMORROW].map((key) => edits[name].count(saved()[key]))).toEqual([navigates ? 0 : 1, 0])
      if (navigates) expect(text()).toBe(before)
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

  describe('a row of a past day is started', () => {
    const YESTERDAY = new Date(2026, 11, 15)
    const AI_NOTE = 'TaskChute/Task/Agent.md'
    const openYesterday = () => openOldView(
      { [OTHER_DAY]: day('other day', { duplicatedInstances: [copy('copy-15')] }), [TODAY]: day('today'), [TOMORROW]: day('tomorrow') },
      { routine: true, shown: YESTERDAY },
    )
    const openAiYesterday = () => {
      app.aiTask('Agent', 'tc-ai', { target_date: OTHER_DAY })
      return openYesterday()
    }
    const targetDate = (path: string) => app.vault.frontmatter(path).target_date

    it.each([
      ['a duplicated row', openYesterday, (view: TaskChuteView) => rowOf(view, true)],
      ['a routine', openYesterday, (view: TaskChuteView) => rowOf(view, false)],
      ['an AI task', openAiYesterday, (view: TaskChuteView) => app.row(AI_NOTE, view)],
    ])('starts nothing for %s when another day is shown meanwhile', async (_name, open, row) => {
      const { view } = await open()
      const before = [text(), targetDate(ROUTINE), app.vault.files.has(AI_NOTE) && targetDate(AI_NOTE)]
      let shown: Promise<void> | undefined
      whileLoading(view, () => { shown = showTomorrow(view) })

      await view.startInstance(row(view))
      await shown
      await flush()

      expect([text(), targetDate(ROUTINE), app.vault.files.has(AI_NOTE) && targetDate(AI_NOTE)]).toEqual(before)
      expect([app.timers(), app.log(TODAY), app.ais(), app.children]).toEqual([[], [], [], []])
      expect(notices()).toEqual(['Failed to start task'])
    })

    it('starts an AI task once the month is read again', async () => {
      const { view } = await openAiYesterday()
      await view.startInstance(app.row(AI_NOTE, view))
      await flush()
      expect([app.timers().map((timer) => timer.taskPath), app.ais(), targetDate(AI_NOTE)]).toEqual([[AI_NOTE], [['Agent', 'running']], TODAY])
    })

    it('counts from when it was pressed', async () => {
      const { view } = await openYesterday()
      const pressed = Date.now()
      whileLoading(view, () => app.wait(200))
      await view.startInstance(rowOf(view, true))
      await flush()
      expect(app.timers().map((timer) => [timer.date, timer.instanceId, new Date(timer.startTime).getTime(), timer.slotKey]))
        .toEqual([[TODAY, 'copy-15', pressed, '8:00-12:00']])
    })

    it('leaves a row alone that another device started meanwhile', async () => {
      const { view } = await openYesterday()
      const theirs = { date: OTHER_DAY, taskTitle: 'Routine', taskPath: ROUTINE, taskId: 'tc-r', instanceId: 'copy-15', startTime: '2026-12-15T23:50:00' }
      const before = text()
      whileLoading(view, () => app.vault.put('TaskChute/Log/running-task.json', JSON.stringify([theirs])))
      await view.startInstance(rowOf(view, true))
      await flush()
      expect([app.timers(), text()]).toEqual([[theirs], before])
      expect(rowOf(view, true).state).toBe('running')
    })

    it.each([
      ['a duplicated row', openYesterday, (view: TaskChuteView) => rowOf(view, true), 0],
      ['an AI task', openAiYesterday, (view: TaskChuteView) => app.row(AI_NOTE, view), 1],
    ])('starts %s once when it is pressed twice', async (_name, open, row, runs) => {
      const { view } = await open()
      const pressed = row(view)
      let second: Promise<void> | undefined
      whileLoading(view, () => { second = view.startInstance(pressed) })
      await view.startInstance(pressed)
      await second
      await flush()
      expect(app.timers().map((timer) => [timer.date, timer.instanceId])).toEqual([[TODAY, pressed.instanceId]])
      expect(app.children).toHaveLength(runs)
      expect(view.taskInstances.filter((inst) => inst.state === 'running')).toHaveLength(1)
    })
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

  describe('and something else happens while it is read again', () => {
    const rich = (name: string, id: string) => day(name, {
      duplicatedInstances: [copy(id)],
      hiddenRoutines: [{ path: 'TaskChute/Task/Far.md', instanceId: null, hiddenAt: 5 }],
      deletedInstances: [{ path: ROUTINE, deletionType: 'temporary', instanceId: 'gone', deletedAt: 9, timestamp: 9 }],
    })
    const richDays = () => ({ [OTHER_DAY]: rich('other day', 'copy-15'), [TODAY]: rich('today', 'copy-16'), [TOMORROW]: rich('tomorrow', 'copy-17') })
    const mount = (view: TaskChuteView) => {
      internals(view).mountComments(document.createElement('div'), document.createElement('div'))
      return internals(view).commentsController
    }
    /** Runs `during` once, before the redraw first reads a day. */
    const beforeDayIsRead = (view: TaskChuteView, during: () => void) => {
      const store = internals(view).dayStateFiles
      const loadDay = store.loadDay.bind(store)
      jest.spyOn(store, 'recoverMonth').mockImplementationOnce((month, redraw) =>
        Object.getPrototypeOf(store).recoverMonth.call(store, month, async () => {
          jest.spyOn(store, 'loadDay').mockImplementationOnce(async (date) => { during(); return loadDay(date) })
          await redraw()
        }))
    }
    const events = {
      'the list is drawn': (view: TaskChuteView) => void view.sortTaskInstancesByTimeOrder(),
      'a comment is opened': (view: TaskChuteView) => mount(view).startEdit(day('today').comments![0]),
      'another row is started': (view: TaskChuteView) => view.startInstance(rowOf(view, false)),
      'another row is duplicated': (view: TaskChuteView) => changes.duplicate.run(view),
      'a comment is edited': (view: TaskChuteView) => mount(view).saveEdit(day('today').comments![0], 'edited'),
    }
    const eventNames = Object.keys(events) as Array<keyof typeof events>

    it.each(eventNames.flatMap((name) => [
      [name, 'before a day is read', beforeDayIsRead], [name, 'before the list is', whileLoading],
    ] as const))('keeps every record when %s %s', async (name, _when, meanwhile) => {
      const { view } = await openOldView(richDays(), { routine: true })
      let other: unknown
      meanwhile(view, () => { other = events[name](view) })

      await changes['delete a duplicated row'].run(view)
      await other
      await flush()

      const again = name === 'another row is duplicated' ? 1 : 0
      expect(saved()[TODAY].duplicatedInstances).toHaveLength(again)
      expect(saved()[TODAY].hiddenRoutines).toHaveLength(2)
      expect(saved()[TODAY].deletedInstances.map((entry) => entry.instanceId)).toEqual(['gone', 'copy-16'])
      expect(comments(TODAY)).toEqual([name === 'a comment is edited' ? 'edited' : 'today'])
      expect(app.timers()).toHaveLength(name === 'another row is started' ? 1 : 0)
      expect(view.taskInstances.filter((inst) => inst.state === 'running')).toHaveLength(app.timers().length)
      expect([OTHER_DAY, TOMORROW].map((key) => saved()[key])).toEqual([rich('other day', 'copy-15'), rich('tomorrow', 'copy-17')].map((state) => expect.objectContaining(state) as DayState))
    })

    it('changes the day on screen after a comment went to the day it was written on', async () => {
      const { view } = await openOldView(richDays(), { routine: true })
      let shown: Promise<void> | undefined
      whileLoading(view, () => { shown = showTomorrow(view) })
      await mount(view).host.store.addCommentTo(TODAY, { text: 'added' })
      await shown

      await internals(view).taskScheduleController.moveTaskToDate(rowOf(view, true), '2026-12-20')
      await flush()

      expect(comments(TODAY)).toEqual(['added', 'today'])
      expect([TODAY, TOMORROW, '2026-12-20'].map((key) => saved()[key]?.duplicatedInstances.length)).toEqual([1, 0, 1])
      expect(app.vault.frontmatter(ROUTINE).target_date).toBeUndefined()
    })

    it.each(['idle', 'running'])('leaves the note and the timer of an %s routine when its move is refused', async (state) => {
      const { view, other } = await openOldView(richDays(), { routine: true })
      if (state === 'running') {
        await view.startInstance(rowOf(view, false))
        unreadable = true
        other.dayStateManager.clear()
        await other.dayStateManager.ensure(TODAY)
        unreadable = false
      }
      const before = [text(), app.vault.files.get(ROUTINE)!.text, app.timers()]
      let shown: Promise<void> | undefined
      whileLoading(view, () => { shown = showTomorrow(view) })

      expect(await internals(view).taskScheduleController.moveTaskToDate(rowOf(view, false), '2026-12-20')).toBe(false)
      await shown
      await flush()

      expect([text(), app.vault.files.get(ROUTINE)!.text, app.timers()]).toEqual(before)
    })

    it.each([
      ['deleted', (view: TaskChuteView, row: TaskInstance) => internals(view).deleteTask(row)],
      ['moved', (view: TaskChuteView, row: TaskInstance) => internals(view).taskScheduleController.moveTaskToDate(row, '2026-12-20')],
    ])('leaves the routine alone when a duplicated row gone from the file is %s', async (_name, change) => {
      const { view } = await openOldView(richDays(), { routine: true })
      const row = rowOf(view, true)
      app.vault.put(PATH, file({ ...richDays(), [TODAY]: { ...rich('today', 'copy-16'), duplicatedInstances: [] } }))
      const before = text()
      await change(view, row)
      await flush()
      expect([text(), app.vault.frontmatter(ROUTINE).target_date]).toEqual([before, undefined])
    })

    it.each(['stopped', 'stopped while another change waits'])('says how long a task took when it is %s', async (how) => {
      const path = app.humanTask('Work', 'tc-work')
      const { view, other } = await openOldView(richDays(), { routine: true })
      await app.play(path, view)
      app.wait(25)
      unreadable = true
      other.dayStateManager.clear()
      await other.dayStateManager.ensure(TODAY)
      unreadable = false
      ;(Notice as unknown as jest.Mock).mockClear()
      const row = app.row(path, view)
      if (how === 'stopped') await view.stopInstance(row)
      else {
        let stopped: Promise<void> | undefined
        whileLoading(view, () => { stopped = view.stopInstance(row) })
        await changes.duplicate.run(view)
        await stopped
      }
      await flush()
      expect(notices()).toContain('Completed Work (25 min)')
      expect([app.log(TODAY).map((entry) => entry.durationSec), app.timers()]).toEqual([[1500], []])
      expect(app.row(path, view)).toMatchObject({ state: 'done' })
    })

    it('finishes when the list also stops a row whose AI has ended', async () => {
      const path = app.humanTask('Work', 'tc-work')
      const { view, other } = await openOldView(richDays(), { routine: true })
      await app.play(path, view)
      app.wait(25)
      unreadable = true
      other.dayStateManager.clear()
      await other.dayStateManager.ensure(TODAY)
      unreadable = false
      jest.spyOn(internals(view), 'reconcileInterruptedAiRunTasks').mockImplementationOnce(() =>
        internals(view).completeLinkedAiRunTimers([app.row(path, view)]))
      await changes.duplicate.run(view)
      await flush()
      expect(saved()[TODAY].duplicatedInstances).toHaveLength(2)
      expect([app.log(TODAY).map((entry) => entry.durationSec), app.timers()]).toEqual([[1500], []])
    })

    it('updates the project once when the comment of a running row is edited, though another day is shown', async () => {
      const path = app.humanTask('Work', 'tc-work')
      const { view, other } = await openOldView(richDays(), { routine: true })
      await app.play(path, view)
      const row = app.row(path, view)
      const controller = mount(view)
      const comment = (await controller.host.store.addCommentTo(TODAY, { text: 'note', instanceId: row.instanceId }))!
      unreadable = true
      other.dayStateManager.clear()
      await other.dayStateManager.ensure(TODAY)
      unreadable = false
      const sync = jest.spyOn(ProjectNoteSyncService.prototype, 'syncRunningTaskComment').mockResolvedValue(true)
      let shown: Promise<void> | undefined
      whileLoading(view, () => { shown = showTomorrow(view) })
      await controller.saveEdit(comment, 'rewritten')
      await shown
      await flush()
      expect(comments(TODAY)).toEqual(['rewritten', 'today'])
      expect(sync.mock.calls.map(([inst, change]) => [inst.task.path, change.type, change.comment.text])).toEqual([[path, 'update', 'rewritten']])
    })
  })

  describe('and a note is renamed', () => {
    const FAR = 'TaskChute/Task/Far.md'
    const NEAR = 'TaskChute/Task/Near.md'
    const NOVEMBER = 'TaskChute/Log/2026-11-state.json'
    const records = (taskId: string | undefined) => {
      const key = taskId ?? FAR
      return day('today', {
        hiddenRoutines: [{ path: FAR, instanceId: 'gone-hidden', hiddenAt: 5 }],
        deletedInstances: [{ path: FAR, taskId, deletionType: 'temporary', instanceId: 'gone', deletedAt: 9, timestamp: 9 }],
        duplicatedInstances: [{ ...copy('copy-far'), originalPath: FAR, originalTaskId: taskId }],
        slotOverrides: { [key]: LATER }, slotOverridesMeta: { [key]: { slotKey: LATER, updatedAt: 1 } },
        orders: { [`${key}::${LATER}`]: 300 }, ordersMeta: { [`${key}::${LATER}`]: { order: 300, updatedAt: 1 } },
        comments: [{ id: 'on-copy', at: 1000, text: 'on the copy', updatedAt: 1000, instanceId: 'copy-far' }],
      })
    }
    const pause = () => new Promise((resolve) => setTimeout(resolve, 20))
    const vault = () => app.vault.app.vault as unknown as { modify: (file: TFile, text: string) => Promise<TFile> }
    const moments = {
      'before the month is read': (_view: TaskChuteView, rename: () => void) => rename(),
      'while the month is read': (_view: TaskChuteView, rename: () => void) => {
        const { read } = app.vault.adapter
        app.vault.adapter.read = async (path) => {
          const found = await read(path)
          if (path === PATH) {
            app.vault.adapter.read = read
            rename()
            await pause()
          }
          return found
        }
      },
      'while the month is written': (_view: TaskChuteView, rename: () => void) => {
        const { modify } = vault()
        vault().modify = async (target, written) => {
          if (target.path === PATH) {
            vault().modify = modify
            rename()
            await pause()
          }
          return modify(target, written)
        }
      },
      'while an earlier month is written': (_view: TaskChuteView, rename: () => void) => {
        app.vault.put(NOVEMBER, app.vault.files.get(PATH)!.text.split('2026-12').join('2026-11'))
        const { modify } = vault()
        vault().modify = async (target, written) => {
          if (target.path === NOVEMBER) await pause()
          return modify(target, written)
        }
        rename()
      },
      'while the list is loaded': (view: TaskChuteView, rename: () => void) => whileLoading(view, rename),
      'right after': () => undefined,
    }
    const cases = Object.keys(moments).flatMap((moment) =>
      ['tc-far', undefined].flatMap((taskId) => ['idle', 'running'].map((state) => [moment as keyof typeof moments, taskId, state] as const)))

    it.each(cases)('has its new name everywhere when that is %s (id %s, %s)', async (moment, taskId, state) => {
      app.vault.note(FAR, {
        tags: ['task'], ...(taskId ? { taskId } : {}), isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: OTHER_DAY,
      })
      const { view, other } = await openOldView({ [OTHER_DAY]: day('other day'), [TODAY]: records(taskId) }, { routine: true })
      if (state === 'running') {
        await view.startInstance(view.taskInstances.find((inst) => inst.instanceId === 'copy-far')!)
        unreadable = true
        other.dayStateManager.clear()
        await other.dayStateManager.ensure(TODAY)
        unreadable = false
      }
      // Another device wrote too, so reading the month again also writes it.
      const days = saved()
      app.vault.put(PATH, file({ ...days, [TOMORROW]: day('other device'), [TODAY]: { ...days[TODAY], comments: [...days[TODAY].comments!, day('remote').comments![0]] } }))
      let renamed: Promise<void> | undefined
      const rename = () => { renamed ??= app.vault.rename(FAR, NEAR) }
      moments[moment](view, rename)
      await changes.duplicate.run(view)
      rename()
      await renamed
      await flush()
      // The file changed once more while it was read again: refused, said so, and taken the next time.
      if (notices().some((message) => message.includes('this change was not saved'))) {
        expect(saved()[TODAY].duplicatedInstances).toHaveLength(1)
        await changes.duplicate.run(view)
      }

      for (const save of [undefined, () => view.dayStateManager.addCommentTo(TODAY, { text: 'next' })]) {
        await save?.()
        await flush()
        expect([text(), app.vault.files.get(NOVEMBER)?.text].join()).not.toContain('Far')
        const today = saved()[TODAY]
        expect([today.hiddenRoutines[0].path, today.deletedInstances[0].path, today.duplicatedInstances[0].originalPath]).toEqual([NEAR, NEAR, NEAR])
        expect([today.hiddenRoutines, today.deletedInstances].map((list) => list.length)).toEqual([1, 1])
        expect(today.duplicatedInstances).toHaveLength(2)
        expect(comments(TODAY)).toEqual([...(save ? ['next'] : []), 'on the copy', 'remote'])
        await view.reloadTasksAndRestore({ clearDayStateCache: 'all' })
        const rows = view.taskInstances.filter((inst) => ![ROUTINE, 'TaskChute/Task/Work.md'].includes(inst.task.path))
        expect(rows.map((inst) => [inst.task.path, inst.instanceId === 'copy-far', inst.state]).sort()).toEqual([[NEAR, false, 'idle'], [NEAR, true, state]])
        expect(rows.find((inst) => inst.state === 'idle' && inst.instanceId !== 'copy-far')!.slotKey).toBe(LATER)
      }
      if (state === 'running') {
        app.wait(5)
        await view.stopInstance(view.taskInstances.find((inst) => inst.instanceId === 'copy-far')!)
        expect(app.log(TODAY).map((entry) => entry.taskPath)).toEqual([NEAR])
      }
      expect(app.timers()).toEqual([])
    })

    it.each([
      'before the month is read', 'while the month is read', 'while the month is written',
    ] as const)('renames a confirmed save still to be merged when that is %s and the files take a while', async (moment) => {
      app.vault.note(FAR, { tags: ['task'], taskId: 'tc-far' })
      const { view, other } = await openOldView({ [TODAY]: records('tc-far') }, { routine: true })
      await changes.duplicate.run(view)
      const theirs = saved()
      const read = app.vault.adapter.read
      let fail = () => undefined as void
      app.vault.adapter.read = (path) => {
        if (path !== PATH) return read(path)
        app.vault.adapter.read = read
        return new Promise((_resolve, reject) => { fail = () => reject(new Error('temporary read failure')) })
      }
      other.dayStateManager.clear()
      const loading = other.dayStateManager.ensure(TODAY)
      await flush()
      await view.dayStateManager.addCommentTo(TODAY, { text: 'mine' })
      await flush()
      fail()
      await loading
      app.vault.put(PATH, file({ [TODAY]: { ...theirs[TODAY], comments: [...theirs[TODAY].comments!, day('remote').comments![0]] } }))
      app.vault.put(NOVEMBER, text().split('2026-12').join('2026-11'))
      const { modify } = vault()
      vault().modify = async (target, written) => {
        await pause()
        return modify(target, written)
      }
      let renamed: Promise<void> | undefined
      const rename = () => { renamed ??= app.vault.rename(FAR, NEAR) }
      moments[moment](view, rename)

      await changes.duplicate.run(view)
      await renamed
      await flush()

      expect([text(), app.vault.files.get(NOVEMBER)!.text].join()).not.toContain('Far')
      const today = saved()[TODAY]
      expect([today.hiddenRoutines, today.deletedInstances, today.duplicatedInstances].map((list) => list.length)).toEqual([1, 1, 3])
      expect(comments(TODAY)).toEqual(['mine', 'on the copy', 'remote'])
    })

    it.each([
      ['read', 'written', 1], ['read', 'refused', 1],
      ['drawn', 'written', 4], ['drawn', 'refused', 1],
    ])('draws the month again only for a rename that was written (renamed each time it is %s, names are %s)', async (step, names, count) => {
      app.vault.note(FAR, { tags: ['task'], taskId: 'tc-far' })
      const { view } = await openOldView({ [TODAY]: records('tc-far') }, { routine: true })
      const days = saved()
      app.vault.put(PATH, file({ ...days, [TODAY]: { ...days[TODAY], comments: [...days[TODAY].comments!, day('remote').comments![0]] } }))
      const { modify } = vault()
      if (names === 'refused') {
        vault().modify = async (target, written) => {
          if (target.path === PATH) throw new Error('EBUSY')
          return modify(target, written)
        }
      }
      const renames: Array<Promise<void>> = []
      const renameAgain = async () => {
        if (renames.length === 3) return
        const paths = [FAR, NEAR]
        renames.push(app.vault.rename(paths[renames.length % 2], paths[(renames.length + 1) % 2]))
        await pause()
      }
      const readMonth = app.vault.adapter.read
      app.vault.adapter.read = async (path) => {
        const found = await readMonth(path)
        if (path === PATH && step === 'read') await renameAgain()
        return found
      }
      const draw = jest.fn(async () => { if (step === 'drawn') await renameAgain() })

      await internals(view).dayStateFiles.recoverMonth('2026-12', draw)

      expect(draw).toHaveBeenCalledTimes(count)
      while (renames.length < 3) await renameAgain()
      await Promise.all(renames)
      await view.reloadTasksAndRestore({ runBoundaryCheck: false })
      vault().modify = modify
      app.vault.adapter.read = readMonth
      await changes.duplicate.run(view)
      await flush()
      const today = saved()[TODAY]
      expect(comments(TODAY)).toEqual(['on the copy', 'remote'])
      expect(today.duplicatedInstances.map((entry) => entry.instanceId === 'copy-far')).toEqual([true, false])
      if (names === 'written') expect(text()).not.toContain('Far')
      expect([today.hiddenRoutines, today.deletedInstances].map((list) => list.length)).toEqual([1, 1])
    })
  })

  describe('and a row waits to go to another day', () => {
    const YESTERDAY = new Date(2026, 11, 15)
    const DAY_20 = '2026-12-20'
    const DAY_21 = '2026-12-21'
    const AI_NOTE = 'TaskChute/Task/Agent.md'
    const days = () => ({
      [OTHER_DAY]: day('other day', { duplicatedInstances: [copy('copy-15')] }),
      [TODAY]: day('today', { duplicatedInstances: [copy('copy-16')] }),
    })
    const move = (view: TaskChuteView, row: TaskInstance, date: string) => internals(view).taskScheduleController.moveTaskToDate(row, date)
    const targetDate = (path = ROUTINE) => app.vault.frontmatter(path).target_date
    const copiesOn = (dateKey: string) => (saved()[dateKey]?.duplicatedInstances ?? []).length
    const loseMonth = async (other: TaskChuteView) => {
      unreadable = true
      other.dayStateManager.clear()
      await other.dayStateManager.ensure(TODAY)
      unreadable = false
      ;(Notice as unknown as jest.Mock).mockClear()
    }
    const setTimeInDialog = async (view: TaskChuteView, row: TaskInstance) => {
      internals(view).taskTimeController.showScheduledTimeEditModal(row)
      const form = document.querySelector<HTMLFormElement>('.scheduled-time-form')!
      form.querySelector('input')!.value = '13:00'
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await flush()
      document.querySelector('.scheduled-time-modal')?.remove()
    }
    const others: Record<string, [(view: TaskChuteView, row: TaskInstance) => Promise<unknown>, string]> = {
      'moved to a third day': [(view, row) => move(view, row, DAY_21), 'Failed to move task'],
      'moved to the same day': [(view, row) => move(view, row, DAY_20), 'Failed to move task'],
      deleted: [(view, row) => internals(view).deleteTask(row), 'Failed to delete task'],
      duplicated: [(view, row) => internals(view).duplicateInstance(row, true), 'Failed to duplicate task'],
      'put in another time slot': [(view, row) => internals(view).taskMutationService.moveInstanceToSlot(row, LATER), 'Failed to move task'],
      'given a reminder': [(view, row) => internals(view).updateTaskReminderTime(row, '12:55'), 'Failed to update reminder'],
      'given a start time': [setTimeInDialog, 'Failed to update scheduled start time'],
    }

    it.each(Object.keys(others).flatMap((name) => [[name, 'today'], [name, 'a past day']]))('only moves when it is also %s (on %s)', async (name, shown) => {
      const from = shown === 'today' ? TODAY : OTHER_DAY
      const { view } = await openOldView(days(), { routine: true, ...(shown === 'today' ? {} : { shown: YESTERDAY }) })
      const row = rowOf(view, true)
      const [change, refusal] = others[name]
      const note = app.vault.files.get(ROUTINE)!.text

      const moving = move(view, row, DAY_20)
      await change(view, row)
      expect(await moving).toBe(true)
      await flush()

      expect([copiesOn(from), copiesOn(DAY_20), copiesOn(DAY_21)]).toEqual([0, 1, 0])
      expect(app.vault.files.get(ROUTINE)!.text).toBe(note)
      expect([saved()[from].hiddenRoutines, saved()[from].orders, saved()[DAY_20].duplicatedInstances[0].scheduledTime]).toEqual([[], {}, undefined])
      expect(notices()).toEqual([expect.stringContaining(refusal), 'Moved task to 2026-12-20'])
    })

    it.each(Object.keys(others))('only starts, from a past day, when it is also %s', async (name) => {
      const { view } = await openOldView(days(), { routine: true, shown: YESTERDAY })
      const row = rowOf(view, true)
      const [change, refusal] = others[name]
      const note = app.vault.files.get(ROUTINE)!.text
      let other: Promise<unknown> | undefined
      whileLoading(view, () => { other = change(view, row) })

      await view.startInstance(row)
      await other
      await flush()

      expect(app.timers().map((timer) => [timer.date, timer.instanceId])).toEqual([[TODAY, 'copy-15']])
      expect([copiesOn(OTHER_DAY), copiesOn(TODAY), copiesOn(DAY_20), copiesOn(DAY_21)]).toEqual([0, 2, 0, 0])
      expect(app.vault.files.get(ROUTINE)!.text).toBe(note)
      expect(notices()).toEqual([expect.stringContaining(refusal), 'Started Routine'])
    })

    it('does not start on a past day while it moves', async () => {
      const { view } = await openOldView(days(), { routine: true, shown: YESTERDAY })
      const row = rowOf(view, true)
      const moving = move(view, row, DAY_20)
      await view.startInstance(row)
      await moving
      await flush()
      expect([app.timers(), copiesOn(OTHER_DAY), copiesOn(TODAY), copiesOn(DAY_20), targetDate()]).toEqual([[], 0, 1, 1, undefined])
      expect(notices()).toEqual(['Failed to start task', 'Moved task to 2026-12-20'])
    })

    it('keeps both changes to a row that stays where it is', async () => {
      const { view } = await openOldView(days(), { routine: true })
      const row = rowOf(view, true)
      await Promise.all([
        internals(view).updateTaskReminderTime(row, '12:55'),
        internals(view).taskMutationService.moveInstanceToSlot(row, LATER),
      ])
      await flush()
      expect(saved()[TODAY].duplicatedInstances).toEqual([expect.objectContaining({ instanceId: 'copy-16', reminderTime: '12:55', slotKey: LATER })])
      expect(notices().filter((message) => message.startsWith('Failed'))).toEqual([])
    })

    it('goes to one day only when it is running', async () => {
      const { view, other } = await openOldView(days(), { routine: true })
      await view.startInstance(rowOf(view, true))
      await loseMonth(other)
      const row = rowOf(view, true)
      const moved = await Promise.all([move(view, row, DAY_20), move(view, row, DAY_21)])
      await flush()
      expect(moved).toEqual([true, false])
      expect([copiesOn(TODAY), copiesOn(DAY_20), copiesOn(DAY_21)]).toEqual([0, 1, 0])
      expect(app.timers().map((timer) => [timer.date, timer.instanceId])).toEqual([[DAY_20, 'copy-16']])
    })

    it.each([
      ['started', false, (view: TaskChuteView, row: TaskInstance) => view.startInstance(row)],
      ['stopped', true, (view: TaskChuteView, row: TaskInstance) => view.stopInstance(row)],
      ['reset', true, (view: TaskChuteView, row: TaskInstance) => internals(view).resetTaskToIdle(row)],
    ])('stays, and says so, when it is %s meanwhile', async (_name, running, press) => {
      const { view, other } = await openOldView(days(), { routine: true })
      if (running) {
        await view.startInstance(rowOf(view, true))
        await loseMonth(other)
      }
      const row = rowOf(view, true)
      const moving = move(view, row, DAY_20)
      await press(view, row)
      expect(await moving).toBe(false)
      await flush()
      expect([copiesOn(TODAY), copiesOn(DAY_20)]).toEqual([1, 0])
      expect(app.timers().map((timer) => timer.date)).toEqual(running ? [] : [TODAY])
      expect(notices()).toContain('Failed to move task')
    })

    it.each(['the list cannot be drawn', 'another day is shown'])('can be moved again after %s', async (reason) => {
      const { view } = await openOldView(days(), { routine: true })
      let shown: Promise<void> | undefined
      if (reason === 'another day is shown') whileLoading(view, () => { shown = showTomorrow(view) })
      else jest.spyOn(internals(view).dayStateFiles, 'recoverMonth').mockRejectedValueOnce(new Error('not drawn'))
      expect(await move(view, rowOf(view, true), DAY_20)).toBe(false)
      await shown
      expect(notices()).toContain('Failed to move task')
      view.currentDate = new Date(2026, 11, 16)
      await view.reloadTasksAndRestore({ runBoundaryCheck: false })

      expect(await move(view, rowOf(view, true), DAY_20)).toBe(true)
      await flush()
      expect([copiesOn(TODAY), copiesOn(DAY_20), targetDate()]).toEqual([0, 1, undefined])
    })

    const openYesterday = () => {
      app.aiTask('Agent', 'tc-ai', { target_date: OTHER_DAY })
      return openOldView(days(), { routine: true, shown: YESTERDAY })
    }

    it.each([
      ['a routine is started', (view: TaskChuteView) => view.startInstance(rowOf(view, false))],
      ['a duplicated row is started', (view: TaskChuteView) => view.startInstance(rowOf(view, true))],
      ['an AI task is started', (view: TaskChuteView) => view.startInstance(app.row(AI_NOTE, view))],
      ['a duplicated row is moved', (view: TaskChuteView) => move(view, rowOf(view, true), DAY_20)],
    ])('leaves nothing behind when %s and the view is closed before the list is back', async (_name, press) => {
      const { view, other } = await openYesterday()
      const before = [text(), targetDate(), targetDate(AI_NOTE)]
      const { recoverMonth } = internals(view).dayStateFiles
      // Closed once the list is drawn, just before the change would go on.
      jest.spyOn(internals(view).dayStateFiles, 'recoverMonth').mockImplementation(function (this: Internals['dayStateFiles'], ...args) {
        return recoverMonth.apply(this, args)?.then(() => { void TaskChuteView.prototype.onClose.call(view) })
      })
      await press(view)
      await flush()

      expect([text(), targetDate(), targetDate(AI_NOTE)]).toEqual(before)
      expect([app.timers(), app.log(TODAY), app.ais(), app.children]).toEqual([[], [], [], []])
      expect(notices()).toEqual([expect.stringContaining('Failed to')])
      expect(internals(view).leaving?.size ?? 0).toBe(0)

      expect(await move(other, rowOf(other, true), DAY_21)).toBe(true)
      expect([copiesOn(OTHER_DAY), copiesOn(DAY_21)]).toEqual([0, 1])
    })

    const HUMAN = 'TaskChute/Task/Human.md'
    it.each([
      ['its ID', (view: TaskChuteView) => view.startAiTaskById('tc-ai'), []],
      ['the task it is linked to', (view: TaskChuteView) => internals(view).taskTimeController.transitionToRunningWithStart(app.row(HUMAN, view), '9:00'), [[HUMAN, OTHER_DAY]]],
    ])('starts an AI task once when it is also started by %s', async (_name, start, more) => {
      app.vault.note(HUMAN, { tags: ['task'], target_date: OTHER_DAY, taskId: 'tc-human' })
      app.vault.note(AI_NOTE, {
        tags: ['task'], taskId: 'tc-ai', ai_task: true, ai_task_host: 'claude',
        isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: OTHER_DAY,
        obsidian_sync: { enabled: true, taskTitle: 'Human', matchType: 'exact' },
      })
      const { view } = await openOldView(days(), { routine: true, shown: YESTERDAY })
      let second: Promise<void> | undefined
      whileLoading(view, () => { second = start(view) })
      await view.startInstance(app.row(AI_NOTE, view))
      await second
      await flush()
      expect(app.timers().map((timer) => [timer.taskPath, timer.date]).sort()).toEqual([[AI_NOTE, TODAY], ...more])
      expect([app.ais(), app.children.length]).toEqual([[['Agent', 'running']], 1])
      expect(notices()).toContain('Started Agent')
    })

    it('keeps the time slot another device gave it when its start fails', async () => {
      const { view } = await openOldView(days(), { routine: true, shown: YESTERDAY })
      const theirs = saved()
      theirs[OTHER_DAY].duplicatedInstances[0] = { ...copy('copy-15'), slotKey: LATER, originalSlotKey: LATER }
      app.vault.put(PATH, file(theirs))
      const row = rowOf(view, true)
      const write = jest.spyOn(internals(view).runningTasksService, 'save').mockRejectedValue(new Error('not written'))
      await view.startInstance(row)
      write.mockRestore()

      expect([row.state, row.slotKey]).toEqual(['idle', LATER])
      await internals(view).taskMutationService.moveInstanceToSlot(rowOf(view, false), '8:00-12:00')
      await flush()
      expect(saved()[OTHER_DAY].duplicatedInstances.map((entry) => entry.slotKey)).toEqual([LATER])
    })
  })

  describe('and a change ends', () => {
    const DAY_20 = '2026-12-20'
    const AGAIN = 'the same twice'
    const twoCopies = () => {
      const days = threeDays()
      days[OTHER_DAY] = day('other day', { duplicatedInstances: [copy('copy-15')] })
      return days
    }
    const kinds: Record<string, [Date | undefined, (view: TaskChuteView) => Promise<unknown>]> = {
      'a move to another day': [undefined, (view) => internals(view).taskScheduleController.moveTaskToDate(rowOf(view, true), DAY_20)],
      'a start from a past day': [new Date(2026, 11, 15), (view) => view.startInstance(rowOf(view, true))],
      'a comment': [undefined, async (view) => {
        const { store } = internals(view).commentsController.host
        await store.ready?.(TODAY)
        store.updateComment('today', 'mine', TODAY)
      }],
      'a copy': [undefined, (view) => changes.duplicate.run(view)],
    }
    const ends: Record<string, (view: TaskChuteView) => void> = {
      'the month is read': () => undefined,
      'the month still cannot be read': () => { unreadable = true },
      'the list cannot be drawn': (view) => void jest.spyOn(view, 'loadTasks').mockRejectedValueOnce(new Error('no list')),
      'another day is shown': (view) => whileLoading(view, () => void showTomorrow(view)),
      'the file cannot be written': () => { onWrite = () => { throw new Error('EBUSY') } },
      [AGAIN]: () => undefined,
    }

    // A comment whose write fails is reported by no one, as before, and that would end the test.
    const cases = Object.keys(kinds).flatMap((kind) => Object.keys(ends).map((end) => [kind, end] as const))
      .filter(([kind, end]) => kind !== 'a comment' || end !== 'the file cannot be written')

    it.each(cases)('holds nothing after %s when that is: %s', async (kind, end) => {
      const [shown, run] = kinds[kind]
      const { view } = await openOldView(twoCopies(), { routine: true, shown })
      internals(view).mountComments(document.createElement('div'), document.createElement('div'))
      ends[end](view)

      const runs = [run(view), ...(end === AGAIN ? [run(view)] : [])]
      let held: string[] = []
      for (let i = 0; i < 20 && held.length === 0; i += 1) {
        held = marks(view)
        await Promise.resolve()
      }
      expect(held).not.toEqual([])
      await Promise.all(runs.map((made) => made.catch(() => undefined)))
      await new Promise((resolve) => setTimeout(resolve, 40))
      await flush()
      expect(marks(view)).toEqual([])

      unreadable = false
      onWrite = undefined
      jest.spyOn(internals(view), 'reconcileInterruptedAiRunTasks').mockResolvedValue()
      await view.reloadTasksAndRestore({ clearDayStateCache: 'all' })
      const key = view.getCurrentDateString()
      const had = saved()[key].duplicatedInstances.length
      await changes.duplicate.run(view)
      expect(saved()[key].duplicatedInstances).toHaveLength(had + 1)
      expect(marks(view)).toEqual([])
    })
  })

  describe('and a row is stopped twice', () => {
    const second: Record<string, (view: TaskChuteView, row: TaskInstance) => Promise<unknown>> = {
      'its button': (view, row) => view.stopInstance(row),
      'a time given in a menu': (view, row) => view.stopInstance(row, new Date()),
      'the end of its AI CLI': (view, row) => internals(view).stopInstanceFor('cli-ended', row, new Date()),
      'the end of its AI': (view, row) => internals(view).stopInstanceFor('settling', row),
      'a linked AI the user stopped': (view, row) => internals(view).stopLinkedAiTask(row, 'user'),
      'a linked AI that ended': (view, row) => internals(view).stopLinkedAiTask(row, 'settling'),
    }

    it.each(Object.keys(second).flatMap((name) => [1, 2].flatMap((times) =>
      ['is written', 'cannot be written'].map((log) => [name, times, log] as const),
    )))('goes on after the end of its AI and %s, %s more times, while its log %s', async (name, times, log) => {
      const path = app.humanTask('Work', 'tc-work')
      const { view, other } = await openOldView(threeDays(), { routine: true })
      await app.play(path, view)
      unreadable = true
      other.dayStateManager.clear()
      await other.dayStateManager.ensure(TODAY)
      unreadable = false
      const again: Array<Promise<unknown>> = []
      const rows: TaskInstance[] = []
      const save = view.executionLogService.saveTaskLog.bind(view.executionLogService)
      jest.spyOn(view.executionLogService, 'saveTaskLog').mockImplementationOnce(async (row, seconds) => {
        rows.push(row)
        for (let i = 0; i < times; i += 1) again.push(second[name](view, row))
        await flush()
        if (log === 'cannot be written') throw new Error('log not written')
        await save(row, seconds)
      })
      jest.spyOn(internals(view), 'reconcileInterruptedAiRunTasks').mockImplementationOnce(() =>
        internals(view).completeLinkedAiRunTimers([app.row(path, view)]))
      const inTime = (work: Promise<unknown>) =>
        Promise.race([work.then(() => 'done'), new Promise((resolve) => setTimeout(() => resolve('still waiting'), 500))])

      expect(await inTime(changes.duplicate.run(view))).toBe('done')
      expect(await inTime(Promise.all(again))).toBe('done')
      await flush()
      expect([rows.length, again.length, marks(view, rows)]).toEqual([1, times, []])
      expect(app.log(TODAY)).toHaveLength(log === 'is written' ? 1 : 0)
      expect(app.timers()).toEqual([])

      const had = saved()[TODAY].duplicatedInstances.length
      expect(await inTime(changes.duplicate.run(view))).toBe('done')
      expect(saved()[TODAY].duplicatedInstances).toHaveLength(had + 1)
    })
  })

  const endings: Array<[string, (view: TaskChuteView, row: TaskInstance) => Promise<unknown>]> = [
    ['itself', (view, row) => internals(view).stopInstanceFor('settling', row)],
    ['the task it is linked to', (view, row) => internals(view).stopLinkedAiTask(row, 'settling')],
  ]

  it.each(endings.flatMap((ending) => ['before', 'while'].map((when) => [...ending, when] as const)))(
    'saves the order when the user stops a task and the end of the AI of %s could not stop its timer (%#)', async (_name, settle, when) => {
      const { view, other } = await openOldView(threeDays(), { routine: true })
      const path = app.humanTask('Work', 'tc-work')
      await app.play(path, view)
      const row = app.row(path, view)
      unreadable = true
      other.dayStateManager.clear()
      await other.dayStateManager.ensure(TODAY)
      unreadable = false
      const timers = internals(view).runningTasksService
      const remove = timers.deleteByInstanceOrPathStrict.bind(timers)
      const removal = jest.spyOn(timers, 'deleteByInstanceOrPathStrict')
      if (when === 'before') {
        removal.mockRejectedValueOnce(new Error('timer not written'))
        await settle(view, row)
        expect(row.state).toBe('running')
      } else {
        removal.mockImplementationOnce(async (timer) => {
          await settle(view, row)
          return remove(timer)
        })
      }

      await view.stopInstance(row)
      await flush()

      expect(row.state).toBe('done')
      expect(Object.keys(saved()[TODAY].orders)).not.toEqual([])
      expect(app.log(TODAY)).toHaveLength(1)
    })

  it.each(endings)('saves the order when the user stops a task after the end of the AI of %s failed to stop it', async (_name, settle) => {
    const { view, other } = await openOldView(threeDays(), { routine: true })
    const path = app.humanTask('Work', 'tc-work')
    await app.play(path, view)
    const row = app.row(path, view)
    jest.spyOn(view.executionLogService, 'saveTaskLog').mockRejectedValueOnce(new Error('log not written'))
    await settle(view, row)
    await internals(view).resetTaskToIdle(row)
    await view.startInstance(row)
    unreadable = true
    other.dayStateManager.clear()
    await other.dayStateManager.ensure(TODAY)
    unreadable = false
    ;(Notice as unknown as jest.Mock).mockClear()

    await view.stopInstance(row)
    await flush()

    expect(Object.keys(saved()[TODAY].orders)).not.toEqual([])
    expect(notices().map((message) => message.slice(0, 14))).toEqual(['Completed Work'])
  })

  describe('and another day is loaded as the change ends', () => {
    const threeFullDays = () => Object.fromEntries([[OTHER_DAY, 'copy-15'], [TODAY, 'copy-16'], [TOMORROW, 'copy-17']].map(([key, id]) => [
      key, day(key, { duplicatedInstances: [copy(id)], hiddenRoutines: [{ path: 'TaskChute/Task/Far.md', instanceId: null, hiddenAt: 5 }] }),
    ]))
    const kept = (dateKey: string) => [
      comments(dateKey), saved()[dateKey].hiddenRoutines.length, saved()[dateKey].duplicatedInstances.some(({ instanceId }) => instanceId.startsWith('copy-')),
    ]
    /** Files take a while, so what the change does last falls into the load of the other day. */
    const slowly = (ms: number) => {
      const vault = app.vault.app.vault as unknown as { read: (file: TFile) => Promise<string> }
      const { read } = vault
      vault.read = async (target) => {
        const found = await read(target)
        if (target.path === PATH) await new Promise((resolve) => setTimeout(resolve, ms))
        return found
      }
    }
    /** Runs `during` once the month is read again and drawn, before the change goes on. */
    const onceRedrawn = (view: TaskChuteView, during: () => void) => {
      const store = internals(view).dayStateFiles
      const recover = store.recoverMonth.bind(store)
      jest.spyOn(store, 'recoverMonth').mockImplementationOnce((month, redraw) => recover(month, async () => {
        await redraw()
        during()
      }))
    }
    const pressed = {
      'a row of a past day is started': async () => {
        const { view } = await openOldView(threeFullDays(), { routine: true, shown: new Date(2026, 11, 15) })
        return { view, press: () => view.startInstance(rowOf(view, false)) }
      },
      'a task is stopped': async () => {
        const path = app.humanTask('Work', 'tc-work')
        const { view, other } = await openOldView(threeFullDays(), { routine: true })
        await app.play(path, view)
        unreadable = true
        other.dayStateManager.clear()
        await other.dayStateManager.ensure(TODAY)
        unreadable = false
        return { view, press: () => view.stopInstance(app.row(path, view)) }
      },
      'a comment is edited': async () => {
        const { view } = await openOldView(threeFullDays(), { routine: true })
        internals(view).mountComments(document.createElement('div'), document.createElement('div'))
        const { commentsController } = internals(view)
        return { view, press: () => commentsController.saveEdit(day(TODAY).comments![0], TODAY) }
      },
    }

    it.each((Object.keys(pressed) as Array<keyof typeof pressed>).flatMap((name) => [0, 2, 4, 6].map((gap) => [name, gap] as const)))(
      'keeps all of that day through its next save when %s (%s ms)', async (name, gap) => {
        const { view, press } = await pressed[name]()
        slowly(3)
        let shown: Promise<void> | undefined
        onceRedrawn(view, () => {
          shown = new Promise((resolve) => setTimeout(resolve, gap)).then(() => showTomorrow(view))
        })

        await press()
        await shown
        await flush()
        // A start that went through has taken the view to today.
        if (view.currentDate.getDate() !== 17) await showTomorrow(view)
        await changes.duplicate.run(view)
        await flush()

        expect(kept(TOMORROW)).toEqual([[TOMORROW], 1, true])
        expect(saved()[TOMORROW].duplicatedInstances).toHaveLength(2)
      })

    /** A month that is read well: nothing here waits for it to be whole again. */
    const openWell = async () => {
      unreadable = false
      app.vault.put(PATH, file(threeFullDays()))
      app.vault.note(ROUTINE, {
        tags: ['task'], taskId: 'tc-r', isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: OTHER_DAY,
      })
      const { views: [view] } = await openViews(1)
      slowly(3)
      return view
    }

    it.each([0, 2, 4, 6])('keeps all of that day when every month was read well, too (%s ms)', async (gap) => {
      const view = await openWell()
      const moving = internals(view).taskMutationService.moveInstanceToSlot(rowOf(view, false), LATER)
      await new Promise((resolve) => setTimeout(resolve, gap))
      const shown = showTomorrow(view)
      view.sortTaskInstancesByTimeOrder()
      await moving
      await shown
      await flush()
      await changes.duplicate.run(view)
      await flush()

      expect([kept(TODAY), kept(TOMORROW)]).toEqual([[[TODAY], 1, true], [[TOMORROW], 1, true]])
    })

    const whileItLoads = {
      'a row is started': (view: TaskChuteView, row: TaskInstance) => view.startInstance(row),
      'a comment is edited': (view: TaskChuteView) => {
        internals(view).mountComments(document.createElement('div'), document.createElement('div'))
        return internals(view).commentsController.saveEdit(day(TODAY).comments![0], TODAY)
      },
      'a row gets another time slot': (view: TaskChuteView, row: TaskInstance) => {
        row.slotKey = LATER
        internals(view).taskMutationService.persistSlotAssignment(row)
        return Promise.resolve()
      },
      'a recipe step is checked': (view: TaskChuteView) => {
        view.dayStateManager.setRecipeProgress('mine', { recipePath: 'R.md', checkedStepIds: ['a'], updatedAt: 9 }, TODAY)
        return Promise.resolve()
      },
    }

    it.each((Object.keys(whileItLoads) as Array<keyof typeof whileItLoads>).flatMap((name) => [1, 2, 4].map((gap) => [name, gap] as const)))(
      'keeps all of a day of a month read well when %s while that day is loaded again (%s ms)', async (name, gap) => {
        const view = await openWell()
        const row = rowOf(view, false)
        const loaded = view.reloadTasksAndRestore({ clearDayStateCache: 'all' })
        await new Promise((resolve) => setTimeout(resolve, gap))

        await whileItLoads[name](view, row)
        await loaded
        await flush()
        await changes.duplicate.run(view)
        await flush()

        expect(kept(TODAY)).toEqual([[TODAY], 1, true])
        expect(saved()[TODAY].duplicatedInstances).toHaveLength(2)
      })

    it('moves the duplicated row, not its note, when its own day is loaded again', async () => {
      const { view } = await openOldView(threeFullDays(), { routine: true })
      const note = app.vault.files.get(ROUTINE)!.text
      slowly(3)
      let loaded: Promise<void> | undefined
      onceRedrawn(view, () => { loaded = view.reloadTasksAndRestore({ clearDayStateCache: 'all' }) })

      await internals(view).taskScheduleController.moveTaskToDate(rowOf(view, true), '2026-12-20')
      await loaded
      await flush()

      expect([saved()[TODAY].duplicatedInstances.length, saved()['2026-12-20'].duplicatedInstances.length]).toEqual([0, 1])
      expect(app.vault.files.get(ROUTINE)!.text).toBe(note)
    })
  })

  describe('in two months', () => {
    const JANUARY = 'TaskChute/Log/2027-01-state.json'
    const january = () => (JSON.parse(app.vault.files.get(JANUARY)!.text) as Month).days
    /** Neither month could be read; both are whole again. */
    const openBoth = async () => {
      app.vault.put(JANUARY, file({ '2027-01-05': day('january', { duplicatedInstances: [copy('copy-05')] }) }))
      const { view, other } = await openOldView(threeDays(), { routine: true })
      await view.dayStateManager.ensure('2027-01-05')
      await view.dayStateManager.ensure()
      const read = app.vault.adapter.read
      app.vault.adapter.read = async (path) => {
        if (path === JANUARY) throw new Error('temporary read failure')
        return read(path)
      }
      other.dayStateManager.clear()
      await other.dayStateManager.ensure('2027-01-05')
      app.vault.adapter.read = read
      return view
    }

    it('reads one after the other', async () => {
      const view = await openBoth()
      const steps: string[] = []
      const read = (month: string) => internals(view).dayStateFiles.recoverMonth(month, async () => {
        steps.push(month)
        await new Promise((resolve) => setTimeout(resolve, 20))
        steps.push(month)
      })
      await Promise.all([read('2026-12'), read('2027-01')])
      expect(steps).toEqual(['2026-12', '2026-12', '2027-01', '2027-01'])
    })

    it('saves two comments, each written in one of them', async () => {
      const view = await openBoth()
      internals(view).mountComments(document.createElement('div'), document.createElement('div'))
      const { store } = internals(view).commentsController.host
      const edit = async (dateKey: string, id: string) => {
        await store.ready?.(dateKey)
        store.updateComment(id, 'mine', dateKey)
      }
      await Promise.all([edit(TODAY, 'today'), edit('2027-01-05', 'january')])
      await flush()
      expect([comments(TODAY), january()['2027-01-05'].comments!.map((c) => c.text)]).toEqual([['mine'], ['mine']])
    })

    it.each([false, true])('moves a duplicated row from one to the other, or leaves both (another day shown: %s)', async (refused) => {
      const view = await openBoth()
      const before = [text(), app.vault.files.get(JANUARY)!.text]
      let shown: Promise<void> | undefined
      whileLoading(view, () => { if (refused) shown = showTomorrow(view) })
      expect(await internals(view).taskScheduleController.moveTaskToDate(rowOf(view, true), '2027-01-05')).toBe(!refused)
      await shown
      await flush()
      if (refused) expect([text(), app.vault.files.get(JANUARY)!.text]).toEqual(before)
      else expect([saved()[TODAY], january()['2027-01-05']].map((state) => state.duplicatedInstances.length)).toEqual([0, 2])
      expect(app.vault.frontmatter(ROUTINE).target_date).toBeUndefined()
    })
  })

  it('has nothing to wait for while every month was read, and starts the change at once', async () => {
    unreadable = false
    const path = app.humanTask('Work', 'tc-work')
    const { views: [view] } = await openViews(2)
    const row = app.row(path, view)
    expect([view.readyToChange(row, TOMORROW, '2027-01-05'), view.readyToOrder(row)]).toEqual([undefined, undefined])
    void view.taskExecutionService.startInstance(row)
    expect(row.state).toBe('running')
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

  const passBoundary = async (view: TaskChuteView) => {
    const timers = jest.spyOn(activeWindow, 'setTimeout').mockReturnValue(1)
    internals(view).taskReloadCoordinator.scheduleBoundaryCheck()
    const [onBoundary] = timers.mock.calls[0] as unknown as [() => void]
    onBoundary()
    timers.mockRestore()
    await new Promise((resolve) => setTimeout(resolve, 20))
    await flush()
  }

  const planned = (slot: string) => day('today', {
    slotOverrides: { 'tc-work': slot }, slotOverridesMeta: { 'tc-work': { slotKey: slot, updatedAt: 1 } },
    orders: { [`tc-work::${slot}`]: 300 }, ordersMeta: { [`tc-work::${slot}`]: { order: 300, updatedAt: 1 } },
  })

  it('carries an idle task over each boundary, on screen and in the file', async () => {
    const path = app.humanTask('Work', 'tc-work')
    const { view, other } = await openOldView({ [OTHER_DAY]: day('other day'), [TODAY]: planned('8:00-12:00') })
    for (const [hour, slot] of [[12, '12:00-16:00'], [16, LATER]] as const) {
      jest.setSystemTime(new Date(2026, 11, 16, hour, 0, 1))
      await passBoundary(view)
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
    await passBoundary(view)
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
