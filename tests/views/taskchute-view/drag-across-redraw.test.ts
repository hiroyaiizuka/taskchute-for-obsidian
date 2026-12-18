/**
 * A row being dragged when the list is drawn again, as a synced day state, tco,
 * the slot boundary or a changed task note draw it (LEV-627), ends that drag
 * without dropping it. Wherever the press is let go afterwards, nothing moves
 * and the next drag works (LEV-634). Closing the view ends it the same way.
 *
 * jsdom has no pointer capture. Once the grip that held the pointer is gone
 * from the page, the release goes to whatever is under the pointer, so each
 * release here is sent to that element.
 */
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { closeView, drawnRows, NoteVault, openView, TASKS, todayKey } from './noteEventsHarness'

const SETTLE_MS = 500
const ORDER = ['Write report', 'Call the bank', 'Buy stamps']

type Pointer = { pointerId: number; pointerType: 'mouse' | 'touch' }
const MOUSE: Pointer = { pointerId: 1, pointerType: 'mouse' }

function pointer(type: string, clientY: number, { pointerId, pointerType }: Pointer): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: 10,
    clientY,
    pointerId,
    pointerType,
    isPrimary: true,
  })
}

const names = (view: TaskChuteView) => drawnRows(view).map((drawn) => drawn.name)
const ghosts = () => document.querySelectorAll('.task-item-drag-ghost').length
const faded = (view: TaskChuteView) => view.taskList.querySelectorAll('.task-item.dragging').length

function rowEl(view: TaskChuteView, name: string): HTMLElement {
  const found = view.taskList.querySelector<HTMLElement>(`[data-task-path="${TASKS}/${name}.md"]`)
  if (!found) throw new Error(`${name} is not drawn`)
  return found
}

function gripOf(view: TaskChuteView, name: string): HTMLElement {
  const found = rowEl(view, name).querySelector<HTMLElement>('.drag-handle')
  if (!found) throw new Error(`${name} has no grip`)
  return found
}

/** Presses the grip of `name` and moves the pointer over `over`. */
function grab(view: TaskChuteView, name: string, over: string, who: Pointer = MOUSE): HTMLElement {
  const grip = gripOf(view, name)
  jest.spyOn(document, 'elementFromPoint').mockReturnValue(rowEl(view, over))
  grip.dispatchEvent(pointer('pointerdown', 5, who))
  grip.dispatchEvent(pointer('pointermove', 45, who))
  return grip
}

/** Lets go over `target`, the element under the pointer. */
function release(target: Element, who: Pointer = MOUSE): void {
  jest.spyOn(document, 'elementFromPoint').mockReturnValue(target)
  target.dispatchEvent(pointer('pointerup', 45, who))
}

function slotHeader(view: TaskChuteView): HTMLElement {
  const found = view.taskList.querySelector<HTMLElement>('.time-slot-header')
  if (!found) throw new Error('no slot header')
  return found
}

function task(more: Record<string, unknown> = {}): Record<string, unknown> {
  return { tags: ['task'], target_date: todayKey(), ...more }
}

