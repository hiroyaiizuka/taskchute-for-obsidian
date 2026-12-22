import { TFile, TFolder } from 'obsidian'
import DayStatePersistenceService from '@/services/DayStatePersistenceService'
import DayStateStoreService from '@/services/DayStateStoreService'
import type { DayState, TaskChutePluginLike } from '@/types'

const EARLIER = 'LOGS/2026-09-state.json'
const PATH = 'LOGS/2026-10-state.json'
const DAY = '2026-10-02'
const OTHER_DAY = '2026-10-05'
const note = (name: string) => `TASKS/${name}.md`

/** Every kind of record that carries the name of a note. */
const recordsOf = (...names: string[]): DayState => ({
  hiddenRoutines: names.map((name) => ({ path: note(name), instanceId: `h-${name}`, hiddenAt: 1 })),
  deletedInstances: names.map((name) => ({ path: note(name), instanceId: `x-${name}`, deletionType: 'temporary', deletedAt: 1 })),
  duplicatedInstances: names.map((name) => ({ instanceId: `d-${name}`, originalPath: note(name), slotKey: 'none', timestamp: 1, createdMillis: 1 })),
  slotOverrides: Object.fromEntries(names.map((name) => [note(name), '8:00-12:00'])),
  slotOverridesMeta: Object.fromEntries(names.map((name) => [note(name), { slotKey: '8:00-12:00', updatedAt: 1 }])),
  orders: Object.fromEntries(names.map((name) => [`${note(name)}::none`, 100])),
  ordersMeta: Object.fromEntries(names.map((name) => [`${note(name)}::none`, { order: 100, updatedAt: 1 }])),
})
const monthOf = (days: Record<string, DayState>) =>
  JSON.stringify({ days, metadata: { version: '1.0', lastUpdated: '2026-10-01T00:00:00.000Z' } }, null, 2)
const comment = (text: string) => ({ id: text, at: 1, text, updatedAt: 1 })

const names = (value: unknown) =>
  [...new Set((typeof value === 'string' ? value : JSON.stringify(value)).match(/TASKS\/\w+/g) ?? [])].map((path) => path.slice(6)).sort()

/** Between turns of the event loop, as files and rename events come. */
const settle = async () => {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

type Shared = { renaming?: Set<unknown>; writing?: Set<unknown> }

const setUp = (october: Record<string, DayState> = { [DAY]: recordsOf('A'), [OTHER_DAY]: recordsOf('A') }) => {
  const store = new Map([
    [EARLIER, monthOf({ '2026-09-10': recordsOf('A', 'B', 'T') })],
    [PATH, monthOf(october)],
  ])
  const holds: Array<{ kind: 'read' | 'write'; path: string; go: Promise<void>; seen: () => void }> = []
  const file = (path: string) => Object.assign(new TFile(), { path })
  /** A held read has seen the file already; a held write has not reached it yet. */
  const passes = async (kind: 'read' | 'write', path: string) => {
    const index = holds.findIndex((hold) => hold.kind === kind && hold.path === path)
    if (index < 0) return
    const [hold] = holds.splice(index, 1)
    hold.seen()
    await hold.go
  }
  const vault = {
    getAbstractFileByPath: (path: string) =>
      path === 'LOGS' ? Object.assign(new TFolder(), { path, children: [...store.keys()].map(file) }) : store.has(path) ? file(path) : null,
    read: jest.fn(async (target: TFile) => {
      const text = store.get(target.path) ?? ''
      await passes('read', target.path)
      return text
    }),
    create: jest.fn(async (path: string, text: string) => {
      store.set(path, text)
      return file(path)
    }),
    modify: jest.fn(async (target: TFile, text: string) => {
      await passes('write', target.path)
      store.set(target.path, text)
    }),
    adapter: { write: async () => undefined },
  }
  const plugin = {
    app: { vault },
    settings: { useOrderBasedSort: true, slotKeys: {} },
    pathManager: { getLogDataPath: () => 'LOGS', ensureFolderExists: async () => undefined },
  } as unknown as TaskChutePluginLike
  const service = new DayStatePersistenceService(plugin)
  const { shared } = service as unknown as { shared: Shared }
  const openView = () => {
    const files = service.forView()
    const days = new DayStateStoreService({
      dayStateService: files,
      getCurrentDateString: () => DAY,
      parseDateString: (key) => {
        const [y, m, d] = key.split('-').map(Number)
        return new Date(y, m - 1, d)
      },
    })
    return { files, days }
  }
  const views = [openView(), openView()]
  /** Stops the next read or write of the file midway. */
  const hold = (kind: 'read' | 'write', path: string) => {
    let release = () => undefined as void
    let fail = () => undefined as void
    let seen = () => undefined as void
    const reached = new Promise<void>((resolve) => { seen = resolve })
    holds.push({ kind, path, go: new Promise((resolve, reject) => {
      release = resolve
      fail = () => reject(new Error('temporary read failure'))
    }), seen })
    return { release, fail, reached }
  }
  return {
    store, vault, views, hold,
    left: () => [shared.renaming?.size ?? 0, shared.writing?.size ?? 0],
    /** Every open view is told of a rename, and writes it. */
    rename: async (from: string, to: string, told = views) => {
      await Promise.all(told.map((view) => view.days.renameTaskPath(note(from), note(to))))
    },
    /** Drops what the view holds and reads both days again. */
    reopen: async ({ days }: (typeof views)[number]) => {
      days.clear()
      for (const key of [DAY, OTHER_DAY]) await days.ensure(key)
    },
    /** What the view does when it is told of a change on disk. */
    merge: async ({ files, days }: (typeof views)[number]) => {
      const { affectedDateKeys } = await files.mergeExternalChange('2026-10')
      affectedDateKeys.forEach((key) => days.clear(key))
    },
  }
}

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  jest.restoreAllMocks()
})

