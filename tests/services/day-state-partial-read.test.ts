import { Notice, TFile } from 'obsidian'
import DayStatePersistenceService from '@/services/DayStatePersistenceService'
import DayStateStoreService from '@/services/DayStateStoreService'
import { DayStateUnreadableError } from '@/services/dayState/DayStateUnreadableError'
import { isStateBackupPath } from '@/features/log/services/MonthBackupSet'
import type { DayState, TaskChutePluginLike } from '@/types'

const PATH = 'LOGS/2026-10-state.json'

function createPlugin() {
  const store = new Map<string, string>()
  const backups = new Map<string, string>()
  const createFile = (path: string) => {
    const file = new TFile()
    file.path = path
    Object.setPrototypeOf(file, TFile.prototype)
    return file
  }
  const vault = {
    getAbstractFileByPath: jest.fn((path: string) => (store.has(path) ? createFile(path) : null)),
    read: jest.fn(async (file: TFile) => store.get(file.path) ?? ''),
    create: jest.fn(async (path: string, content: string) => {
      store.set(path, content)
      return createFile(path)
    }),
    modify: jest.fn(async (file: TFile, content: string) => {
      store.set(file.path, content)
    }),
    adapter: {
      write: jest.fn(async (path: string, content: string) => {
        backups.set(path, content)
      }),
    },
  }
  const plugin = {
    app: { vault },
    settings: { useOrderBasedSort: true, slotKeys: {} },
    pathManager: {
      getTaskFolderPath: () => 'TASKS',
      getProjectFolderPath: () => 'PROJECTS',
      getLogDataPath: () => 'LOGS',
      getReviewDataPath: () => 'REVIEWS',
      ensureFolderExists: jest.fn().mockResolvedValue(undefined),
      getLogYearPath: jest.fn((year: string | number) => `LOGS/${year}`),
      ensureYearFolder: jest.fn(async () => undefined),
      validatePath: jest.fn(() => ({ valid: true })),
    },
    routineAliasService: { loadAliases: jest.fn().mockResolvedValue({}) },
    dayStateService: {} as unknown,
    saveSettings: jest.fn().mockResolvedValue(undefined),
  } as unknown as TaskChutePluginLike
  return { plugin, store, vault, backups }
}

/** Another day of the month, as another device or tool wrote it. */
const otherDay = (): DayState => ({
  hiddenRoutines: [],
  deletedInstances: [
    { path: 'TASKS/a.md', instanceId: 'i-a', deletionType: 'temporary', deletedAt: 1000 },
  ],
  duplicatedInstances: [],
  slotOverrides: {},
  orders: {},
  comments: [{ id: 'c-1', at: 1000, text: 'kept comment', updatedAt: 1000 }],
})

const fullFile = () =>
  JSON.stringify(
    { days: { '2026-10-01': otherDay() }, metadata: { version: '1.0', lastUpdated: '2026-10-01T00:00:00.000Z' } },
    null,
    2,
  )

/** The file as an outside writer (sync, git) has written it so far. */
const halfWritten = () => fullFile().slice(0, Math.floor(fullFile().length / 2))

const savedDays = (store: Map<string, string>) =>
  (JSON.parse(store.get(PATH)!) as { days: Record<string, DayState> }).days

const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

const makeDayStore = (service: DayStatePersistenceService) =>
  new DayStateStoreService({
    dayStateService: service,
    getCurrentDateString: () => '2026-10-02',
    parseDateString: (key) => {
      const [y, m, d] = key.split('-').map(Number)
      return new Date(y, m - 1, d)
    },
  })

const newComment = (text: string) => ({ text, at: 2000 })

const operations: Array<[string, (dayStore: DayStateStoreService) => Promise<unknown>]> = [
  ['a comment', (dayStore) => dayStore.addCommentTo('2026-10-02', newComment('new comment'))],
  [
    'a temporary deletion',
    async (dayStore) => {
      await dayStore.ensure('2026-10-02')
      dayStore.setDeleted(
        [{ path: 'TASKS/b.md', instanceId: 'i-b', deletionType: 'temporary', deletedAt: 2000 }],
        '2026-10-02',
      )
    },
  ],
]

const noticeMock = Notice as unknown as jest.Mock

beforeEach(() => {
  noticeMock.mockClear()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  jest.restoreAllMocks()
})

describe('a day state file read while an outside writer is half way through it', () => {
  it.each(operations)('keeps the other days when %s is saved after the writer finishes', async (_name, operate) => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const dayStore = makeDayStore(new DayStatePersistenceService(plugin))

    await dayStore.ensure('2026-10-02')
    store.set(PATH, fullFile())
    await operate(dayStore)
    await flush()

    const days = savedDays(store)
    expect(days['2026-10-01']?.comments?.map((c) => c.text)).toEqual(['kept comment'])
    expect(days['2026-10-01']?.deletedInstances?.map((d) => d.instanceId)).toEqual(['i-a'])
  })

  it('keeps the other days when a write barrier flushes after reading a half-written file', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    vault.read.mockImplementationOnce(async () => halfWritten())

    const local = new Map<string, DayState>([
      ['2026-10-02', { ...otherDay(), deletedInstances: [], comments: [{ id: 'c-2', at: 2000, text: 'new comment', updatedAt: 2000 }] }],
    ])
    await service.mergeAndSaveMonth('2026-10', local).catch(() => undefined)

    const days = savedDays(store)
    expect(days['2026-10-01']?.comments?.map((c) => c.text)).toEqual(['kept comment'])
    expect(days['2026-10-01']?.deletedInstances?.map((d) => d.instanceId)).toEqual(['i-a'])
  })
})

describe('while a month could not be read', () => {
  it.each(operations)('leaves the file as it is when %s is saved', async (_name, operate) => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const dayStore = makeDayStore(new DayStatePersistenceService(plugin))

    await dayStore.ensure('2026-10-02')
    await operate(dayStore)
    await flush()
    expect(store.get(PATH)).toBe(halfWritten())

    store.set(PATH, fullFile())
    await operate(dayStore)
    await flush()
    expect(store.get(PATH)).toBe(fullFile())
  })

  it('tells the user once with the file path, and again after a reload', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)
    const dayStore = makeDayStore(service)

    await dayStore.addCommentTo('2026-10-02', newComment('first'))
    await dayStore.addCommentTo('2026-10-02', newComment('second'))
    await flush()
    expect(noticeMock).toHaveBeenCalledTimes(1)
    expect(String(noticeMock.mock.calls[0][0])).toContain(PATH)
    const skipped = (console.error as jest.Mock).mock.calls.filter((args) => String(args[0]).includes('Skipped saving'))
    expect(skipped).toHaveLength(1)

    dayStore.clear()
    await dayStore.addCommentTo('2026-10-02', newComment('third'))
    await flush()
    expect(noticeMock).toHaveBeenCalledTimes(2)
    expect(store.get(PATH)).toBe(halfWritten())
  })

  it('saves again with the other days kept once the change on disk is merged in', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)
    const dayStore = makeDayStore(service)
    await dayStore.ensure('2026-10-02')

    store.set(PATH, fullFile())
    const { affectedDateKeys } = await service.mergeExternalChange('2026-10')
    expect(affectedDateKeys).toEqual(['2026-10-01'])

    await dayStore.addCommentTo('2026-10-02', newComment('new comment'))
    await flush()
    const days = savedDays(store)
    expect(days['2026-10-01']?.comments?.map((c) => c.text)).toEqual(['kept comment'])
    expect(days['2026-10-01']?.deletedInstances?.map((d) => d.instanceId)).toEqual(['i-a'])
    expect(days['2026-10-02']?.comments?.map((c) => c.text)).toEqual(['new comment'])
    expect(noticeMock).not.toHaveBeenCalled()
  })
})

describe('files that can be read save as before', () => {
  it('keeps the other days of a readable file', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, fullFile())
    const dayStore = makeDayStore(new DayStatePersistenceService(plugin))

    await dayStore.addCommentTo('2026-10-02', newComment('new comment'))
    await flush()
    const days = savedDays(store)
    expect(days['2026-10-01']?.comments?.map((c) => c.text)).toEqual(['kept comment'])
    expect(days['2026-10-02']?.comments?.map((c) => c.text)).toEqual(['new comment'])
    expect(noticeMock).not.toHaveBeenCalled()
  })

  it('creates the file when there is none yet', async () => {
    const { plugin, store } = createPlugin()
    const dayStore = makeDayStore(new DayStatePersistenceService(plugin))

    await dayStore.addCommentTo('2026-10-02', newComment('new comment'))
    await flush()
    expect(Object.keys(savedDays(store))).toEqual(['2026-10-02'])
    expect(noticeMock).not.toHaveBeenCalled()
  })

  it.each([['empty', ''], ['whitespace only', '\n  ']])('shows an %s file as an empty month and writes into it', async (_name, empty) => {
    const { plugin, store } = createPlugin()
    store.set(PATH, empty)
    const dayStore = makeDayStore(new DayStatePersistenceService(plugin))

    const day = await dayStore.ensure('2026-10-02')
    expect(day.comments).toBeUndefined()
    await dayStore.addCommentTo('2026-10-02', newComment('new comment'))
    await flush()
    expect(savedDays(store)['2026-10-02']?.comments?.map((c) => c.text)).toEqual(['new comment'])
    expect(noticeMock).not.toHaveBeenCalled()
  })
})

const october = (day: number) => new Date(2026, 9, day)
const textsOf = (day?: DayState) => day?.comments?.map((c) => c.text)

const expectOtherDayKept = (store: Map<string, string>) => {
  const days = savedDays(store)
  expect(textsOf(days['2026-10-01'])).toEqual(['kept comment'])
  expect(days['2026-10-01']?.deletedInstances?.map((d) => d.instanceId)).toEqual(['i-a'])
}

const skippedLogs = () =>
  (console.error as jest.Mock).mock.calls.filter((args) => String(args[0]).includes('Skipped saving')).length

describe('an empty file seen while merging the change on disk', () => {
  it('keeps a month that could not be read from being written over', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)
    const dayStore = makeDayStore(service)
    await dayStore.ensure('2026-10-02')

    store.set(PATH, '')
    await service.mergeExternalChange('2026-10')
    store.set(PATH, fullFile())
    await dayStore.addCommentTo('2026-10-02', newComment('new comment'))
    await flush()

    expect(store.get(PATH)).toBe(fullFile())
  })

  it('does not write the cached month over what the writer then puts in the file', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const dayStore = makeDayStore(service)
    await dayStore.ensure('2026-10-02')

    store.set(PATH, '')
    await service.mergeExternalChange('2026-10')
    const written = JSON.stringify({ days: { '2026-10-03': otherDay() }, metadata: { version: '1.0' } })
    store.set(PATH, written)
    await dayStore.addCommentTo('2026-10-02', newComment('new comment'))
    await flush()

    expect(store.get(PATH)).toBe(written)
  })

  it('merges a cached month day by day once the writer fills the file, keeping what only this device has', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const dayStore = makeDayStore(service)
    await dayStore.addCommentTo('2026-10-02', newComment('local'))
    await flush()

    store.set(PATH, '')
    await service.mergeExternalChange('2026-10')
    const otherDeviceDay = { ...otherDay(), comments: [{ id: 'c-9', at: 1000, text: 'other device', updatedAt: 1000 }] }
    store.set(
      PATH,
      JSON.stringify({ days: { '2026-10-01': otherDay(), '2026-10-02': otherDeviceDay }, metadata: { version: '1.0' } }),
    )
    const { affectedDateKeys } = await service.mergeExternalChange('2026-10')
    for (const key of affectedDateKeys) dayStore.clear(key)
    await dayStore.ensure('2026-10-02')

    expect(affectedDateKeys.sort()).toEqual(['2026-10-01', '2026-10-02'])
    expect(textsOf(savedDays(store)['2026-10-02'])?.sort()).toEqual(['local', 'other device'])
    expect(dayStore.getComments({ dateKey: '2026-10-02' }).map((c) => c.text).sort()).toEqual(['local', 'other device'])
    expectOtherDayKept(store)
  })

  it('does not stop the saves of a cached month when the merge reads a half-written file', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const dayStore = makeDayStore(service)
    await dayStore.ensure('2026-10-02')

    store.set(PATH, halfWritten())
    await service.mergeExternalChange('2026-10')
    store.set(PATH, fullFile())
    await dayStore.addCommentTo('2026-10-02', newComment('new comment'))
    await flush()

    expectOtherDayKept(store)
    expect(textsOf(savedDays(store)['2026-10-02'])).toEqual(['new comment'])
    expect(noticeMock).not.toHaveBeenCalled()
  })

  it('keeps the other days when the writer fills the file after the merge', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, '')
    const service = new DayStatePersistenceService(plugin)

    await service.mergeExternalChange('2026-10')
    store.set(PATH, fullFile())
    await service.saveDay(october(2), { ...otherDay(), comments: [] }).catch(() => undefined)

    expectOtherDayKept(store)
  })
})

describe('an empty file read when a day is loaded', () => {
  it('is not written over once the writer fills it', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, '')
    const service = new DayStatePersistenceService(plugin)

    await service.loadDay(october(2))
    store.set(PATH, fullFile())

    await expect(service.saveDay(october(2), { ...otherDay(), comments: [] })).rejects.toBeInstanceOf(
      DayStateUnreadableError,
    )
    expect(store.get(PATH)).toBe(fullFile())
  })

  it('keeps both days when two saves into a loaded empty file run at once', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, '')
    const service = new DayStatePersistenceService(plugin)
    const day = (text: string) => ({ ...otherDay(), deletedInstances: [], comments: [{ id: text, at: 2000, text, updatedAt: 2000 }] })
    await service.loadDay(october(2))

    await Promise.all([service.saveDay(october(2), day('on the 2nd')), service.saveDay(october(5), day('on the 5th'))])

    expect(textsOf(savedDays(store)['2026-10-02'])).toEqual(['on the 2nd'])
    expect(textsOf(savedDays(store)['2026-10-05'])).toEqual(['on the 5th'])
    expect(textsOf(await service.loadDay(october(2)))).toEqual(['on the 2nd'])
    expect(textsOf(await service.loadDay(october(5)))).toEqual(['on the 5th'])
  })

  it('keeps both days when two saves into the empty file run at once before any load', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, '')
    const service = new DayStatePersistenceService(plugin)
    const day = (text: string) => ({ ...otherDay(), deletedInstances: [], comments: [{ id: text, at: 2000, text, updatedAt: 2000 }] })

    await Promise.all([service.saveDay(october(2), day('on the 2nd')), service.saveDay(october(5), day('on the 5th'))])

    expect(textsOf(savedDays(store)['2026-10-02'])).toEqual(['on the 2nd'])
    expect(textsOf(savedDays(store)['2026-10-05'])).toEqual(['on the 5th'])
  })

  it('takes a second save into the empty file too', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, '')
    const dayStore = makeDayStore(new DayStatePersistenceService(plugin))

    await dayStore.addCommentTo('2026-10-02', newComment('one'))
    await flush()
    await dayStore.addCommentTo('2026-10-02', newComment('two'))
    await flush()

    expect(textsOf(savedDays(store)['2026-10-02'])).toEqual(['one', 'two'])
    expect(noticeMock).not.toHaveBeenCalled()
  })
})

