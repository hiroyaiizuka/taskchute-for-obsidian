/**
 * Two changes to the list while it is still read, the second made while the
 * first is being saved (LEV-863): both stay on the screen, in memory, in the
 * file, and after the list is opened again.
 */
import { changes, everywhere, pairsOf, pass, SavedDays, SECOND, SLOW_LIST_MS } from './dayChanges'

const kinds = Object.keys(changes)
// A start is not saved with the day, so no save of the day begins with it.
const pairs = pairsOf(kinds.filter((kind) => kind !== 'a start'), kinds)

describe.each([50, 400])('A change to the list while another is saved, which takes %i ms', (ms) => {
  let days: SavedDays

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 9, 30, 0) })
    days = new SavedDays()
    days.save = () => ({ ms })
  })

  afterEach(async () => {
    await days.end()
    jest.useRealTimers()
  })

  test.each(pairs)('keeps $first and $second', async ({ first, second }) => {
    days.fill(first, second)
    const view = days.open()
    await pass(SLOW_LIST_MS)
    void changes[first].make(view, 1)
    await days.nextSave()
    await pass(ms / 4)
    void changes[second].make(view, 2)
    await pass(3 * SECOND)
    days.arrive()
    await pass(3 * SECOND)
    expect(await days.places(view, first, second)).toEqual([everywhere, everywhere])
  })
})
