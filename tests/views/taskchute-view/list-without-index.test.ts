/**
 * The list of the day when Obsidian's index (the metadata cache) has not read
 * the notes, or still has what they said before (LEV-863).
 *
 * Real: the view with its loading, day state, timers and drawing. Fake: the
 * vault, whose index has the notes the test says.
 */
import type { TFile } from 'obsidian'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { closeView, countLoads, drawnRows, mountView, NoteVault, TASKS, type Frontmatter } from './noteEventsHarness'

const TODAY = '2026-12-16'
const TOMORROW = '2026-12-17'
const SECOND = 1000
/** Longer than any wait the view has of its own. */
const LONG_MS = 60 * SECOND

describe('The list of the day without the index', () => {
  let view: TaskChuteView | undefined
  let loads: { readonly count: number }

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

  /** Opens the view as Obsidian does: it listens for changes only once its first list is there. */
  function openAsObsidianDoes(vault: NoteVault): void {
    const sources = [vault.app.metadataCache, vault.app.vault] as Array<{ on: unknown }>
    const listen = sources.map(({ on }) => on)
    for (const source of sources) source.on = () => ({ events: { offref: () => undefined } })
    view = mountView(vault)
    sources.forEach((source, i) => { source.on = listen[i] })
    loads = countLoads(view)
    view.containerEl = document.createElement('div')
    view.containerEl.createDiv()
    view.containerEl.createDiv()
    ;(view as unknown as { registerEvent(): void }).registerEvent = () => undefined
    void TaskChuteView.prototype.onOpen.call(view)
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

  describe('that moves on while the view opens', () => {
    const SLOW_MS = 200
    const order = ['A', 'B', 'C']
    /** What was read of the notes, by name. */
    let reads: string[]
    let opened: NoteVault

    beforeEach(() => void (reads = []))

    /** Three notes, the second slow to read; the index still says `before` of the one at `place`. */
    function opening(place: number, { before, now }: { before: Frontmatter; now: Frontmatter }): () => void {
      const vault = new NoteVault()
      for (const [i, name] of order.entries()) {
        vault.note(note(name), { ...task({ taskId: `tc-${name}` }), ...(i === place ? now : {}) }, undefined, { indexed: i !== place })
      }
      vault.note(note('Next'), task({ taskId: 'tc-next', target_date: TOMORROW }))
      vault.write('TaskChute/Log/running-task.json', '[]')
      const catchUp = remember(vault, note(order[place]), { ...task({ taskId: `tc-${order[place]}` }), ...before })
      slowly(vault)
      openAsObsidianDoes(opened = vault)
      return catchUp
    }

    /** The second note, and the timers put back after the list is made, take a while. */
    function slowly(vault: NoteVault): void {
      const { vault: files } = vault.app
      const wait = () => new Promise((resolve) => setTimeout(resolve, SLOW_MS))
      const read = files.read.bind(files)
      files.read = async (file: TFile) => {
        if (file.path.startsWith(TASKS)) reads.push(file.basename)
        if (file.path === note('B')) await wait()
        return read(file)
      }
      const readPath = vault.adapter.read
      vault.adapter.read = async (path: string) => {
        if (path.endsWith('running-task.json')) await wait()
        return readPath(path)
      }
    }

    const moments: Array<[string, number]> = [
      ['while the notes are read', SLOW_MS / 2],
      ['once the list is made, before the view listens', SLOW_MS * 1.5],
    ]
    const cases = moments.flatMap(([when, ms]) => [0, 2].map((place) => ({ when, ms, place })))

    test.each(cases)('has a task that is of the day now: note $place, $when', async ({ ms, place }) => {
      const catchUp = opening(place, { before: { target_date: TOMORROW }, now: {} })
      await pass(ms)
      catchUp()
      await pass(LONG_MS)
      expect(names()).toEqual(order)
      expect(bar()).toBeNull()
    })

    test.each(cases)('has no task that is of another day now: note $place, $when', async ({ ms, place }) => {
      const catchUp = opening(place, { before: {}, now: { target_date: TOMORROW } })
      await pass(ms)
      catchUp()
      await pass(LONG_MS)
      expect(names()).toEqual(order.filter((_, i) => i !== place))
    })

    test.each(moments.flatMap(([when, ms]) => [
      { when, ms, what: 'a note made', change: (vault: NoteVault) => vault.note(note('New'), task({ taskId: 'tc-new' })), rows: [...order, 'New'] },
      { when, ms, what: 'no note removed', change: (vault: NoteVault) => vault.remove(note('A')), rows: ['B', 'C'] },
      { when, ms, what: 'a note by its new name', change: (vault: NoteVault) => vault.rename(note('C'), note('Renamed')), rows: ['A', 'B', 'Renamed'] },
    ]))('has $what $when', async ({ ms, change, rows }) => {
      const vault = new NoteVault()
      for (const name of order) vault.note(note(name), task({ taskId: `tc-${name}` }))
      vault.write('TaskChute/Log/running-task.json', '[]')
      slowly(vault)
      openAsObsidianDoes(vault)
      await pass(ms)
      change(vault)
      await pass(LONG_MS)
      expect(names()).toEqual(rows)
    })

    test.each([
      ['the first list is made', SLOW_MS * 0.75],
      ['the list is made again', SLOW_MS * 2.5],
    ])('shows nothing of it on another day chosen while %s', async (_, ms) => {
      const catchUp = opening(2, { before: { target_date: TOMORROW }, now: {} })
      await pass(SLOW_MS / 2)
      catchUp()
      await pass(ms - SLOW_MS / 2)
      shown().currentDate = new Date(2026, 11, 17)
      void shown().reloadTasksAndRestore({ runBoundaryCheck: true })
      await pass(LONG_MS)
      expect(names()).toEqual(['Next'])
    })

    test.each([
      ['the first list is made', SLOW_MS * 0.75],
      ['the list is made again', SLOW_MS * 2.5],
    ])('reads and shows nothing more once closed while %s', async (_, ms) => {
      const catchUp = opening(2, { before: { target_date: TOMORROW }, now: {} })
      await pass(SLOW_MS / 2)
      catchUp()
      await pass(ms - SLOW_MS / 2)
      const closed = shown()
      await closeView(closed)
      view = undefined
      const before = reads.length
      const rows = drawnRows(closed)
      await pass(LONG_MS)
      expect(reads).toHaveLength(before)
      expect(drawnRows(closed)).toEqual(rows)
    })

    test('goes by the day chosen meanwhile: a note that came to that day shows', async () => {
      const vault = new NoteVault()
      vault.note(note('B'), task({ taskId: 'tc-B' }))
      vault.note(note('Next'), task({ taskId: 'tc-next', target_date: TOMORROW }))
      vault.note(note('Came'), task({ taskId: 'tc-came', target_date: TOMORROW }), undefined, { indexed: false })
      const catchUp = remember(vault, note('Came'), task({ taskId: 'tc-came' }))
      vault.write('TaskChute/Log/running-task.json', '[]')
      slowly(vault)
      openAsObsidianDoes(vault)
      await pass(SLOW_MS / 2)
      shown().currentDate = new Date(2026, 11, 17)
      void shown().reloadTasksAndRestore({ runBoundaryCheck: true })
      await pass(SLOW_MS / 2)
      catchUp()
      await pass(LONG_MS)
      expect(names()).toEqual(['Came', 'Next'])
    })

    test('is read again in the one of two lists that was behind, and not in the other', async () => {
      const catchUp = opening(2, { before: { target_date: TOMORROW }, now: {} })
      const first = shown()
      const firstLoads = loads
      await pass(SLOW_MS / 2)
      catchUp()
      // This one opens when the index has it all.
      openAsObsidianDoes(opened)
      const second = shown()
      await pass(LONG_MS)
      expect([drawnRows(first).length, drawnRows(second).length]).toEqual([3, 3])
      expect([firstLoads.count, loads.count]).toEqual([2, 1])
      await closeView(first)
    })

    test('is read once when the index says what it said, or what was read of a note it did not know', async () => {
      const vault = new NoteVault()
      for (const name of order) vault.note(note(name), task({ taskId: `tc-${name}` }))
      vault.note(note('Ran'), task({ taskId: 'tc-ran' }), undefined, { indexed: false })
      vault.note(note('Unknown'), task({ taskId: 'tc-unknown' }), undefined, { indexed: false })
      vault.note(note('Still unknown'), task({ taskId: 'tc-still' }), undefined, { indexed: false })
      vault.note(note('Next'), task({ taskId: 'tc-next', target_date: TOMORROW }))
      vault.write('TaskChute/Log/2026-12-tasks.json', JSON.stringify({
        taskExecutions: { [TODAY]: [{
          taskTitle: 'Ran', taskPath: note('Ran'), taskId: 'tc-ran', instanceId: `${note('Ran')}_${TODAY}_base`,
          slotKey: '8:00-12:00', startTime: '08:30:00', stopTime: '08:40:00',
        }] },
        dailySummary: {},
      }))
      slowly(vault)
      openAsObsidianDoes(vault)
      await pass(SLOW_MS / 2)
      vault.index(note('Unknown'))
      vault.index(note('Ran'))
      // Saved with nothing new in its properties.
      vault.note(note('C'), task({ taskId: 'tc-C' }), '\nMore text\n')
      await pass(LONG_MS)
      expect(names()).toEqual([...order, 'Ran', 'Still unknown', 'Unknown'])
      expect(loads.count).toBe(1)
      // The note of a run is also read to see whose run it is.
      expect(reads.filter((name) => name !== 'Ran').sort()).toEqual([...order, 'Still unknown', 'Unknown'])
    })

    test('is read twice, and no more, when notes have changed', async () => {
      const catchUp = opening(2, { before: { target_date: TOMORROW }, now: {} })
      await pass(SLOW_MS / 2)
      catchUp()
      await pass(LONG_MS)
      expect(loads.count).toBe(2)
    })
  })
})