describe('saving again after a skipped save', () => {
  it('skips the same change again instead of reporting it saved', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const dayStore = makeDayStore(new DayStatePersistenceService(plugin))
    await dayStore.ensure('2026-10-02')
    store.set(PATH, fullFile())

    dayStore.setDeleted(
      [{ path: 'TASKS/b.md', instanceId: 'i-b', deletionType: 'temporary', deletedAt: 2000 }],
      '2026-10-02',
    )
    await flush()

    await expect(dayStore.persist('2026-10-02')).rejects.toBeInstanceOf(DayStateUnreadableError)
    expect(store.get(PATH)).toBe(fullFile())
  })

  it('does not keep the skipped change for the next load', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(2))
    store.set(PATH, fullFile())

    for (const id of ['i-b', 'i-c']) {
      const day = await service.loadDay(october(2))
      day.deletedInstances.push({ path: `TASKS/${id}.md`, instanceId: id, deletionType: 'temporary', deletedAt: 2000 })
      await service.saveDay(october(2), day).catch(() => undefined)
    }

    expect((await service.loadDay(october(2))).deletedInstances).toEqual([])
    expect(store.get(PATH)).toBe(fullFile())
  })
})

describe('the notice for a skipped save', () => {
  const T0 = Date.UTC(2026, 9, 2, 9, 0, 0)
  let now = T0
  beforeEach(() => {
    now = T0
    jest.spyOn(Date, 'now').mockImplementation(() => now)
  })

  it('shows at most once in 10 seconds while the month stays unreadable, and logs the skip once', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const dayStore = makeDayStore(new DayStatePersistenceService(plugin))

    await dayStore.addCommentTo('2026-10-02', newComment('first'))
    await flush()
    now = T0 + 9_999
    await dayStore.addCommentTo('2026-10-02', newComment('second'))
    await flush()
    expect(noticeMock).toHaveBeenCalledTimes(1)

    now = T0 + 10_000
    await dayStore.addCommentTo('2026-10-02', newComment('third'))
    await flush()
    expect(noticeMock).toHaveBeenCalledTimes(2)
    expect(String(noticeMock.mock.calls[1][0])).toContain(PATH)
    expect(skippedLogs()).toBe(1)
    expect(store.get(PATH)).toBe(halfWritten())
  })

  it('shows and logs again at once when the month becomes unreadable again', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)
    const dayStore = makeDayStore(service)
    await dayStore.addCommentTo('2026-10-02', newComment('first'))
    await flush()

    store.set(PATH, fullFile())
    const { affectedDateKeys } = await service.mergeExternalChange('2026-10')
    for (const key of affectedDateKeys) dayStore.clear(key)
    store.set(PATH, halfWritten())
    dayStore.clear('2026-10-02')
    now = T0 + 1_000
    await dayStore.addCommentTo('2026-10-02', newComment('second'))
    await flush()

    expect(noticeMock).toHaveBeenCalledTimes(2)
    expect(skippedLogs()).toBe(2)
    expect(store.get(PATH)).toBe(halfWritten())
  })

  it('keeps counting the 10 seconds when the merge sees the file empty while the month is unreadable', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)
    const dayStore = makeDayStore(service)
    await dayStore.addCommentTo('2026-10-02', newComment('first'))
    await flush()

    store.set(PATH, '')
    await service.mergeExternalChange('2026-10')
    store.set(PATH, halfWritten())
    now = T0 + 1_000
    await dayStore.addCommentTo('2026-10-02', newComment('second'))
    await flush()

    expect(noticeMock).toHaveBeenCalledTimes(1)
    expect(store.get(PATH)).toBe(halfWritten())
  })
})

describe('what makes a month that could not be read writable again', () => {
  it('restoring a backup of the month', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)
    const dayStore = makeDayStore(service)
    await dayStore.ensure('2026-10-02')

    await service.restoreMonth('2026-10', fullFile())
    await dayStore.addCommentTo('2026-10-02', newComment('after restore'))
    await flush()

    expectOtherDayKept(store)
    expect(textsOf(savedDays(store)['2026-10-02'])).toEqual(['after restore'])
  })

  it('the file being removed', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const dayStore = makeDayStore(new DayStatePersistenceService(plugin))
    await dayStore.ensure('2026-10-02')

    store.delete(PATH)
    await dayStore.addCommentTo('2026-10-02', newComment('new comment'))
    await flush()

    expect(Object.keys(savedDays(store))).toEqual(['2026-10-02'])
    expect(noticeMock).not.toHaveBeenCalled()
  })

  it('not reloading one date', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const dayStore = makeDayStore(new DayStatePersistenceService(plugin))
    await dayStore.ensure('2026-10-02')
    await dayStore.ensure('2026-10-03')
    store.set(PATH, fullFile())

    dayStore.clear('2026-10-02')
    await dayStore.addCommentTo('2026-10-03', newComment('new comment'))
    await flush()

    expect(store.get(PATH)).toBe(fullFile())
  })

  it('the merge reading the file while a save is being refused', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(2))
    store.set(PATH, fullFile())
    await service.loadDay(october(2))

    let releaseRead = () => undefined as void
    const readHeld = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    vault.read.mockImplementationOnce(async (file: TFile) => {
      await readHeld
      return store.get(file.path) ?? ''
    })
    const refused = service.saveDay(october(2), { ...otherDay(), deletedInstances: [] })
    await flush()
    await service.mergeExternalChange('2026-10')
    releaseRead()
    await expect(refused).rejects.toBeInstanceOf(DayStateUnreadableError)

    const later = { ...otherDay(), deletedInstances: [], comments: [{ id: 'c-3', at: 2000, text: 'later', updatedAt: 2000 }] }
    await service.saveDay(october(3), later)

    expectOtherDayKept(store)
    expect(textsOf(savedDays(store)['2026-10-03'])).toEqual(['later'])
  })

  it('not a merge that still cannot read the file', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)
    const dayStore = makeDayStore(service)
    await dayStore.ensure('2026-10-02')

    await service.mergeExternalChange('2026-10')
    store.set(PATH, fullFile())
    await dayStore.addCommentTo('2026-10-02', newComment('new comment'))
    await flush()

    expect(store.get(PATH)).toBe(fullFile())
  })
})

describe('a month that could not be read', () => {
  it('is merged on its own write, so the mark does not stay until a reload', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    await service.saveDay(october(2), { ...otherDay(), deletedInstances: [], comments: [{ id: 'c-2', at: 2000, text: 'mine', updatedAt: 2000 }] })
    const written = store.get(PATH)!
    store.set(PATH, halfWritten())
    service.clearCacheForDate('2026-10-02')
    await service.loadDay(october(2))
    store.set(PATH, written)

    expect(service.consumeLocalStateWrite(PATH, written)).toBe(false)
    await service.mergeExternalChange('2026-10')
    await service.saveDay(october(3), { ...otherDay(), deletedInstances: [], comments: [{ id: 'c-3', at: 2000, text: 'later', updatedAt: 2000 }] })
    expect(textsOf(savedDays(store)['2026-10-03'])).toEqual(['later'])
    expectOtherDayKept(store)
  })

  it('is read from the file again on the next load', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(2))
    store.set(PATH, fullFile())

    expect(textsOf(await service.loadDay(october(1)))).toEqual(['kept comment'])
  })

  it('hands every day of the file to the view when the merge reads it, even if loaded since', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(2))
    store.set(PATH, fullFile())
    await service.loadDay(october(3))

    const { affectedDateKeys } = await service.mergeExternalChange('2026-10')
    expect(affectedDateKeys).toEqual(['2026-10-01'])
  })

  it('backs up nothing when a write barrier flush is skipped', async () => {
    const { plugin, store, backups } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)

    const local = new Map<string, DayState>([['2026-10-02', { ...otherDay(), deletedInstances: [] }]])
    await expect(service.mergeAndSaveMonth('2026-10', local)).rejects.toBeInstanceOf(DayStateUnreadableError)

    expect([...backups.values()]).toEqual([])
    expect(store.get(PATH)).toBe(halfWritten())
  })

  it('backs up nothing when the save is skipped, and backs up before a save', async () => {
    const { plugin, store, backups } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)
    const dayStore = makeDayStore(service)

    await dayStore.addCommentTo('2026-10-02', newComment('skipped'))
    await flush()
    expect([...backups.values()]).toEqual([])

    store.set(PATH, fullFile())
    await service.mergeExternalChange('2026-10')
    dayStore.clear()
    await dayStore.addCommentTo('2026-10-02', newComment('saved'))
    await flush()
    expect([...backups.values()]).toEqual([fullFile()])
  })
})

describe('a background save that fails', () => {
  /** What the store leaves behind for a background save whose write rejects with `failure`. */
  const leftBehind = async (failure: Error) => {
    const dayStore = makeDayStore(new DayStatePersistenceService(createPlugin().plugin))
    let left: Promise<unknown> | undefined
    jest.spyOn(dayStore, 'persist').mockImplementation(() => {
      const rejected = Promise.reject(failure)
      return Object.assign(rejected, {
        catch: (onRejected: (error: unknown) => unknown) => (left = Promise.prototype.catch.call(rejected, onRejected)),
      })
    })
    await dayStore.addCommentTo('2026-10-02', newComment('new comment'))
    return left!.then(
      () => 'handled',
      (error: unknown) => error,
    )
  }

  it('handles a skipped save, and leaves any other failure rejected as before', async () => {
    const failure = new Error('disk full')
    expect(await leftBehind(new DayStateUnreadableError('2026-10'))).toBe('handled')
    expect(await leftBehind(failure)).toBe(failure)
  })
})

/** Today as another device wrote it, with a comment and a temporary deletion of its own. */
const otherDeviceToday = (...more: string[]): DayState => ({
  hiddenRoutines: [],
  deletedInstances: [{ path: 'TASKS/t.md', instanceId: 'i-t', deletionType: 'temporary', deletedAt: 1500 }],
  duplicatedInstances: [],
  slotOverrides: {},
  orders: {},
  comments: ['other device today', ...more].map((text, i) => ({ id: `c-t${i}`, at: 1500 + i, text, updatedAt: 1500 + i })),
})

/** The file once another device's change has synced in. */
const syncedFile = (today = otherDeviceToday()) =>
  JSON.stringify(
    { days: { '2026-10-01': otherDay(), '2026-10-02': today }, metadata: { version: '1.0', lastUpdated: '2026-10-02T00:00:00.000Z' } },
    null,
    2,
  )

const halfOf = (text: string) => text.slice(0, Math.floor(text.length / 2))

const todayOnDisk = (store: Map<string, string>) => ({
  comments: textsOf(savedDays(store)['2026-10-02'])?.sort(),
  deleted: savedDays(store)['2026-10-02']?.deletedInstances?.map((d) => d.instanceId),
})

/** A TaskChute view: its own handle on the day state files, as the view takes it, and its day caches. */
const openView = (service: DayStatePersistenceService) => {
  const files = (service as { forView?: () => DayStatePersistenceService }).forView?.() ?? service
  const days = makeDayStore(files)
  return {
    files,
    days,
    /** What the view does when the file changes on disk: merge, then drop the days the merge names. */
    merge: async () => {
      const { affectedDateKeys } = await files.mergeExternalChange('2026-10')
      for (const key of affectedDateKeys) days.clear(key)
      return [...affectedDateKeys].sort()
    },
  }
}

/** A view opened in the background (an AI task run, a URI request): it drops every cache, then loads today. */
const openBackgroundView = async (service: DayStatePersistenceService) => {
  const view = openView(service)
  view.days.clear()
  await view.days.ensure('2026-10-02')
  return view
}

const screenOf = (view: ReturnType<typeof openView>) =>
  view.days.getComments({ dateKey: '2026-10-02' }).map((c) => c.text).sort()

const fileOrToday = (store: Map<string, string>, expected: string) =>
  store.get(PATH) === expected ? 'unchanged' : todayOnDisk(store)

describe('a visible view that loaded the day before a background read failed', () => {
  it.each(['half written', 'read error'])('protects the synced day before the visible view merges it (%s)', async (failure) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const visible = openView(service)
    await visible.days.ensure('2026-10-02')
    if (failure === 'half written') store.set(PATH, halfOf(syncedFile()))
    else vault.read.mockRejectedValueOnce(new Error('read failed'))
    await openBackgroundView(service)
    store.set(PATH, syncedFile())

    await visible.days.addCommentTo('2026-10-02', newComment('mine'))
    await flush()
    expect(fileOrToday(store, syncedFile())).toBe('unchanged')
    expect(noticeMock).toHaveBeenCalledTimes(1)

    await visible.merge()
    await visible.days.addCommentTo('2026-10-02', newComment('after merge'))
    await flush()
    expect(todayOnDisk(store)).toEqual({ comments: ['after merge', 'other device today'], deleted: ['i-t'] })
    expectOtherDayKept(store)
  })
})

