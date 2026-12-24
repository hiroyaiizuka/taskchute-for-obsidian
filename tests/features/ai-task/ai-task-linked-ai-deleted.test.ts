import type { TaskInstance } from '@/types'
import { flush } from './aiRunTurnsHarness'
import { Obsidian, TASKS } from './renamedNoteHarness'

const HUMAN = `${TASKS}/Write.md`
const AI = `${TASKS}/Review.md`
const TODAY = '2026-12-16'

type State = 'idle' | 'running' | 'done'
type Side = 'human' | 'AI'
const pathOf = { human: HUMAN, AI }

const mockMenu = new Map<string, () => void>()
jest.mock('obsidian', () => ({
  ...jest.requireActual<object>('obsidian'),
  Menu: class {
    addItem(fill: (item: object) => void): void {
      let title = ''
      const item = {
        setTitle: (text: string) => ((title = text), item),
        setIcon: () => item,
        onClick: (run: () => void) => (mockMenu.set(title, run), item),
      }
      fill(item)
    }
    showAtMouseEvent(): void {}
  },
}))

interface ViewInternals {
  showDeleteConfirmDialog(inst: TaskInstance): Promise<object | null>
  taskSelectionController: { select(inst: TaskInstance, row: HTMLElement): void; deleteSelectedTask(): Promise<void> }
  taskContextMenuController: { show(event: MouseEvent, inst: TaskInstance): void }
}

