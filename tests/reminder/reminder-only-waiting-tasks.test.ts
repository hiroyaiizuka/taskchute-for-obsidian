/**
 * LEV-727: a reminder comes once, at its time, for a task that has not been started.
 *
 * Real: the reminder system, what the list hands to it, and deleting a row.
 * Fake: the vault, and a reload, which only replaces the rows as loading does.
 */
import { ReminderSystemManager } from '@/features/reminder/services/ReminderSystemManager'
import { TaskExecutionService } from '@/features/core/services/TaskExecutionService'
import TaskMutationService from '@/features/core/services/TaskMutationService'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { TaskInstance } from '@/types'

const NOTE = 'TASKS/Report.md'
const DUE = new Date('2026-03-10T09:00:00').getTime()
const START = -30

type Row = TaskInstance
const row = (instanceId: string, name: string, more: Partial<Row> = {}): Row => ({
  task: { path: NOTE, name, isRoutine: true, scheduledTime: '09:05', reminder_time: '09:00' },
  instanceId, state: 'idle', slotKey: 'none', ...more,
} as Row)

interface ViewParts {
  taskInstances: Row[]
  currentDate: Date
  taskMutationService: TaskMutationService
  persistDayState: jest.Mock
  dayState: { duplicatedInstances: { instanceId: string; reminderTime?: string }[] }
  buildReminderSchedules(): void
  syncAmbientAiTaskRuns: TaskChuteView['syncAmbientAiTaskRuns']
  updateTaskReminderTime(inst: Row, time: string | null): Promise<void>
}

class World {
  shown: string[] = []
  manager: ReminderSystemManager
  view: ViewParts

  constructor() {
    this.manager = new ReminderSystemManager({
      app: { workspace: { on: jest.fn() } } as never,
      settings: {} as never,
      registerInterval: (callback, ms) => window.setInterval(callback, ms),
      registerEvent: jest.fn(),
    })
    jest.spyOn(this.manager.getNotificationService(), 'notify').mockImplementation((options) => {
      this.shown.push(`${options.taskName}@${(Date.now() - DUE) / 1000}`)
      options.onNotificationDisplayed?.()
    })
    this.view = this.newView()
    this.manager.startPeriodicTask()
  }

  newView(): ViewParts {
    const dayState = { duplicatedInstances: [], hiddenRoutines: [], deletedInstances: [], slotOverrides: {}, orders: {} }
    const view = Object.assign(Object.create(TaskChuteView.prototype) as object, {
      plugin: { reminderManager: this.manager, aiTaskManager: {} },
      app: { vault: { getAbstractFileByPath: () => null }, fileManager: { processFrontMatter: async () => undefined } },
      currentDate: new Date(DUE),
      taskInstances: [] as Row[],
      tasks: [],
      dayState,
      dayStateManager: { getStateFor: () => dayState, getDeleted: () => [], setDeleted: jest.fn() },
      getCurrentDayState: () => dayState,
      ensureDayStateForCurrentDate: async () => undefined,
      persistDayState: jest.fn(async () => undefined),
      getInstanceDisplayTitle: (inst: Row) => inst.task.name,
      renderTaskList: jest.fn(),
      startGlobalTimer: jest.fn(),
      restartTimerService: jest.fn(),
      removeRunningTaskRecord: async () => 1,
      tv: (_key: string, fallback: string) => fallback,
    }) as unknown as ViewParts
    view.taskMutationService = new TaskMutationService(view as never)
    return view
  }

  open(...rows: Row[]) {
    this.view.taskInstances = rows
    this.view.dayState.duplicatedInstances = rows.filter((one) => one.isDuplicate)
      .map(({ instanceId, task }) => ({ instanceId, reminderTime: task.reminder_time }))
    this.view.buildReminderSchedules()
  }

  /** Loading makes new rows, with a running one idle until its timer is read. */
  reload(change: Partial<Row['task']> = {}) {
    const old = this.view.taskInstances
    this.open(...old.map((one) => ({
      ...one, task: { ...one.task, ...change }, state: one.state === 'done' ? 'done' as const : 'idle' as const,
    })))
    this.view.taskInstances.forEach((one, i) => { one.state = old[i].state })
  }

  showTomorrow(...rows: Row[]) {
    this.view.currentDate = new Date(DUE + 86_400_000)
    this.open(...rows)
  }

  start(index = 0) { this.view.taskInstances[index].state = 'running' }

  finish() {
    const [inst] = this.view.taskInstances
    inst.state = 'done'
    ;(TaskExecutionService.prototype as unknown as { endReminder(inst: Row): void }).endReminder.call({ host: this.view }, inst)
  }

  putBack() { this.view.taskInstances[0].state = 'idle' }

  remove(index = 0) { return this.view.taskMutationService.deleteTask(this.view.taskInstances[index]) }

  changeTime(time: string) { this.manager.onTaskReminderTimeChanged(NOTE, time, 'Report', '09:05') }

