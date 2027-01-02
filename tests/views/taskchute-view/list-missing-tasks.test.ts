/**
 * A list that misses tasks because something of the day could not be read: what
 * may not be saved, moved or thrown away by it, and what still works (LEV-863).
 *
 * Real: the view with its loading, day state, timers and drawing. Fake: the
 * vault, where the read of a chosen file fails or waits.
 */
import type { TFile } from 'obsidian'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { DayState, TaskInstance } from '@/types'
import { closeView, createPlugin, drawnRows, mountView, NoteVault, row, TASKS } from './noteEventsHarness'

const TODAY = '2026-12-16'
const STATE = 'TaskChute/Log/2026-12-state.json'
const LOG = 'TaskChute/Log/2026-12-tasks.json'
const TIMERS = 'TaskChute/Log/running-task.json'

describe('A list that misses tasks', () => {
  let vault: NoteVault
  let view: TaskChuteView
  let scheduled: jest.Mock
  /** Files whose read ends in an error. */
  let broken: Set<string>
  /** Files whose text does not arrive, with those who wait for it. */
  let held: Map<string, Array<() => void>>

  const note = (name: string) => `${TASKS}/${name}.md`
  const pass = (ms = 5000) => jest.advanceTimersByTimeAsync(ms)
  const names = () => drawnRows(view).map(({ name }) => name)
  const rowsOf = (name: string) => view.taskInstances.filter(({ task }) => task.path === note(name))
  const slotOf = (name: string) => drawnRows(view).find((drawn) => drawn.path === note(name))?.slot
  const task = (name: string, more: Record<string, unknown> = {}) =>
    vault.note(note(name), { tags: ['task'], taskId: `tc-${name}`, target_date: TODAY, ...more })
  const json = (path: string) => JSON.parse(vault.files.get(path)?.text ?? 'null') as unknown
  const day = () => (json(STATE) as { days: Record<string, DayState> } | null)?.days[TODAY]
  const timers = () => (json(TIMERS) ?? []) as Array<{ taskPath: string }>
  const runs = () =>
    (json(LOG) as { taskExecutions: Record<string, Array<{ taskPath: string }>> }).taskExecutions[TODAY] ?? []
  const finished = (name: string, instanceId: string) => vault.write(LOG, JSON.stringify({
    taskExecutions: {
      [TODAY]: [{
        taskTitle: name, taskPath: note(name), taskId: `tc-${name}`, instanceId,
        slotKey: '8:00-12:00', startTime: '08:10:00', stopTime: '08:20:00',
      }],
    },
    dailySummary: {},
  }))
  const saveDay = (state: Partial<DayState>) => vault.write(STATE, JSON.stringify({
    days: {
      [TODAY]: {
        hiddenRoutines: [], deletedInstances: [], duplicatedInstances: [], slotOverrides: {}, orders: {}, ...state,
      },
    },
    metadata: { version: '1.0', lastUpdated: '' },
  }))

  async function reload(options = {}): Promise<void> {
    void view.reloadTasksAndRestore({ clearDayStateCache: 'all', ...options })
    await pass()
  }

  async function open(): Promise<void> {
    const plugin = createPlugin(vault)
    scheduled = jest.fn()
    plugin.reminderManager = { buildTodaySchedules: scheduled } as unknown as typeof plugin.reminderManager
    view = mountView(vault, plugin)
    await reload({ runBoundaryCheck: true })
  }

  const release = (name: string) => {
    const readers = held.get(note(name)) ?? []
    held.delete(note(name))
    for (const arrive of readers) arrive()
  }

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 9, 0, 0) })
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    vault = new NoteVault()
    broken = new Set()
    held = new Map()
    const files = vault.app.vault
    const read = files.read.bind(files)
    files.read = async (file: TFile) => {
      const readers = held.get(file.path)
      if (readers) await new Promise<void>((resolve) => readers.push(resolve))
      if (broken.has(file.path)) throw new Error('EIO')
      return read(file)
    }
  })

  afterEach(async () => {
    await closeView(view)
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  test('shows every other task when one cannot be read', async () => {
    for (const name of ['A', 'B', 'C', 'D']) task(name)
    broken.add(note('B'))
    await open()
    expect(view.taskInstances.map(({ task: { name } }) => name)).toEqual(['A', 'C', 'D'])
    expect(names()).toEqual(expect.arrayContaining(['A', 'C', 'D']))
  })

  test('keeps the saved place of a task it misses', async () => {
    for (const name of ['A', 'B', 'C']) task(name)
    await open()
    await view.saveTaskOrders()
    const saved = day()
    const [key] = Object.keys(saved?.orders ?? {}).filter((it) => it.includes('tc-B') || it.includes(note('B')))
    expect(key).toBeDefined()

    broken.add(note('B'))
    await reload()
    row(view, note('A')).order = 9000
    await view.saveTaskOrders()

    expect(day()?.orders?.[key]).toBe(saved?.orders?.[key])
    expect(day()?.ordersMeta?.[key]).toEqual(saved?.ordersMeta?.[key])
    expect(Object.values(day()?.orders ?? {})).toContain(9000)
  })

  test('does not fix the order of the others before all are there', async () => {
    task('A', { scheduled_time: '09:00' })
    task('C', { scheduled_time: '10:00' })
    task('D', { scheduled_time: '13:00' })
    task('B', { scheduled_time: '09:30' })
    broken.add(note('B'))
    await open()
    await view.startInstance(row(view, note('D')))
    await view.stopInstance(row(view, note('D')))
    await pass()

    broken.clear()
    await reload()
    expect(names().filter((name) => name !== 'D')).toEqual(['A', 'B', 'C'])
  })

  test('moves the tasks of a past slot once all are there', async () => {
    task('Early', { scheduled_time: '05:00' })
    task('B', { scheduled_time: '05:30' })
    broken.add(note('B'))
    await open()
    expect(slotOf('Early')).toBe('0:00-8:00')

    broken.clear()
    await reload()
    expect([slotOf('Early'), slotOf('B')]).toEqual(['8:00-12:00', '8:00-12:00'])
  })

  test('moves nothing when a slot ends while it misses a task', async () => {
    jest.setSystemTime(new Date(2026, 11, 16, 11, 59, 0))
    task('Morning', { scheduled_time: '10:00' })
    task('B', { scheduled_time: '10:30' })
    broken.add(note('B'))
    await open()
    await pass(120_000)
    expect(slotOf('Morning')).toBe('8:00-12:00')

    broken.clear()
    await reload()
    expect([slotOf('Morning'), slotOf('B')]).toEqual(['12:00-16:00', '12:00-16:00'])
  })

  test('keeps the timer of a task that cannot be read, in one row that can be stopped', async () => {
    task('A')
    task('B')
    await open()
    await view.startInstance(row(view, note('B')))
    await pass()
    broken.add(note('B'))
    await reload()
    expect(rowsOf('B').map(({ state }) => state)).toEqual(['running'])
    expect(timers().map(({ taskPath }) => taskPath)).toEqual([note('B')])

    await view.stopInstance(rowsOf('B')[0])
    await pass()
    expect(timers()).toEqual([])
    expect(runs().map(({ taskPath }) => taskPath)).toEqual([note('B')])
  })

  test('starts and stops a task it has', async () => {
    task('A')
    task('B')
    broken.add(note('B'))
    await open()
    await view.startInstance(row(view, note('A')))
    await pass()
    expect(timers().map(({ taskPath }) => taskPath)).toEqual([note('A')])
    await view.stopInstance(row(view, note('A')))
    await pass()
    expect(runs().map(({ taskPath }) => taskPath)).toEqual([note('A')])
  })

  test('leaves out the copy of a task nothing is known of, and keeps its record', async () => {
    task('A')
    vault.note(note('B'), { tags: ['task'], taskId: 'tc-B', target_date: TODAY }, undefined, { indexed: false })
    saveDay({
      duplicatedInstances: [{ instanceId: 'copy-1', originalPath: note('B'), originalTaskId: 'tc-B', slotKey: '8:00-12:00' }],
    })
    broken.add(note('B'))
    await open()
    expect(rowsOf('B')).toEqual([])
    await view.saveTaskOrders()
    expect(day()?.duplicatedInstances.map(({ instanceId }) => instanceId)).toEqual(['copy-1'])

    broken.clear()
    vault.index(note('B'))
    await reload()
    expect(rowsOf('B').map(({ task: { file } }) => file?.path)).toEqual([note('B'), note('B')])
  })

  test('keeps what was saved about a task it misses: its slot, and that its copy was taken off', async () => {
    task('A')
    task('B', { scheduled_time: '09:30' })
    saveDay({
      slotOverrides: { 'tc-B': '16:00-0:00' },
      deletedInstances: [{ path: note('B'), instanceId: 'gone', taskId: 'tc-B', deletionType: 'temporary', timestamp: 1 }],
    })
    broken.add(note('B'))
    await open()
    row(view, note('A')).order = 9000
    await view.saveTaskOrders()
    expect(day()?.slotOverrides).toEqual({ 'tc-B': '16:00-0:00' })
    expect(day()?.deletedInstances.map(({ instanceId }) => instanceId)).toEqual(['gone'])

    broken.clear()
    await reload()
    expect(slotOf('B')).toBe('16:00-0:00')
  })

  test('takes a task off the day without throwing its note away while the log cannot be read', async () => {
    task('A')
    finished('A', 'run-of-a-copy')
    broken.add(LOG)
    await open()
    expect(rowsOf('A')).toHaveLength(1)
    const service = (view as unknown as { taskMutationService: { deleteInstance(inst: TaskInstance): Promise<boolean> } })
      .taskMutationService
    await service.deleteInstance(row(view, note('A')))
    await pass()
    expect(vault.files.has(note('A'))).toBe(true)

    broken.clear()
    await reload()
    expect(rowsOf('A').map(({ state }) => state)).toEqual(['done'])
  })

  test('still has the reminder of a task it misses', async () => {
    task('A', { reminder_time: '10:00' })
    task('B', { reminder_time: '11:00' })
    broken.add(note('B'))
    await open()
    const [rows] = scheduled.mock.calls.at(-1) as [Array<{ filePath: string; task: { reminder_time?: string } }>]
    expect(rows.map(({ filePath, task: { reminder_time } }) => [filePath, reminder_time]).sort())
      .toEqual([[note('A'), '10:00'], [note('B'), '11:00']])
  })

  test('leaves the reminders as they are when it breaks off', async () => {
    task('A', { reminder_time: '10:00' })
    await open()
    expect(scheduled).toHaveBeenCalled()
    scheduled.mockClear()
    jest.spyOn(vault.app.metadataCache, 'getFileCache').mockImplementation(() => { throw new Error('No index') })
    await reload()
    expect(view.taskInstances).toEqual([])
    expect(scheduled).not.toHaveBeenCalled()
  })

  test('has one row of a task that a request starts while the list misses it', async () => {
    task('A')
    const file = task('B')
    broken.add(note('B'))
    await open()
    broken.clear()
    await view.changeTaskTimerForRequest(file, { kind: 'start' })
    await pass()
    expect(rowsOf('B').map(({ state }) => state)).toEqual(['running'])
    await reload()
    expect(rowsOf('B').map(({ state }) => state)).toEqual(['running'])
  })

  test('is not filled by the notes of the day that was left', async () => {
    task('A')
    task('B')
    task('Next', { target_date: '2026-12-17' })
    held.set(note('A'), [])
    await open()
    view.currentDate = new Date(2026, 11, 17)
    void view.reloadTasksAndRestore({ runBoundaryCheck: true })
    await pass()
    expect(names()).toEqual(['Next'])
    release('A')
    await pass()
    expect(names()).toEqual(['Next'])
    expect(view.taskInstances.map(({ task: { path } }) => path)).toEqual([note('Next')])
  })

  test('writes nothing once the view is closed', async () => {
    task('A', { scheduled_time: '05:00' })
    task('B')
    held.set(note('B'), [])
    await open()
    await closeView(view)
    const before = [...vault.files].map(([path, { text }]) => [path, text])
    release('B')
    await pass()
    expect([...vault.files].map(([path, { text }]) => [path, text])).toEqual(before)
  })

  test('has each task once when it is read again while a note is waited for', async () => {
    task('A')
    task('B')
    held.set(note('B'), [])
    await open()
    await reload()
    release('B')
    await pass()
    expect(names().sort()).toEqual(['A', 'B'])
  })
})
