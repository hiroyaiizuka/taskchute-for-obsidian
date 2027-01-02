/**
 * The changes one can make to the list of a day, and a vault whose writes of
 * the day state take as long as a test says, while one note does not come
 * (LEV-863). Used to make one change while another is being saved.
 */
import type { TFile } from 'obsidian'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { DayComment, DayState, TaskInstance } from '@/types'
import { closeView, createPlugin, drawnRows, mountView, NoteVault, openView, row, TASKS, type Frontmatter } from './noteEventsHarness'

export const SECOND = 1000
/** The list says it takes long, and its rows can be moved and copied. */
export const SLOW_LIST_MS = 10.5 * SECOND
export const TODAY = '2026-12-16'
const MORNING = '8:00-12:00'
const EVENING = '16:00-0:00'

type Operations = {
  duplicateInstance(inst: TaskInstance): Promise<unknown>
  deleteTask(inst: TaskInstance): Promise<void>
  taskMutationService: { moveInstanceToSlot(inst: TaskInstance, slot: string, index?: number): Promise<void> }
  dayStateManager: {
    snapshot(date: string): DayState | null
    addComment(input: { text: string; instanceId?: string }): DayComment | null
    getComments(options: { instanceId?: string }): DayComment[]
  }
}

const inner = (view: TaskChuteView) => view as unknown as Operations
const note = (name: string) => `${TASKS}/${name}.md`
export const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms)

const rowsOf = (view: TaskChuteView, name: string) => drawnRows(view).filter((drawn) => drawn.name === name)
const copiesOf = (day: DayState, name: string) => day.duplicatedInstances.filter((copy) => copy.originalPath === note(name)).length
const deletionsOf = (day: DayState, name: string, type: string) =>
  day.deletedInstances.filter((entry) => entry.path === note(name) && entry.deletionType === type).length
const isHidden = (day: DayState, name: string) => day.hiddenRoutines.some((entry) => entry.path === note(name))
const orderOf = (day: DayState, name: string) => day.orders[`tc-${name}::${MORNING}`]
const daily = { isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: '2026-12-01' }
const copyId = (name: string, date: string) => `${note(name)}_${date}_1797379200000_copy`

interface Change {
  /** The notes it is made to; `n` tells the first change from the second. */
  notes(n: number, date: string): Record<string, Frontmatter>
  make(view: TaskChuteView, n: number): Promise<unknown>
  isShown(view: TaskChuteView, n: number): boolean
  isKept(day: DayState, n: number, vault: NoteVault): boolean
}