it('keeps a comment when another view removes a duplicate on the same day in the same turn', async () => {
  const { plugin, store } = createPlugin()
  const today = otherDeviceToday()
  today.duplicatedInstances = [{ instanceId: 'dup', originalPath: 'TASKS/a.md', createdMillis: 1000 }]
  store.set(PATH, syncedFile(today))
  const service = new DayStatePersistenceService(plugin)
  const a = openView(service)
  const b = openView(service)
  const key = '2026-10-02'
  const day = await a.days.ensure(key)
  await b.days.ensure(key)
  day.comments = [...(day.comments ?? []), { id: 'mine', ...newComment('mine'), updatedAt: 2000 }]

  await Promise.all([
    a.days.persist(key),
    b.days.mutateSnapshot(key, (state) => {
      state.duplicatedInstances = state.duplicatedInstances.filter((d) => d.instanceId !== 'dup')
    }),
  ])

  expect(savedDays(store)[key].duplicatedInstances).toEqual([])
  expect(todayOnDisk(store)).toEqual({ comments: ['mine', 'other device today'], deleted: ['i-t'] })
})

describe('a view that read the month half written, while another view reloads', () => {
  const visibleViewAfterTheWriter = async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfOf(syncedFile()))
    const service = new DayStatePersistenceService(plugin)
    const visible = openView(service)
    await visible.days.ensure('2026-10-02')
    store.set(PATH, syncedFile())
    return { store, service, visible }
  }

  it('keeps the day another device wrote when a background view opens before the visible view saves', async () => {
    const { store, service, visible } = await visibleViewAfterTheWriter()

    await openBackgroundView(service)
    await visible.days.addCommentTo('2026-10-02', newComment('mine'))
    await flush()

    expect({ file: fileOrToday(store, syncedFile()), notices: noticeMock.mock.calls.length }).toEqual({
      file: 'unchanged',
      notices: 1,
    })
  })

  it('reloads that day when the visible view then merges the change, and saves beside what the other device wrote', async () => {
    const { store, service, visible } = await visibleViewAfterTheWriter()
    await openBackgroundView(service)

    const affected = await visible.merge()
    await visible.days.ensure('2026-10-02')
    const screen = screenOf(visible)
    await visible.days.addCommentTo('2026-10-02', newComment('mine'))
    await flush()

    expect({ affected, screen, today: todayOnDisk(store), notices: noticeMock.mock.calls.length }).toEqual({
      affected: ['2026-10-01', '2026-10-02'],
      screen: ['other device today'],
      today: { comments: ['mine', 'other device today'], deleted: ['i-t'] },
      notices: 0,
    })
    expectOtherDayKept(store)
  })

  it('keeps the day after two background views open', async () => {
    const { store, service, visible } = await visibleViewAfterTheWriter()

    await openBackgroundView(service)
    await openBackgroundView(service)
    await visible.days.addCommentTo('2026-10-02', newComment('mine'))
    await flush()
    const fileBeforeMerge = fileOrToday(store, syncedFile())

    expect({ fileBeforeMerge, affected: await visible.merge() }).toEqual({
      fileBeforeMerge: 'unchanged',
      affected: ['2026-10-01', '2026-10-02'],
    })
  })

  it('refuses the order a stopped task saves, leaving the file as it is', async () => {
    const { store, service, visible } = await visibleViewAfterTheWriter()
    await openBackgroundView(service)

    const day = await visible.days.ensure('2026-10-02')
    day.orders = { 'TASKS/x.md::none': 100 }
    await expect(visible.days.persist('2026-10-02')).rejects.toBeInstanceOf(DayStateUnreadableError)
    expect(store.get(PATH)).toBe(syncedFile())
  })

  it('refuses a save between restoring a backup and reloading the view, and saves beside the restored day after', async () => {
    const { store, service, visible } = await visibleViewAfterTheWriter()

    await service.restoreMonth('2026-10', syncedFile())
    await visible.days.addCommentTo('2026-10-02', newComment('before reload'))
    await flush()
    const beforeReload = todayOnDisk(store)
    visible.days.clear()
    await visible.days.addCommentTo('2026-10-02', newComment('after reload'))
    await flush()

    expect({ beforeReload, afterReload: todayOnDisk(store), notices: noticeMock.mock.calls.length }).toEqual({
      beforeReload: { comments: ['other device today'], deleted: ['i-t'] },
      afterReload: { comments: ['after reload', 'other device today'], deleted: ['i-t'] },
      notices: 1,
    })
    expectOtherDayKept(store)
  })
})

describe('two visible views that both read the month half written', () => {
  it('lets each save only once it has merged the change itself', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfOf(syncedFile()))
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    await a.days.ensure('2026-10-02')
    await b.days.ensure('2026-10-02')
    store.set(PATH, syncedFile())

    await a.merge()
    await a.days.addCommentTo('2026-10-02', newComment('from a'))
    await flush()
    await b.days.addCommentTo('2026-10-02', newComment('from b, unsaved'))
    await flush()
    const afterBothSaves = todayOnDisk(store)

    const affectedForB = await b.merge()
    await b.days.ensure('2026-10-02')
    const screenOfB = screenOf(b)
    await b.days.addCommentTo('2026-10-02', newComment('from b'))
    await flush()

    expect({ afterBothSaves, affectedForB, screenOfB, today: todayOnDisk(store), notices: noticeMock.mock.calls.length }).toEqual({
      afterBothSaves: { comments: ['from a', 'other device today'], deleted: ['i-t'] },
      affectedForB: ['2026-10-01', '2026-10-02'],
      screenOfB: ['from a', 'other device today'],
      today: { comments: ['from a', 'from b', 'other device today'], deleted: ['i-t'] },
      notices: 1,
    })
    expectOtherDayKept(store)
  })
})

describe('the notice for a skipped save, per view', () => {
  const T0 = Date.UTC(2026, 9, 2, 9, 0, 0)
  let now = T0
  beforeEach(() => {
    now = T0
    jest.spyOn(Date, 'now').mockImplementation(() => now)
  })

  it('keeps counting the 10 seconds when a background view opens, and starts again when the view itself reloads', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)
    const visible = openView(service)
    await visible.days.addCommentTo('2026-10-02', newComment('first'))
    await flush()

    now = T0 + 1_000
    await openBackgroundView(service)
    now = T0 + 2_000
    await visible.days.addCommentTo('2026-10-02', newComment('second'))
    await flush()
    const afterBackgroundView = noticeMock.mock.calls.length

    now = T0 + 3_000
    visible.days.clear()
    await visible.days.addCommentTo('2026-10-02', newComment('third'))
    await flush()

    expect({ afterBackgroundView, afterReload: noticeMock.mock.calls.length, file: store.get(PATH) === halfWritten() }).toEqual({
      afterBackgroundView: 1,
      afterReload: 2,
      file: true,
    })
  })
})

/** Resolves the held call when `release` is called; `held` tells whether the call has come. */
const holdOnce = () => {
  let release: (() => void) | null = null
  const wait = () =>
    new Promise<void>((resolve) => {
      release = resolve
    })
  return {
    wait,
    held: () => release !== null,
    release: () => release?.(),
  }
}

const untilHeld = async (hold: ReturnType<typeof holdOnce>) => {
  for (let i = 0; i < 5 && !hold.held(); i += 1) await flush()
  return hold.held()
}

describe('a save while the merge writes its result back', () => {
  /** The visible view read the file half written; another reader cached it once written; then it changed again. */
  const cachedThenChangedAgain = async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, halfOf(syncedFile()))
    const service = new DayStatePersistenceService(plugin)
    const visible = openView(service)
    await visible.days.ensure('2026-10-02')
    store.set(PATH, syncedFile())
    await service.loadDay(october(3))
    const newer = syncedFile(otherDeviceToday('other device later'))
    store.set(PATH, newer)
    return { store, vault, visible, newer }
  }

  it('is refused until the write-back ends, and the view then shows what the other device wrote', async () => {
    const { store, vault, visible, newer } = await cachedThenChangedAgain()
    const hold = holdOnce()
    vault.modify.mockImplementationOnce(async (file: TFile, content: string) => {
      await hold.wait()
      store.set(file.path, content)
    })

    const merging = visible.merge()
    const writeBackHeld = await untilHeld(hold)
    await visible.days.addCommentTo('2026-10-02', newComment('mine'))
    await flush()
    const whileHeld = { file: store.get(PATH) === newer, notices: noticeMock.mock.calls.length }
    hold.release()
    const affected = await merging
    await visible.days.ensure('2026-10-02')

    expect({ writeBackHeld, whileHeld, affected, today: todayOnDisk(store), screen: screenOf(visible) }).toEqual({
      writeBackHeld: true,
      whileHeld: { file: true, notices: 1 },
      affected: ['2026-10-01', '2026-10-02'],
      today: { comments: ['other device later', 'other device today'], deleted: ['i-t'] },
      screen: ['other device later', 'other device today'],
    })
  })

  it('is refused when it began before the merge ended and reads the file after', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, halfOf(syncedFile()))
    const service = new DayStatePersistenceService(plugin)
    const visible = openView(service)
    await visible.days.ensure('2026-10-02')
    store.set(PATH, syncedFile())

    const hold = holdOnce()
    vault.read.mockImplementationOnce(async (file: TFile) => {
      await hold.wait()
      return store.get(file.path) ?? ''
    })
    const saving = visible.days.addCommentTo('2026-10-02', newComment('mine'))
    const saveReadHeld = await untilHeld(hold)
    const affected = await visible.merge()
    hold.release()
    await saving
    await flush()

    expect({ saveReadHeld, affected, file: fileOrToday(store, syncedFile()), notices: noticeMock.mock.calls.length }).toEqual({
      saveReadHeld: true,
      affected: ['2026-10-01', '2026-10-02'],
      file: 'unchanged',
      notices: 1,
    })
  })

  it('writes the merged month back even when the file goes half written again after the merge read it, as before', async () => {
    const { store, vault, visible, newer } = await cachedThenChangedAgain()
    vault.read.mockImplementationOnce(async () => {
      store.set(PATH, halfOf(newer))
      return newer
    })

    await visible.merge()
    await visible.days.ensure('2026-10-02')

    expect({ today: todayOnDisk(store), screen: screenOf(visible), notices: noticeMock.mock.calls.length }).toEqual({
      today: { comments: ['other device later', 'other device today'], deleted: ['i-t'] },
      screen: ['other device later', 'other device today'],
      notices: 0,
    })
    expectOtherDayKept(store)
  })
})

const dayWith = (text: string): DayState => ({ ...otherDay(), deletedInstances: [], comments: [{ id: text, at: 2000, text, updatedAt: 2000 }] })

describe('two views saving into one month at once', () => {
  const savedTexts = (store: Map<string, string>) =>
    Object.fromEntries(Object.entries(savedDays(store)).map(([key, day]) => [key, textsOf(day)]))

  it('keeps both days when each view saves its own day into the empty file at once', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, '')
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)

    await Promise.all([a.files.saveDay(october(2), dayWith('from a')), b.files.saveDay(october(5), dayWith('from b'))])

    expect(savedTexts(store)).toEqual({ '2026-10-02': ['from a'], '2026-10-05': ['from b'] })
  })

  it('keeps the day a view saves while another view is still writing the month', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, JSON.stringify({ days: {}, metadata: { version: '1.0' } }))
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    await a.files.loadDay(october(2))
    const hold = holdOnce()
    vault.modify.mockImplementationOnce(async (file: TFile, content: string) => {
      await hold.wait()
      store.set(file.path, content)
    })

    const first = a.files.saveDay(october(2), dayWith('from a'))
    const writeHeld = await untilHeld(hold)
    const second = b.files.saveDay(october(5), dayWith('from b'))
    await flush()
    hold.release()
    await Promise.all([first, second])

    expect({ writeHeld, file: savedTexts(store) }).toEqual({
      writeHeld: true,
      file: { '2026-10-02': ['from a'], '2026-10-05': ['from b'] },
    })
  })

  it('takes a save one view made as the plugin own write in the other view', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)

    await a.files.saveDay(october(2), dayWith('from a'))

    expect(b.files.consumeLocalStateWrite(PATH, store.get(PATH))).toBe(true)
  })
})

type WriteOrder = 'oldest first' | 'newest first'
const writeOrders: WriteOrder[] = ['oldest first', 'newest first']

/** Holds every write of the month file until the test lets it end, so the test picks which write ends first. */
const holdEveryWrite = (vault: ReturnType<typeof createPlugin>['vault'], store: Map<string, string>) => {
  const waiting: Array<() => void> = []
  vault.modify.mockImplementation(
    (file: TFile, content: string) =>
      new Promise<void>((resolve) => {
        waiting.push(() => {
          store.set(file.path, content)
          resolve()
        })
      }),
  )
  return {
    held: async () => {
      for (let i = 0; i < 10 && waiting.length === 0; i += 1) await flush()
      return waiting.length > 0
    },
    /** Lets the held writes end one at a time, the newest or the oldest held first, then awaits `work`. */
    endAll: async <T>(order: WriteOrder, work: Promise<T>): Promise<T> => {
      for (let round = 0; round < 15; round += 1) {
        for (let i = 0; i < 3; i += 1) await flush()
        const next = order === 'newest first' ? waiting.pop() : waiting.shift()
        next?.()
      }
      return work
    },
  }
}

const outcome = (work: Promise<unknown>) =>
  work.then(
    () => 'saved',
    (error: unknown) => (error instanceof DayStateUnreadableError ? 'refused' : error),
  )

/** Each day in the file with its comments and temporary deletions. */
const daysOnDisk = (store: Map<string, string>) =>
  Object.fromEntries(
    Object.entries(savedDays(store))
      .map(([key, day]): [string, string[]] => [
        key,
        [...(textsOf(day) ?? []), ...day.deletedInstances.map((d) => `deleted ${d.instanceId}`)].sort(),
      ])
      .filter(([, items]) => items.length > 0),
  )

const otherDayOnDisk = ['deleted i-a', 'kept comment']

describe('a month written one save at a time', () => {
  it.each(writeOrders)('keeps both days whichever write of the month ends first (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(2))
    const writes = holdEveryWrite(vault, store)

    const first = service.saveDay(october(2), dayWith('on the 2nd'))
    const writeHeld = await writes.held()
    const second = service.saveDay(october(5), dayWith('on the 5th'))
    await writes.endAll(order, Promise.all([first, second]))

    expect({ writeHeld, file: daysOnDisk(store) }).toEqual({
      writeHeld: true,
      file: { '2026-10-01': otherDayOnDisk, '2026-10-02': ['on the 2nd'], '2026-10-05': ['on the 5th'] },
    })
  })
})

