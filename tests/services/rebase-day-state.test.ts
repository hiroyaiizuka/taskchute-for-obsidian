/**
 * What stays of a day when it was changed here while it was being saved
 * (LEV-863): `base` is the day as it was saved, `here` as it is now, and
 * `file` as the file has it, with what another device wrote.
 */
import { rebaseDayState } from '@/services/dayState/rebaseDayState'
import type { DayState } from '@/types'

const day = (more: Partial<DayState> = {}): DayState => ({
  hiddenRoutines: [], deletedInstances: [], duplicatedInstances: [], slotOverrides: {}, orders: {}, ...more,
})
const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown

/** One entry of each list of a day, as it was at a time. */
const kinds: Record<string, { at(time: number): Partial<DayState>; none: Partial<DayState> }> = {
  'a deletion': {
    at: (time) => ({ deletedInstances: [{ taskId: 'tc-1', path: 'A.md', deletionType: 'permanent', deletedAt: time }] }),
    none: { deletedInstances: [] },
  },
  'a hidden routine': {
    at: (time) => ({ hiddenRoutines: [{ path: 'A.md', instanceId: null, hiddenAt: time }] }),
    none: { hiddenRoutines: [] },
  },
  'a copy': {
    at: (time) => ({
      duplicatedInstances: [{ instanceId: 'copy-1', originalPath: 'A.md', slotKey: `slot ${time}`, changedAt: { slotKey: time } }],
    }),
    none: { duplicatedInstances: [] },
  },
  'a time of day': {
    at: (time) => ({ slotOverrides: { 'tc-1': `slot ${time}` }, slotOverridesMeta: { 'tc-1': { slotKey: `slot ${time}`, updatedAt: time } } }),
    none: { slotOverrides: {} },
  },
  'a place in the list': {
    at: (time) => ({ orders: { 'tc-1::none': time }, ordersMeta: { 'tc-1::none': { order: time, updatedAt: time } } }),
    none: { orders: {} },
  },
  'a comment': {
    at: (time) => ({ comments: [{ id: 'c-1', at: 1, text: `said at ${time}`, updatedAt: time }] }),
    none: {},
  },
  'the steps of a recipe': {
    at: (time) => ({
      recipeProgress: {
        'i::r': {
          recipePath: 'r', checkedStepIds: [`step ${time}`], stepsUpdatedAt: time, checkedQualityCheckIds: [], qualityChecksUpdatedAt: time, updatedAt: time,
        },
      },
    }),
    none: {},
  },
}

describe.each(Object.entries(kinds))('A day changed while it is saved: %s', (_, { at, none }) => {
  const kept = (file: Partial<DayState>, base: Partial<DayState>, here: Partial<DayState>) =>
    plain(rebaseDayState(day(file), day(base), day(here)))
  const of = (time: number) => plain(day(at(time)))
  const nothing = plain(day(none))

  test.each([
    ['added here', none, none, at(2), of(2)],
    ['added here and already in the file', at(2), none, at(2), of(2)],
    ['added on another device', at(2), none, none, of(2)],
    ['added on both, later here', at(2), none, at(3), of(3)],
    ['added on both, later on another device', at(3), none, at(2), of(3)],
    ['changed here', at(1), at(1), at(2), of(2)],
    ['changed on another device', at(2), at(1), at(1), of(2)],
    ['changed on both, later here', at(2), at(1), at(3), of(3)],
    ['changed on both, later on another device', at(3), at(1), at(2), of(3)],
    ['taken away here', at(1), at(1), none, nothing],
    ['taken away here, changed on another device', at(2), at(1), none, nothing],
    ['taken away on another device', none, at(1), at(1), nothing],
    ['touched by nobody', at(1), at(1), at(1), of(1)],
  ])('%s', (_case, file, base, here, expected) => {
    expect(kept(file, base, here)).toEqual(expected)
  })
})

describe('A day changed while it is saved', () => {
  const copy = { instanceId: 'copy-1', originalPath: 'A.md', slotKey: 'none' }

  test('does not bring back a copy taken away on another device, though its time of day was changed here', () => {
    const moved = { ...copy, slotKey: '8:00-12:00' }
    expect(rebaseDayState(day(), day({ duplicatedInstances: [copy] }), day({ duplicatedInstances: [moved] })).duplicatedInstances).toEqual([])
  })

  test('has one deletion of a note known by its path in the file and by its id here', () => {
    const deleted = { path: 'A.md', deletionType: 'permanent' as const, deletedAt: 5 }
    const { deletedInstances } = rebaseDayState(
      day({ deletedInstances: [deleted] }), day(), day({ deletedInstances: [{ ...deleted, taskId: 'tc-1' }] }))
    expect(deletedInstances).toEqual([expect.objectContaining({ path: 'A.md', taskId: 'tc-1', deletedAt: 5 })])
  })

  test('takes the places another device gave, for the rows that were only given a time here', () => {
    const orders = (first: number, updatedAt?: number): Partial<DayState> => ({
      orders: { 'tc-1::none': first, 'tc-2::none': 200 },
      ...(updatedAt ? { ordersMeta: { 'tc-1::none': { order: first, updatedAt }, 'tc-2::none': { order: 200, updatedAt } } } : {}),
    })
    expect(rebaseDayState(day(orders(300, 5)), day(orders(100)), day(orders(100, 9))).orders['tc-1::none']).toBe(300)
  })
})