  /** The row's menu: the copy joins the list without loading it again. */
  async duplicate() {
    await this.view.taskMutationService.duplicateInstance(this.view.taskInstances[0], { suppressNotice: true })
    const added = this.view.taskInstances[1]
    added.task = { ...added.task, name: 'Copy' }
  }

  setTime(index: number, time: string | null) {
    return this.view.updateTaskReminderTime(this.view.taskInstances[index], time)
  }

  /** The list is being loaded, so it has no rows, while a time is saved. */
  async setTimeWhileLoading(index: number, time: string) {
    const rows = this.view.taskInstances
    this.view.taskInstances = []
    await this.view.updateTaskReminderTime(rows[index], time)
    this.open(...rows.map((one) => ({ ...one })))
  }

  /** Another window of the list, out of sight, loads today and starts an AI task. */
  startAiInBackground() {
    const own = this.view
    const ai = own.taskInstances[1]
    this.view = this.newView()
    this.open(...own.taskInstances.map((one) => ({ ...one })))
    this.view = own
    own.syncAmbientAiTaskRuns([{ path: ai.task.path, instanceId: ai.instanceId, startTime: Date.now(), slotKey: 'none' } as never], '2026-03-10')
  }
}

type Step = [second: number, act: (world: World) => unknown]
interface Scene { rows?: Row[]; typing?: [from: number, to: number]; steps?: Step[]; until?: number; shown: string[] }

async function play({ rows, typing, steps = [], until = 150 }: Omit<Scene, 'shown'>): Promise<string[]> {
  jest.setSystemTime(DUE + START * 1000)
  const world = new World()
  world.open(...rows ?? [row('a', 'Report')])
  for (let second = START; second < until; second += 1) {
    for (const [at, act] of steps) if (at === second) await act(world)
    if (typing && second >= typing[0] && second <= typing[1]) world.manager.getEditDetector().recordKeyPress()
    jest.advanceTimersByTime(1000)
  }
  world.manager.dispose()
  return world.shown
}

const copy = (more: Partial<Row> = {}) => row('b', 'Copy', { isDuplicate: true, ...more })
const otherNote = (name: string) => {
  const one = row(name, name)
  return { ...one, task: { ...one.task, path: `TASKS/${name}.md`, file: {}, reminder_time: undefined } } as unknown as Row
}
const oneDay = (one: Row): Row => ({ ...one, task: { ...one.task, isRoutine: false } })