export const changes: Record<string, Change> = {
  'a copy': {
    notes: (n, date) => ({ [`Copied ${n}`]: { target_date: date } }),
    make: (view, n) => inner(view).duplicateInstance(row(view, note(`Copied ${n}`))),
    isShown: (view, n) => rowsOf(view, `Copied ${n}`).length === 2,
    isKept: (day, n) => copiesOf(day, `Copied ${n}`) === 1,
  },
  'a copy taken off the day': {
    notes: (n, date) => ({ [`Twice ${n}`]: { target_date: date } }),
    make: (view, n) => {
      const copy = view.taskInstances.find((inst) => inst.task.path === note(`Twice ${n}`) && inst.isDuplicate)
      return inner(view).deleteTask(copy as TaskInstance)
    },
    isShown: (view, n) => rowsOf(view, `Twice ${n}`).length === 1,
    isKept: (day, n) => copiesOf(day, `Twice ${n}`) === 0 && deletionsOf(day, `Twice ${n}`, 'temporary') === 1,
  },
  'a routine taken off the day': {
    notes: (n) => ({ [`Skipped ${n}`]: daily }),
    make: (view, n) => inner(view).deleteTask(row(view, note(`Skipped ${n}`))),
    isShown: (view, n) => rowsOf(view, `Skipped ${n}`).length === 0,
    isKept: (day, n) => deletionsOf(day, `Skipped ${n}`, 'temporary') === 1 && isHidden(day, `Skipped ${n}`),
  },
  'a task deleted for good': {
    notes: (n, date) => ({ [`Deleted ${n}`]: { target_date: date } }),
    make: (view, n) => inner(view).deleteTask(row(view, note(`Deleted ${n}`))),
    isShown: (view, n) => rowsOf(view, `Deleted ${n}`).length === 0,
    isKept: (day, n) => deletionsOf(day, `Deleted ${n}`, 'permanent') === 1,
  },
  'a row moved down': {
    notes: (n, date) => ({
      [`Moved ${n}`]: { target_date: date, scheduled_time: `09:0${n}` },
      [`Passed ${n}`]: { target_date: date, scheduled_time: `09:1${n}` },
    }),
    make: (view, n) => {
      const moved = row(view, note(`Moved ${n}`))
      const peers = view.taskInstances.filter((inst) => inst.slotKey === MORNING && inst !== moved)
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      const place = peers.indexOf(row(view, note(`Passed ${n}`))) + 1
      return inner(view).taskMutationService.moveInstanceToSlot(moved, MORNING, place)
    },
    isShown: (view, n) => {
      const names = drawnRows(view).map(({ name }) => name)
      return names.includes(`Moved ${n}`) && names.indexOf(`Moved ${n}`) > names.indexOf(`Passed ${n}`)
    },
    isKept: (day, n) => orderOf(day, `Moved ${n}`) > orderOf(day, `Passed ${n}`),
  },
  'a row moved to another time of day': {
    notes: (n, date) => ({ [`Later ${n}`]: { target_date: date } }),
    make: (view, n) => inner(view).taskMutationService.moveInstanceToSlot(row(view, note(`Later ${n}`)), EVENING),
    isShown: (view, n) => rowsOf(view, `Later ${n}`)[0]?.slot === EVENING,
    isKept: (day, n) => day.slotOverrides[`tc-Later ${n}`] === EVENING,
  },
  'a comment': {
    notes: (n, date) => ({ [`Told ${n}`]: { target_date: date } }),
    make: async (view, n) => {
      const { instanceId } = row(view, note(`Told ${n}`))
      return inner(view).dayStateManager.addComment({ text: `Said ${n}`, instanceId })
    },
    isShown: (view, n) => {
      const { instanceId } = row(view, note(`Told ${n}`))
      return inner(view).dayStateManager.getComments({ instanceId }).map(({ text }) => text).join() === `Said ${n}`
    },
    isKept: (day, n) => day.comments?.filter(({ text }) => text === `Said ${n}`).length === 1,
  },
  'a start': {
    notes: (n, date) => ({ [`Started ${n}`]: { target_date: date } }),
    make: (view, n) => view.startInstance(row(view, note(`Started ${n}`))),
    isShown: (view, n) => view.taskInstances.filter((inst) =>
      inst.task.path === note(`Started ${n}`) && inst.state === 'running').length === 1,
    isKept: (_, n, vault) => (vault.files.get('TaskChute/Log/running-task.json')?.text ?? '').split(`"${note(`Started ${n}`)}"`).length === 2,
  },
}

export const everywhere = { screen: true, memory: true, file: true, reopened: true }
export const inFile = { file: true, reopened: true }

/** Every pair of these changes; the first is one that saves the day. */
export function pairsOf(firsts: string[], seconds = firsts): Array<{ first: string; second: string }> {
  return firsts.flatMap((first) => seconds.map((second) => ({ first, second })))
}

/** The vault of a day, and the lists open on it. */
export class SavedDays {
  readonly vault = new NoteVault()
  readonly plugin = createPlugin(this.vault)
  /** Saves of the day state begun so far. */
  saves = 0
  /** How long the save that begins now takes, and whether it fails. */
  save: () => { ms: number; fails?: boolean } = () => ({ ms: 200 })
  private readonly views: TaskChuteView[] = []
  private isHere = false
  private readers: Array<() => void> = []

  constructor() {
    const files = this.vault.app.vault
    const modify = files.modify.bind(files)
    files.modify = async (file: TFile, text: string) => {
      if (!file.path.endsWith('-state.json')) return modify(file, text)
      this.saves += 1
      const { ms, fails } = this.save()
      await new Promise((resolve) => setTimeout(resolve, ms))
      if (fails) throw new Error('EIO')
      await modify(file, text)
    }
    const read = files.read.bind(files)
    files.read = async (file: TFile) => {
      if (file.path === note('Awaited') && !this.isHere) await new Promise<void>((resolve) => this.readers.push(resolve))
      return read(file)
    }
  }

