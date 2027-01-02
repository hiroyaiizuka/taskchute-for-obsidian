/**
 * A change to the list while the day is read again and a note is still awaited
 * (LEV-863): because the list was asked for anew while another change is being
 * saved, or because the day came in from another device. None may be lost.
 */
import type { DayState } from '@/types'
import { changes, pass, SavedDays, SECOND, SLOW_LIST_MS, TODAY } from './dayChanges'

const STATE = 'TaskChute/Log/2026-12-state.json'
const kinds = ['a copy', 'a routine taken off the day', 'a row moved to another time of day', 'a comment']

describe.each([50, 400])('A change while the day is read again and a save takes %i ms', (ms) => {
  let days: SavedDays

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 9, 30, 0) })
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  async function open(first: string, second: string) {
    days = new SavedDays()
    days.save = () => ({ ms })
    days.fill(first, second)
    const view = days.open()
    await pass(SLOW_LIST_MS)
    return view
  }

  test.each(kinds)('keeps a copy, and %s made after the list was asked for again', async (kind) => {
    const lost: number[] = []
    for (let at = 0; at < 2 * ms; at += ms / 8) {
      const view = await open('a copy', kind)
      void changes['a copy'].make(view, 1)
      await days.nextSave()
      void view.reloadTasksAndRestore({ clearDayStateCache: 'none' })
      await pass(at)
      void changes[kind].make(view, 2)
      await pass(3 * SECOND)
      days.arrive()
      await pass(3 * SECOND)
      if (!days.isSaved('a copy', 1) || !days.isSaved(kind, 2)) lost.push(at)
      await days.end()
    }
    expect(lost).toEqual([])
  })

  test.each(kinds)('keeps %s made after the day came in from another device', async (kind) => {
    const lost: number[] = []
    for (let at = 900; at < 1500; at += 30) {
      const view = await open('a comment', kind)
      void changes['a comment'].make(view, 1)
      await pass(100)
      const month = JSON.parse(days.vault.files.get(STATE)?.text ?? '') as { days: Record<string, DayState> }
      month.days[TODAY].comments = [...month.days[TODAY].comments ?? [], { id: 'phone', at: 1, text: 'From the phone', updatedAt: 1 }]
      days.vault.write(STATE, JSON.stringify(month))
      await pass(at)
      void changes[kind].make(view, 2)
      await pass(3 * SECOND)
      days.arrive()
      await pass(3 * SECOND)
      if (!days.isSaved('a comment', 1) || !days.isSaved(kind, 2) || !changes[kind].isShown(view, 2)) lost.push(at)
      await days.end()
    }
    expect(lost).toEqual([])
  })

  test('shows another day at once though the list is waiting for a save', async () => {
    const view = await open('a copy', 'a comment')
    days.arrive()
    await pass(3 * SECOND)
    days.save = () => ({ ms: 60 * SECOND })
    void changes['a copy'].make(view, 1)
    await days.nextSave()
    void view.reloadTasksAndRestore({ clearDayStateCache: 'none' })
    await pass(100)
    days.show(view, '2026-12-17')
    await pass(300)
    expect(view.taskInstances).toEqual([])
    expect(view.taskList.querySelectorAll('.task-item')).toHaveLength(0)
    await pass(60 * SECOND)
    expect(days.isSaved('a copy', 1)).toBe(true)
    await days.end()
  })
})
