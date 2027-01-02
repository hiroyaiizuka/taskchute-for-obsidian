import type { DayState } from '@/types'
import { mergeDayComments } from './comments'
import {
  getDeletedInstanceKey,
  getHiddenRoutineKey,
  mergeDeletedInstances,
  mergeDuplicatedInstances,
  mergeHiddenRoutines,
  mergeRecipeProgress,
} from './conflictResolver'

type Copy = DayState['duplicatedInstances'][number]
/** Old files name a hidden note by its path alone. */
type Hidden = DayState['hiddenRoutines'][number] | string
/** A value with the time of its last change, which stays when the value is taken away. */
interface Timed<V> {
  value?: V
  meta?: { updatedAt: number }
}

const NOTHING_DELETED = {
  deletedInstanceIds: new Set<string>(),
  deletedPaths: new Set<string>(),
  deletedTaskIds: new Set<string>(),
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * The entries of `file` with what was changed in `here` since `base`.
 * `later` chooses when both sides changed the same one. What was taken away
 * here stays away, and what nobody touched here is as the file has it.
 */
function rebase<T>(
  [file, base, here]: Array<Map<string, T>>,
  later: (here: T, file: T) => T,
  isSame: (a: T, b: T | undefined) => boolean = same,
): Map<string, T> {
  const result = new Map(file)
  for (const key of base.keys()) if (!here.has(key)) result.delete(key)
  for (const [key, mine] of here) {
    const before = base.get(key)
    if (before !== undefined && isSame(mine, before)) continue
    const theirs = file.get(key)
    result.set(key, theirs === undefined || isSame(theirs, before) ? mine : later(mine, theirs))
  }
  return result
}

const keyed = <T>(items: T[] | undefined, keyOf: (item: T) => string) =>
  new Map((items ?? []).filter(Boolean).map((item) => [keyOf(item), item]))

const copyKey = (copy: Copy) => copy.instanceId || JSON.stringify(copy)
const hiddenKey = (entry: Hidden) => typeof entry === 'string' ? entry : getHiddenRoutineKey(entry)

function timed<V>(
  values: Record<string, V> | undefined,
  metas: Record<string, { updatedAt: number }> | undefined,
): Map<string, Timed<V>> {
  const keys = new Set([...Object.keys(values ?? {}), ...Object.keys(metas ?? {})])
  return new Map([...keys].map((key) => [key, { value: values?.[key], meta: metas?.[key] }]))
}

// Numbering a list anew gives every row a time, also those left where they were.
const isSameValue = <V>(a: Timed<V>, b: Timed<V> | undefined) => a.value === b?.value

const laterTimed = <V>(here: Timed<V>, file: Timed<V>): Timed<V> =>
  (file.meta?.updatedAt ?? 0) > (here.meta?.updatedAt ?? 0) ? file : here

/** A record of the entries that have a value, in place of none at all when it may be left out. */
function record<V>(entries: Array<[string, V | undefined]>): Record<string, V> {
  return Object.fromEntries(entries.filter((entry): entry is [string, V] => entry[1] !== undefined))
}

const orNone = <T extends object>(items: T): T | undefined => Object.keys(items).length > 0 ? items : undefined

/**
 * The day as the file has it, with what was changed here since `base`: the day
 * as it was last read from the file or written to it. So a change made while
 * an earlier one is being saved stays, and so does what another device wrote.
 */
export function rebaseDayState(file: DayState, base: DayState, here: DayState): DayState {
  const days = [file, base, here]
  const deleted = rebase(
    days.map((day) => keyed(day.deletedInstances, getDeletedInstanceKey)),
    (mine, theirs) => mergeDeletedInstances([mine], [theirs]).merged[0],
  )
  const hidden = rebase(
    days.map((day) => keyed<Hidden>(day.hiddenRoutines, hiddenKey)),
    (mine, theirs) => mergeHiddenRoutines([mine], [theirs]).merged[0],
  )
  const [fileCopies, baseCopies, hereCopies] = days.map((day) => keyed(day.duplicatedInstances, copyKey))
  // A copy taken away on another device does not come back because its slot was changed here.
  for (const key of baseCopies.keys()) if (!fileCopies.has(key)) hereCopies.delete(key)
  const copies = rebase(
    [fileCopies, baseCopies, hereCopies],
    (mine, theirs) => mergeDuplicatedInstances([mine], [theirs], NOTHING_DELETED).merged[0],
  )
  const comments = rebase(
    days.map((day) => keyed(day.comments, (comment) => comment.id)),
    (mine, theirs) => mergeDayComments([mine], [theirs]).merged[0],
  )
  const slots = [...rebase(days.map((day) => timed(day.slotOverrides, day.slotOverridesMeta)), laterTimed, isSameValue)]
  const orders = [...rebase(days.map((day) => timed(day.orders, day.ordersMeta)), laterTimed, isSameValue)]
  const progress = rebase(
    days.map((day) => new Map(Object.entries(day.recipeProgress ?? {}))),
    (mine, theirs) => mergeRecipeProgress({ it: mine }, { it: theirs }).merged.it,
  )
  return {
    hiddenRoutines: [...hidden.values()] as DayState['hiddenRoutines'],
    // The same note may be known by its path on one side and by its id on the other.
    deletedInstances: mergeDeletedInstances([...deleted.values()], []).merged,
    duplicatedInstances: [...copies.values()],
    slotOverrides: record(slots.map(([key, { value }]) => [key, value])),
    slotOverridesMeta: orNone(record(slots.map(([key, { meta }]) => [key, meta]))) as DayState['slotOverridesMeta'],
    orders: record(orders.map(([key, { value }]) => [key, value])),
    ordersMeta: orNone(record(orders.map(([key, { meta }]) => [key, meta]))) as DayState['ordersMeta'],
    recipeProgress: orNone(Object.fromEntries(progress)),
    comments: comments.size > 0 ? [...comments.values()] : undefined,
  }
}
