/**
 * Which notes the list of the day reads, and how many at once: a file still on
 * its way from a cloud drive takes about a second (LEV-863).
 *
 * Real: the view with its loading, day state and drawing. Fake: the vault, where
 * each read takes as long as the test says.
 */
import type { TFile } from 'obsidian'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { closeView, drawnRows, mountView, NoteVault, TASKS } from './noteEventsHarness'

const TODAY = '2026-12-16'
const TOMORROW = '2026-12-17'
const SECOND = 1000

describe('The notes the list of the day reads', () => {
  let view: TaskChuteView | undefined
  let read: string[]
  let mostAtOnce: number

  const note = (name: string) => `${TASKS}/${name}.md`

  /** Opens the list of a vault whose notes take this long to read; says how long it took. */
  async function open(vault: NoteVault, takes: (path: string) => number): Promise<number> {
    read = []
    mostAtOnce = 0
    let running = 0
    const files = vault.app.vault
    const readFile = files.read.bind(files)
    files.read = async (file: TFile) => {
      if (!file.path.startsWith(TASKS)) return readFile(file)
      read.push(file.path)
      mostAtOnce = Math.max(mostAtOnce, ++running)
      await new Promise((resolve) => setTimeout(resolve, takes(file.path)))
      running -= 1
      return readFile(file)
    }
    view = mountView(vault)
    const started = Date.now()
    let took = Infinity
    void view.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: 'all' })
      .then(() => { took = Date.now() - started })
    await jest.advanceTimersByTimeAsync(60 * SECOND)
    return took
  }

  /** Twenty notes: timed, untimed, routines, one unknown to the cache, one run twice and one copied. */
  function twenty(): NoteVault {
    const vault = new NoteVault()
    for (let i = 0; i < 20; i++) {
      const name = `T${String(i).padStart(2, '0')}`
      vault.note(note(name), {
        tags: ['task'], taskId: `tc-${name}`,
        ...(i % 4 === 0
          ? { isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: '2026-12-01' }
          : { target_date: TODAY }),
        ...(i % 3 === 0 ? {} : { scheduled_time: `${String(9 + (i * 7) % 12).padStart(2, '0')}:00` }),
      }, undefined, { indexed: i !== 7 })
    }
    const run = (name: string, instanceId: string, startTime: string, stopTime: string) => ({
      taskTitle: name, taskPath: note(name), taskId: `tc-${name}`, instanceId, slotKey: '8:00-12:00', startTime, stopTime,
    })
    vault.write('TaskChute/Log/2026-12-tasks.json', JSON.stringify({
      taskExecutions: {
        [TODAY]: [
          run('T05', `${note('T05')}_${TODAY}_base`, '08:30:00', '08:40:00'),
          run('T02', 'copy-of-2', '08:10:00', '08:20:00'),
        ],
      },
      dailySummary: {},
    }))
    vault.write('TaskChute/Log/2026-12-state.json', JSON.stringify({
      days: {
        [TODAY]: {
          hiddenRoutines: [], deletedInstances: [], slotOverrides: {}, orders: {},
          duplicatedInstances: [
            { instanceId: 'copy-of-2', originalPath: note('T02'), originalTaskId: 'tc-T02', slotKey: '8:00-12:00' },
            { instanceId: 'copy-of-9', originalPath: note('T09'), originalTaskId: 'tc-T09', slotKey: '12:00-16:00' },
          ],
        },
      },
      metadata: { version: '1.0', lastUpdated: '' },
    }))
    return vault
  }

  const seen = () => ({
    drawn: drawnRows(view as TaskChuteView),
    rows: (view as TaskChuteView).taskInstances.map(({ task, slotKey, state, order, isDuplicate }) =>
      [task.path, slotKey, state, order, isDuplicate === true]),
  })

  beforeEach(() => void jest.useFakeTimers({ now: new Date(2026, 11, 16, 9, 0, 0) }))

  afterEach(async () => {
    if (view) await closeView(view)
    view = undefined
    jest.useRealTimers()
  })

  test('are read three at a time', async () => {
    const took = await open(twenty(), () => SECOND)
    expect(mostAtOnce).toBe(3)
    expect(new Set(read).size).toBe(20)
    // The two that ran first, then eighteen: a second for every three.
    expect(took).toBeLessThanOrEqual(8 * SECOND)
  })

  test('make the same list in whatever order they arrive', async () => {
    await open(twenty(), () => 0)
    const atOnce = seen()
    expect(atOnce.drawn).toHaveLength(22)
    await closeView(view as TaskChuteView)

    for (const takes of [
      (path: string) => (20 - Number(path.slice(-5, -3))) * 100,
      (path: string) => (Number(path.slice(-5, -3)) * 7 % 20) * 130,
    ]) {
      jest.setSystemTime(new Date(2026, 11, 16, 9, 0, 0))
      await open(twenty(), takes)
      expect(seen()).toEqual(atOnce)
      await closeView(view as TaskChuteView)
    }
  })

  test.each(['A', 'B', 'C'])('leave the copies in the same places when that of %s comes last', async (last) => {
    const vault = new NoteVault()
    for (const name of ['A', 'B', 'C']) {
      vault.note(note(name), { tags: ['task'], taskId: `tc-${name}`, target_date: TODAY, slotKey: 'none' })
    }
    const copy = (name: string, number: number) =>
      ({ instanceId: `copy-${name}${number}`, originalPath: note(name), originalTaskId: `tc-${name}`, slotKey: 'none' })
    vault.write('TaskChute/Log/2026-12-state.json', JSON.stringify({
      days: {
        [TODAY]: {
          hiddenRoutines: [], deletedInstances: [], slotOverrides: {},
          // The second copy of A was moved up; the others have no saved place.
          orders: { 'copy-A2::none': 50, 'tc-A::none': 100, 'tc-B::none': 200, 'tc-C::none': 300 },
          duplicatedInstances: [copy('A', 1), copy('C', 1), copy('A', 2), copy('B', 1)],
        },
      },
      metadata: { version: '1.0', lastUpdated: '' },
    }))
    await open(vault, (path) => path === note(last) ? 5 * SECOND : 0)
    const places = (view as TaskChuteView).taskInstances
      .map(({ task, instanceId, order }) => [order, instanceId.startsWith('copy-') ? instanceId : task.path.slice(-4, -3)])
      .sort(([a], [b]) => Number(a) - Number(b))
    expect(places).toEqual([
      [-250, 'copy-C1'], [-150, 'copy-B1'], [-50, 'copy-A1'], [50, 'copy-A2'], [100, 'A'], [200, 'B'], [300, 'C'],
    ])
    expect(drawnRows(view as TaskChuteView).map(({ name }) => name)).toEqual(['C', 'B', 'A', 'A', 'A', 'B', 'C'])
    const saved = JSON.parse(vault.files.get('TaskChute/Log/2026-12-state.json')?.text ?? '') as
      { days: Record<string, { orders: Record<string, number> }> }
    expect(saved.days[TODAY].orders)
      .toEqual({ 'copy-A2::none': 50, 'tc-A::none': 100, 'tc-B::none': 200, 'tc-C::none': 300 })
  })

  test('are only those of the day, as far as is known', async () => {
    const vault = new NoteVault()
    vault.note(note('Today'), { tags: ['task'], taskId: 'tc-1', target_date: TODAY })
    vault.note(note('Tomorrow'), { tags: ['task'], taskId: 'tc-2', target_date: TOMORROW })
    vault.note(note('Another weekday'), {
      tags: ['task'], taskId: 'tc-3', isRoutine: true, routine_type: 'weekly', routine_interval: 1,
      routine_enabled: true, routine_start: '2026-12-01', weekdays: [1],
    })
    vault.note(note('New'), { tags: ['task'], taskId: 'tc-4', target_date: TODAY }, undefined, { indexed: false })
    await open(vault, () => 0)
    expect(read.sort()).toEqual([note('New'), note('Today')])
    expect(drawnRows(view as TaskChuteView).map(({ name }) => name).sort()).toEqual(['New', 'Today'])
  })

  test('include one that only its text calls a task', async () => {
    const vault = new NoteVault()
    vault.write(note('Old style'), '---\ntarget_date: "2026-12-16"\n---\n#task\n')
    await open(vault, () => 0)
    expect(drawnRows(view as TaskChuteView).map(({ name }) => name)).toEqual(['Old style'])
  })
})