describe('a view that reloads the month while a save of it is still being written', () => {
  it.each(writeOrders)('keeps the day another view saved into the empty file when this view opens (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, '')
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    const writes = holdEveryWrite(vault, store)

    const first = outcome(a.files.saveDay(october(2), dayWith('from a')))
    const writeHeld = await writes.held()
    b.days.clear()
    const second = outcome(b.days.ensure('2026-10-05').then(() => b.files.saveDay(october(5), dayWith('from b'))))
    const results = await writes.endAll(order, Promise.all([first, second]))

    expect({ writeHeld, results, file: daysOnDisk(store), notices: noticeMock.mock.calls.length }).toEqual({
      writeHeld: true,
      results: ['saved', 'saved'],
      file: { '2026-10-02': ['from a'], '2026-10-05': ['from b'] },
      notices: 0,
    })
  })

  it.each(writeOrders)('keeps the comment another view added to a readable file when this view opens (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    await a.days.ensure('2026-10-02')
    const writes = holdEveryWrite(vault, store)

    await a.days.addCommentTo('2026-10-02', newComment('from a'))
    const writeHeld = await writes.held()
    b.days.clear()
    const second = b.days.addCommentTo('2026-10-05', newComment('from b'))
    await writes.endAll(order, second)

    expect({ writeHeld, file: daysOnDisk(store), notices: noticeMock.mock.calls.length }).toEqual({
      writeHeld: true,
      file: { '2026-10-01': otherDayOnDisk, '2026-10-02': ['from a'], '2026-10-05': ['from b'] },
      notices: 0,
    })
  })

  it.each(writeOrders)('keeps the comment another view added when this view flushes a write barrier (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    await a.days.ensure('2026-10-02')
    await b.days.ensure('2026-10-05')
    const writes = holdEveryWrite(vault, store)

    await a.days.addCommentTo('2026-10-02', newComment('from a'))
    const writeHeld = await writes.held()
    b.days.beginWriteBarrier()
    b.days.setDeleted([{ path: 'TASKS/b.md', instanceId: 'i-b', deletionType: 'temporary', deletedAt: 2000 }], '2026-10-05')
    const flushed = await writes.endAll(order, outcome(b.days.endWriteBarrier()))

    expect({ writeHeld, flushed, file: daysOnDisk(store) }).toEqual({
      writeHeld: true,
      flushed: 'saved',
      file: { '2026-10-01': otherDayOnDisk, '2026-10-02': ['from a'], '2026-10-05': ['deleted i-b'] },
    })
  })

  it.each(writeOrders)('keeps its own comment, on disk and on screen, when it reloads the day and a reuse saves meanwhile (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const view = openView(service)
    await view.days.ensure('2026-10-02')
    const writes = holdEveryWrite(vault, store)

    await view.days.addCommentTo('2026-10-02', newComment('mine'))
    const writeHeld = await writes.held()
    view.days.clear('2026-10-02')
    const reuse = outcome(view.days.ensure('2026-10-02').then(() => view.files.saveDay(october(5), dayWith('reused'))))
    const reused = await writes.endAll(order, reuse)

    expect({ writeHeld, reused, file: daysOnDisk(store), screen: screenOf(view) }).toEqual({
      writeHeld: true,
      reused: 'saved',
      file: { '2026-10-01': otherDayOnDisk, '2026-10-02': ['mine'], '2026-10-05': ['reused'] },
      screen: ['mine'],
    })
  })
})

const restoredFile = () =>
  JSON.stringify(
    {
      days: { '2026-10-01': { ...otherDay(), comments: [{ id: 'c-r', at: 900, text: 'restored comment', updatedAt: 900 }] } },
      metadata: { version: '1.0', lastUpdated: '2026-09-30T00:00:00.000Z' },
    },
    null,
    2,
  )

describe('a save made while a backup of the month is being restored', () => {
  it.each(writeOrders)('is refused when the view read the month empty, and the restored month stays (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, '')
    const service = new DayStatePersistenceService(plugin)
    const view = openView(service)
    await view.days.ensure('2026-10-02')
    const writes = holdEveryWrite(vault, store)

    const restoring = outcome(service.restoreMonth('2026-10', restoredFile()))
    const writeHeld = await writes.held()
    const saving = outcome(view.files.saveDay(october(2), dayWith('mine')))
    const results = await writes.endAll(order, Promise.all([restoring, saving]))

    expect({ writeHeld, results, file: daysOnDisk(store), notices: noticeMock.mock.calls.length }).toEqual({
      writeHeld: true,
      results: ['saved', 'refused'],
      file: { '2026-10-01': ['deleted i-a', 'restored comment'] },
      notices: 1,
    })
  })

  it.each(writeOrders)('keeps the restored day when a view saves from a warm cache (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const view = openView(service)
    await view.days.ensure('2026-10-02')
    const writes = holdEveryWrite(vault, store)

    const restoring = outcome(service.restoreMonth('2026-10', restoredFile()))
    const writeHeld = await writes.held()
    const saving = outcome(view.files.saveDay(october(2), dayWith('mine')))
    const results = await writes.endAll(order, Promise.all([restoring, saving]))

    expect({ writeHeld, results, file: daysOnDisk(store), notices: noticeMock.mock.calls.length }).toEqual({
      writeHeld: true,
      results: ['saved', 'saved'],
      file: { '2026-10-01': ['deleted i-a', 'restored comment'], '2026-10-02': ['mine'] },
      notices: 0,
    })
  })
})

describe('a load waiting for a write of the month', () => {
  it('reads the file once the write fails', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    await a.files.loadDay(october(2))
    const hold = holdOnce()
    vault.modify.mockImplementationOnce(async () => {
      await hold.wait()
      throw new Error('disk full')
    })

    const saving = outcome(a.files.saveDay(october(2), dayWith('not written')))
    const writeHeld = await untilHeld(hold)
    b.days.clear()
    const loading = b.files.loadDay(october(1))
    hold.release()

    expect({ writeHeld, saving: String(await saving), loaded: textsOf(await loading), file: store.get(PATH) === fullFile() }).toEqual({
      writeHeld: true,
      saving: 'Error: disk full',
      loaded: ['kept comment'],
      file: true,
    })
  })

  it.each(writeOrders)('hands every load that waited the month the write landed, so each save keeps its day (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    await a.files.loadDay(october(2))
    const writes = holdEveryWrite(vault, store)

    const first = outcome(a.files.saveDay(october(2), dayWith('on the 2nd')))
    const writeHeld = await writes.held()
    b.days.clear()
    const waiting = [
      outcome(a.files.saveDay(october(3), dayWith('on the 3rd'))),
      outcome(b.files.saveDay(october(5), dayWith('on the 5th'))),
    ]
    const results = await writes.endAll(order, Promise.all([first, ...waiting]))

    expect({ writeHeld, results, file: daysOnDisk(store) }).toEqual({
      writeHeld: true,
      results: ['saved', 'saved', 'saved'],
      file: {
        '2026-10-01': otherDayOnDisk,
        '2026-10-02': ['on the 2nd'],
        '2026-10-03': ['on the 3rd'],
        '2026-10-05': ['on the 5th'],
      },
    })
  })

  it.each(writeOrders)('waits as well for a restore queued behind a write that lands, and saves beside the restored month (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    await a.files.loadDay(october(2))
    const writes = holdEveryWrite(vault, store)

    const saving = outcome(a.files.saveDay(october(2), dayWith('on the 2nd')))
    const writeHeld = await writes.held()
    b.days.clear()
    const waiting = outcome(b.files.saveDay(october(5), dayWith('from b')))
    const restoring = outcome(service.restoreMonth('2026-10', restoredFile()))
    const results = await writes.endAll(order, Promise.all([saving, restoring, waiting]))

    expect({ writeHeld, results, file: daysOnDisk(store), notices: noticeMock.mock.calls.length }).toEqual({
      writeHeld: true,
      results: ['saved', 'saved', 'saved'],
      file: { '2026-10-01': ['deleted i-a', 'restored comment'], '2026-10-05': ['from b'] },
      notices: 0,
    })
  })

  it('waits as well for a restore queued behind a write that then fails, and saves beside the restored month', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    await a.files.loadDay(october(2))
    const failing = holdOnce()
    vault.modify.mockImplementationOnce(async () => {
      await failing.wait()
      throw new Error('disk full')
    })

    const saving = outcome(a.files.saveDay(october(2), dayWith('not written')))
    const failingHeld = await untilHeld(failing)
    const restore = holdOnce()
    vault.modify.mockImplementationOnce(async (file: TFile, content: string) => {
      await restore.wait()
      store.set(file.path, content)
    })
    b.days.clear()
    const waiting = outcome(b.files.saveDay(october(5), dayWith('from b')))
    const restoring = outcome(service.restoreMonth('2026-10', restoredFile()))
    failing.release()
    const restoreHeld = await untilHeld(restore)
    await flush()
    restore.release()
    const results = await Promise.all([saving, restoring, waiting])

    expect({ failingHeld, restoreHeld, results: results.map(String), file: daysOnDisk(store) }).toEqual({
      failingHeld: true,
      restoreHeld: true,
      results: ['Error: disk full', 'saved', 'saved'],
      file: { '2026-10-01': ['deleted i-a', 'restored comment'], '2026-10-05': ['from b'] },
    })
  })
})

describe('the empty month shared while the file reads empty', () => {
  /** A save into the empty file whose write fails, so its day stays only in the shared empty month. */
  const failedSaveIntoEmptyFile = async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, '')
    const service = new DayStatePersistenceService(plugin)
    vault.modify.mockRejectedValueOnce(new Error('disk full'))
    await service.saveDay(october(2), dayWith('not written')).catch(() => undefined)
    return { store, service }
  }

  it('is not handed out again once a save of the month lands', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, '')
    const service = new DayStatePersistenceService(plugin)
    const view = openView(service)
    await view.files.saveDay(october(2), dayWith('written'))

    store.set(PATH, '')
    view.days.clear()

    expect(textsOf(await view.files.loadDay(october(2)))).toBeUndefined()
  })

  it('is not handed out again once a load reads the file whole', async () => {
    const { store, service } = await failedSaveIntoEmptyFile()
    const view = openView(service)
    store.set(PATH, fullFile())
    await view.files.loadDay(october(1))

    store.set(PATH, '')
    view.days.clear()

    expect(textsOf(await view.files.loadDay(october(2)))).toBeUndefined()
  })

  it('is not handed out again once the merge reads the file whole', async () => {
    const { store, service } = await failedSaveIntoEmptyFile()
    const view = openView(service)
    store.set(PATH, fullFile())
    await view.merge()

    store.set(PATH, '')
    view.days.clear()

    expect(textsOf(await view.files.loadDay(october(2)))).toBeUndefined()
  })

  it('outlives a view opening, so a save into the empty file made meanwhile keeps the day being checked', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, '')
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    const check = holdOnce()
    vault.read
      .mockImplementationOnce(async (file: TFile) => store.get(file.path) ?? '')
      .mockImplementationOnce(async (file: TFile) => {
        await check.wait()
        return store.get(file.path) ?? ''
      })
    const writes = holdEveryWrite(vault, store)

    const first = outcome(a.files.saveDay(october(2), dayWith('from a')))
    const checkHeld = await untilHeld(check)
    b.days.clear()
    const second = outcome(b.files.saveDay(october(5), dayWith('from b')))
    const writeHeld = await writes.held()
    check.release()
    const results = await writes.endAll('oldest first', Promise.all([first, second]))

    expect({ checkHeld, writeHeld, results, file: daysOnDisk(store) }).toEqual({
      checkHeld: true,
      writeHeld: true,
      results: ['saved', 'saved'],
      file: { '2026-10-02': ['from a'], '2026-10-05': ['from b'] },
    })
  })
})

type Vault = ReturnType<typeof createPlugin>['vault']
type HeldCall = { kind: 'read' | 'write'; go: () => void; goAsBegun: () => void; fail: (error: Error) => void }

/**
 * Holds every read and write of the vault until the test lets it go. A held call reads or writes the store only then;
 * a read let go with `goAsBegun` returns what the file held when the read began.
 */
const holdVault = (vault: Vault) => {
  const calls: HeldCall[] = []
  const hold = <A extends unknown[], R>(kind: HeldCall['kind'], method: jest.Mock<Promise<R>, A>) => {
    const original = method.getMockImplementation()!
    method.mockImplementation(
      (...args: A) =>
        new Promise<R>((resolve, reject) => {
          const go = () => void original(...args).then(resolve, reject)
          const begun = kind === 'read' ? original(...args) : null
          calls.push({ kind, go, goAsBegun: begun ? () => void begun.then(resolve, reject) : go, fail: reject })
        }),
    )
  }
  hold('read', vault.read)
  hold('write', vault.modify)
  hold('write', vault.create)
  return calls
}

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await flush()
}

type Order = 'the earliest call first' | 'the latest call first'
const orders: Order[] = ['the earliest call first', 'the latest call first']

/** Each round lets go every call held at that moment, one at a time in the order given, until none is left. */
const letAllGo = async (calls: HeldCall[], order: Order) => {
  for (let round = 0; round < 50; round += 1) {
    await settle()
    const held = calls.splice(0)
    if (held.length === 0) return
    for (const call of order === 'the earliest call first' ? held : held.reverse()) {
      call.go()
      await settle()
    }
  }
  throw new Error('calls kept coming')
}

/** Lets the held reads go until a write is held, and takes that write out of the calls. */
const letReadsGoUntilWrite = async (calls: HeldCall[]) => {
  for (let round = 0; round < 20; round += 1) {
    await settle()
    const write = calls.findIndex((call) => call.kind === 'write')
    if (write >= 0) return calls.splice(write, 1)[0]
    calls.shift()?.go()
  }
  throw new Error('no write came')
}

const commentsByDay = (store: Map<string, string>) =>
  Object.fromEntries(Object.entries(savedDays(store)).map(([dateKey, day]) => [dateKey, textsOf(day)]))

