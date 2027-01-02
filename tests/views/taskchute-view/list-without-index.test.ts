/**
 * The list of the day when Obsidian's index (the metadata cache) has not read
 * the notes, or still has what they said before (LEV-863).
 *
 * Real: the view with its loading, day state, timers and drawing. Fake: the
 * vault, whose index has the notes the test says.
 */
import type { TFile } from 'obsidian'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { closeView, drawnRows, mountView, NoteVault, TASKS, type Frontmatter } from './noteEventsHarness'

const TODAY = '2026-12-16'
const TOMORROW = '2026-12-17'
const SECOND = 1000
/** Longer than any wait the view has of its own. */
const LONG_MS = 60 * SECOND

describe('The list of the day without the index', () => {
  let view: TaskChuteView | undefined

  const note = (name: string) => `${TASKS}/${name}.md`
  const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms)
  const shown = () => view as TaskChuteView
  const names = () => drawnRows(shown()).map(({ name }) => name).sort()
  const bar = () => shown().taskList.querySelector('.tc-reading')?.textContent ?? null
  const task = (more: Frontmatter = {}): Frontmatter => ({ tags: ['task'], target_date: TODAY, ...more })
  const daily = { isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: '2026-12-01' }

  /** Every kind of note there is of today, and of other days. */
  function everyKind(indexed: boolean): NoteVault {
    const vault = new NoteVault()
    const notes: Record<string, Frontmatter> = {
      Dated: task({ taskId: 'tc-1' }),
      Timed: task({ taskId: 'tc-2', scheduled_time: '15:00' }),
      Daily: { tags: ['task'], taskId: 'tc-3', ...daily },
      'Daily at a time': { tags: ['task'], taskId: 'tc-4', ...daily, scheduled_time: '20:00' },
      Tomorrow: task({ taskId: 'tc-5', target_date: TOMORROW }),
      'Another weekday': { tags: ['task'], taskId: 'tc-6', ...daily, routine_type: 'weekly', weekdays: [1] },
      Finished: task({ taskId: 'tc-7' }),
      'Not a task': { tags: ['idea'] },
    }
    for (const [name, frontmatter] of Object.entries(notes)) vault.note(note(name), frontmatter, undefined, { indexed })
    vault.write('TaskChute/Log/2026-12-tasks.json', JSON.stringify({
      taskExecutions: {
        [TODAY]: [{
          taskTitle: 'Finished', taskPath: note('Finished'), taskId: 'tc-7', instanceId: `${note('Finished')}_${TODAY}_base`,
          slotKey: '8:00-12:00', startTime: '08:30:00', stopTime: '08:40:00',
        }],
      },
      dailySummary: {},
    }))
    return vault
  }

  async function open(vault: NoteVault): Promise<void> {
    view = mountView(vault)
    void view.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: 'all' })
    await pass(LONG_MS)
  }

  /** The index goes on saying this of the note until `vault.index`. */
  function remember(vault: NoteVault, path: string, before: Frontmatter): () => void {
    const { metadataCache } = vault.app
    const now = metadataCache.getFileCache.bind(metadataCache)
    let old: Frontmatter | undefined = before
    metadataCache.getFileCache = (file: TFile) =>
      file.path === path && old ? { frontmatter: old } : now(file)
    return () => {
      old = undefined
      vault.index(path)
    }
  }

  beforeEach(() => void jest.useFakeTimers({ now: new Date(2026, 11, 16, 9, 0, 0) }))

  afterEach(async () => {
    if (view) await closeView(view)
    view = undefined
    jest.useRealTimers()
  })

  test('has the tasks it has with it, though the index never gets their notes', async () => {
    await open(everyKind(true))
    const withIndex = drawnRows(shown())
    expect(names()).toEqual(['Daily', 'Daily at a time', 'Dated', 'Finished', 'Timed'])
    await closeView(shown())

    jest.setSystemTime(new Date(2026, 11, 16, 9, 0, 0))
    await open(everyKind(false))
    expect(drawnRows(shown())).toEqual(withIndex)
    expect(bar()).toBeNull()
  })

  test('goes by what the index said before, until the index has the note as it is', async () => {
    const vault = new NoteVault()
    vault.note(note('Stays'), task({ taskId: 'tc-1' }))
    vault.note(note('Came today'), task({ taskId: 'tc-2' }), undefined, { indexed: false })
    const catchUp = remember(vault, note('Came today'), task({ taskId: 'tc-2', target_date: TOMORROW }))
    await open(vault)
    expect(names()).toEqual(['Stays'])

    catchUp()
    await pass(5 * SECOND)
    expect(names()).toEqual(['Came today', 'Stays'])
  })
})
