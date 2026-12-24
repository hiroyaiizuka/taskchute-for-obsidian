/**
 * The records of the day on screen stay, in the rows and in the file, when
 * another device's changes arrive and while the day is being read (LEV-665).
 */
import { Notice, type TFile } from 'obsidian'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { DayState, TaskInstance } from '@/types'
import { closeView, drawnRows, NoteVault, openView, row, TASKS } from './noteEventsHarness'

const MONTH = 'TaskChute/Log/2026-12-state.json'
const TODAY = '2026-12-16'
const NEXT = '2026-12-17'
const NOON = '12:00-16:00'
const EVENING = '16:00-0:00'
const TIMES = 'TaskChute/Log/2026-12-tasks.json'
/** How long a file of the log folder takes to read or write. */
const FILE_MS = 20
const SETTLE_MS = 2_000

/** One of each kind of record a day holds, named after the day. */
function dayOf(key: string): DayState {
  return {
    duplicatedInstances: ['a', 'b'].map((copy) => ({
      instanceId: `copy-${copy}-${key}`, originalPath: `${TASKS}/Exercise.md`, originalTaskId: 'tc-exercise',
      slotKey: NOON, timestamp: 1, createdMillis: 1,
    })),
    comments: [
      { id: `day-${key}`, at: 1, text: `day comment ${key}`, updatedAt: 1 },
      { id: `row-${key}`, at: 1, text: `row comment ${key}`, updatedAt: 1, instanceId: `copy-a-${key}` },
    ],
    deletedInstances: [{ path: `${TASKS}/Stretch.md`, taskId: 'tc-stretch', deletionType: 'permanent', deletedAt: 1, timestamp: 1 }],
    hiddenRoutines: [{ path: `${TASKS}/Diary.md`, instanceId: null, hiddenAt: 1 }],
    slotOverrides: { 'tc-exercise': EVENING },
    slotOverridesMeta: { 'tc-exercise': { slotKey: EVENING, updatedAt: 1 } },
    orders: {},
    recipeProgress: { [`recipe-${key}`]: { recipePath: 'Soup.md', checkedStepIds: ['chop'], updatedAt: 1 } },
  }
}

/** The records of a day by name, without the times and orders a save may add. */
function records(day: DayState | undefined): string[] {
  if (!day) return []
  return [
    ...day.duplicatedInstances.map((entry) => `copy ${entry.instanceId}`),
    ...(day.comments ?? []).map((entry) => `comment ${entry.text}`),
    ...day.deletedInstances.map((entry) => `deleted ${entry.instanceId ?? entry.path}`),
    ...day.hiddenRoutines.map((entry) => `hidden ${typeof entry === 'string' ? entry : entry.path}`),
    ...Object.entries(day.slotOverrides).map(([task, slot]) => `slot ${task} ${slot}`),
    ...Object.entries(day.recipeProgress ?? {}).map(([recipe, entry]) => `recipe ${recipe} ${entry.checkedStepIds.join()}`),
  ].sort()
}

const theirComment = { id: 'theirs', at: 2, text: 'from the other device', updatedAt: 2 }
const with_ = (key: string, ...more: string[]) => [...records(dayOf(key)), ...more].sort()