describe('a note renamed while the file of an earlier month is still being written', () => {
  const chains: Array<[string, Array<[string, string]>, string]> = [
    ['once', [['A', 'B']], 'B'],
    ['twice', [['A', 'B'], ['B', 'C']], 'C'],
    ['and back', [['A', 'B'], ['B', 'A']], 'A'],
  ]

  it.each(chains)('has its last name on every day read meanwhile, and in what is saved then (%s)', async (_name, renames, last) => {
    const { store, views: [view], hold, rename, reopen } = setUp()
    const earlier = hold('write', EARLIER)
    const renaming = renames.map(([from, to]) => rename(from, to))
    await earlier.reached

    await reopen(view)
    expect([DAY, OTHER_DAY].map((key) => names(view.days.snapshot(key)))).toEqual([[last], [last]])
    await view.days.addCommentTo(DAY, { text: 'mine' })
    await settle()
    expect(names(store.get(PATH))).toEqual([last])

    earlier.release()
    await Promise.all(renaming)
    await reopen(view)
    expect([DAY, OTHER_DAY].map((key) => names(view.days.snapshot(key)))).toEqual([[last], [last]])
    expect(names(store.get(PATH))).toEqual([last])
  })

  it('takes the name of the other note when the two change names', async () => {
    const { store, views: [view], hold, rename, reopen } = setUp({ [DAY]: recordsOf('A'), [OTHER_DAY]: recordsOf('B') })
    const earlier = hold('write', EARLIER)
    const renaming = [rename('A', 'T'), rename('B', 'A'), rename('T', 'B')]
    await earlier.reached

    await reopen(view)
    expect([DAY, OTHER_DAY].map((key) => names(view.days.snapshot(key)))).toEqual([['B'], ['A']])
    earlier.release()
    await Promise.all(renaming)
    await reopen(view)

    expect([DAY, OTHER_DAY].map((key) => names(view.days.snapshot(key)))).toEqual([['B'], ['A']])
    const { days } = JSON.parse(store.get(PATH)!) as { days: Record<string, DayState> }
    expect([DAY, OTHER_DAY].map((key) => names(days[key]))).toEqual([['B'], ['A']])
  })

  it('leaves alone a new note made under the old name, once the month is saved', async () => {
    const { store, views: [view], hold, rename, reopen } = setUp()
    await reopen(view)
    const earlier = hold('write', EARLIER)
    const renaming = rename('A', 'B')
    await earlier.reached

    view.days.setHidden([...view.days.getHidden(DAY), { path: note('A'), instanceId: 'new', hiddenAt: 2 }], DAY)
    await settle()
    await reopen(view)
    expect(view.days.getHidden(DAY).map((entry) => entry.path)).toEqual([note('B'), note('A')])
    earlier.release()
    await renaming
    await reopen(view)

    expect(view.days.getHidden(DAY).map((entry) => entry.path)).toEqual([note('B'), note('A')])
    expect(names(store.get(PATH))).toEqual(['A', 'B'])
  })

  it('has its new name in a change another device made meanwhile', async () => {
    const { store, views: [view], hold, rename, reopen, merge } = setUp()
    await reopen(view)
    const earlier = hold('write', EARLIER)
    const renaming = rename('A', 'B')
    await earlier.reached

    store.set(PATH, monthOf({ [DAY]: { ...recordsOf('A'), comments: [comment('theirs')] }, [OTHER_DAY]: recordsOf('A') }))
    await merge(view)
    await reopen(view)
    expect([DAY, OTHER_DAY].map((key) => names(view.days.snapshot(key)))).toEqual([['B'], ['B']])
    expect(view.days.getComments({ dateKey: DAY }).map((entry) => entry.text)).toEqual(['theirs'])
    earlier.release()
    await renaming

    expect(names(store.get(PATH))).toEqual(['B'])
  })

  it('has its new name when a save begun before it ends after a reload', async () => {
    const { store, views: [view, other], hold, rename, reopen } = setUp()
    await reopen(view)
    const writing = hold('write', PATH)
    const saving = view.days.addCommentTo(DAY, { text: 'mine' })
    await writing.reached
    other.days.clear()
    const earlier = hold('write', EARLIER)
    const renaming = rename('A', 'B')
    await earlier.reached
    writing.release()
    await saving

    await reopen(other)
    expect([DAY, OTHER_DAY].map((key) => names(other.days.snapshot(key)))).toEqual([['B'], ['B']])
    earlier.release()
    await renaming
    expect(names(store.get(PATH))).toEqual(['B'])
  })
})