describe('two saves that read the month at the same time', () => {
  it.each(orders)('keep both days of a month with no file yet (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    const service = new DayStatePersistenceService(plugin)
    const calls = holdVault(vault)

    const saves = Promise.all([service.saveDay(october(2), dayWith('on the 2nd')), service.saveDay(october(5), dayWith('on the 5th'))])
    await letAllGo(calls, order)
    await saves

    expect(commentsByDay(store)).toEqual({ '2026-10-02': ['on the 2nd'], '2026-10-05': ['on the 5th'] })
  })

  it.each(orders)('keep both days and the other days of a file they read whole (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const calls = holdVault(vault)

    const saves = Promise.all([service.saveDay(october(2), dayWith('on the 2nd')), service.saveDay(october(5), dayWith('on the 5th'))])
    await letAllGo(calls, order)
    await saves

    expectOtherDayKept(store)
    expect(commentsByDay(store)).toEqual({
      '2026-10-01': ['kept comment'],
      '2026-10-02': ['on the 2nd'],
      '2026-10-05': ['on the 5th'],
    })
  })

  it.each(orders)('keep both days when the write they wait for fails (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(2))
    const calls = holdVault(vault)

    const failing = service.saveDay(october(2), dayWith('on the 2nd')).catch((error: Error) => error.message)
    const write = await letReadsGoUntilWrite(calls)
    service.clearCache()
    const saves = Promise.all([service.saveDay(october(5), dayWith('on the 5th')), service.saveDay(october(7), dayWith('on the 7th'))])
    await settle()
    expect(calls).toEqual([])
    write.fail(new Error('disk full'))
    await letAllGo(calls, order)
    await saves

    expect(await failing).toBe('disk full')
    expect(commentsByDay(store)).toEqual({
      '2026-10-01': ['kept comment'],
      '2026-10-05': ['on the 5th'],
      '2026-10-07': ['on the 7th'],
    })
  })

  const saves = [
    ['saveDay', false],
    ['updateDay', false],
    ['mergeAndSaveMonth', false],
    ['endWriteBarrier', false],
    ['endWriteBarrier', true],
  ] as const
  it.each(saves)('protects a pending save when another view fails to read after a cache clear (%s, refresh %s)', async (operation, refresh) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    const key = '2026-10-02'
    const day = await a.days.ensure(key)
    const calls = holdVault(vault)
    b.days.clear()
    const loading = b.days.ensure(key)
    day.comments = [{ id: 'mine', ...newComment('mine'), updatedAt: 2000 }]
    const individualSave = jest.spyOn(a.files, 'saveDay')
    const save = {
      saveDay: () => a.days.persist(key),
      updateDay: () => a.days.mutateSnapshot(key, (state) => {
        state.comments = day.comments
      }),
      mergeAndSaveMonth: () => a.files.mergeAndSaveMonth('2026-10', new Map([[key, day]])),
      endWriteBarrier: async () => {
        a.days.beginWriteBarrier()
        await a.days.persist(key)
        await a.days.endWriteBarrier()
      },
    }
    const saving = outcome(save[operation]())
    await settle()
    expect(calls.map((call) => call.kind)).toEqual(['read', 'read'])
    a.days.clear()
    calls.shift()!.fail(new Error('background read failed'))
    await loading
    // For a read-modify-write, let the pending read take the previous file before sync finishes.
    if (operation === 'updateDay' || operation === 'mergeAndSaveMonth') calls.shift()!.go()
    store.set(PATH, syncedFile())
    const refreshing = refresh ? a.days.ensure(key) : undefined
    await letAllGo(calls, 'the earliest call first')
    if (refreshing) expect(textsOf(await refreshing)).toEqual(['other device today'])

    const result = await saving
    if (operation === 'endWriteBarrier') {
      expect(individualSave).toHaveBeenCalledTimes(1)
      expect(String(result)).toContain('Failed to flush pending day states')
    } else {
      expect(result).toBe('refused')
    }
    expect(fileOrToday(store, syncedFile())).toBe('unchanged')

    const next = outcome(service.saveDay(october(7), dayWith('next')))
    await letAllGo(calls, 'the earliest call first')
    expect({ result: await next, file: todayOnDisk(store) }).toEqual({
      result: 'saved',
      file: { comments: ['other device today'], deleted: ['i-t'] },
    })

    if (operation === 'endWriteBarrier') {
      const merge = a.merge()
      await letAllGo(calls, 'the earliest call first')
      await merge
      a.days.beginWriteBarrier()
      const retry = a.days.endWriteBarrier()
      await letAllGo(calls, 'the earliest call first')
      await retry
      expect(todayOnDisk(store)).toEqual({ comments: ['mine', 'other device today'], deleted: ['i-t'] })
      expectOtherDayKept(store)
    }
  })

  it.each([false, true])('merges a completed local save after a pending background read fails (queued edit %s)', async (queued) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    const calls = holdVault(vault)
    const key = '2026-10-02'
    const loading = b.days.ensure(key)
    const saving = a.files.saveDay(october(2), dayWith('local'))
    await settle()
    expect(calls.map((call) => call.kind)).toEqual(['read', 'read'])
    const background = calls.shift()!
    await letAllGo(calls, 'the earliest call first')
    await saving
    expect(todayOnDisk(store).comments).toEqual(['local'])

    const first = queued ? a.files.saveDay(october(5), dayWith('first')) : undefined
    const writing = queued ? await letReadsGoUntilWrite(calls) : undefined
    const later = queued ? outcome(a.files.saveDay(october(2), dayWith('refused'))) : undefined
    await settle()
    background.fail(new Error('background read failed'))
    await loading
    if (writing) {
      writing.go()
      await letAllGo(calls, 'the earliest call first')
      await first
      expect(await later).toBe('refused')
    }
    store.set(PATH, syncedFile())
    if (queued) {
      const fresh = service.loadDay(october(2))
      await letAllGo(calls, 'the earliest call first')
      expect(textsOf(await fresh)).toEqual(['other device today'])
    }
    const merge = a.merge()
    await letAllGo(calls, 'the earliest call first')
    await merge
    const reloading = a.days.ensure(key)
    await letAllGo(calls, 'the earliest call first')
    await reloading
    expect(todayOnDisk(store)).toEqual({ comments: ['local', 'other device today'], deleted: ['i-t'] })
    expect(screenOf(a)).toEqual(['local', 'other device today'])
    if (queued) expect(textsOf(savedDays(store)['2026-10-05'])).toEqual(['first'])
    expectOtherDayKept(store)
  })

  it.each([
    'unchanged file', 'background finishes first', 'file changes between reads',
    'first', 'after A', 'after a failed read', 'after a failed write',
  ])('checks the confirmed day when C reloads (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    const c = openView(service)
    const key = '2026-10-02'
    const calls = holdVault(vault)
    const finish = async <T>(pending: Promise<T>) => {
      await letAllGo(calls, 'the earliest call first')
      return pending
    }
    const loading = b.days.ensure(key)
    await settle()
    const background = calls.shift()!
    await finish(a.files.saveDay(october(2), dayWith('local')))
    expect(todayOnDisk(store).comments).toEqual(['local'])
    expect(a.files.consumeLocalStateWrite(PATH, store.get(PATH))).toBe(true)
    background.fail(new Error('background read failed'))
    await loading
    const save = () => finish(outcome(c.files.saveDay(october(7), dayWith('next'))))
    if (order === 'file changes between reads') {
      c.days.clear()
      const first = openBackgroundView(service)
      const second = c.days.ensure(key)
      await settle()
      expect(calls.map(call => call.kind)).toEqual(['read', 'read'])
      calls.shift()!.go()
      await first
      store.set(PATH, syncedFile())
      await finish(second)
      expect(await save()).toBe('refused')
      expect(store.get(PATH)).toBe(syncedFile())
      return
    }
    const parallel = order === 'background finishes first'
    if (order === 'unchanged file' || parallel) {
      c.days.clear()
      const reads = vault.read.mock.calls.length
      if (parallel) await finish(Promise.all([openBackgroundView(service), c.days.ensure(key)]))
      else await finish(c.days.ensure(key))
      expect(vault.read).toHaveBeenCalledTimes(reads + (parallel ? 2 : 1))
      expect(screenOf(c)).toEqual(['local'])
      expect(await save()).toBe('saved')
      if (parallel) expect(await save()).toBe('saved')
      expect(noticeMock).not.toHaveBeenCalled()
      const stale = await b.days.ensure(key)
      stale.comments = dayWith('stale').comments
      expect(await finish(outcome(b.days.persist(key)))).toBe('refused')
      expect(textsOf(savedDays(store)['2026-10-07'])).toEqual(['next'])
      expect(todayOnDisk(store).comments).toEqual(['local'])
      return
    }

    store.set(PATH, syncedFile())
    expect(await save()).toBe('refused')
    expect(noticeMock).toHaveBeenCalledTimes(1)
    expect(store.get(PATH)).toBe(syncedFile())
    await finish(c.files.saveDay(new Date(2026, 10, 7), dayWith('November')))
    expect(store.get('LOGS/2026-11-state.json')).toContain('November')
    await finish(c.days.ensure(key))
    expect(screenOf(c)).toEqual(['other device today'])
    if (order === 'after A') {
      b.days.clear()
      await finish(b.days.ensure(key))
      expect(await save()).toBe('refused')
      await finish(a.merge())
      expect(await save()).toBe('refused')
    } else if (order !== 'first') {
      const merge = c.merge()
      await settle()
      const call = order === 'after a failed read' ? calls.shift()! : await letReadsGoUntilWrite(calls)
      call.fail(new Error('merge failed'))
      await finish(merge)
      expect(await save()).toBe('refused')
      expect(store.get(PATH)).toBe(syncedFile())
    }

    await finish(c.merge())
    await finish(c.days.ensure(key))
    expect(screenOf(c)).toEqual(['local', 'other device today'])
    expect(c.days.snapshot(key)?.deletedInstances).toMatchObject([{ instanceId: 'i-t', deletionType: 'temporary' }])
    expect(await save()).toBe('saved')
    await finish(c.days.ensure('2026-10-07'))
    expect(textsOf(c.days.snapshot('2026-10-07') ?? undefined)).toEqual(['next'])
    expect(textsOf(savedDays(store)['2026-10-07'])).toEqual(['next'])
    expect(todayOnDisk(store)).toEqual({ comments: ['local', 'other device today'], deleted: ['i-t'] })
    expectOtherDayKept(store)
  })

  it.each([true, false])('checks a background read failure while a day save waits behind another write (clear %s)', async (clear) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    const c = openView(service)
    const calls = holdVault(vault)
    const loading = b.days.ensure('2026-10-02')
    const first = a.files.saveDay(october(5), dayWith('first'))
    await settle()
    expect(calls.map((call) => call.kind)).toEqual(['read', 'read'])
    const background = calls.shift()!
    const writing = await letReadsGoUntilWrite(calls)
    const saving = outcome(a.files.saveDay(october(2), dayWith('mine')))
    await settle()
    if (clear) a.days.clear()
    background.fail(new Error('background read failed'))
    await loading
    writing.go()
    store.set(PATH, syncedFile())
    await letAllGo(calls, 'the earliest call first')
    await first
    expect({ result: await saving, file: fileOrToday(store, syncedFile()) }).toEqual({
      result: 'refused',
      file: 'unchanged',
    })
    if (!clear) {
      const other = outcome(c.files.saveDay(october(7), dayWith('next')))
      await letAllGo(calls, 'the earliest call first')
      expect({ result: await other, file: todayOnDisk(store) }).toEqual({
        result: 'saved',
        file: { comments: ['other device today'], deleted: ['i-t'] },
      })
      expect(textsOf(savedDays(store)['2026-10-07'])).toEqual(['next'])
      expectOtherDayKept(store)
      return
    }
    const next = outcome(a.files.saveDay(october(7), dayWith('next')))
    await letAllGo(calls, 'the earliest call first')
    expect({ result: await next, file: fileOrToday(store, syncedFile()) }).toEqual({
      result: 'refused',
      file: 'unchanged',
    })
    const fresh = service.loadDay(october(2))
    await letAllGo(calls, 'the earliest call first')
    expect(textsOf(await fresh)).toEqual(['other device today'])

    a.days.clear()
    const afterReload = a.days.ensure('2026-10-02')
    await letAllGo(calls, 'the earliest call first')
    await afterReload
    const retry = a.files.saveDay(october(7), dayWith('next'))
    await letAllGo(calls, 'the earliest call first')
    await retry
    expect(textsOf(savedDays(store)['2026-10-07'])).toEqual(['next'])
    expect(todayOnDisk(store)).toEqual({ comments: ['other device today'], deleted: ['i-t'] })
  })

  it('refuses a save whose read fails after the view cleared its cache', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)
    const calls = holdVault(vault)
    const saving = outcome(service.saveDay(october(2), dayWith('mine')))
    await settle()
    expect(calls.map((call) => call.kind)).toEqual(['read'])
    service.clearCache()
    await letAllGo(calls, 'the earliest call first')
    expect(await saving).toBe('refused')
    expect(store.get(PATH)).toBe(halfWritten())
  })

  it('refuse the save whose read finds the file half written, even when the other read cached the month first', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const calls = holdVault(vault)

    const loading = service.loadDay(october(2))
    const saving = service.saveDay(october(5), dayWith('on the 5th'))
    await settle()
    calls.shift()!.go()
    await loading
    store.set(PATH, halfWritten())
    const refused = expect(saving).rejects.toBeInstanceOf(DayStateUnreadableError)
    await letAllGo(calls, 'the earliest call first')
    await refused

    expect(store.get(PATH)).toBe(halfWritten())
  })
})

/** Lets the held reads go, one at a time, until no read is held. */
const letReadsGo = async (calls: HeldCall[]) => {
  for (let round = 0; round < 20; round += 1) {
    await settle()
    const read = calls.findIndex((call) => call.kind === 'read')
    if (read < 0) return
    calls.splice(read, 1)[0].go()
  }
  throw new Error('reads kept coming')
}

/** Lets the held reads go, one at a time, until `work` settles. */
const letReadsGoUntilSettled = async (calls: HeldCall[], work: Promise<unknown>) => {
  let settled = false
  void work.then(() => (settled = true))
  for (let round = 0; round < 20 && !settled; round += 1) {
    await settle()
    if (settled) return
    const read = calls.findIndex((call) => call.kind === 'read')
    if (read >= 0) calls.splice(read, 1)[0].go()
  }
  if (!settled) throw new Error('the work did not settle')
}

const deletedPathsOn = (store: Map<string, string>, dateKey: string) =>
  savedDays(store)[dateKey]?.deletedInstances.map((entry) => entry.path)

