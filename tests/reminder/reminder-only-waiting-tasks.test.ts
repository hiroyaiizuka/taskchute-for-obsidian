/**
 * LEV-727: a reminder comes once, at its time, for a task that has not been started.
 *
 * LEV-779: finishing another day's row leaves today's reminder, and a copy gets
 * its own without loading the list again.
 *
 * Real: the reminder system, what the list hands to it, and finishing, copying
 * and deleting a row.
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
// A stop first makes sure that the log folder and the note are the ones it began with.
const LOGS = 'TaskChute/Log'
const logFolder = {}
const noteFile = {}
const row = (instanceId: string, name: string, more: Partial<Row> = {}): Row => ({
  task: { path: NOTE, name, file: noteFile, isRoutine: true, scheduledTime: '09:05', reminder_time: '09:00' },
  instanceId, state: 'idle', slotKey: 'none', ...more,
} as unknown as Row)

interface ViewParts {
  taskInstances: Row[]
  currentDate: Date
  taskMutationService: TaskMutationService
  persistDayState: jest.Mock
  dayState: { duplicatedInstances: { instanceId: string; reminderTime?: string }[] }
  executionLogService: { saveTaskLog(): Promise<void> }
  buildReminderSchedules(): void
  updateTaskReminderTime(inst: Row, time: string | null): Promise<void>
  updateTaskScheduledTime(inst: Row, time: string): Promise<boolean>
  syncAmbientAiTaskRuns: TaskChuteView['syncAmbientAiTaskRuns']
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
      plugin: {
        reminderManager: this.manager,
        aiTaskManager: {},
        pathManager: { requireGroupFolderPath: async () => LOGS, peekGroupFolderPath: () => LOGS },
      },
      app: { vault: { getAbstractFileByPath: (path: string) => path === LOGS ? logFolder : noteFile }, fileManager: { processFrontMatter: async () => undefined } },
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
      sortTaskInstancesByTimeOrder: jest.fn(),
      saveTaskOrders: async () => undefined,
      removeRunningTaskRecord: async () => 1,
      tv: (_key: string, fallback: string) => fallback,
    }) as unknown as ViewParts
    view.taskMutationService = new TaskMutationService(view as never)
    return view
  }

  open(...rows: Row[]) {
    this.view.taskInstances = rows
    const known = this.view.dayState.duplicatedInstances
    this.view.dayState.duplicatedInstances = rows.filter((one) => one.isDuplicate).map(({ instanceId, task }) =>
      known.find((entry) => entry.instanceId === instanceId) ?? { instanceId, reminderTime: task.reminder_time })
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

  showDay(days: number, ...rows: Row[]) {
    this.view.currentDate = new Date(DUE + days * 86_400_000)
    this.open(...rows)
  }

  showTomorrow(...rows: Row[]) { this.showDay(1, ...rows) }

  start(index = 0) { this.view.taskInstances[index].state = 'running' }

  /** The ■ of a row; `meanwhile` happens while its record is being saved. */
  async finish(which: number | Row = 0, meanwhile?: () => void) {
    const inst = typeof which === 'number' ? this.view.taskInstances[which] : which
    inst.state = 'running'
    inst.startTime ??= new Date()
    this.view.executionLogService = { saveTaskLog: async () => meanwhile?.() }
    expect(await new TaskExecutionService(this.view as never).stopInstance(inst)).toBe(true)
  }

  /** Done from another screen, without having been timed. */
  completeUntimed(index = 0) {
    const inst = this.view.taskInstances[index]
    inst.state = 'done'
    return new TaskExecutionService(this.view as never).afterCompleted(inst)
  }

  /** The row's menu: the copy joins the list without loading it again. */
  duplicate(from: number | Row = 0) {
    const inst = typeof from === 'number' ? this.view.taskInstances[from] : from
    return this.view.taskMutationService.duplicateInstance(inst, { suppressNotice: true, returnInstance: true })
  }

  /** The list is being loaded, so it has no rows, while a row is copied. */
  async duplicateWhileLoading(index: number) {
    const rows = this.view.taskInstances
    this.view.taskInstances = []
    await this.duplicate(rows[index])
    this.open(...rows.map((one) => ({ ...one })), ...this.view.taskInstances)
  }

  /** What a start that failed does with the copy made for it. */
  async duplicateAndTakeBack() {
    await this.view.taskMutationService.rollbackDuplicateInstance(await this.duplicate() as Row)
  }

  async duplicateUnsaved() {
    this.view.persistDayState.mockRejectedValueOnce(new Error('disk'))
    expect(await this.duplicate()).toBeUndefined()
  }

  setReminder(index: number, time: string | null) {
    return this.view.updateTaskReminderTime(this.view.taskInstances[index], time)
  }

  /** The start time of a copy is its own, and the list is loaded again once it is saved. */
  async setStart(index: number, time: string) {
    expect(await this.view.updateTaskScheduledTime(this.view.taskInstances[index], time)).toBe(true)
    this.reload()
  }

  putBack() { this.view.taskInstances[0].state = 'idle' }

  remove(index = 0) { return this.view.taskMutationService.deleteTask(this.view.taskInstances[index]) }

  changeTime(time: string) { this.manager.onTaskReminderTimeChanged(NOTE, time, 'Report', '09:05') }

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
  return { ...one, task: { ...one.task, path: `TASKS/${name}.md`, reminder_time: undefined } } as Row
}
const TODAY = '2026-03-10'
const YESTERDAY = '2026-03-09'
const remindedAt = (one: Row, time?: string): Row => ({ ...one, task: { ...one.task, reminder_time: time } })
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

  describe('days (LEV-779)', () => {
    const today = () => row('a', 'Report', { date: TODAY })
    const yesterday = () => row('y', 'Report', { date: YESTERDAY, startTime: new Date(DUE - 36_000_000) })
    const cases: Record<string, Scene> = {
      "yesterday's row finished in yesterday's list": {
        steps: [[-20, (w) => w.showDay(-1, yesterday())], [-10, (w) => w.finish()]], shown: ['Report@0'],
      },
      "yesterday's row finished, today's list opened while it is saved": {
        steps: [[-20, (w) => w.showDay(-1, yesterday())], [-10, (w) => w.finish(0, () => w.showDay(0, today()))]], shown: ['Report@0'],
      },
      "a timer left from yesterday stopped while today's list is open": {
        steps: [[-10, (w) => w.finish(yesterday())]], shown: ['Report@0'],
      },
      "a copy in yesterday's list": {
        steps: [[-20, (w) => w.showDay(-1, yesterday())], [-10, (w) => w.duplicate()]], shown: ['Report@0'],
      },
      "a copy in tomorrow's list": {
        steps: [[-20, (w) => w.showTomorrow(row('t', 'Report'))], [-10, (w) => w.duplicate()]], shown: ['Report@0'],
      },
      "today's row finished in today's list": { steps: [[-10, (w) => w.finish()]], shown: [] },
      "today's row done without being timed": { steps: [[-10, (w) => w.completeUntimed()]], shown: [] },
      "today's row finished, yesterday's list opened while it is saved": {
        steps: [[-10, (w) => w.finish(0, () => w.showDay(-1, yesterday()))]], shown: [],
      },
      "today's copy finished, yesterday's list opened while it is saved": {
        rows: [today(), copy({ date: TODAY })], steps: [[-10, (w) => w.finish(1, () => w.showDay(-1, yesterday()))]], shown: ['Report@0'],
      },
      'a row started yesterday and moved to today, finished': {
        rows: [{ ...yesterday(), date: TODAY }], steps: [[-10, (w) => w.finish()]], shown: [],
      },
      // Its record is of the day it started, so loading the list brings today's row back, still to do.
      'a row started yesterday and moved to today, finished, then loaded again': {
        rows: [{ ...yesterday(), date: TODAY }], steps: [[-10, (w) => w.finish()], [-5, (w) => w.open(today())]], shown: ['Report@0'],
      },
    }
    test.each(Object.entries(cases))('%s', async (_name, { shown, rows = [today()], ...scene }) => {
      expect(await play({ rows, ...scene })).toEqual(shown)
    })
  })

  describe('a new copy (LEV-779)', () => {
    const copied: Step = [-20, (w) => w.duplicate()]
    const cases: Record<string, Scene> = {
      'waiting': { steps: [copied], shown: ['Report@0', 'Report@0'] },
      'the original given another time': { steps: [copied, [-10, (w) => w.setReminder(0, '09:01')]], shown: ['Report@60', 'Report@60'] },
      "the original's reminder cleared": { steps: [copied, [-10, (w) => w.setReminder(0, null)]], shown: [] },
      'the original given its first reminder': {
        rows: [remindedAt(row('a', 'Report'))], steps: [copied, [-10, (w) => w.setReminder(0, '09:01')]], shown: ['Report@60', 'Report@60'],
      },
      'given a time of its own, then the original another': {
        steps: [copied, [-10, (w) => w.setReminder(1, '09:01')], [-9, (w) => w.setReminder(0, '09:02')]], shown: ['Report@60', 'Report@120'],
      },
      'its own reminder cleared, then the original given another time': {
        steps: [copied, [-10, (w) => w.setReminder(1, null)], [-9, (w) => w.setReminder(0, '09:01')]], shown: ['Report@60'],
      },
      'only its start time changed, then the original given another reminder': {
        steps: [copied, [-10, (w) => w.setStart(1, '10:00')], [-9, (w) => w.setReminder(0, '09:01')]], shown: ['Report@60', 'Report@60'],
      },
      'copied again, then the original given another time': {
        steps: [copied, [-19, (w) => w.duplicate(1)], [-10, (w) => w.setReminder(0, '09:01')]], shown: ['Report@60', 'Report@60', 'Report@60'],
      },
      "with a time of its own, copied again, then the original's cleared": {
        steps: [copied, [-19, (w) => w.setReminder(1, '09:01')], [-18, (w) => w.duplicate(1)], [-10, (w) => w.setReminder(0, null)]],
        shown: ['Report@60', 'Report@60'],
      },
      'finished': { steps: [copied, [-10, (w) => w.finish(1)]], shown: ['Report@0'] },
      'done without being timed': { steps: [copied, [-10, (w) => w.completeUntimed(1)]], shown: ['Report@0'] },
      'deleted': { steps: [copied, [-10, (w) => w.remove(1)]], shown: ['Report@0'] },
      'the original finished': { steps: [copied, [-10, (w) => w.finish()]], shown: ['Report@0'] },
      'the original deleted': { steps: [copied, [-10, (w) => w.remove()]], shown: ['Report@0'] },
      'started': { steps: [copied, [-10, (w) => w.start(1)]], shown: ['Report@0', 'Report@0'] },
      'made of a finished task and started': { steps: [[-25, (w) => w.finish()], copied, [-10, (w) => w.start(1)]], shown: ['Report@0'] },
      'typing until 75': { typing: TYPING, steps: [copied], shown: ['Report@85', 'Report@85'] },
      'started, typing until 75': { typing: TYPING, steps: [copied, [20, (w) => w.start(1)]], shown: ['Report@85'] },
      'finished, typing until 75': { typing: TYPING, steps: [copied, [20, (w) => w.finish(1)]], shown: ['Report@85'] },
      'deleted, typing until 75': { typing: TYPING, steps: [copied, [20, (w) => w.remove(1)]], shown: ['Report@85'] },
    }
    const loaded: Step = [-15, (w) => w.reload()]
    describe.each<[string, Step[]]>([['the list as it is', []], ['the list loaded again', [loaded]]])('%s', (_when, more) => {
      test.each(Object.entries(cases))('%s', async (_name, { shown, steps = [], ...scene }) => {
        const all = [...steps, ...more].sort(([a], [b]) => a - b)
        expect(await play({ ...scene, steps: all })).toEqual(shown)
      })
    })

    const once: Record<string, Scene> = {
      'made at the time': { steps: [[0, (w) => w.duplicate()]], shown: ['Report@0'] },
      'made 20 seconds late': { steps: [[20, (w) => w.duplicate()]], shown: ['Report@0'] },
      'made 20 seconds late, then the original given another time': {
        steps: [[20, (w) => w.duplicate()], [30, (w) => w.setReminder(0, '09:01')]], shown: ['Report@0', 'Report@60', 'Report@60'],
      },
      // Loading the list is what brings this one, as it always did.
      'made 20 seconds late, then loaded again at 40': { steps: [[20, (w) => w.duplicate()], [40, (w) => w.reload()]], shown: ['Report@0', 'Report@45'] },
      'made 20 seconds late, then loaded again at 70': { steps: [[20, (w) => w.duplicate()], [70, (w) => w.reload()]], shown: ['Report@0'] },
      'made while a reminder is held back': { typing: TYPING, steps: [[20, (w) => w.duplicate()]], shown: ['Report@85'] },
      'loaded again twice after the reminders': {
        steps: [copied, [10, (w) => w.reload()], [30, (w) => w.reload()]], shown: ['Report@0', 'Report@0'],
      },
      'made while the list is being loaded, after another reminder': {
        rows: [row('a', 'Report'), remindedAt(otherNote('Other'), '09:02')],
        steps: [[20, (w) => w.duplicateWhileLoading(1)]], shown: ['Report@0', 'Other@120', 'Other@120'],
      },
      'that could not be saved': { steps: [[-20, (w) => w.duplicateUnsaved()]], shown: ['Report@0'] },
      'that could not be saved, then the original given another time': {
        steps: [[-20, (w) => w.duplicateUnsaved()], [-10, (w) => w.setReminder(0, '09:01')]], shown: ['Report@60'],
      },
      'taken back': { steps: [[-20, (w) => w.duplicateAndTakeBack()]], shown: ['Report@0'] },
      'taken back, then the original given another time': {
        steps: [[-20, (w) => w.duplicateAndTakeBack()], [-10, (w) => w.setReminder(0, '09:01')]], shown: ['Report@60'],
      },
    }
    test.each(Object.entries(once))('%s', async (_name, { shown, ...scene }) => {
      expect(await play(scene)).toEqual(shown)
    })
  })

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