describe('a note renamed while the month itself is read or written', () => {
  it('has its new name after a change on disk whose read began before the rename was written', async () => {
    const { store, views: [view], hold, rename, reopen, merge } = setUp()
    await reopen(view)
    const reading = hold('read', PATH)
    const merging = merge(view)
    await reading.reached
    await rename('A', 'B')
    reading.release()
    await merging
    await reopen(view)

    expect([DAY, OTHER_DAY].map((key) => names(view.days.snapshot(key)))).toEqual([['B'], ['B']])
    expect(names(store.get(PATH))).toEqual(['B'])
  })

  it('has its last name when it is renamed again before that read ends', async () => {
    const { store, views: [view], hold, rename, reopen, merge } = setUp()
    await reopen(view)
    const reading = hold('read', PATH)
    const merging = merge(view)
    await reading.reached
    await rename('A', 'B')
    const earlier = hold('write', EARLIER)
    const renaming = rename('B', 'C')
    await earlier.reached
    reading.release()
    await merging
    await reopen(view)

    expect([DAY, OTHER_DAY].map((key) => names(view.days.snapshot(key)))).toEqual([['C'], ['C']])
    earlier.release()
    await renaming
    expect(names(store.get(PATH))).toEqual(['C'])
  })

  it.each(['rename', 'save'])('has its last name when that comes during the write of a %s, though the month then has to be merged', async (written) => {
    const { store, views: [view, other], hold, rename, reopen, merge } = setUp()
    await reopen(view)
    view.files.clearCache()
    const reading = hold('read', PATH)
    const loading = other.days.ensure(DAY)
    await reading.reached
    const writing = hold('write', PATH)
    const first = written === 'rename' ? rename('A', 'B', [view]) : view.days.addCommentTo(DAY, { text: 'mine' })
    await writing.reached
    const earlier = hold('write', EARLIER)
    const renaming = written === 'rename' ? rename('B', 'C', [view]) : rename('A', 'C', [view])
    await earlier.reached
    writing.release()
    await settle()
    expect(names(await view.files.loadDay(new Date(2026, 9, 5)))).toEqual(['C'])

    reading.fail()
    await loading
    await merge(view)
    await reopen(view)
    expect([DAY, OTHER_DAY].map((key) => names(view.days.snapshot(key)))).toEqual([['C'], ['C']])
    earlier.release()
    await Promise.all([first, renaming])
    expect(names(store.get(PATH))).toEqual(['C'])
  })
})

describe('a note renamed around a save put off until a reload ends', () => {
  const putOff = async (view: ReturnType<typeof setUp>['views'][number]) => {
    view.days.beginWriteBarrier()
    await view.days.addCommentTo(DAY, { text: 'mine' })
  }
  type Setup = ReturnType<typeof setUp>
  const orders: Record<string, (setup: Setup) => Promise<unknown>> = {
    'after the change': async ({ views: [view], rename }) => {
      await putOff(view)
      await rename('A', 'B')
      await view.days.endWriteBarrier()
    },
    'before the change': async ({ views: [view], rename }) => {
      await rename('A', 'B')
      await putOff(view)
      await view.days.endWriteBarrier()
    },
    'before the change, and is still being written': async ({ views: [view], rename, hold }) => {
      const earlier = hold('write', EARLIER)
      const renaming = rename('A', 'B')
      await earlier.reached
      await putOff(view)
      await view.days.endWriteBarrier()
      earlier.release()
      await renaming
    },
    'while the month is read for it': async ({ views: [view], rename, hold }) => {
      await putOff(view)
      const reading = hold('read', PATH)
      const saving = view.days.endWriteBarrier()
      await reading.reached
      const renaming = rename('A', 'B')
      await settle()
      reading.release()
      await Promise.all([saving, renaming])
    },
    'while it is written': async ({ views: [view], rename, hold }) => {
      await putOff(view)
      const writing = hold('write', PATH)
      const saving = view.days.endWriteBarrier()
      await writing.reached
      const renaming = rename('A', 'B')
      await settle()
      writing.release()
      await Promise.all([saving, renaming])
    },
    'after it failed once': async ({ views: [view], rename, vault }) => {
      await putOff(view)
      const { modify } = vault
      const write = modify.getMockImplementation()!
      modify.mockImplementation(async () => { throw new Error('EBUSY') })
      await view.days.endWriteBarrier().catch(() => undefined)
      modify.mockImplementation(write)
      await rename('A', 'B')
      view.days.beginWriteBarrier()
      await view.days.endWriteBarrier()
    },
  }

  it.each(Object.keys(orders))('leaves no record under its old name when that is %s', async (order) => {
    const setup = setUp()
    const { store, views: [view], reopen, left } = setup
    await reopen(view)
    await orders[order](setup)
    await settle()

    const { days } = JSON.parse(store.get(PATH)!) as { days: Record<string, DayState> }
    for (const day of [days[DAY], view.days.snapshot(DAY)!]) {
      expect(names(day)).toEqual(['B'])
      expect([day.hiddenRoutines, day.deletedInstances, day.duplicatedInstances].map((list) => list.length)).toEqual([1, 1, 1])
      expect(day.comments?.map((entry) => entry.text)).toEqual(['mine'])
    }
    expect(names(days[OTHER_DAY])).toEqual(['B'])
    expect(left()).toEqual([0, 0])
  })
})