describe('edits queued across a month restore (LEV-629)', () => {
  it.each(['late clear', 'early clear', 'no error'])('persists the same edit queued after a failed save (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, syncedFile(dayWith('old')))
    const service = new DayStatePersistenceService(plugin)
    const view = openView(service)
    const key = '2026-10-01'
    const day = await view.days.ensure(key)
    const calls = holdVault(vault)
    const edit = (text: string) => {
      day.comments![0].text = text
      return outcome(view.days.persist(key))
    }

    const first = edit('earlier')
    const writing = await letReadsGoUntilWrite(calls)
    const second = edit('mid')
    const third = edit('edited')
    const restoring = service.restoreMonth('2026-10', syncedFile(dayWith('backup')))
    writing.go()
    const restore = await letReadsGoUntilWrite(calls)
    restore.go()
    await restoring
    const pending = await letReadsGoUntilWrite(calls)
    expect(commentsByDay(store)).toEqual({ [key]: ['kept comment'], '2026-10-02': ['backup'] })

    const failure = new Error('disk full')
    if (order === 'early clear') view.days.clear()
    if (order === 'no error') pending.go()
    else pending.fail(failure)
    await letAllGo(calls, 'the earliest call first')
    expect(await first).toBe('saved')
    expect(await second).toBe(order === 'no error' ? 'saved' : failure)
    expect(await third).toBe('saved')
    if (order !== 'early clear') view.days.clear()
    expect(commentsByDay(store)).toEqual({ [key]: ['edited'], '2026-10-02': ['backup'] })
    const reread = new DayStatePersistenceService(plugin).loadDay(october(1))
    await letAllGo(calls, 'the earliest call first')
    expect(textsOf(await reread)).toEqual(['edited'])
  })

  it.each([1, 2])('keeps the restored second day beside the second edit of the first day (%i views)', async (views) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, syncedFile(dayWith('old')))
    const service = new DayStatePersistenceService(plugin)
    const editor = openView(service)
    await editor.days.ensure('2026-10-01')
    if (views === 2) await openView(service).days.ensure('2026-10-02')
    const calls = holdVault(vault)

    editor.days.updateComment('c-1', 'earlier', '2026-10-01')
    const first = await letReadsGoUntilWrite(calls)
    editor.days.updateComment('c-1', 'edited', '2026-10-01')
    const restoring = service.restoreMonth('2026-10', syncedFile(dayWith('backup')))
    first.go()
    const restore = await letReadsGoUntilWrite(calls)
    expect(commentsByDay(store)).toEqual({ '2026-10-01': ['earlier'], '2026-10-02': ['old'] })
    await settle()
    restore.go()
    await restoring
    expect(commentsByDay(store)).toEqual({ '2026-10-01': ['kept comment'], '2026-10-02': ['backup'] })

    await letAllGo(calls, 'the earliest call first')
    expect(commentsByDay(store)).toEqual({ '2026-10-01': ['edited'], '2026-10-02': ['backup'] })
    expect(noticeMock).not.toHaveBeenCalled()
  })

  it('keeps the restored day when restoration queues as the saver takes the cached month', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const view = service.forView()
    await view.loadDay(october(1))

    const saving = view.saveDay(october(2), dayWith('edited'))
    const restoring = service.restoreMonth('2026-10', restoredFile())
    await Promise.all([saving, restoring])

    expect(textsOf(savedDays(store)['2026-10-01'])).toEqual(['restored comment'])
  })

  it('uses the last of two restores and lets another month save while they wait', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const view = service.forView()
    await view.loadDay(october(1))
    const hold = holdOnce()
    vault.modify.mockImplementationOnce(async (file, content) => {
      await hold.wait()
      store.set(file.path, content)
    })

    const first = service.restoreMonth('2026-10', syncedFile(dayWith('first')))
    expect(await untilHeld(hold)).toBe(true)
    const last = service.restoreMonth('2026-10', restoredFile())
    const edit = view.updateDay(october(2), () => dayWith('edited'))
    await view.saveDay(new Date(2026, 10, 1), dayWith('November'))
    expect(store.get('LOGS/2026-11-state.json')).toContain('November')
    hold.release()
    await Promise.all([first, last, edit])
    expect(daysOnDisk(store)).toEqual({
      '2026-10-01': ['deleted i-a', 'restored comment'],
      '2026-10-02': ['edited'],
    })
  })

  it('replaces the whole month, then accepts an edit after the restore', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, syncedFile(dayWith('old')))
    const service = new DayStatePersistenceService(plugin)
    const view = service.forView()
    await view.saveDay(october(5), dayWith('before'))
    await service.restoreMonth('2026-10', restoredFile())
    expect(daysOnDisk(store)).toEqual({ '2026-10-01': ['deleted i-a', 'restored comment'] })
    await view.saveDay(october(2), dayWith('after'))
    expect(daysOnDisk(store)).toEqual({
      '2026-10-01': ['deleted i-a', 'restored comment'],
      '2026-10-02': ['after'],
    })
  })

  it('reports a failed restore and lets the waiting save use the original month', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const view = service.forView()
    await view.loadDay(october(1))
    const calls = holdVault(vault)

    const restoring = outcome(service.restoreMonth('2026-10', restoredFile()))
    const restore = await letReadsGoUntilWrite(calls)
    const saving = view.saveDay(october(2), dayWith('edited'))
    await settle()
    const error = new Error('disk full')
    restore.fail(error)
    await letAllGo(calls, 'the earliest call first')
    expect(await restoring).toBe(error)
    await saving
    expect(daysOnDisk(store)).toEqual({ '2026-10-01': otherDayOnDisk, '2026-10-02': ['edited'] })
  })

  it('reports a failed save after restoration and continues with the restored month', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(1))
    const calls = holdVault(vault)

    const restoring = service.restoreMonth('2026-10', restoredFile())
    const restore = await letReadsGoUntilWrite(calls)
    const saving = outcome(service.saveDay(october(2), dayWith('edited')))
    await settle()
    restore.go()
    await restoring
    const error = new Error('disk full')
    const write = await letReadsGoUntilWrite(calls)
    write.fail(error)
    await letAllGo(calls, 'the earliest call first')
    expect(await saving).toBe(error)
    expect(daysOnDisk(store)).toEqual({ '2026-10-01': ['deleted i-a', 'restored comment'] })
    const next = service.saveDay(october(2), dayWith('next edit'))
    await letAllGo(calls, 'the earliest call first')
    await next
    expect(daysOnDisk(store)).toEqual({
      '2026-10-01': ['deleted i-a', 'restored comment'],
      '2026-10-02': ['next edit'],
    })
  })
})

describe('a write of the month still running while the month is read again (LEV-631)', () => {
  it('is kept by a save made after a merge that began while the month was not cached', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(2))
    const calls = holdVault(vault)

    const first = outcome(service.saveDay(october(2), dayWith('on the 2nd')))
    const write = await letReadsGoUntilWrite(calls)
    service.clearCache()
    const merging = service.mergeExternalChange('2026-10')
    await letReadsGo(calls)
    const second = outcome(service.saveDay(october(5), dayWith('on the 5th')))
    await settle()
    calls.unshift(write)
    await letAllGo(calls, 'the earliest call first')
    await merging

    expect({ saves: await Promise.all([first, second]), file: commentsByDay(store) }).toEqual({
      saves: ['saved', 'saved'],
      file: { '2026-10-01': ['kept comment'], '2026-10-02': ['on the 2nd'], '2026-10-05': ['on the 5th'] },
    })
  })

  it('keeps the day a write barrier flush writes when a view saves from the cache meanwhile', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(2))
    const calls = holdVault(vault)

    const flushing = outcome(service.mergeAndSaveMonth('2026-10', new Map([['2026-10-05', dayWith('on the 5th')]])))
    const write = await letReadsGoUntilWrite(calls)
    const saving = outcome(service.saveDay(october(2), dayWith('on the 2nd')))
    await settle()
    calls.unshift(write)
    await letAllGo(calls, 'the earliest call first')

    expect({ results: await Promise.all([flushing, saving]), file: commentsByDay(store) }).toEqual({
      results: ['saved', 'saved'],
      file: { '2026-10-01': ['kept comment'], '2026-10-02': ['on the 2nd'], '2026-10-05': ['on the 5th'] },
    })
  })

  it.each(orders)('is kept by renaming a task file, and the rename is kept too (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(2))
    const calls = holdVault(vault)

    const saving = outcome(service.saveDay(october(2), dayWith('on the 2nd')))
    const write = await letReadsGoUntilWrite(calls)
    const renaming = outcome(service.renameTaskPath('TASKS/a.md', 'TASKS/z.md'))
    await letReadsGo(calls)
    calls.unshift(write)
    await letAllGo(calls, order)

    expect({
      results: await Promise.all([saving, renaming]),
      file: commentsByDay(store),
      renamed: deletedPathsOn(store, '2026-10-01'),
    }).toEqual({
      results: ['saved', 'saved'],
      file: { '2026-10-01': ['kept comment'], '2026-10-02': ['on the 2nd'] },
      renamed: ['TASKS/z.md'],
    })
  })

  it.each(['the restore lands before the read returns', 'the read returns before the restore lands'])(
    'keeps a restore that begins while a save reads the month, beside the saved day (%s)',
    async (first) => {
      const { plugin, store, vault } = createPlugin()
      store.set(PATH, fullFile())
      const service = new DayStatePersistenceService(plugin)
      const calls = holdVault(vault)

      const saving = outcome(service.saveDay(october(5), dayWith('on the 5th')))
      await settle()
      const read = calls.splice(0)[0]
      const restoring = outcome(service.restoreMonth('2026-10', restoredFile()))
      const write = await letReadsGoUntilWrite(calls)
      if (first === 'the restore lands before the read returns') {
        write.go()
        await settle()
        read.goAsBegun()
      } else {
        read.go()
        await settle()
        write.go()
      }
      await letAllGo(calls, 'the earliest call first')

      expect({ results: await Promise.all([restoring, saving]), file: daysOnDisk(store) }).toEqual({
        results: ['saved', 'saved'],
        file: { '2026-10-01': ['deleted i-a', 'restored comment'], '2026-10-05': ['on the 5th'] },
      })
    },
  )

  it.each(['the earlier save reads first', 'the later save reads first'])(
    'keeps both days of two saves that read at once when the cache drops after the first write begins (%s)',
    async (order) => {
      const { plugin, store, vault } = createPlugin()
      store.set(PATH, fullFile())
      const service = new DayStatePersistenceService(plugin)
      const calls = holdVault(vault)

      const saves = Promise.all([
        outcome(service.saveDay(october(2), dayWith('on the 2nd'))),
        outcome(service.saveDay(october(5), dayWith('on the 5th'))),
      ])
      await settle()
      const reads = calls.splice(0)
      const [firstRead, secondRead] = order === 'the earlier save reads first' ? reads : reads.reverse()
      firstRead.go()
      const write = await letReadsGoUntilWrite(calls)
      service.clearCache()
      secondRead.go()
      await settle()
      calls.unshift(write)
      await letAllGo(calls, 'the earliest call first')

      expect({ saves: await saves, file: commentsByDay(store) }).toEqual({
        saves: ['saved', 'saved'],
        file: { '2026-10-01': ['kept comment'], '2026-10-02': ['on the 2nd'], '2026-10-05': ['on the 5th'] },
      })
    },
  )

  it('reads the file again for each write that begins during its read, and ends once a read finds none', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const calls = holdVault(vault)

    const loading = service.loadDay(october(1))
    const restores: Array<Promise<unknown>> = []
    for (let round = 0; round < 3; round += 1) {
      await settle()
      const read = calls.findIndex((call) => call.kind === 'read')
      expect({ round, readHeld: read >= 0 }).toEqual({ round, readHeld: true })
      const loadRead = calls.splice(read, 1)[0]
      restores.push(outcome(service.restoreMonth('2026-10', restoredFile())))
      const write = await letReadsGoUntilWrite(calls)
      loadRead.go()
      await settle()
      write.fail(new Error('disk full'))
      await letReadsGoUntilSettled(calls, restores[round])
    }
    await letAllGo(calls, 'the earliest call first')

    expect({ loaded: textsOf(await loading), restores: (await Promise.all(restores)).map(String) }).toEqual({
      loaded: ['kept comment'],
      restores: ['Error: disk full', 'Error: disk full', 'Error: disk full'],
    })
  })
})

describe('a write barrier flush that fails while a save made meanwhile waits behind it (LEV-631)', () => {
  it('keeps that save and the save after it, so the merged month reaches the file only through that save', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(2))
    const calls = holdVault(vault)

    const flushing = outcome(service.mergeAndSaveMonth('2026-10', new Map([['2026-10-05', dayWith('on the 5th')]])))
    const flushWrite = await letReadsGoUntilWrite(calls)
    const saving = outcome(service.saveDay(october(2), dayWith('on the 2nd')))
    await settle()
    flushWrite.fail(new Error('disk full'))
    const saveWrite = await letReadsGoUntilWrite(calls)
    const later = outcome(service.saveDay(october(7), dayWith('on the 7th')))
    await settle()
    calls.unshift(saveWrite)
    await letAllGo(calls, 'the earliest call first')

    expect({ results: (await Promise.all([flushing, saving, later])).map(String), file: commentsByDay(store) }).toEqual({
      results: ['Error: disk full', 'saved', 'saved'],
      file: {
        '2026-10-01': ['kept comment'],
        '2026-10-02': ['on the 2nd'],
        '2026-10-05': ['on the 5th'],
        '2026-10-07': ['on the 7th'],
      },
    })
  })
})