describe('one row of a linked pair is deleted (LEV-673)', () => {
  let obsidian: Obsidian

  const view = () => obsidian.views[0] as unknown as ViewInternals
  const statesOf = (side: Side) =>
    obsidian.rows().filter((row) => row.path === pathOf[side]).map((row) => row.state)
  /** Everything a person can lose of one side: its rows, its records, its note and its timer. */
  const sideNow = (side: Side) => ({
    rows: statesOf(side),
    log: obsidian.log(TODAY).filter((entry) => entry.taskPath === pathOf[side]),
    note: obsidian.vault.files.get(pathOf[side])?.text,
    timers: obsidian.timers().filter((timer) => timer.taskPath === pathOf[side]),
  })
  const openAgain = async (date?: Date) => {
    obsidian.closeViews()
    await obsidian.openView(date)
  }
  const openTomorrow = () => openAgain(new Date(2026, 11, 17))

  const remove = async (row: TaskInstance) => {
    const ask = jest.spyOn(view(), 'showDeleteConfirmDialog').mockResolvedValue({})
    view().taskSelectionController.select(row, document.createElement('div'))
    await view().taskSelectionController.deleteSelectedTask()
    expect(ask).toHaveBeenCalledTimes(1)
    await flush()
  }
  const removeByRightClick = async (row: TaskInstance) => {
    const ask = jest.spyOn(view(), 'showDeleteConfirmDialog').mockResolvedValue({})
    mockMenu.clear()
    view().taskContextMenuController.show(new MouseEvent('contextmenu'), row)
    const items = [...mockMenu]
    // "Delete task" is the last item in every language.
    items[items.length - 1][1]()
    expect(ask).toHaveBeenCalledTimes(1)
    await flush()
  }

  /** The pair in that state, and the row of the AI that is in it. */
  const pairIn = async (state: State, { routine = false, copy = false } = {}) => {
    obsidian = new Obsidian()
    obsidian[routine ? 'humanRoutine' : 'humanTask']('Write', 'tc-write')
    obsidian.linkedRoutine('Review', 'tc-review', 'Write')
    await obsidian.openView()
    const { instanceId } = copy ? await obsidian.duplicate(AI) : obsidian.row(AI)
    const ai = () => {
      const row = obsidian.views[0].taskInstances.find((inst) => inst.instanceId === instanceId)
      if (!row) throw new Error('No row of the AI')
      return row
    }
    if (state !== 'idle') {
      if (copy) await obsidian.views[0].startInstance(ai())
      else await obsidian.play(HUMAN)
      await flush()
      obsidian.wait(10)
    }
    if (state === 'done') {
      await obsidian.stop(HUMAN)
      obsidian.children[0].exit(null, 'SIGTERM')
      await flush()
    }
    expect({ human: statesOf('human'), AI: ai().state }).toEqual({ human: [state], AI: state })
    expect(obsidian.children.length).toBe(state === 'idle' ? 0 : 1)
    return ai()
  }

  afterEach(() => {
    obsidian.closeViews()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  const states: State[] = ['idle', 'running', 'done']
  const ways = [
    ['the AI row', false, remove],
    ['a copy of the AI row', true, remove],
    ['the AI row, by right click,', false, removeByRightClick],
  ] as const

  describe('the human task is not a routine', () => {
    describe.each(ways)('%s is deleted', (_name, copy, deleteRow) => {
      test.each(states)('while both are %s: the human row, its record, note and timer stay', async (state) => {
        const row = await pairIn(state, { copy })
        const before = sideNow('human')
        expect(before).toMatchObject({ log: { length: state === 'done' ? 1 : 0 }, timers: { length: state === 'running' ? 1 : 0 } })

        await deleteRow(row)

        const left = { rows: copy ? ['idle'] : [], log: [], timers: [] }
        expect(sideNow('human')).toEqual(before)
        expect(sideNow('AI')).toMatchObject(left)
        await openAgain()
        expect(sideNow('human')).toEqual(before)
        expect(sideNow('AI')).toMatchObject(left)
      })

      test('while both are at work: the AI stops, and ■ finishes the human task with its whole time', async () => {
        await deleteRow(await pairIn('running', { copy }))
        expect(obsidian.children[0].killed).toEqual(['SIGTERM'])
        obsidian.children[0].exit(null, 'SIGTERM')
        await flush()
        expect(obsidian.timers().map((timer) => timer.taskPath)).toEqual([HUMAN])

        obsidian.wait(5)
        await obsidian.stop(HUMAN)

        expect(statesOf('human')).toEqual(['done'])
        expect(obsidian.log()).toEqual([{ taskPath: HUMAN, taskTitle: 'Write', durationSec: 900 }])
        expect(obsidian.timers()).toEqual([])
      })
    })

    test.each([
      ['at once', async (): Promise<void> => undefined],
      ['after the list is opened again', () => openAgain()],
      ['after a look at tomorrow, where the AI has its row', async () => {
        await openTomorrow()
        expect({ human: statesOf('human'), AI: statesOf('AI') }).toEqual({ human: [], AI: ['idle'] })
        await openAgain()
      }],
    ] as const)('the deleted AI does not start with the human task, started %s', async (_when, before) => {
      await remove(await pairIn('idle'))
      await before()

      await obsidian.play(HUMAN)

      expect({ human: statesOf('human'), AI: statesOf('AI') }).toEqual({ human: ['running'], AI: [] })
      expect(obsidian.children.length).toBe(0)
      expect(obsidian.timers().map((timer) => timer.taskPath)).toEqual([HUMAN])
      await openTomorrow()
      expect(statesOf('AI')).toEqual(['idle'])
      expect(obsidian.children.length).toBe(0)
    })

    test('a copy of the AI row was deleted: the row that is left starts with the human task', async () => {
      await remove(await pairIn('idle', { copy: true }))

      await obsidian.play(HUMAN)

      expect({ human: statesOf('human'), AI: statesOf('AI') }).toEqual({ human: ['running'], AI: ['running'] })
      expect(obsidian.children.length).toBe(1)
    })
  })

  const gone = { rows: [], log: [], timers: [] }

  test.each(states)('the human task is a routine, both are %s and the AI row is deleted: only its row of today goes too', async (state) => {
    const row = await pairIn(state, { routine: true })
    const { note } = sideNow('human')

    await remove(row)

    expect({ human: sideNow('human'), AI: sideNow('AI') }).toMatchObject({ human: { ...gone, note }, AI: gone })
    if (state === 'running') expect(obsidian.children[0].killed).toEqual(['SIGTERM'])
    await openTomorrow()
    expect({ human: statesOf('human'), AI: statesOf('AI') }).toEqual({ human: ['idle'], AI: ['idle'] })
  })

  describe.each([['a routine', true], ['not a routine', false]] as const)('the human task is %s', (_name, routine) => {
    test.each(states)('both are %s and the human row is deleted: the AI row of today goes too', async (state) => {
      await pairIn(state, { routine })
      const { note } = sideNow('AI')

      await remove(obsidian.row(HUMAN))

      expect({ human: sideNow('human'), AI: sideNow('AI') }).toMatchObject({ human: gone, AI: { ...gone, note } })
      expect(obsidian.vault.files.has(HUMAN)).toBe(routine)
      if (state === 'running') expect(obsidian.children[0].killed).toEqual(['SIGTERM'])
      await openTomorrow()
      expect(statesOf('AI')).toEqual(['idle'])
    })
  })

  test('the human row is deleted after its AI at work was made a task of its own: the AI still stops and goes too', async () => {
    await pairIn('running')
    const renamed = `${TASKS}/New write.md`
    await obsidian.vault.rename(HUMAN, renamed)
    const { isRoutine, ...note } = obsidian.vault.frontmatter(AI)
    expect(isRoutine).toBe(true)
    obsidian.vault.note(AI, note)
    await obsidian.views[0].reloadTasksAndRestore()
    expect(obsidian.states()).toEqual({ 'New write': 'running', Review: 'running' })

    await remove(obsidian.row(renamed))

    expect(obsidian.rows()).toEqual([])
    expect(obsidian.children[0].killed).toEqual(['SIGTERM'])
  })
})
