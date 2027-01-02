/**
 * Two rows dragged to another place one after the other, with the day read
 * again in between (LEV-863): the rows of the new list have no numbers until
 * they are drawn, and a row dropped among them would number all of them anew.
 * A drop is then either kept or answered with "wait", and never undoes the first.
 */
import * as obsidian from 'obsidian'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { DayState } from '@/types'
import { pass, SavedDays, SECOND, SLOW_LIST_MS, TODAY } from './dayChanges'
import { TASKS } from './noteEventsHarness'

const MOVED = 'a row moved down'
const STATE = 'TaskChute/Log/2026-12-state.json'
const WAIT = 'Still reading. Wait a moment before reordering'

/** When the second row is let go of, from the moment the day is asked for again. */
const TIMES = Array.from({ length: 30 }, (_, i) => i * 50)

describe.each([50, 400])('Rows dragged while the list is read again and a save takes %i ms', (ms) => {
  let days: SavedDays
  let notices: string[]

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 9, 30, 0) })
    notices = []
    jest.spyOn(obsidian, 'Notice').mockImplementation(((text: string) => {
      notices.push(text)
      return {}
    }) as never)
  })

  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  const rowOf = (view: TaskChuteView, name: string) => {
    const found = view.taskList.querySelector<HTMLElement>(`[data-task-path="${TASKS}/${name}.md"]`)
    if (!found) throw new Error(`${name} is not drawn`)
    return found
  }
  const pointer = (type: string, clientY: number) =>
    new PointerEvent(type, { bubbles: true, cancelable: true, clientX: 10, clientY, pointerId: 1, isPrimary: true })

  /** Takes hold of a row; the returned function lets it go just below the other one. */
  function grab(view: TaskChuteView, n: number): () => void {
    const grip = rowOf(view, `Moved ${n}`).querySelector<HTMLElement>('.drag-handle')
    const hitTest = jest.spyOn(document, 'elementFromPoint').mockImplementation(() => rowOf(view, `Passed ${n}`))
    grip?.dispatchEvent(pointer('pointerdown', 5))
    grip?.dispatchEvent(pointer('pointermove', 45))
    return () => {
      grip?.dispatchEvent(pointer('pointerup', 45))
      hitTest.mockRestore()
    }
  }

  function commentFromPhone(): void {
    const month = JSON.parse(days.vault.files.get(STATE)?.text ?? '') as { days: Record<string, DayState>; metadata: { lastUpdated: string } }
    month.days[TODAY].comments = [{ id: 'phone', at: 1, text: 'From the phone', updatedAt: 1 }]
    month.metadata.lastUpdated = new Date().toISOString()
    days.vault.write(STATE, JSON.stringify(month))
  }

  test.each([
    ['the day comes in from another device', 'let go at once', () => commentFromPhone()],
    ['the day comes in from another device', 'held since before', () => commentFromPhone()],
    ['the list is read again', 'let go at once', (view: TaskChuteView) => void view.reloadTasksAndRestore({ clearDayStateCache: 'none' })],
    ['the list is read again', 'held since before', (view: TaskChuteView) => void view.reloadTasksAndRestore({ clearDayStateCache: 'none' })],
  ])('keeps the first when %s, and the second, %s, or says to wait', async (_, held, readAgain) => {
    const wrong: string[] = []
    let kept = 0
    for (const at of TIMES) {
      days = new SavedDays()
      days.save = () => ({ ms })
      days.fill(MOVED, MOVED)
      const view = days.open()
      await pass(SLOW_LIST_MS)
      grab(view, 1)()
      await days.nextSave()
      await pass(ms / 4)
      notices = []
      readAgain(view)
      let letGo = held === 'let go at once' ? undefined : grab(view, 2)
      await pass(at)
      letGo ??= grab(view, 2)
      letGo()
      const told = notices.some((text) => text.startsWith(WAIT))
      await pass(4 * SECOND)
      days.arrive()
      await pass(3 * SECOND)
      const [one, two] = await days.places(view, MOVED, MOVED)
      if (!one.file || !one.reopened || !one.screen) wrong.push(`${at}: the first is lost`)
      if (!told && (!two.file || !two.reopened || !two.screen)) wrong.push(`${at}: the second is lost`)
      if (!told && two.file) kept += 1
      await days.end()
    }
    expect(wrong).toEqual([])
    // A row held since before waits for the new list, however long that takes.
    if (held === 'let go at once') expect(kept).toBeGreaterThan(TIMES.length / 4)
  })
})