describe('renaming a task file (LEV-631)', () => {
  it.each([
    [1, 'read'], [1, 'append'], [2, 'read'], [2, 'append'],
  ] as const)('keeps both edits in %i view(s) when the same turn starts with %s', async (count, first) => {
    const { plugin, store, vault } = createPlugin()
    const raw = syncedFile(dayWith('old'))
    store.set(PATH, raw)
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = count === 1 ? a : openView(service)
    await a.days.ensure('2026-10-01')
    await b.days.ensure('2026-10-02')
    const persist = jest.spyOn(b.days, 'persist')
    let release!: (value: string) => void
    vault.read.mockImplementationOnce(() => new Promise<string>((resolve) => { release = resolve }))

    const renaming = a.days.renameTaskPath('TASKS/a.md', 'TASKS/z.md')
    if (first === 'read') release(raw)
    b.days.addComment({ text: 'added', at: 3000 }, '2026-10-02')
    if (first === 'append') release(raw)
    await Promise.all([renaming, persist.mock.results[0].value])

    expect({
      path: deletedPathsOn(store, '2026-10-01'),
      comments: commentsByDay(store),
      notices: noticeMock.mock.calls.length,
    }).toEqual({
      path: ['TASKS/z.md'],
      comments: { '2026-10-01': ['kept comment'], '2026-10-02': ['old', 'added'] },
      notices: 0,
    })
  })

  it.each(['rename', 'save'])('keeps the new temporary deletion path and both comments when %s reads first', async (first) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, syncedFile(dayWith('old')))
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    await a.days.ensure('2026-10-01')
    await b.days.ensure('2026-10-02')
    const calls = holdVault(vault)
    const rename = () => a.days.renameTaskPath('TASKS/a.md', 'TASKS/z.md')
    const append = () => b.days.addComment({ text: 'added', at: 3000 }, '2026-10-02')

    const renaming = first === 'rename' ? rename() : undefined
    if (first === 'save') append()
    await settle()
    const read = calls.shift()!
    expect(read.kind).toBe('read')
    const pending = renaming ?? rename()
    if (first === 'rename') append()
    await settle()
    read.goAsBegun()
    await letAllGo(calls, 'the earliest call first')
    await pending

    expect(commentsByDay(store)).toEqual({ '2026-10-01': ['kept comment'], '2026-10-02': ['old', 'added'] })
    expect(savedDays(store)['2026-10-01'].deletedInstances).toEqual([
      expect.objectContaining({ path: 'TASKS/z.md', instanceId: 'i-a', deletionType: 'temporary' }),
    ])
    expect(noticeMock).not.toHaveBeenCalled()
  })
  it('backs up the month before writing it, as a save does', async () => {
    const { plugin, store, backups } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)

    await service.renameTaskPath('TASKS/a.md', 'TASKS/z.md')

    expect({
      backups: [...backups.values()],
      backupPaths: [...backups.keys()].map(isStateBackupPath),
      renamed: deletedPathsOn(store, '2026-10-01'),
    }).toEqual({ backups: [fullFile()], backupPaths: [true], renamed: ['TASKS/z.md'] })
  })

  it('leaves a file it cannot read as it is, and logs it', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)
    const warn = jest.spyOn(console, 'warn')

    await service.renameTaskPath('TASKS/a.md', 'TASKS/z.md')

    expect(store.get(PATH)).toBe(halfWritten())
    expect(warn).toHaveBeenCalledWith('[DayStatePersistenceService] Failed to rename task path', PATH, expect.anything())
  })

  it.each(orders)('keeps the rename when a view saves from the cache while the rename is written (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(2))
    const calls = holdVault(vault)

    const renaming = outcome(service.renameTaskPath('TASKS/a.md', 'TASKS/z.md'))
    const write = await letReadsGoUntilWrite(calls)
    const saving = outcome(service.saveDay(october(2), dayWith('on the 2nd')))
    await settle()
    calls.unshift(write)
    await letAllGo(calls, order)

    expect({
      results: await Promise.all([renaming, saving]),
      file: commentsByDay(store),
      renamed: deletedPathsOn(store, '2026-10-01'),
    }).toEqual({
      results: ['saved', 'saved'],
      file: { '2026-10-01': ['kept comment'], '2026-10-02': ['on the 2nd'] },
      renamed: ['TASKS/z.md'],
    })
  })

  it.each(orders)('reads the file again when a save of the month begins during its read, and keeps both (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(2))
    const calls = holdVault(vault)

    const renaming = outcome(service.renameTaskPath('TASKS/a.md', 'TASKS/z.md'))
    await settle()
    const renameRead = calls.splice(0)[0]
    const saving = outcome(service.saveDay(october(2), dayWith('on the 2nd')))
    const write = await letReadsGoUntilWrite(calls)
    renameRead.go()
    await settle()
    calls.unshift(write)
    await letAllGo(calls, order)

    expect({
      results: await Promise.all([renaming, saving]),
      file: commentsByDay(store),
      renamed: deletedPathsOn(store, '2026-10-01'),
    }).toEqual({
      results: ['saved', 'saved'],
      file: { '2026-10-01': ['kept comment'], '2026-10-02': ['on the 2nd'] },
      renamed: ['TASKS/z.md'],
    })
  })
})

describe('a merge beside a cached day save (LEV-631)', () => {
  it.each(['backup', 'modify'])('keeps only the new hidden path when merging during rename %s', async (phase) => {
    const { plugin, store, vault } = createPlugin()
    const key = '2026-10-01'
    const original = otherDay()
    original.hiddenRoutines = [{ path: 'TASKS/a.md', instanceId: null, hiddenAt: 1000 }]
    const file = (second: DayState) => JSON.stringify({
      days: { [key]: original, '2026-10-02': second },
      metadata: { version: '1.0', lastUpdated: '2026-10-02T00:00:00.000Z' },
    })
    const second = dayWith('second')
    store.set(PATH, file(second))
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    await a.days.ensure(key)
    await b.days.ensure('2026-10-02')
    second.comments!.push({ id: 'incoming', at: 3000, text: 'incoming', updatedAt: 3000 })
    store.set(PATH, file(second))

    const hold = holdOnce()
    if (phase === 'backup') {
      vault.adapter.write.mockImplementationOnce(hold.wait)
    } else {
      vault.modify.mockImplementationOnce(async (target, content) => {
        await hold.wait()
        store.set(target.path, content)
      })
    }
    const rename = a.days.renameTaskPath('TASKS/a.md', 'TASKS/z.md')
    expect(await untilHeld(hold)).toBe(true)
    const merge = b.merge()
    await settle()
    hold.release()
    await Promise.all([rename, merge])

    const fresh = makeDayStore(new DayStatePersistenceService(plugin))
    await fresh.ensure(key)
    expect(fresh.isHidden({ dateKey: key, instanceId: 'other', path: 'TASKS/z.md' })).toBe(true)
    expect(fresh.isHidden({ dateKey: key, instanceId: 'other', path: 'TASKS/a.md' })).toBe(false)
    expect(deletedPathsOn(store, key)).toEqual(['TASKS/z.md'])
    expect(textsOf(await fresh.ensure('2026-10-02'))).toEqual(['second', 'incoming'])
  })

  async function holdRename(arrival: string) {
    const { plugin, store, vault } = createPlugin()
    const one = '2026-10-01'
    const two = '2026-10-02'
    const first = otherDay()
    first.comments = dayWith('first').comments
    first.hiddenRoutines = [{ path: 'TASKS/a.md', instanceId: null, hiddenAt: 1000 }]
    const second = dayWith('second')
    const file = () => JSON.stringify({
      days: { [one]: first, [two]: second },
      metadata: { version: '1.0', lastUpdated: '2026-10-02T00:00:00.000Z' },
    })
    store.set(PATH, file())
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    await a.days.ensure(one)
    await b.days.ensure(two)
    second.comments!.push({ id: 'incoming', at: 3000, text: 'incoming', updatedAt: 3000 })
    if (arrival === 'before') store.set(PATH, file())

    const hold = holdOnce()
    vault.modify.mockImplementationOnce(async (target, content) => {
      await hold.wait()
      store.set(target.path, content)
    })
    const rename = a.days.renameTaskPath('TASKS/a.md', 'TASKS/z.md')
    expect(await untilHeld(hold)).toBe(true)
    expect(vault.modify.mock.calls[0][1].includes('incoming')).toBe(arrival === 'before')
    if (arrival === 'during') store.set(PATH, file())
    return { plugin, store, service, a, b, one, two, second, file, hold, rename }
  }

  it.each(['before', 'during'])('keeps a comment arriving %s the rename write when both views merge', async (arrival) => {
    const { plugin, store, a, b, one, two, hold, rename } = await holdRename(arrival)
    const imports = [a.merge(), b.merge()]
    await settle()
    hold.release()
    await Promise.all([rename, ...imports])
    await a.merge()

    const fresh = makeDayStore(new DayStatePersistenceService(plugin))
    const disk = savedDays(store)
    for (const days of [disk, { [one]: await fresh.ensure(one), [two]: await fresh.ensure(two) }]) {
      expect(days[one].hiddenRoutines.map(entry => entry.path)).toEqual(['TASKS/z.md'])
      expect(days[one].deletedInstances.map(entry => [entry.path, entry.deletionType])).toEqual([['TASKS/z.md', 'temporary']])
      expect(textsOf(days[one])).toEqual(['first'])
      expect(textsOf(days[two])).toEqual(['second', 'incoming'])
    }
    expect(fresh.isHidden({ dateKey: one, instanceId: 'other', path: 'TASKS/a.md' })).toBe(false)
    expect(fresh.isHidden({ dateKey: one, instanceId: 'other', path: 'TASKS/z.md' })).toBe(true)
    expect(noticeMock).not.toHaveBeenCalled()
  })

  it.each<[string, number]>([
    ['edit', 1], ['deletion', 1], ['edit', 2], ['deletion', 2], ['append', 2],
  ])('keeps the latest %s across %i notifications during a rename', async (change, count) => {
    const { plugin, store, a, b, one, two, second, file, hold, rename } = await holdRename('during')
    const imports = []
    if (count === 2) {
      imports.push(a.merge(), b.merge())
      await settle()
    }
    if (change === 'append') {
      second.comments!.push({ id: 'later', at: 4000, text: 'later', updatedAt: 4000 })
    } else {
      const update = change === 'edit' ? { text: 'edited' } : { deletedAt: 4000 }
      second.comments![1] = { ...second.comments![1], ...update, updatedAt: 4000 }
    }
    store.set(PATH, file())
    imports.push(a.merge(), b.merge())
    await settle()
    hold.release()
    await Promise.all([rename, ...imports])
    await a.merge()

    const fresh = makeDayStore(new DayStatePersistenceService(plugin))
    expect(savedDays(store)[two].comments).toEqual(second.comments)
    expect((await fresh.ensure(two)).comments).toEqual(second.comments)
    const visible = second.comments!.filter(c => !c.deletedAt).map(c => c.text)
    expect(fresh.getComments({ dateKey: two }).map(c => c.text).sort()).toEqual(visible.sort())
    expect((await fresh.ensure(one)).hiddenRoutines.map(entry => entry.path)).toEqual(['TASKS/z.md'])
    expect(deletedPathsOn(store, one)).toEqual(['TASKS/z.md'])
  })

  it('discards both notifications when a whole month is restored during a rename', async () => {
    const { service, store, a, b, second, file, hold, rename } = await holdRename('during')
    const imports = [a.merge(), b.merge()]
    await settle()
    second.comments!.push({ id: 'later', at: 4000, text: 'later', updatedAt: 4000 })
    store.set(PATH, file())
    imports.push(a.merge(), b.merge())
    await settle()
    const restore = service.restoreMonth('2026-10', restoredFile())
    hold.release()
    await Promise.all([rename, restore, ...imports])
    await b.merge()
    expect(daysOnDisk(store)).toEqual({ '2026-10-01': ['deleted i-a', 'restored comment'] })
  })

  it.each([true, false])('keeps both appends when the later input repeats the first one (%s)', async (includesIncoming) => {
    const { plugin, store, vault } = createPlugin()
    const second = dayWith('second')
    store.set(PATH, syncedFile(second))
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    const first = await a.days.ensure('2026-10-01')
    await b.days.ensure('2026-10-02')
    const incoming = { id: 'incoming', at: 3000, text: 'incoming', updatedAt: 3000 }
    second.comments!.push(incoming)
    const initial = syncedFile(second)
    store.set(PATH, initial)
    const hold = holdOnce()
    vault.read.mockImplementationOnce(async () => {
      await hold.wait()
      return initial
    })
    const merge = b.merge()
    expect(await untilHeld(hold)).toBe(true)
    first.comments!.push({ id: 'latest', at: 3000, text: 'latest', updatedAt: 3000 })
    await a.days.persist('2026-10-01')
    const later = includesIncoming ? second : dayWith('second')
    later.comments!.push({ id: 'later', at: 4000, text: 'later', updatedAt: 4000 })
    store.set(PATH, syncedFile(later))
    hold.release()
    await merge
    await b.merge()

    const reader = new DayStatePersistenceService(plugin)
    expect(textsOf(await reader.loadDay(october(1)))).toEqual(['kept comment', 'latest'])
    expect(textsOf(await reader.loadDay(october(2)))?.sort()).toEqual(['incoming', 'later', 'second'])
    expect(noticeMock).not.toHaveBeenCalled()
  })

  it.each(['read', 'write'])('keeps the incoming comment on another day during a pending %s', async (op) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, syncedFile(dayWith('second')))
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    const first = await a.days.ensure('2026-10-01')
    await b.days.ensure('2026-10-02')
    const second = dayWith('second')
    second.comments!.push({ id: 'incoming', at: 3000, text: 'incoming', updatedAt: 3000 })
    store.set(PATH, syncedFile(second))
    first.comments!.push({ id: 'latest', at: 3000, text: 'latest', updatedAt: 3000 })
    const calls = holdVault(vault)

    const early = op === 'read' ? b.merge() : a.days.persist('2026-10-01')
    await settle()
    const pending = op === 'read' ? calls.shift()! : await letReadsGoUntilWrite(calls)
    expect(pending.kind).toBe(op)
    const late = op === 'read' ? a.days.persist('2026-10-01') : b.merge()
    await letAllGo(calls, 'the earliest call first')
    pending.goAsBegun()
    await letAllGo(calls, 'the earliest call first')
    await Promise.all([early, late])

    expect(commentsByDay(store)).toEqual({
      '2026-10-01': ['kept comment', 'latest'],
      '2026-10-02': ['second', 'incoming'],
    })
    expect(deletedPathsOn(store, '2026-10-01')).toEqual(['TASKS/a.md'])
    expect(noticeMock).not.toHaveBeenCalled()
  })
})

