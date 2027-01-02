/** Orders of actions: drawn by a seed, or all of a few actions; and the shortest one that still breaks the same. */
import { ACTIONS, nameOf, type ActionName, type Step } from './chatTabsActions'
import { run, type Broken } from './chatTabsRules'

/** How often an action is drawn; 1 when it is not named, never when it is 0. */
const OFTEN: Partial<Record<ActionName, number>> = {
  write: 6,
  'tab:0': 5,
  'tab:1': 5,
  send: 5,
  now: 4,
  'now:twice': 3,
  'now:edit': 3,
  disk: 5,
  'row:a': 4,
  term: 4,
  yes: 4,
  put: 3,
  new: 3,
  reply: 3,
  'row:b': 2,
  'new:codex': 2,
  'new:course': 2,
  'x:0': 2,
  'x:1': 2,
  list: 2,
  sleep: 3,
  wait: 3,
  no: 3,
  'agent ends': 2,
  'program ends': 2,
  'card:list': 3,
  'card:go on': 2,
  middle: 4,
  'pane:other': 4,
  past: 3,
  'past:first': 4,
  resume: 0,
  // Only where a test asks for it: the orders of the seeds stay the same.
  back: 0,
}
/** Those the disk, or a timer that is saved, may answer late. */
const LATE: ReadonlySet<ActionName> = new Set(['row:a', 'row:b', 'new:course', 'send', 'now', 'now:twice', 'now:edit', 'yes', 'tab:0', 'tab:1', 'tab:2'])

const names = Object.keys(ACTIONS) as ActionName[]
const drawn = names.flatMap((name) => Array.from({ length: OFTEN[name] ?? 1 }, () => name))

/** Numbers from 0 to 1, the same ones for a seed (mulberry32). */
function dice(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

export function orderOf(seed: number): Step[] {
  const roll = dice(seed)
  return Array.from({ length: 5 + Math.floor(roll() * 11) }, (): Step => {
    const name = drawn[Math.floor(roll() * drawn.length)]
    const how = roll()
    return how < 0.15 ? `!${name}` : how < 0.5 && LATE.has(name) ? `~${name}` : name
  })
}

/**
 * Every order of `length` of the actions, after `first`. One in which a step
 * found nothing to press is as good as a shorter one: those that begin like it
 * are left out.
 */
export async function everyOrder(first: readonly Step[], actions: readonly Step[], length: number, look: (steps: Step[]) => Promise<number | undefined>): Promise<void> {
  const digits = Array.from({ length }, () => 0)
  for (;;) {
    const idle = await look([...first, ...digits.map((digit) => actions[digit])])
    let at = idle === undefined || idle < first.length ? length - 1 : idle - first.length
    digits.fill(0, at + 1)
    while (at >= 0 && digits[at] === actions.length - 1) {
      digits[at] = 0
      at -= 1
    }
    if (at < 0) return
    digits[at] += 1
  }
}

/** Without the steps, and the haste, it does not need to break. */
export async function shortest(steps: readonly Step[], key: string): Promise<Step[]> {
  let left = [...steps]
  const breaks = async (tried: Step[]): Promise<boolean> => (await run(tried)).broken.some((each: Broken) => each.key === key)
  for (let changed = true; changed; ) {
    changed = false
    for (let at = left.length - 1; at >= 0; at -= 1) {
      const without = left.filter((_, index) => index !== at)
      const plain = left.map((step, index) => (index === at ? nameOf(step) : step))
      for (const tried of [without, plain]) {
        if (tried.join() === left.join() || !(await breaks(tried))) continue
        left = tried
        changed = true
        break
      }
    }
  }
  return left
}