describe('a rename that is over', () => {
  it('is not given to a new note of the old name read later', async () => {
    const { store, views: [view], rename, reopen, left } = setUp()
    await rename('A', 'B')
    await view.days.addCommentTo(DAY, { text: 'mine' })
    await settle()
    store.set(PATH, monthOf({ [DAY]: recordsOf('A') }))
    await reopen(view)

    expect(names(view.days.snapshot(DAY))).toEqual(['A'])
    expect(left()).toEqual([0, 0])
  })

  it.each(['refused', 'broken off'])('is not kept when its write was %s', async (how) => {
    const { store, vault, views: [view], rename, reopen, left } = setUp()
    await reopen(view)
    vault.modify.mockImplementation(async () => { throw new Error('EBUSY') })
    // Asking whether the failed write landed after all can fail too.
    if (how === 'broken off') jest.spyOn(DayStatePersistenceService.prototype as unknown as { didPersistPayload(): Promise<boolean> }, 'didPersistPayload').mockRejectedValue(new Error('gone'))
    await rename('A', 'B').catch(() => undefined)
    await settle()
    // As before: the days in hand have the new name, and the file the old one.
    expect([names(view.days.snapshot(DAY)), names(store.get(PATH))]).toEqual([['B'], ['A']])
    expect(left()).toEqual([0, 0])

    await reopen(view)
    expect(names(view.days.snapshot(DAY))).toEqual(['A'])
  })
})

it.each(['refused', 'broken off'])('holds nothing after a save that was %s, and the next change takes it along', async (how) => {
  const { store, vault, views: [view], reopen, left } = setUp()
  await reopen(view)
  const write = vault.modify.getMockImplementation()!
  vault.modify.mockImplementation(async () => { throw new Error('EBUSY') })
  const landed = jest.spyOn(DayStatePersistenceService.prototype as unknown as { didPersistPayload(): Promise<boolean> }, 'didPersistPayload')
  if (how === 'broken off') landed.mockRejectedValue(new Error('gone'))
  const state = view.days.getStateFor(DAY)
  state.comments = [comment('mine')]
  await view.days.persist(DAY).catch(() => undefined)
  expect(left()).toEqual([0, 0])

  vault.modify.mockImplementation(write)
  landed.mockRestore()
  await view.days.addCommentTo(DAY, { text: 'next' })
  await settle()
  const { days } = JSON.parse(store.get(PATH)!) as { days: Record<string, DayState> }
  expect(days[DAY].comments?.map((entry) => entry.text)).toEqual(['mine', 'next'])
  expect(left()).toEqual([0, 0])
})

it('keeps what another device wrote when a reload drops the month while a save of it is being written', async () => {
  const { store, views: [view, other], hold, reopen, merge } = setUp()
  await reopen(view)
  const writing = hold('write', PATH)
  const saving = view.days.addCommentTo(DAY, { text: 'mine' })
  await writing.reached
  store.set(PATH, monthOf({ [DAY]: { ...recordsOf('A'), comments: [comment('theirs')] }, [OTHER_DAY]: recordsOf('A') }))
  const reading = hold('read', PATH)
  const merging = merge(view)
  await reading.reached
  other.files.clearCache()
  reading.release()
  await settle()
  writing.release()
  await Promise.all([saving, merging])

  const { days } = JSON.parse(store.get(PATH)!) as { days: Record<string, DayState> }
  expect(days[DAY].comments?.map((entry) => entry.text).sort()).toEqual(['mine', 'theirs'])
})