describe('a failed reread after a day save (LEV-631)', () => {
  const incoming = { id: 'incoming', at: 3000, text: 'incoming', updatedAt: 3000 }

  async function failReread() {
    const { plugin, store, vault } = createPlugin()
    const second = dayWith('second')
    store.set(PATH, syncedFile(second))
    const service = new DayStatePersistenceService(plugin)
    const a = openView(service)
    const b = openView(service)
    const first = await a.days.ensure('2026-10-01')
    await b.days.ensure('2026-10-02')
    second.comments!.push(incoming)
    const initial = syncedFile(second)
    store.set(PATH, initial)
    const hold = holdOnce()
    vault.read.mockImplementationOnce(async () => {
      await hold.wait()
      return initial
    })
    const merge = b.merge()
    expect(await untilHeld(hold)).toBe(true)
    first.comments!.push({ id: 'latest', at: 3000, text: 'latest', updatedAt: 3000 })
    await a.days.persist('2026-10-01')
    const fault = new Error('reread unavailable')
    vault.read.mockRejectedValueOnce(fault)
    hold.release()
    expect(await merge).toEqual([])
    expect(console.error).toHaveBeenCalledWith(expect.any(String), fault)
    expect(vault.modify).toHaveBeenCalledTimes(1)
    expect(textsOf(savedDays(store)['2026-10-02'])).toEqual(['second'])
    return { plugin, store, vault, service, a, b }
  }

  it.each(['same view', 'other view', 'cleared cache', 'later append'])('recovers the comment once on notification (%s)', async (scenario) => {
    const { plugin, store, vault, a, b } = await failReread()
    const view = scenario === 'same view' ? b : a
    const expected = ['incoming', 'second']
    if (scenario === 'cleared cache') view.days.clear()
    if (scenario === 'later append') {
      const later = dayWith('second')
      later.comments!.push({ id: 'later', at: 4000, text: 'later', updatedAt: 4000 })
      store.set(PATH, syncedFile(later))
      expected.push('later')
    }
    expect(await view.merge()).toContain('2026-10-02')
    await b.merge()
    expect(vault.modify).toHaveBeenCalledTimes(2)
    const reader = new DayStatePersistenceService(plugin)
    expect(textsOf(await reader.loadDay(october(1)))).toEqual(['kept comment', 'latest'])
    expect(textsOf(await reader.loadDay(october(2)))?.sort()).toEqual(expected.sort())
    expect(noticeMock).not.toHaveBeenCalled()
  })

  it.each(['edit', 'deletion'])('respects a newer %s on notification', async (action) => {
    const { plugin, store, a } = await failReread()
    const latest = { ...incoming, updatedAt: 4000, ...(action === 'edit' ? { text: 'edited' } : { deletedAt: 4000 }) }
    const later = dayWith('second')
    later.comments!.push(latest)
    store.set(PATH, syncedFile(later))
    await a.merge()
    expect((await new DayStatePersistenceService(plugin).loadDay(october(2))).comments).toEqual(later.comments)
  })

  it('discards the comment when a whole month is restored before notification', async () => {
    const { service, store, vault, b } = await failReread()
    await service.restoreMonth('2026-10', restoredFile())
    await b.merge()
    expect(vault.modify).toHaveBeenCalledTimes(2)
    expect(daysOnDisk(store)).toEqual({ '2026-10-01': ['deleted i-a', 'restored comment'] })
  })

  it('keeps the comment when the restore fails', async () => {
    const { service, store, vault, b } = await failReread()
    const fault = new Error('restore failed')
    vault.modify.mockRejectedValueOnce(fault)
    await expect(service.restoreMonth('2026-10', restoredFile())).rejects.toBe(fault)
    await b.merge()
    expect(textsOf(savedDays(store)['2026-10-02'])).toEqual(['second', 'incoming'])
  })

  it('waits for another notification if the file still cannot be read or the write fails', async () => {
    const { store, vault, a, b } = await failReread()
    vault.read.mockRejectedValueOnce(new Error('still unavailable'))
    expect(await a.merge()).toEqual([])
    expect(vault.modify).toHaveBeenCalledTimes(1)
    vault.modify.mockRejectedValueOnce(new Error('merge write failed'))
    await b.files.mergeExternalChange('2026-10')
    expect(vault.modify).toHaveBeenCalledTimes(2)
    expect(textsOf(savedDays(store)['2026-10-02'])).toEqual(['second'])
    await a.merge()
    expect(vault.modify).toHaveBeenCalledTimes(3)
    expect(textsOf(savedDays(store)['2026-10-02'])).toEqual(['second', 'incoming'])
  })
})

describe('a merge whose read returns while a restore of the month is being written (LEV-631)', () => {
  it('discards the previous file when a restore finishes during a warm merge read', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, syncedFile(dayWith('old')))
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(1))
    const calls = holdVault(vault)
    const merging = service.forView().mergeExternalChange('2026-10')
    await settle()
    const read = calls.shift()!
    const restoring = service.restoreMonth('2026-10', restoredFile())
    await letAllGo(calls, 'the earliest call first')
    await restoring
    read.goAsBegun()
    await letAllGo(calls, 'the earliest call first')
    await merging
    expect(daysOnDisk(store)).toEqual({ '2026-10-01': ['deleted i-a', 'restored comment'] })
    expect(vault.modify).toHaveBeenCalledTimes(1)
  })

  it('reads the file again, so a save after it keeps the restore', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const calls = holdVault(vault)

    const merging = service.mergeExternalChange('2026-10')
    await settle()
    const mergeRead = calls.splice(0)[0]
    const restoring = outcome(service.restoreMonth('2026-10', restoredFile()))
    const write = await letReadsGoUntilWrite(calls)
    mergeRead.go()
    await settle()
    const saving = outcome(service.saveDay(october(5), dayWith('on the 5th')))
    await settle()
    calls.unshift(write)
    await letAllGo(calls, 'the earliest call first')
    await merging

    expect({ results: await Promise.all([restoring, saving]), file: daysOnDisk(store) }).toEqual({
      results: ['saved', 'saved'],
      file: { '2026-10-01': ['deleted i-a', 'restored comment'], '2026-10-05': ['on the 5th'] },
    })
  })
})

describe('a read that returns the file as it was before a write that began and landed during the read (LEV-631)', () => {
  it('reads again for a merge, so a save after the merge keeps the day that write saved, even once the cache drops', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(2))
    const calls = holdVault(vault)

    const merging = service.mergeExternalChange('2026-10')
    await settle()
    const mergeRead = calls.splice(0)[0]
    const first = outcome(service.saveDay(october(2), dayWith('on the 2nd')))
    ;(await letReadsGoUntilWrite(calls)).go()
    await settle()
    service.clearCache()
    mergeRead.goAsBegun()
    await letAllGo(calls, 'the earliest call first')
    await merging
    const second = outcome(service.saveDay(october(5), dayWith('on the 5th')))
    await letAllGo(calls, 'the earliest call first')

    expect({ saves: await Promise.all([first, second]), file: commentsByDay(store) }).toEqual({
      saves: ['saved', 'saved'],
      file: { '2026-10-01': ['kept comment'], '2026-10-02': ['on the 2nd'], '2026-10-05': ['on the 5th'] },
    })
  })

  it('reads again for a rename, so the rename keeps the day that write saved', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(2))
    const calls = holdVault(vault)

    const renaming = outcome(service.renameTaskPath('TASKS/a.md', 'TASKS/z.md'))
    await settle()
    const renameRead = calls.splice(0)[0]
    const saving = outcome(service.saveDay(october(2), dayWith('on the 2nd')))
    ;(await letReadsGoUntilWrite(calls)).go()
    await settle()
    renameRead.goAsBegun()
    await letAllGo(calls, 'the earliest call first')

    expect({
      results: await Promise.all([renaming, saving]),
      file: commentsByDay(store),
      renamed: deletedPathsOn(store, '2026-10-01'),
    }).toEqual({
      results: ['saved', 'saved'],
      file: { '2026-10-01': ['kept comment'], '2026-10-02': ['on the 2nd'] },
      renamed: ['TASKS/z.md'],
    })
  })
  it.each(['the cache drops', 'the cache stays'])(
    'reads again for a load, so a save after the load keeps the day that write saved (%s)',
    async (cache) => {
      const { plugin, store, vault } = createPlugin()
      store.set(PATH, fullFile())
      const service = new DayStatePersistenceService(plugin)
      const calls = holdVault(vault)

      const loading = service.loadDay(october(5))
      await settle()
      const loadRead = calls.splice(0)[0]
      const first = outcome(service.saveDay(october(2), dayWith('on the 2nd')))
      ;(await letReadsGoUntilWrite(calls)).go()
      await settle()
      if (cache === 'the cache drops') service.clearCache()
      loadRead.goAsBegun()
      await letAllGo(calls, 'the earliest call first')
      await loading
      const second = outcome(service.saveDay(october(5), dayWith('on the 5th')))
      await letAllGo(calls, 'the earliest call first')

      expect({ saves: await Promise.all([first, second]), file: commentsByDay(store) }).toEqual({
        saves: ['saved', 'saved'],
        file: { '2026-10-01': ['kept comment'], '2026-10-02': ['on the 2nd'], '2026-10-05': ['on the 5th'] },
      })
    },
  )
})

describe('a write barrier flush and a save of another view that both wait for a write of the month (LEV-631)', () => {
  it.each(orders)('keep every day when the month is cached (%s)', async (order) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const [a, b, c] = [service.forView(), service.forView(), service.forView()]
    await a.loadDay(october(2))
    const calls = holdVault(vault)

    const first = outcome(a.saveDay(october(2), dayWith('on the 2nd')))
    const write = await letReadsGoUntilWrite(calls)
    const flushing = outcome(b.mergeAndSaveMonth('2026-10', new Map([['2026-10-05', dayWith('on the 5th')]])))
    const second = outcome(c.saveDay(october(7), dayWith('on the 7th')))
    await settle()
    calls.unshift(write)
    await letAllGo(calls, order)

    expect({ results: await Promise.all([first, flushing, second]), file: commentsByDay(store) }).toEqual({
      results: ['saved', 'saved', 'saved'],
      file: {
        '2026-10-01': ['kept comment'],
        '2026-10-02': ['on the 2nd'],
        '2026-10-05': ['on the 5th'],
        '2026-10-07': ['on the 7th'],
      },
    })
  })

  it('keep every day when three views save through their day stores', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    const [a, b, c] = [makeDayStore(service.forView()), makeDayStore(service.forView()), makeDayStore(service.forView())]
    await a.ensure('2026-10-02')
    await b.ensure('2026-10-05')
    await c.ensure('2026-10-07')
    const calls = holdVault(vault)

    a.addComment(newComment('on the 2nd'), '2026-10-02')
    const write = await letReadsGoUntilWrite(calls)
    b.beginWriteBarrier()
    b.addComment(newComment('on the 5th'), '2026-10-05')
    const ending = outcome(b.endWriteBarrier())
    await settle()
    c.addComment(newComment('on the 7th'), '2026-10-07')
    await settle()
    calls.unshift(write)
    await letAllGo(calls, 'the earliest call first')

    expect({ ending: await ending, file: commentsByDay(store) }).toEqual({
      ending: 'saved',
      file: {
        '2026-10-01': ['kept comment'],
        '2026-10-02': ['on the 2nd'],
        '2026-10-05': ['on the 5th'],
        '2026-10-07': ['on the 7th'],
      },
    })
  })

  it('keep both days when the file is empty and the flush checks it while the other view saves', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, '')
    const service = new DayStatePersistenceService(plugin)
    const [a, b] = [service.forView(), service.forView()]
    const calls = holdVault(vault)

    const flushing = outcome(b.mergeAndSaveMonth('2026-10', new Map([['2026-10-05', dayWith('on the 5th')]])))
    await settle()
    calls.shift()!.go()
    await settle()
    const flushCheck = calls.splice(0)[0]
    const saving = outcome(a.saveDay(october(2), dayWith('on the 2nd')))
    const write = await letReadsGoUntilWrite(calls)
    flushCheck.go()
    await settle()
    calls.unshift(write)
    await letAllGo(calls, 'the earliest call first')

    expect({ results: await Promise.all([flushing, saving]), file: commentsByDay(store) }).toEqual({
      results: ['saved', 'saved'],
      file: { '2026-10-02': ['on the 2nd'], '2026-10-05': ['on the 5th'] },
    })
  })

  it('leave no month holding the flushed day when the flush into an empty file fails, so saving that day again writes it', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, '')
    const service = new DayStatePersistenceService(plugin)
    const calls = holdVault(vault)

    const flushing = outcome(service.mergeAndSaveMonth('2026-10', new Map([['2026-10-05', dayWith('on the 5th')]])))
    ;(await letReadsGoUntilWrite(calls)).fail(new Error('disk full'))
    await letAllGo(calls, 'the earliest call first')
    const again = outcome(service.saveDay(october(5), dayWith('on the 5th')))
    await letAllGo(calls, 'the earliest call first')

    expect({ results: (await Promise.all([flushing, again])).map(String), file: commentsByDay(store) }).toEqual({
      results: ['Error: disk full', 'saved'],
      file: { '2026-10-05': ['on the 5th'] },
    })
  })
  it('leave no day of a refused flush in the month the next load hands out', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, halfWritten())
    const service = new DayStatePersistenceService(plugin)

    const refused = await outcome(service.mergeAndSaveMonth('2026-10', new Map([['2026-10-05', dayWith('on the 5th')]])))

    expect({ refused, loaded: textsOf(await service.loadDay(october(5))), file: store.get(PATH) }).toEqual({
      refused: 'refused',
      loaded: undefined,
      file: halfWritten(),
    })
  })
})

describe('a merge that begins while a restore of the cached month is being written (LEV-631)', () => {
  it('takes the cached month only once the restore lands, so the file holds the restore alone', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(october(2))
    const calls = holdVault(vault)

    const restoring = outcome(service.restoreMonth('2026-10', restoredFile()))
    const write = await letReadsGoUntilWrite(calls)
    const merging = service.mergeExternalChange('2026-10')
    await settle()
    calls.unshift(write)
    await letAllGo(calls, 'the earliest call first')
    await merging

    expect({ restoring: await restoring, file: daysOnDisk(store), writes: vault.modify.mock.calls.length }).toEqual({
      restoring: 'saved',
      file: { '2026-10-01': ['deleted i-a', 'restored comment'] },
      writes: 1,
    })
  })
})