describe('A row dragged while the list is drawn again (LEV-634)', () => {
  let vault: NoteVault
  let view: TaskChuteView | null

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 7, 0, 0) })
    vault = new NoteVault()
    view = null
  })

  afterEach(async () => {
    jest.restoreAllMocks()
    document.querySelectorAll('.task-item-drag-ghost').forEach((ghost) => ghost.remove())
    if (view) await closeView(view)
    jest.useRealTimers()
  })

  async function open(): Promise<TaskChuteView> {
    vault.note(`${TASKS}/Write report.md`, task({ scheduled_time: '09:00' }))
    vault.note(`${TASKS}/Call the bank.md`, task({ scheduled_time: '09:10' }))
    vault.note(`${TASKS}/Buy stamps.md`, task({ scheduled_time: '09:20' }))
    view = await openView(vault)
    await view.saveTaskOrders()
    await jest.advanceTimersByTimeAsync(SETTLE_MS * 2)
    expect(names(view)).toEqual(ORDER)
    return view
  }

  /** A full drag of Buy stamps onto the lower half of Write report, by mouse or by finger. */
  async function dragBuyStampsBelowWriteReport(view: TaskChuteView, who: Pointer = MOUSE): Promise<void> {
    const grip = grab(view, 'Buy stamps', 'Write report', who)
    expect(ghosts()).toBe(1)
    expect(rowEl(view, 'Buy stamps').classList.contains('dragging')).toBe(true)
    const expected = names(view).filter((name) => name !== 'Buy stamps')
    expected.splice(expected.indexOf('Write report') + 1, 0, 'Buy stamps')
    grip.dispatchEvent(pointer('pointerup', 45, who))
    jest.restoreAllMocks()
    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    expect(ghosts()).toBe(0)
    expect(names(view)).toEqual(expected)
  }

  const redraws: Array<[string, (view: TaskChuteView) => Promise<void>]> = [
    [
      'the list drawn again',
      async (view) => {
        view.renderTaskList()
      },
    ],
    [
      'a day state synced from another device',
      async () => {
        const [statePath, state] = [...vault.files].find(([name]) => name.endsWith('-state.json')) ?? []
        if (!statePath || !state) throw new Error('no day state file')
        vault.write(statePath, `${JSON.stringify(JSON.parse(state.text), null, 1)}\n`)
        await jest.advanceTimersByTimeAsync(SETTLE_MS * 4)
      },
    ],
  ]

  describe.each(redraws)('%s mid-drag', (_, redraw) => {
    test('then let go over a slot header: nothing moves, and the next drag works', async () => {
      const view = await open()
      const grip = grab(view, 'Buy stamps', 'Write report')

      await redraw(view)
      expect(view.taskList.contains(grip)).toBe(false)
      release(slotHeader(view))
      await jest.advanceTimersByTimeAsync(SETTLE_MS)

      expect(ghosts()).toBe(0)
      expect(faded(view)).toBe(0)
      expect(names(view)).toEqual(ORDER)
      await dragBuyStampsBelowWriteReport(view)
    })

    test('then let go over the empty part of the list: nothing moves, and the next drag works', async () => {
      const view = await open()
      const grip = grab(view, 'Buy stamps', 'Write report')

      await redraw(view)
      expect(view.taskList.contains(grip)).toBe(false)
      release(view.taskList)
      await jest.advanceTimersByTimeAsync(SETTLE_MS)

      expect(ghosts()).toBe(0)
      expect(faded(view)).toBe(0)
      expect(names(view)).toEqual(ORDER)
      await dragBuyStampsBelowWriteReport(view)
    })

    test('then let go over another row: the row that was dragged is not dropped there', async () => {
      const view = await open()
      const grip = grab(view, 'Buy stamps', 'Write report')

      await redraw(view)
      expect(view.taskList.contains(grip)).toBe(false)
      release(rowEl(view, 'Call the bank'))
      await jest.advanceTimersByTimeAsync(SETTLE_MS)

      expect(ghosts()).toBe(0)
      expect(names(view)).toEqual(ORDER)
      await dragBuyStampsBelowWriteReport(view)
    })

    test('then a later press let go over a row moves nothing', async () => {
      const view = await open()
      grab(view, 'Buy stamps', 'Write report')

      await redraw(view)
      release(slotHeader(view))
      release(rowEl(view, 'Buy stamps'))
      await jest.advanceTimersByTimeAsync(SETTLE_MS)

      expect(ghosts()).toBe(0)
      expect(names(view)).toEqual(ORDER)
    })

    test('pressed but not yet moved, then moved and let go over a slot header: nothing moves, and the next drag works', async () => {
      const view = await open()
      jest.spyOn(document, 'elementFromPoint').mockReturnValue(rowEl(view, 'Write report'))
      gripOf(view, 'Buy stamps').dispatchEvent(pointer('pointerdown', 5, MOUSE))

      await redraw(view)
      gripOf(view, 'Buy stamps').dispatchEvent(pointer('pointermove', 45, MOUSE))
      release(slotHeader(view))
      await jest.advanceTimersByTimeAsync(SETTLE_MS)

      expect(ghosts()).toBe(0)
      expect(faded(view)).toBe(0)
      expect(names(view)).toEqual(ORDER)
      await dragBuyStampsBelowWriteReport(view)
    })

    test('by finger, then lifted over a slot header: nothing moves, and the next drag by finger works', async () => {
      const view = await open()
      const finger = { pointerId: 11, pointerType: 'touch' } as const
      const grip = grab(view, 'Buy stamps', 'Write report', finger)

      await redraw(view)
      expect(view.taskList.contains(grip)).toBe(false)
      release(slotHeader(view), finger)
      await jest.advanceTimersByTimeAsync(SETTLE_MS)

      expect(ghosts()).toBe(0)
      expect(faded(view)).toBe(0)
      expect(names(view)).toEqual(ORDER)
      await dragBuyStampsBelowWriteReport(view, { pointerId: 12, pointerType: 'touch' })
    })
  })

  /** Starts a drag while a newly arrived note is read in, and lets the read finish under it. */
  async function dragWhileNoteIsReadIn(view: TaskChuteView): Promise<() => void> {
    const load = view.loadTasks.bind(view)
    let finishLoading: () => void = () => undefined
    view.loadTasks = async (options) => {
      await new Promise<void>((resolve) => {
        finishLoading = resolve
      })
      await load(options)
    }
    vault.note(`${TASKS}/Late arrival.md`, task({ scheduled_time: '13:00' }))
    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    const grip = grab(view, 'Buy stamps', 'Write report')

    finishLoading()
    await jest.advanceTimersByTimeAsync(100)
    expect(view.taskList.contains(grip)).toBe(false)
    release(slotHeader(view))
    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    return () => {
      view.loadTasks = load
    }
  }

  test('a drag begun while a changed task note is read in ends when the list is drawn with that note', async () => {
    const view = await open()
    const restoreLoading = await dragWhileNoteIsReadIn(view)

    expect(ghosts()).toBe(0)
    expect(faded(view)).toBe(0)
    expect(names(view)).toEqual([...ORDER, 'Late arrival'])
    restoreLoading()
    await dragBuyStampsBelowWriteReport(view)
  })

  test('once a drag begun while a note is read in has ended, the next changed note is drawn without another drag', async () => {
    const view = await open()
    const restoreLoading = await dragWhileNoteIsReadIn(view)
    restoreLoading()

    vault.note(`${TASKS}/Later still.md`, task({ scheduled_time: '14:00' }))
    await jest.advanceTimersByTimeAsync(SETTLE_MS * 2)

    expect(view.taskListRenderer.dragging).toBe(false)
    expect(names(view)).toEqual([...ORDER, 'Late arrival', 'Later still'])
  })

  test('closing the view mid-drag takes the dragged row off the page and ends the drag', async () => {
    const closed = await open()
    grab(closed, 'Buy stamps', 'Write report')
    expect(ghosts()).toBe(1)

    await closeView(closed)
    view = null

    expect(ghosts()).toBe(0)
    expect(faded(closed)).toBe(0)
    expect(closed.taskListRenderer.dragging).toBe(false)
  })
})