  /** The notes of both changes, each of its day, and one of the first day that does not come until `arrive`. */
  fill(first: string, second: string, [date, secondDate]: [string, string] = [TODAY, TODAY]): void {
    const notes = {
      ...changes[first].notes(1, date),
      ...changes[second].notes(2, secondDate),
      Awaited: { target_date: date },
    }
    for (const [name, frontmatter] of Object.entries(notes)) {
      this.vault.note(note(name), { tags: ['task'], taskId: `tc-${name}`, ...frontmatter })
    }
    const dates = [...new Set([date, secondDate])]
    for (const path of new Set(dates.map(stateFile))) {
      const days = Object.fromEntries(dates.filter((of) => stateFile(of) === path).map((of) => [of, dayBefore(Object.keys(notes), of)]))
      this.vault.write(path, JSON.stringify({ days, metadata: { version: '1.0', lastUpdated: '2026-12-01T00:00:00.000Z' } }))
    }
  }

  /** The awaited note is there. */
  arrive(): void {
    this.isHere = true
    for (const go of this.readers.splice(0)) go()
  }

  open(date = TODAY): TaskChuteView {
    const view = mountView(this.vault, this.plugin)
    this.views.push(view)
    this.show(view, date, 'all')
    return view
  }

  show(view: TaskChuteView, date: string, clearDayStateCache?: 'all'): void {
    view.currentDate = new Date(`${date}T00:00:00`)
    void view.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache })
  }

  /** Resolves as the next save begins. */
  async nextSave(): Promise<void> {
    const before = this.saves
    for (let waited = 0; this.saves === before; waited += 10) {
      if (waited > 5 * SECOND) throw new Error('Nothing was saved')
      await pass(10)
    }
  }

  isSaved(change: string, n: number, date = TODAY): boolean {
    const month = JSON.parse(this.vault.files.get(stateFile(date))?.text ?? '') as { days: Record<string, DayState> }
    return changes[change].isKept(month.days[date], n, this.vault)
  }

  /** Where both changes are: on the screen and in the memory of this list, in the file, and in a list opened anew. */
  async places(view: TaskChuteView | null, first: string, second: string) {
    const made = [[first, 1], [second, 2]] as const
    const before = made.map(([change, n]) => {
      const day = view && inner(view).dayStateManager.snapshot(TODAY)
      return {
        ...(view && day ? { screen: changes[change].isShown(view, n), memory: changes[change].isKept(day, n, this.vault) } : {}),
        file: this.isSaved(change, n),
      }
    })
    const reopened = await openView(this.vault)
    this.views.push(reopened)
    await pass(SECOND)
    return made.map(([change, n], i) => ({ ...before[i], reopened: changes[change].isShown(reopened, n) }))
  }

  async close(view: TaskChuteView): Promise<void> {
    this.views.splice(this.views.indexOf(view), 1)
    await closeView(view)
  }

  async end(): Promise<void> {
    this.arrive()
    for (const view of [...this.views]) await this.close(view)
  }
}

const stateFile = (date: string) => `TaskChute/Log/${date.slice(0, 7)}-state.json`

/** A day as the app left it: its rows numbered, and a copy of each note that has one. */
function dayBefore(names: string[], date: string): DayState {
  const numbered = names.filter((name) => /^(Moved|Passed) /.test(name))
    .sort((a, b) => a.slice(-1).localeCompare(b.slice(-1)) || a.localeCompare(b))
    .map((name, i) => [`tc-${name}::${MORNING}`, (i + 1) * 100] as const)
  return {
    hiddenRoutines: [],
    deletedInstances: [],
    duplicatedInstances: names.filter((name) => name.startsWith('Twice ')).map((name) => ({
      instanceId: copyId(name, date), originalPath: note(name), originalTaskId: `tc-${name}`, slotKey: 'none', timestamp: 1, createdMillis: 1,
    })),
    slotOverrides: {},
    orders: Object.fromEntries(numbered),
    ordersMeta: Object.fromEntries(numbered.map(([key, order]) => [key, { order, updatedAt: 1 }])),
  }
}