describe('Reminders of tasks not yet started', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  const TYPING: [number, number] = [-10, 75]
  const scenes: Record<string, Record<string, Scene>> = {
    'without typing': {
      'a waiting task': { shown: ['Report@0'] },
      'a started task': { steps: [[-10, (w) => w.start()]], shown: ['Report@0'] },
      'the list on another day': { steps: [[-10, (w) => w.showTomorrow(row('t', 'Tomorrow'))]], shown: ['Report@0'] },
      'a list first opened 70 seconds late': { rows: [], steps: [[70, (w) => w.open(row('a', 'Report'))]], shown: [] },
    },
    'held back by typing (4-1)': {
      'typing until 75 seconds after': { typing: TYPING, shown: ['Report@85'] },
      'the list loaded again meanwhile': { typing: TYPING, steps: [[30, (w) => w.reload()], [65, (w) => w.reload()]], shown: ['Report@85'] },
      'the list on another day meanwhile': { typing: TYPING, steps: [[30, (w) => w.showTomorrow(row('t', 'Tomorrow'))]], shown: ['Report@85'] },
      'typing that began after 60 seconds': { rows: [], typing: [65, 80], steps: [[70, (w) => w.open(row('a', 'Report'))]], shown: [] },
      'started, typing until 40': { typing: [-10, 40], steps: [[20, (w) => w.start()]], shown: [] },
      'started, typing until 75': { typing: TYPING, steps: [[20, (w) => w.start()]], shown: [] },
      'started, then loaded again': { typing: TYPING, steps: [[20, (w) => w.start()], [30, (w) => w.reload()]], shown: [] },
      'started, then the list on another day': { typing: TYPING, steps: [[20, (w) => w.start()], [30, (w) => w.showTomorrow()]], shown: [] },
      'started after an AI task began out of sight': {
        rows: [row('a', 'Report'), otherNote('AI')], typing: TYPING,
        steps: [[10, (w) => w.startAiInBackground()], [20, (w) => w.start()]], shown: [],
      },
      'only the copy started': { rows: [row('a', 'Report'), copy()], typing: TYPING, steps: [[20, (w) => w.start(1)]], shown: ['Report@85'] },
      'finished, then loaded again': { typing: TYPING, steps: [[20, (w) => w.finish()], [30, (w) => w.reload()]], shown: [] },
      'deleted': { typing: TYPING, steps: [[20, (w) => w.remove()]], shown: [] },
      'moved to a later time': { typing: TYPING, steps: [[30, (w) => w.changeTime('09:02')]], shown: ['Report@120'] },
      'moved to a later time in the note': { typing: TYPING, steps: [[30, (w) => w.reload({ reminder_time: '09:02' })]], shown: ['Report@120'] },
      'moved to a time long past': { typing: TYPING, steps: [[30, (w) => w.changeTime('08:50')]], shown: [] },
    },
    'given a time in the open list': {
      'a new copy, started, typing until 75': {
        typing: TYPING, steps: [[-20, (w) => w.duplicate()], [-15, (w) => w.setTime(1, '09:00')], [20, (w) => w.start(1)]], shown: ['Report@85'],
      },
      'a new copy, not started, typing until 75': {
        typing: TYPING, steps: [[-20, (w) => w.duplicate()], [-15, (w) => w.setTime(1, '09:00')]], shown: ['Report@85', 'Copy@85'],
      },
      'a new copy, without typing': {
        steps: [[-20, (w) => w.duplicate()], [-15, (w) => w.setTime(1, '09:00')]], shown: ['Report@0', 'Copy@0'],
      },
      'another row, after this reminder was shown': {
        rows: [row('a', 'Report'), otherNote('Other')], steps: [[20, (w) => w.setTime(1, '09:02')]], shown: ['Report@0', 'Other@120'],
      },
      'another row, while this reminder is held back': {
        rows: [row('a', 'Report'), otherNote('Other')], typing: TYPING, steps: [[30, (w) => w.setTime(1, '09:02')]], shown: ['Report@85', 'Other@120'],
      },
      'another row, while the list is being loaded': {
        rows: [row('a', 'Report'), otherNote('Other')], steps: [[20, (w) => w.setTimeWhileLoading(1, '09:02')]], shown: ['Report@0', 'Other@120'],
      },
      'a new copy, then cleared': {
        steps: [[-20, (w) => w.duplicate()], [-15, (w) => w.setTime(1, '09:00')], [-10, (w) => w.setTime(1, null)]], shown: ['Report@0'],
      },
      'another row, then cleared': {
        rows: [row('a', 'Report'), otherNote('Other')], steps: [[-15, (w) => w.setTime(1, '09:00')], [-10, (w) => w.setTime(1, null)]], shown: ['Report@0'],
      },
    },
    'finished (1)': {
      'before the time, then loaded again twice': { steps: [[-20, (w) => w.finish()], [-10, (w) => w.reload()], [3, (w) => w.reload()]], shown: [] },
      'after the reminder, then loaded again': { steps: [[20, (w) => w.finish()], [30, (w) => w.reload()]], shown: ['Report@0'] },
      'after the reminder, put back, then loaded again': {
        steps: [[20, (w) => w.finish()], [25, (w) => w.putBack()], [30, (w) => w.reload()]], shown: ['Report@0'],
      },
      'not at all, loaded again after the reminder': { steps: [[10, (w) => w.reload()], [30, (w) => w.reload()]], shown: ['Report@0'] },
      'before the time, put back, then loaded again': {
        steps: [[-20, (w) => w.finish()], [-15, (w) => w.putBack()], [-10, (w) => w.reload()]], shown: ['Report@0'],
      },
    },
    'deleted (4-2)': {
      'a routine': { steps: [[-10, (w) => w.remove()]], shown: [] },
      'only the copy': { rows: [row('a', 'Report'), copy()], steps: [[-10, (w) => w.remove(1)]], shown: ['Report@0'] },
      'only the original': { rows: [row('a', 'Report'), copy()], steps: [[-10, (w) => w.remove()]], shown: ['Copy@0'] },
      'only the original, not a routine': { rows: [oneDay(row('a', 'Report')), oneDay(copy())], steps: [[-10, (w) => w.remove()]], shown: ['Copy@0'] },
      'a deletion that fails': {
        steps: [[-10, (w) => { w.view.persistDayState.mockRejectedValue(new Error('disk')); return w.remove() }]], shown: ['Report@0'],
      },
      'in the list of another day': { steps: [[-15, (w) => w.showTomorrow(row('t', 'Report'))], [-10, (w) => w.remove()]], shown: ['Report@0'] },
    },
  }

  for (const [group, cases] of Object.entries(scenes)) {
    describe(group, () => {
      test.each(Object.entries(cases))('%s', async (_name, { shown, ...scene }) => {
        expect(await play(scene)).toEqual(shown)
      })
    })
  }

  test('a routine deleted today reminds tomorrow', async () => {
    const day = 86_400
    const shown = await play({
      steps: [
        [-10, (w) => w.remove()],
        [10, () => jest.setSystemTime(DUE + (day - 20) * 1000)],
        [16, (w) => w.showTomorrow(row('t', 'Report'))],
      ],
    })
    expect(shown).toEqual([`Report@${day}`])
  })
})
