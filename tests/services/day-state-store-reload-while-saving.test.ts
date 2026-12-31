/**
 * A comment just written stays on screen and in the file when the day is read
 * again while a save of its month is still under way (LEV-738).
 */
import { TFile } from 'obsidian'
import DayStatePersistenceService from '@/services/DayStatePersistenceService'
import DayStateStoreService from '@/services/DayStateStoreService'
import type { DayState, TaskChutePluginLike } from '@/types'

const DAY = '2026-10-02'
const OTHER_DAY = '2026-10-03'
const MONTH = 'LOGS/2026-10-state.json'

/** The real store and persistence over a vault whose writes wait while `hold` is on. */
function setup(initial?: Record<string, Partial<DayState>>) {
  const files = new Map<string, string>()
  if (initial) {
    files.set(MONTH, JSON.stringify({ days: initial, metadata: { version: '1.0', lastUpdated: '2026-10-01T00:00:00.000Z' } }))
  }
  const file = (path: string) => Object.assign(new TFile(), { path })
  const waiting: Array<(error?: Error) => void> = []
  let hold = false
  const land = async (path: string, content: string) => {
    if (hold) {
      await new Promise<void>((resolve, reject) => {
        waiting.push((error) => (error ? reject(error) : resolve()))
      })
    }
    files.set(path, content)
  }
  const vault = {
    getAbstractFileByPath: (path: string) => (files.has(path) ? file(path) : null),
    read: async ({ path }: TFile) => files.get(path) ?? '',
    create: async (path: string, content: string) => {
      await land(path, content)
      return file(path)
    },
    modify: async ({ path }: TFile, content: string) => land(path, content),
  }
  const store = new DayStateStoreService({
    dayStateService: new DayStatePersistenceService({
      app: { vault },
      settings: {},
      pathManager: { getLogDataPath: () => 'LOGS', ensureFolderExists: async () => undefined },
    } as unknown as TaskChutePluginLike),
    getCurrentDateString: () => DAY,
    parseDateString: (key) => {
      const [year, month, day] = key.split('-').map(Number)
      return new Date(year, month - 1, day)
    },
  })
  const letGo = (error?: Error) => {
    hold = false
    waiting.splice(0).forEach((go) => go(error))
  }
  return {
    store,
    shown: () => store.getComments({ dateKey: DAY }).map(({ text }) => text).sort(),
    saved: () => {
      const month = JSON.parse(files.get(MONTH) ?? '{"days":{}}') as { days: Record<string, Partial<DayState>> }
      return (month.days[DAY]?.comments ?? []).filter((c) => c.deletedAt === undefined).map(({ text }) => text).sort()
    },
    saveSomethingElse: (day = DAY) =>
      store.setRecipeProgress('recipe', { recipePath: 'Recipe.md', checkedStepIds: [], updatedAt: 1 }, day),
    holdWrites: () => { hold = true },
    finishWrites: () => letGo(),
    failWrites: () => letGo(new Error('disk full')),
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
const stored = { comments: [{ id: 'stored', at: 1, text: 'stored', updatedAt: 1 }] }

describe.each([
  ['the first save of the month', undefined, []],
  ['a month already saved', { [DAY]: stored }, ['stored']],
])('Reading a day again while it is saved: %s', (_name, initial, before) => {
  const withStored = (...texts: string[]) => [...before, ...texts].sort()

  test('a comment still being written stays, also through the next save', async () => {
    const t = setup(initial)
    t.holdWrites()
    await t.store.addCommentTo(DAY, { text: 'mine' })
    await settle()
    t.store.clear()
    const reading = t.store.ensure(DAY)
    await settle()
    t.finishWrites()
    await reading
    expect(t.shown()).toEqual(withStored('mine'))

    t.saveSomethingElse()
    await settle()
    expect(t.shown()).toEqual(withStored('mine'))
    expect(t.saved()).toEqual(withStored('mine'))
  })

  test('a comment waiting behind another save stays', async () => {
    const t = setup(initial)
    await t.store.ensure(DAY)
    t.holdWrites()
    t.saveSomethingElse()
    await settle()
    await t.store.addCommentTo(DAY, { text: 'mine' })
    t.store.clear(DAY)
    const reading = t.store.ensure(DAY)
    await settle()
    t.finishWrites()
    await reading
    await settle()

    expect(t.shown()).toEqual(withStored('mine'))
    expect(t.saved()).toEqual(withStored('mine'))
  })

  test('a comment written while the changes kept back by a load are saved stays', async () => {
    const t = setup(initial)
    t.store.beginWriteBarrier()
    await t.store.ensure(DAY)
    t.saveSomethingElse()
    t.holdWrites()
    const flushed = t.store.endWriteBarrier()
    await settle()
    await t.store.addCommentTo(DAY, { text: 'mine' })
    t.finishWrites()
    await flushed
    expect(t.shown()).toEqual(withStored('mine'))

    await settle()
    expect(t.shown()).toEqual(withStored('mine'))
    expect(t.saved()).toEqual(withStored('mine'))
  })

  test('a comment stays when the day is dropped a second time during the wait', async () => {
    const t = setup(initial)
    t.holdWrites()
    await t.store.addCommentTo(DAY, { text: 'mine' })
    await settle()
    t.store.clear()
    const reading = t.store.ensure(DAY)
    await settle()
    t.store.clear()
    t.finishWrites()

    expect(await reading).toBe(t.store.snapshot(DAY))
    expect(t.shown()).toEqual(withStored('mine'))
  })

  test('with no save under way, reading again shows the file', async () => {
    const t = setup(initial)
    await t.store.addCommentTo(DAY, { text: 'mine' })
    await settle()
    t.store.clear()
    await t.store.ensure(DAY)

    expect(t.shown()).toEqual(withStored('mine'))
    expect(t.saved()).toEqual(withStored('mine'))
  })
})

describe('Reading a day again when a save goes wrong', () => {
  test('a comment rewritten or deleted while the changes kept back by a load are saved stays that way', async () => {
    const t = setup({ [DAY]: { comments: [...stored.comments, { id: 'gone', at: 2, text: 'gone', updatedAt: 2 }] } })
    t.store.beginWriteBarrier()
    await t.store.ensure(DAY)
    t.saveSomethingElse()
    t.holdWrites()
    const flushed = t.store.endWriteBarrier()
    await settle()
    t.store.updateComment('stored', 'rewritten', DAY)
    t.store.deleteComment('gone', DAY)
    t.finishWrites()
    await flushed
    await settle()

    expect(t.shown()).toEqual(['rewritten'])
    expect(t.saved()).toEqual(['rewritten'])
  })

  test('after a save that failed, the day is read and comments can be written', async () => {
    const t = setup({ [DAY]: stored })
    await t.store.ensure(DAY)
    t.holdWrites()
    const failing = t.store.persist(DAY)
    t.store.getStateFor(DAY).hiddenRoutines.push({ path: 'Walk.md', instanceId: null })
    await settle()
    t.store.clear()
    const reading = t.store.ensure(DAY)
    t.failWrites()
    await expect(failing).rejects.toThrow('disk full')
    await reading
    expect(t.shown()).toEqual(['stored'])

    await t.store.addCommentTo(DAY, { text: 'mine' })
    await settle()
    expect(t.saved()).toEqual(['mine', 'stored'])
  })

  describe('a save that never ends', () => {
    beforeEach(() => jest.useFakeTimers())
    afterEach(() => jest.useRealTimers())

    test('holds up the reading of its month for a few seconds at most, and a day in hand not at all', async () => {
      const t = setup({ [DAY]: stored })
      await t.store.ensure(OTHER_DAY)
      t.holdWrites()
      t.saveSomethingElse(OTHER_DAY)
      await jest.advanceTimersByTimeAsync(5)

      const inHand = jest.fn()
      void t.store.ensure(OTHER_DAY).then(inHand)
      const read = jest.fn()
      void t.store.ensure(DAY).then(read)
      await jest.advanceTimersByTimeAsync(0)
      expect(inHand).toHaveBeenCalled()

      await jest.advanceTimersByTimeAsync(5_000)
      expect(read).toHaveBeenCalled()
      expect(t.shown()).toEqual(['stored'])
    })
  })
})