describe('The day on screen keeps its records (LEV-665)', () => {
  let vault: NoteVault
  let view: TaskChuteView
  let report: TaskInstance
  let failReads: boolean
  let monthWrites: number

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 13, 0, 0) })
    ;(Notice as unknown as jest.Mock).mockClear()
    vault = new NoteVault()
    failReads = false
    monthWrites = 0
    for (const [name, taskId] of [['Exercise', 'tc-exercise'], ['Stretch', 'tc-stretch'], ['Diary', 'tc-diary']]) {
      vault.note(`${TASKS}/${name}.md`, {
        tags: ['task'], taskId, isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true,
        routine_start: '2026-12-01', scheduled_time: '14:00',
      })
    }
    vault.note(`${TASKS}/Report.md`, { tags: ['task'], taskId: 'tc-report', target_date: TODAY, scheduled_time: '14:00' })
    vault.write(TIMES, JSON.stringify({ taskExecutions: {}, dailySummary: {} }))
    putMonth({ [TODAY]: dayOf(TODAY), [NEXT]: dayOf(NEXT) })
    const files = vault.app.vault
    const { read, modify } = files
    const wait = () => new Promise((resolve) => setTimeout(resolve, FILE_MS))
    files.read = async (file: TFile) => {
      if (file.path !== MONTH && file.path !== TIMES) return read(file)
      const text = await read(file)
      const failed = failReads && file.path === MONTH
      await wait()
      if (failed) throw new Error('temporary read failure')
      return text
    }
    files.modify = async (file: TFile, text: string) => {
      if (file.path === MONTH) {
        monthWrites += 1
        await wait()
      }
      await modify(file, text)
    }
  })

  afterEach(async () => {
    await closeView(view)
    jest.useRealTimers()
  })

  function putMonth(days: Record<string, DayState>): void {
    vault.write(MONTH, JSON.stringify({ days, metadata: { version: '1.0', lastUpdated: '2026-12-16T00:00:00.000Z' } }))
  }

  const monthText = () => vault.files.get(MONTH)?.text ?? ''
  const saved = (key: string) => records((JSON.parse(monthText()) as { days: Record<string, DayState> }).days[key])

  async function pass(ms: number): Promise<void> {
    await jest.advanceTimersByTimeAsync(ms)
  }

  async function open(): Promise<void> {
    const opening = openView(vault)
    await pass(SETTLE_MS)
    view = await opening
    report = row(view, `${TASKS}/Report.md`)
  }

  /** The sync writes the month with one more comment on a day, as another device saved it. */
  function monthArrives(key = TODAY): void {
    const { days } = JSON.parse(monthText()) as { days: Record<string, DayState> }
    days[key].comments = [...(days[key].comments ?? []), theirComment]
    putMonth(days)
  }

  function show(key: string): Promise<void> {
    view.currentDate = new Date(2026, 11, Number(key.slice(8)))
    return view.reloadTasksAndRestore({ runBoundaryCheck: true })
  }

  const names = () => drawnRows(view).map(({ name }) => name).sort()
  const shownComments = (key: string) => [
    ...view.dayStateManager.getComments({ dateKey: key }),
    ...view.dayStateManager.getComments({ dateKey: key, instanceId: `copy-a-${key}` }),
  ].map(({ text }) => text).sort()

  /** Everything the day held is still there for the user to see. */
  function expectShown(key: string, extraRows: string[] = [], extraComments: string[] = []): void {
    const ownRows = ['Exercise', 'Exercise', 'Exercise', ...(key === TODAY ? ['Report'] : [])]
    expect(names()).toEqual([...ownRows, ...extraRows].sort())
    expect(drawnRows(view).filter(({ name, slot }) => name === 'Exercise' && slot === EVENING)).toHaveLength(1)
    expect(shownComments(key)).toEqual([`day comment ${key}`, `row comment ${key}`, ...extraComments].sort())
    expect(view.dayStateManager.getRecipeProgress(key)[`recipe-${key}`]?.checkedStepIds).toEqual(['chop'])
  }

  test.each([5, 10, 20])('a new note and, %i ms later, the month leave the day as it was, and so does the next save', async (gap) => {
    await open()

    vault.note(`${TASKS}/Call the bank.md`, { tags: ['task'], target_date: TODAY, scheduled_time: '14:00' })
    await pass(gap)
    monthArrives()
    await pass(SETTLE_MS)

    expectShown(TODAY, ['Call the bank'], [theirComment.text])
    expect(saved(TODAY)).toEqual(with_(TODAY, `comment ${theirComment.text}`))

    await view.dayStateManager.addCommentTo(TODAY, { text: 'mine' })
    await pass(SETTLE_MS)
    expect(saved(TODAY)).toEqual(with_(TODAY, `comment ${theirComment.text}`, 'comment mine'))
    expect(saved(NEXT)).toEqual(with_(NEXT))
  })

  test.each([5, 10, 20])('a task of an earlier hour and, %i ms later, the month: carrying the task over keeps the day in the file', async (gap) => {
    await open()

    vault.note(`${TASKS}/Call the bank.md`, { tags: ['task'], taskId: 'tc-bank', target_date: TODAY, scheduled_time: '09:00' })
    await pass(gap)
    monthArrives()
    await pass(SETTLE_MS)

    expect(saved(TODAY)).toEqual(with_(TODAY, `comment ${theirComment.text}`, `slot tc-bank ${NOON}`))
    expectShown(TODAY, ['Call the bank'], [theirComment.text])
  })

  test('a task of an earlier hour arriving alone is carried over in one save', async () => {
    await open()
    monthWrites = 0

    vault.note(`${TASKS}/Call the bank.md`, { tags: ['task'], taskId: 'tc-bank', target_date: TODAY, scheduled_time: '09:00' })
    await pass(SETTLE_MS)

    expect(saved(TODAY)).toEqual(with_(TODAY, `slot tc-bank ${NOON}`))
    expect(monthWrites).toBe(1)
  })

  test.each([460, 475, 490])('opening the next day %i ms after the month arrived leaves both days as they were', async (gap) => {
    await open()

    monthArrives()
    await pass(gap)
    void show(NEXT)
    await pass(SETTLE_MS)

    expectShown(NEXT)
    await view.dayStateManager.addCommentTo(NEXT, { text: 'mine' })
    await pass(SETTLE_MS)
    expect(saved(NEXT)).toEqual(with_(NEXT, 'comment mine'))
    expect(saved(TODAY)).toEqual(with_(TODAY, `comment ${theirComment.text}`))
  })

  const mine: Array<[what: string, act: (key: string) => void, record: string]> = [
    ['a recipe check', (key) => view.dayStateManager.setRecipeProgress('mine', { recipePath: 'Stew.md', checkedStepIds: ['peel'], updatedAt: 2 }, key), 'recipe mine peel'],
    ['a comment', (key) => void view.dayStateManager.addComment({ text: 'mine' }, key), 'comment mine'],
    ['hiding a routine', (key) => view.dayStateManager.setHidden([
      ...view.dayStateManager.getHidden(key), { path: `${TASKS}/Mine.md`, instanceId: null, hiddenAt: 2 },
    ], key), `hidden ${TASKS}/Mine.md`],
    ['removing a row', (key) => view.dayStateManager.setDeleted([
      ...view.dayStateManager.getDeleted(key), { path: `${TASKS}/Mine.md`, instanceId: 'mine', deletionType: 'temporary', deletedAt: 2, timestamp: 2 },
    ], key), 'deleted mine'],
    ['moving a row to another time of day', () => {
      report.slotKey = EVENING
      view.persistSlotAssignment(report)
    }, `slot tc-report ${EVENING}`],
  ]

  test.each(mine)('%s made while the list is being read again is kept with the rest of the day', async (_what, act, record) => {
    await open()

    void view.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: 'all' })
    await pass(FILE_MS * 1.5)
    act(TODAY)
    await pass(SETTLE_MS)

    expect(records(view.dayStateManager.getStateFor(TODAY))).toEqual(with_(TODAY, record))
    expect(saved(TODAY)).toEqual(with_(TODAY, record))
    expect(saved(NEXT)).toEqual(with_(NEXT))
  })

  test.each(mine)('%s made between taking in the arrived month and reading the day again is kept with the rest of it', async (_what, act, record) => {
    await open()

    monthArrives()
    await pass(565)
    act(TODAY)
    await pass(SETTLE_MS)

    expect(records(view.dayStateManager.getStateFor(TODAY))).toEqual(with_(TODAY, `comment ${theirComment.text}`, record))
    expect(saved(TODAY)).toEqual(with_(TODAY, `comment ${theirComment.text}`, record))
  })

  test('a routine put back to its own time of day before the day is read again stays there', async () => {
    await open()
    const moved = view.taskInstances.find(({ task, slotKey }) => task.taskId === 'tc-exercise' && slotKey === EVENING)

    monthArrives()
    await pass(565)
    if (!moved) throw new Error('No row moved to the evening')
    moved.slotKey = NOON
    view.persistSlotAssignment(moved)
    await pass(SETTLE_MS)
    await view.dayStateManager.addCommentTo(TODAY, { text: 'mine' })
    await pass(SETTLE_MS)

    expect(saved(TODAY)).toEqual(
      with_(TODAY, `comment ${theirComment.text}`, 'comment mine').filter((record) => record !== `slot tc-exercise ${EVENING}`),
    )
  })

  test.each(['all', TODAY])('changes made while going from day to day stay on their own day after forgetting %s', async (forget) => {
    await open()
    view.dayStateManager.clear(forget === 'all' ? undefined : forget)
    view.dayStateManager.addComment({ text: 'for today' }, TODAY)

    void show(NEXT)
    await pass(5)
    view.dayStateManager.addComment({ text: 'for the next day' }, NEXT)
    void show(TODAY)
    await pass(5)
    view.dayStateManager.addComment({ text: 'for today again' })
    await pass(SETTLE_MS)

    expect(saved(TODAY)).toEqual(with_(TODAY, 'comment for today', 'comment for today again'))
    expect(saved(NEXT)).toEqual(with_(NEXT, 'comment for the next day'))
    expectShown(TODAY, [], ['for today', 'for today again'])
  })

  test('a change to a day whose month cannot be read is told as not saved and leaves the file alone', async () => {
    await open()
    const before = monthText()
    failReads = true

    void view.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: 'all' })
    await pass(FILE_MS * 1.5)
    view.dayStateManager.addComment({ text: 'mine' }, TODAY)
    await pass(SETTLE_MS)
    failReads = false
    view.dayStateManager.addComment({ text: 'mine too' }, TODAY)
    await pass(SETTLE_MS)

    expect(monthText()).toBe(before)
    expect((Notice as unknown as jest.Mock).mock.calls.map(([text]) => String(text)))
      .toContainEqual(expect.stringContaining('this change was not saved'))
  })

  test('a broken month is left as it is by a change made while it is being read', async () => {
    await open()
    vault.write(MONTH, '{ "days": { "2026-12-16": ')
    void view.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: 'all' })
    await pass(FILE_MS * 1.5)
    view.dayStateManager.addComment({ text: 'mine' }, TODAY)
    await pass(SETTLE_MS)

    expect(monthText()).toBe('{ "days": { "2026-12-16": ')
  })
})
