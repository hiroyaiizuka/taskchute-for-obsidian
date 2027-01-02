/**
 * Two changes to the list, the second made while the first is being saved
 * (LEV-863), when that save fails or hangs, or when another day, another list
 * or nothing is on the screen by the time it ends: both stay.
 */
import { changes, everywhere, inFile, pairsOf, pass, SavedDays, SECOND, SLOW_LIST_MS, TODAY } from './dayChanges'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'

const SAVE_MS = 200
const pairs = pairsOf([
  'a copy', 'a routine taken off the day', 'a task deleted for good', 'a row moved down', 'a row moved to another time of day',
])

describe('Two changes to the list, the second while the first is saved', () => {
  let days: SavedDays

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 9, 30, 0) })
    days = new SavedDays()
  })

  afterEach(async () => {
    await days.end()
    jest.useRealTimers()
  })

  /** Both changes, made to a list that waits for a note. */
  async function changeTwice(first: string, second: string): Promise<TaskChuteView> {
    days.fill(first, second)
    const view = days.open()
    await pass(SLOW_LIST_MS)
    void changes[first].make(view, 1)
    await days.nextSave()
    await pass(SAVE_MS / 4)
    void changes[second].make(view, 2)
    return view
  }

  test.each(pairs)('keeps $first and $second when the first save fails', async ({ first, second }) => {
    // The save of the whole month, and the one of the day tried in its place.
    days.save = () => ({ ms: SAVE_MS, fails: days.saves <= 2 })
    const view = await changeTwice(first, second)
    await pass(3 * SECOND)
    days.arrive()
    await pass(3 * SECOND)
    expect(await days.places(view, first, second)).toEqual([everywhere, everywhere])
  })

  test.each(pairs)('keeps $first and $second when another day is looked at meanwhile', async ({ first, second }) => {
    const view = await changeTwice(first, second)
    await pass(SAVE_MS / 4)
    days.show(view, '2026-12-17')
    await pass(3 * SECOND)
    days.arrive()
    days.show(view, TODAY)
    await pass(3 * SECOND)
    expect(await days.places(view, first, second)).toEqual([everywhere, everywhere])
  })

  test.each(pairs)('keeps $first and $second when the list is closed meanwhile', async ({ first, second }) => {
    const view = await changeTwice(first, second)
    await pass(SAVE_MS / 4)
    await days.close(view)
    await pass(3 * SECOND)
    days.arrive()
    expect(await days.places(null, first, second)).toEqual([inFile, inFile])
  })

  // The list is then read from a file that does not have the first change yet.
  test.each(pairs)('keeps $first and $second when the list is read again before a save that hangs has ended', async ({ first, second }) => {
    days.fill(first, second)
    days.arrive()
    const view = days.open()
    await pass(2 * SECOND)
    days.save = () => ({ ms: days.saves === 1 ? 6 * SECOND : SAVE_MS })
    days.saves = 0
    void changes[first].make(view, 1)
    await days.nextSave()
    days.show(view, TODAY, 'all')
    await pass(4 * SECOND)
    void changes[second].make(view, 2)
    await pass(8 * SECOND)
    const [one, two] = await days.places(view, first, second)
    expect([one, two]).toEqual([{ ...everywhere, screen: one.screen }, everywhere])
  })

  test.each(pairs)('keeps $first in one list and $second in another', async ({ first, second }) => {
    days.fill(first, second)
    const [one, other] = [days.open(), days.open()]
    await pass(SLOW_LIST_MS)
    void changes[first].make(one, 1)
    await days.nextSave()
    await pass(SAVE_MS / 4)
    void changes[second].make(other, 2)
    await pass(3 * SECOND)
    days.arrive()
    await pass(3 * SECOND)
    expect(await days.places(null, first, second)).toEqual([inFile, inFile])
  })

  test.each(pairs.flatMap((pair) => [
    { ...pair, where: 'the next day', dates: ['2026-12-16', '2026-12-17'] as [string, string] },
    { ...pair, where: 'the next month', dates: ['2026-12-31', '2027-01-01'] as [string, string] },
  ]))('keeps $first, and $second made on $where', async ({ first, second, dates }) => {
    days.fill(first, second, dates)
    const view = days.open(dates[0])
    await pass(SLOW_LIST_MS)
    void changes[first].make(view, 1)
    await days.nextSave()
    days.show(view, dates[1])
    await pass(SAVE_MS * 3)
    void changes[second].make(view, 2)
    await pass(3 * SECOND)
    expect([days.isSaved(first, 1, dates[0]), days.isSaved(second, 2, dates[1])]).toEqual([true, true])
  })
})
