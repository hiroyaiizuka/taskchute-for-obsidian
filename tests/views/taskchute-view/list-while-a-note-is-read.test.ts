/**
 * The list of the day when one note cannot be read yet: a file whose text is
 * still on its way from a cloud drive keeps `vault.read` waiting (LEV-863).
 *
 * Real: the view with its loading, day state, timers and drawing. Fake: the
 * vault, where the read of a chosen note waits until the test lets it go.
 */
import type { TFile } from 'obsidian'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { DayState } from '@/types'
import { closeView, drawnRows, mountView, NoteVault, TASKS } from './noteEventsHarness'

const TODAY = '2026-12-16'
const TOMORROW = '2026-12-17'
const LOG = 'TaskChute/Log/2026-12-tasks.json'
/** Longer than any wait the view has of its own. */
const LONG_MS = 60_000

describe('The list of the day while one note is still being read', () => {
  let vault: NoteVault
  let view: TaskChuteView
  let waiting: Map<string, Array<() => void>>

  const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms)
  const names = () => drawnRows(view).map(({ name }) => name)
  const task = (name: string, more: Record<string, unknown> = {}) =>
    vault.note(`${TASKS}/${name}.md`, { tags: ['task'], taskId: `tc-${name}`, target_date: TODAY, ...more })

  /** From now on the text of this note does not arrive. */
  const holdBack = (name: string) => void waiting.set(`${TASKS}/${name}.md`, [])

  async function open(): Promise<void> {
    view = mountView(vault)
    void view.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: 'all' })
    await pass(LONG_MS)
  }

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 9, 0, 0) })
    vault = new NoteVault()
    waiting = new Map()
    const files = vault.app.vault
    const read = files.read.bind(files)
    files.read = async (file: TFile) => {
      const readers = waiting.get(file.path)
      if (readers) await new Promise<void>((resolve) => readers.push(resolve))
      return read(file)
    }
  })

  afterEach(async () => {
    await closeView(view)
    jest.useRealTimers()
  })

  test('shows the tasks that were read', async () => {
    task('Write report', { scheduled_time: '09:00' })
    task('Pay the rent', { scheduled_time: '10:00' })
    task('Call the bank', { scheduled_time: '13:00' })
    holdBack('Pay the rent')
    await open()
    expect(names()).toEqual(expect.arrayContaining(['Write report', 'Call the bank']))
  })

  test('is not held up by the note of a task for another day', async () => {
    task('Write report', { scheduled_time: '09:00' })
    task('Water the plants', { target_date: TOMORROW })
    holdBack('Water the plants')
    await open()
    expect(names()).toEqual(['Write report'])
  })

  test('shows the other tasks when the note of a finished one is held back', async () => {
    vault.write(LOG, JSON.stringify({
      taskExecutions: {
        [TODAY]: [{
          taskTitle: 'Pay the rent', taskPath: `${TASKS}/Pay the rent.md`, taskId: 'tc-Pay the rent',
          instanceId: `${TASKS}/Pay the rent.md_${TODAY}_base`, slotKey: '8:00-12:00',
          startTime: '08:10:00', stopTime: '08:20:00',
        }],
      },
      dailySummary: {},
    }))
    task('Write report', { scheduled_time: '09:00' })
    task('Pay the rent', { scheduled_time: '08:00' })
    holdBack('Pay the rent')
    await open()
    expect(names()).toEqual(expect.arrayContaining(['Write report']))
  })

  test('opens another day', async () => {
    task('Pay the rent')
    task('Water the plants', { target_date: TOMORROW })
    holdBack('Pay the rent')
    await open()
    view.currentDate = new Date(2026, 11, 17)
    void view.reloadTasksAndRestore({ runBoundaryCheck: true })
    await pass(LONG_MS)
    expect(names()).toEqual(['Water the plants'])
  })

  test('saves a comment on the day', async () => {
    task('Write report')
    task('Pay the rent')
    holdBack('Pay the rent')
    await open()
    void view.dayStateManager.addCommentAndPersist({ text: 'Left early' }, TODAY)
    await pass(LONG_MS)
    const state = [...vault.files].find(([path]) => path.endsWith('2026-12-state.json'))?.[1].text ?? '{"days":{}}'
    const day = (JSON.parse(state) as { days: Record<string, DayState> }).days[TODAY]
    expect(day?.comments?.map(({ text }) => text)).toEqual(['Left early'])
  })

  test('does not save the count of a list cut short by a note that cannot be read', async () => {
    task('Write report')
    task('Pay the rent')
    task('Call the bank')
    const files = vault.app.vault
    const read = files.read.bind(files)
    files.read = async (file: TFile) => {
      if (file.path === `${TASKS}/Pay the rent.md`) throw new Error('EIO')
      return read(file)
    }
    await open()
    const log = JSON.parse(vault.files.get(LOG)?.text ?? '{}') as { dailySummary?: Record<string, { totalTasks?: number }> }
    expect(log.dailySummary?.[TODAY]?.totalTasks).toBeUndefined()
  })
})
