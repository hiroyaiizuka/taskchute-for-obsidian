/**
 * The list of the day while its notes come in one by one: what it says, where a
 * task waits for its note, what can be done meanwhile and what has to wait
 * (LEV-863).
 *
 * Real: the view with its loading, day state, timers and drawing. Fake: the
 * vault, where the text of a chosen note arrives when the test says so.
 */
import * as obsidian from 'obsidian'
import type { TFile } from 'obsidian'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { DayState, TaskInstance } from '@/types'
import { closeView, createPlugin, mountView, NoteVault, row, TASKS } from './noteEventsHarness'

const TODAY = '2026-12-16'
const STATE = 'TaskChute/Log/2026-12-state.json'
const LOG = 'TaskChute/Log/2026-12-tasks.json'
const TIMERS = 'TaskChute/Log/running-task.json'
const SECOND = 1000

describe('The list of the day while its notes come in', () => {
  let vault: NoteVault
  let view: TaskChuteView
  let held: Map<string, Array<() => void>>
  let broken: Set<string>
  let asked: string[]
  let scheduled: jest.Mock
  let notices: string[]

  const note = (name: string) => `${TASKS}/${name}.md`
  const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms)
  const task = (name: string, more: Record<string, unknown> = {}, options = {}) =>
    vault.note(note(name), { tags: ['task'], taskId: `tc-${name}`, target_date: TODAY, ...more }, undefined, options)
  const hold = (path: string) => void held.set(path, [])
  const arrive = (path: string) => {
    const readers = held.get(path) ?? []
    held.delete(path)
    for (const go of readers) go()
  }
  const bar = () => view.taskList.querySelector('.tc-reading')?.textContent ?? null
  /** The names on screen from the top down; those not read yet in brackets. */
  const lines = () => Array.from(view.taskList.querySelectorAll<HTMLElement>('.task-item')).map((item) => {
    const name = item.querySelector('.task-name')?.textContent?.trim() ?? ''
    return item.classList.contains('is-unread') ? `(${name})` : name
  })
  const day = () => (JSON.parse(vault.files.get(STATE)?.text ?? '{"days":{}}') as { days: Record<string, DayState> }).days[TODAY]
  const timers = () => JSON.parse(vault.files.get(TIMERS)?.text ?? '[]') as Array<{ taskPath: string }>
  const runs = () => (JSON.parse(vault.files.get(LOG)?.text ?? '{}') as
    { taskExecutions?: Record<string, Array<{ taskPath: string }>> }).taskExecutions?.[TODAY] ?? []
  const menu = () => view as unknown as {
    taskSettingsTooltipController: { host: {
      duplicateInstance(inst: TaskInstance): Promise<unknown>
      showTaskMoveDatePicker(inst: TaskInstance, anchor: HTMLElement): void
      showDeleteConfirmDialog(inst: TaskInstance): Promise<unknown>
    } }
  }

  async function open(ms: number, settings = {}): Promise<void> {
    const plugin = createPlugin(vault)
    Object.assign(plugin.settings, settings)
    scheduled = jest.fn()
    plugin.reminderManager = {
      buildTodaySchedules: scheduled, onTaskDuplicated: jest.fn(), onTaskReminderTimeChanged: jest.fn(),
    } as unknown as typeof plugin.reminderManager
    view = mountView(vault, plugin)
    void view.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: 'all' })
    await pass(ms)
  }

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 9, 0, 0) })
    notices = []
    jest.spyOn(obsidian, 'Notice').mockImplementation(((text: string) => {
      notices.push(text)
      return {}
    }) as never)
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    vault = new NoteVault()
    held = new Map()
    broken = new Set()
    asked = []
    const files = vault.app.vault
    const read = files.read.bind(files)
    files.read = async (file: TFile) => {
      asked.push(file.path)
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

  test('says nothing when every note is there in time', async () => {
    task('A', { scheduled_time: '09:00' })
    task('B', { scheduled_time: '09:30' })
    task('C', { scheduled_time: '10:00' })
    hold(note('B'))
    const seen: boolean[] = []
    await open(250)
    const watch = new MutationObserver(() => seen.push(view.taskList.querySelector('.tc-reading, .is-unread') !== null))
    watch.observe(view.taskList, { childList: true, subtree: true })
    expect(lines()).toEqual([])
    arrive(note('B'))
    await pass(20 * SECOND)
    watch.disconnect()
    expect(seen).not.toContain(true)
    expect(seen.length).toBeGreaterThan(0)
    expect(lines()).toEqual(['A', 'B', 'C'])
  })

  test('holds the place of a task until its note comes in', async () => {
    task('A', { scheduled_time: '09:00' })
    task('B', { scheduled_time: '09:30' })
    task('C', { scheduled_time: '10:00' })
    hold(note('B'))
    await open(299)
    expect(bar()).toBeNull()
    await pass(51)
    expect(bar()).toBe('Reading 1 more')
    expect(lines()).toEqual(['A', '(B)', 'C'])

    arrive(note('B'))
    await pass(100)
    expect(lines()).toEqual(['A', 'B', 'C'])
    await pass(2 * SECOND)
    expect(bar()).toBeNull()
    expect(lines()).toEqual(['A', 'B', 'C'])
  })

  test('takes the bar away only once the pointer is let go of and still', async () => {
    task('A')
    task('B')
    hold(note('B'))
    view = mountView(vault)
    view.containerEl = document.createElement('div')
    view.containerEl.createDiv()
    view.containerEl.createDiv()
    ;(view as unknown as { registerEvent(): void }).registerEvent = () => undefined
    void TaskChuteView.prototype.onOpen.call(view)
    await pass(SECOND)
    expect(bar()).toBe('Reading 1 more')
    const point = (type: string, buttons: number) =>
      view.taskList.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { buttons }))
    point('pointerdown', 1)
    arrive(note('B'))
    await pass(5 * SECOND)
    expect(bar()).toBe('All tasks are here')
    point('pointermove', 1)
    await pass(5 * SECOND)
    expect(bar()).toBe('All tasks are here')
    // Let go of outside the view, so only the next move tells.
    point('pointermove', 0)
    await pass(900)
    expect(bar()).toBe('All tasks are here')
    await pass(400)
    expect(bar()).toBeNull()
  })

  test('says so when it takes long, and offers to read again', async () => {
    task('A', { scheduled_time: '09:00' })
    task('B', { scheduled_time: '09:30' })
    hold(note('B'))
    await open(9900)
    expect(bar()).toBe('Reading 1 more')
    await pass(200)
    expect(bar()).toBe('1 not read yetRead again')

    view.taskList.querySelector<HTMLElement>('.tc-reading__retry')?.click()
    await pass(500)
    expect(bar()).toBe('Reading 1 more')
    arrive(note('B'))
    await pass(2 * SECOND)
    expect(bar()).toBeNull()
    expect(lines()).toEqual(['A', 'B'])
  })

  test('says at once that a note could not be read, and reads it again when asked', async () => {
    task('A', { scheduled_time: '09:00' })
    task('B', { scheduled_time: '09:30' })
    broken.add(note('B'))
    await open(100)
    expect(bar()).toBe('1 not read yetRead again')
    expect(lines()).toEqual(['A', '(B)'])

    broken.clear()
    view.taskList.querySelector<HTMLElement>('.tc-reading__retry')?.click()
    await pass(2 * SECOND)
    expect(bar()).toBeNull()
    expect(lines()).toEqual(['A', 'B'])
  })

  test('says that it reads while nothing is known yet', async () => {
    task('A')
    vault.write(LOG, JSON.stringify({ taskExecutions: {}, dailySummary: {} }))
    hold(LOG)
    await open(SECOND)
    expect(bar()).toBe("Reading today's list")
    expect(view.taskList.querySelector('.tc-reading-empty')?.textContent)
      .toBe('Reading the tasks and the log of the day.They show here as they are read.')
    arrive(LOG)
    await pass(2 * SECOND)
    expect(bar()).toBeNull()
    expect(lines()).toEqual(['A'])
  })

  test('counts a note nothing is known of, and lists it when it comes in', async () => {
    task('A')
    task('New', {}, { indexed: false })
    hold(note('New'))
    await open(SECOND)
    expect(bar()).toBe('Reading 1 more')
    expect(lines()).toEqual(['A'])
    arrive(note('New'))
    await pass(2 * SECOND)
    expect(lines().sort()).toEqual(['A', 'New'])
  })

  test('lets a task that is there be started and stopped, and saves it', async () => {
    task('A')
    task('B')
    hold(note('B'))
    await open(SECOND)
    await view.startInstance(row(view, note('A')))
    await pass(100)
    expect(timers().map(({ taskPath }) => taskPath)).toEqual([note('A')])
    await view.stopInstance(row(view, note('A')))
    await pass(100)
    expect(timers()).toEqual([])
    expect(runs().map(({ taskPath }) => taskPath)).toEqual([note('A')])

    arrive(note('B'))
    await pass(2 * SECOND)
    expect(view.taskInstances.map(({ task: { path }, state }) => [path, state]).sort())
      .toEqual([[note('A'), 'done'], [note('B'), 'idle']])
  })

  test('puts back the timers of the tasks that are there, and names the others as running', async () => {
    for (const name of ['A', 'B', 'C']) task(name)
    await open(SECOND)
    await view.startInstance(row(view, note('A')))
    await view.startInstance(row(view, note('B')))
    await pass(SECOND)
    await closeView(view)
    hold(note('B'))
    await open(SECOND)
    expect(row(view, note('A')).state).toBe('running')
    expect(view.taskList.querySelector(`[data-unread-path="${note('B')}"] .tc-unread-note`)?.textContent)
      .toBe('Running 09:00→Reading')
    await view.stopInstance(row(view, note('A')))
    await pass(100)
    expect(timers().map(({ taskPath }) => taskPath)).toEqual([note('B')])

    arrive(note('B'))
    await pass(2 * SECOND)
    expect(view.taskInstances.filter(({ state }) => state === 'running').map(({ task: { path } }) => path))
      .toEqual([note('B')])
    expect(view.taskInstances).toHaveLength(3)
  })

  test('asks to wait with what would save or copy by the whole list', async () => {
    task('A')
    task('B')
    hold(note('B'))
    await open(SECOND)
    const { host } = menu().taskSettingsTooltipController
    await host.duplicateInstance(row(view, note('A')))
    host.showTaskMoveDatePicker(row(view, note('A')), view.taskList)
    expect(await host.showDeleteConfirmDialog(row(view, note('A')))).toBeNull()
    view.taskList.querySelector('.task-item:not(.is-unread) .drag-handle')
      ?.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(notices).toEqual([
      'Still reading. Wait a moment before duplicating (1 left)',
      'Still reading. Wait a moment before moving to another day (1 left)',
      'Still reading. Wait a moment before removing from today (1 left)',
      'Still reading. Wait a moment before reordering (1 left)',
    ])
    expect(view.taskInstances).toHaveLength(1)
  })

  test('lets the tasks that are there be copied once it takes long', async () => {
    task('A')
    task('B')
    hold(note('B'))
    await open(11 * SECOND)
    await menu().taskSettingsTooltipController.host.duplicateInstance(row(view, note('A')))
    await pass(2 * SECOND)
    expect(lines().filter((line) => line === 'A')).toHaveLength(2)
    expect(day()?.duplicatedInstances.map(({ originalPath }) => originalPath)).toEqual([note('A')])
    arrive(note('B'))
    await pass(2 * SECOND)
    expect(lines().sort()).toEqual(['A', 'A', 'B'])
  })

  describe('with a comment that comes in from another device', () => {
    beforeEach(async () => {
      task('A')
      task('B')
      hold(note('B'))
      await open(SECOND)
      vault.write(STATE, JSON.stringify({
        days: { [TODAY]: {
          hiddenRoutines: [], deletedInstances: [], duplicatedInstances: [], slotOverrides: {}, orders: {},
          comments: [{ id: 'other', at: 1, text: 'From the phone', updatedAt: 1 }],
        } },
        metadata: { version: '1.0', lastUpdated: new Date().toISOString() },
      }))
    })
    const saved = () => day()?.comments?.map(({ text }) => text).sort()

    test('keeps it and the one written here once it is on the list', async () => {
      await pass(SECOND)
      void view.dayStateManager.addCommentTo(TODAY, { text: 'Left early' })
      await pass(3 * SECOND)
      expect(saved()).toEqual(['From the phone', 'Left early'])
      arrive(note('B'))
      await pass(3 * SECOND)
      expect(saved()).toEqual(['From the phone', 'Left early'])
    })

    // The one from the other device is lost then, as it is on a list that is all there. That is
    // older than showing the list in parts, and is to be mended in the next beta.
    test('keeps the one written here at the very moment it comes in', async () => {
      void view.dayStateManager.addCommentTo(TODAY, { text: 'Left early' })
      await pass(3 * SECOND)
      expect(saved()).toContain('Left early')
      arrive(note('B'))
      await pass(3 * SECOND)
      expect(saved()).toContain('Left early')
    })
  })

  test('shows a task made meanwhile, and asks for the slow note only once', async () => {
    task('A')
    task('B')
    hold(note('B'))
    await open(3 * SECOND)
    task('Made now')
    void view.reloadTasksAndRestore({ clearDayStateCache: 'all' })
    await pass(3 * SECOND)
    expect(lines()).toEqual(expect.arrayContaining(['A', '(B)', 'Made now']))
    expect(asked.filter((path) => path === note('B'))).toHaveLength(1)
    arrive(note('B'))
    await pass(3 * SECOND)
    expect(lines().sort()).toEqual(['A', 'B', 'Made now'])
  })

  test('gives way at once to a reload asked for when nothing has come in for a while', async () => {
    task('A')
    task('B')
    hold(note('B'))
    await open(3 * SECOND)
    task('Made now')
    void view.reloadTasksAndRestore({ clearDayStateCache: 'all' })
    await pass(450)
    expect(lines()).toContain('Made now')
  })

  test('gives way to a reload asked for before, once nothing comes in any more', async () => {
    task('A')
    task('B')
    hold(note('B'))
    await open(500)
    // No event tells of it, so only the reload asked for here can find out.
    vault.files.delete(note('A'))
    void view.reloadTasksAndRestore({ clearDayStateCache: 'all' })
    await pass(3 * SECOND)
    expect(lines()).toEqual(['(B)'])
  })

  describe('with tasks left in a time of day that is over', () => {
    const saveSlots = (more = {}) => vault.write(STATE, JSON.stringify({
      days: { [TODAY]: {
        hiddenRoutines: [], deletedInstances: [], duplicatedInstances: [], orders: {},
        slotOverrides: { 'tc-A': '0:00-8:00', 'tc-B': '0:00-8:00' }, ...more,
      } },
      metadata: { version: '1.0', lastUpdated: '2026-12-15T00:00:00.000Z' },
    }))
    const slots = () => view.taskInstances.map(({ task: { name }, slotKey }) => `${name} ${slotKey}`).sort()

    beforeEach(() => {
      task('A')
      task('B')
      hold(note('B'))
      saveSlots()
    })

    test('moves them to the time of day it is when "Read again" was pressed', async () => {
      await open(11 * SECOND)
      view.taskList.querySelector<HTMLElement>('.tc-reading__retry')?.click()
      await pass(500)
      arrive(note('B'))
      await pass(3 * SECOND)
      expect(slots()).toEqual(['A 8:00-12:00', 'B 8:00-12:00'])
    })

    test('moves them when the day came in from another device meanwhile', async () => {
      await open(1.5 * SECOND)
      saveSlots({ comments: [{ id: 'other', at: 1, text: 'From the phone', updatedAt: 1 }] })
      await pass(2.5 * SECOND)
      arrive(note('B'))
      await pass(8 * SECOND)
      expect(slots()).toEqual(['A 8:00-12:00', 'B 8:00-12:00'])
    })
  })

  test('has the reminders of every task it knows once it takes long', async () => {
    task('A', { reminder_time: '10:00' })
    task('B', { reminder_time: '11:00' })
    hold(note('B'))
    await open(11 * SECOND)
    const [rows] = scheduled.mock.calls.at(-1) as [Array<{ filePath: string; task: { reminder_time?: string } }>]
    expect(rows.map(({ filePath, task: { reminder_time } }) => [filePath, reminder_time]).sort())
      .toEqual([[note('A'), '10:00'], [note('B'), '11:00']])
  })

  test('has no forecast of a part of the list', async () => {
    task('A', { estimatedMinutes: 30 })
    task('B', { estimatedMinutes: 30 })
    hold(note('B'))
    await open(SECOND, { estimateEnabled: true })
    expect(view.taskList.querySelector('.tc-forecast')).toBeNull()
    arrive(note('B'))
    await pass(2 * SECOND)
    expect(view.taskList.querySelector('.tc-forecast')).not.toBeNull()
  })
})
