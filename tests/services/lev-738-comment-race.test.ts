// Throwaway (ci/lev-738-comment-race only): which orders of save and reading again drop a comment.
import { TFile } from 'obsidian'
import DayStatePersistenceService from '@/services/DayStatePersistenceService'
import DayStateStoreService from '@/services/DayStateStoreService'
import type { DayState, TaskChutePluginLike } from '@/types'

const DAY = '2026-10-02'
const PATH = 'LOGS/2026-10-state.json'

function setup(initial?: string) {
  const store = new Map<string, string>()
  if (initial) store.set(PATH, initial)
  const file = (path: string) => {
    const f = new TFile()
    f.path = path
    return f
  }
  const held: Array<() => void> = []
  let hold = false
  const land = async (path: string, content: string) => {
    if (hold) await new Promise<void>((resolve) => { held.push(resolve) })
    store.set(path, content)
  }
  const vault = {
    getAbstractFileByPath: (path: string) => (store.has(path) ? file(path) : null),
    read: async (f: TFile) => store.get(f.path) ?? '',
    create: async (path: string, content: string) => {
      await land(path, content)
      return file(path)
    },
    modify: async (f: TFile, content: string) => land(f.path, content),
  }
  const plugin = {
    app: { vault },
    settings: {},
    pathManager: { getLogDataPath: () => 'LOGS', ensureFolderExists: async () => undefined },
  } as unknown as TaskChutePluginLike
  const days = new DayStateStoreService({
    dayStateService: new DayStatePersistenceService(plugin),
    getCurrentDateString: () => DAY,
    parseDateString: (key) => {
      const [y, m, d] = key.split('-').map(Number)
      return new Date(y, m - 1, d)
    },
  })
  const savedDay = (): Partial<DayState> => {
    const raw = store.get(PATH)
    return raw ? (JSON.parse(raw) as { days: Record<string, DayState> }).days[DAY] ?? {} : {}
  }
  return {
    days,
    look: () => ({
      shown: days.getComments({ dateKey: DAY }).map((c) => c.text),
      saved: (savedDay().comments ?? []).map((c) => c.text),
      savedRecipe: Object.keys(savedDay().recipeProgress ?? {}),
    }),
    saveSomethingElse: () => days.setRecipeProgress('x', { recipePath: 'r', checkedStepIds: [], updatedAt: 1 }, DAY),
    slow: () => { hold = true },
    release: () => {
      hold = false
      held.splice(0).forEach((go) => go())
    },
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5))
const month = JSON.stringify({ days: { [DAY]: { orders: { a: 1 } } }, metadata: { version: '1.0', lastUpdated: '2026-10-01T00:00:00.000Z' } })
const report = (name: string, value: unknown) => process.stdout.write(`LEV738 jest ${name} ${JSON.stringify(value)}\n`)

describe.each([['no month file yet', undefined], ['month file exists', month]])('%s', (name, initial) => {
  test('way 1: the list is read again while the comment is being written', async () => {
    const t = setup(initial)
    t.slow()
    await t.days.addCommentTo(DAY, { text: 'hello' })
    await tick()
    const atFirst = t.look().shown
    t.days.clear()
    await t.days.ensure(DAY)
    t.release()
    await tick()
    const afterReading = t.look()
    t.saveSomethingElse()
    await tick()
    report(`way 1, ${name}`, { atFirst, afterReading, afterAnotherSave: t.look() })
  })

  test('way 2: the comment waits behind another save, and the list is read again', async () => {
    const t = setup(initial)
    await t.days.ensure(DAY)
    t.slow()
    t.saveSomethingElse()
    await tick()
    await t.days.addCommentTo(DAY, { text: 'hello' })
    const atFirst = t.look().shown
    t.days.clear(DAY)
    await t.days.ensure(DAY)
    t.release()
    await tick()
    report(`way 2, ${name}`, { atFirst, after: t.look() })
  })

  test('way 3: a comment written while the end of a load is being saved', async () => {
    const t = setup(initial)
    t.days.beginWriteBarrier()
    await t.days.ensure(DAY)
    t.saveSomethingElse()
    t.slow()
    const end = t.days.endWriteBarrier()
    await tick()
    await t.days.addCommentTo(DAY, { text: 'hello' })
    const atFirst = t.look().shown
    t.release()
    await end
    await tick()
    report(`way 3, ${name}`, { atFirst, after: t.look() })
  })

  test('control: the same saves with no reading in between', async () => {
    const t = setup(initial)
    await t.days.ensure(DAY)
    t.slow()
    t.saveSomethingElse()
    await tick()
    await t.days.addCommentTo(DAY, { text: 'hello' })
    t.release()
    await tick()
    const after = t.look()
    report(`control, ${name}`, after)
    expect(after).toEqual({ shown: ['hello'], saved: ['hello'], savedRecipe: ['x'] })
  })
})
