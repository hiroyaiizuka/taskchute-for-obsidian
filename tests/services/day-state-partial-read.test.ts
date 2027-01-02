import { Notice, TFile } from 'obsidian'
import { TaskReuseService } from '@/features/core/services/TaskReuseService'
import DayStatePersistenceService from '@/services/DayStatePersistenceService'
import DayStateStoreService from '@/services/DayStateStoreService'
import { DayStateUnreadableError } from '@/services/dayState/DayStateUnreadableError'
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
    process: jest.fn(async (file: TFile, update: (raw: string) => string) => {
      const content = update(store.get(file.path)!)
      store.set(file.path, content)
      return content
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
    const writes = dayStore as unknown as { persistChange(): Promise<void> }
    jest.spyOn(writes, 'persistChange').mockImplementation(() => {
      const rejected = Promise.reject(failure)
      return Object.assign(rejected, {
        catch: (onRejected: (error: unknown) => unknown) => (left = Promise.prototype.catch.call(rejected, onRejected)),
      })
    })
    await dayStore.ensure('2026-10-02')
    dayStore.setHidden([{ path: 'hidden.md', instanceId: null }], '2026-10-02')
    return left!.then(
      () => 'handled',
      (error: unknown) => error,
    )
  }

  it('handles a skipped hide, and leaves any other hide failure rejected as before', async () => {
    const failure = new Error('disk full')
    expect(await leftBehind(new DayStateUnreadableError('2026-10'))).toBe('handled')
    expect(await leftBehind(failure)).toBe(failure)
  })
})

type Vault = ReturnType<typeof createPlugin>['vault']
type HeldCall = { kind: 'read' | 'write'; go: () => void; fail: (error: Error) => void }

/** Holds every read and write of the vault until the test lets it go. A held call reads or writes the store only then. */
const holdVault = (vault: Vault) => {
  const calls: HeldCall[] = []
  const hold = <A extends unknown[], R>(kind: HeldCall['kind'], method: jest.Mock<Promise<R>, A>) => {
    const original = method.getMockImplementation()!
    method.mockImplementation(
      (...args: A) =>
        new Promise<R>((resolve, reject) => {
          calls.push({ kind, go: () => void original(...args).then(resolve, reject), fail: reject })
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

const dayWith = (text: string): DayState => ({
  ...otherDay(),
  deletedInstances: [],
  comments: [{ id: text, at: 2000, text, updatedAt: 2000 }],
})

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

  it.each(orders)('keep both days when the write they read past fails (%s)', async (order) => {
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
    expect(calls.map((call) => call.kind)).toEqual(['read', 'read'])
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

describe('confirmed month during overlapping saves', () => {
  const key = '2026-10-02'
  function setup() {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    return { store, vault, service, view: makeDayStore(service) }
  }

  it.each(['sync', 'saveDay', 'barrier'])('keeps a post while %s saves another change', async (operation) => {
    const { store, vault, service, view } = setup()
    await view.ensure(key)
    const calls = holdVault(vault)
    const post = view.addComment(newComment('mine'))!
    const writing = await letReadsGoUntilWrite(calls)
    const other = await service.loadDay(october(2))
    other.duplicatedInstances.push({ instanceId: 'added', originalPath: 'task.md' })
    if (operation === 'sync') store.set(PATH, JSON.stringify({ days: { ...savedDays(store), [key]: other } }))
    const next = operation === 'sync' ? service.mergeExternalChange('2026-10')
      : operation === 'barrier' ? service.mergeAndSaveMonth('2026-10', new Map([[key, other]]))
        : service.saveDay(october(2), other)
    await settle()
    calls.shift()?.go()
    await settle()
    writing.go()
    await letAllGo(calls, 'the earliest call first')
    await next
    expect(await view.wasKept(post)).toBe(true)
    for (const day of [savedDays(store)[key], await service.loadDay(october(2))]) {
      expect(textsOf(day)).toEqual(['mine'])
      expect(day.duplicatedInstances.map(d => d.instanceId)).toEqual(['added'])
    }
  })

  it.each(['empty', 'missing', 'empty after reload', 'missing after reload'])('restores the other days after a failed write leaves the file %s', async kind => {
    const { store, vault, service } = setup()
    vault.modify.mockImplementationOnce(async () => {
      if (kind.startsWith('empty')) store.set(PATH, '')
      else store.delete(PATH)
      throw new Error('disk full')
    })
    await expect(service.updateDay(october(2), () => dayWith('failed'))).rejects.toThrow()
    if (kind.includes('reload')) service.clearCacheForDate(key)
    await service.saveDay(october(5), dayWith('later'))
    expectOtherDayKept(store)
    expect(textsOf(savedDays(store)[key])).toBeUndefined()
    expect(textsOf(savedDays(store)['2026-10-05'])).toEqual(['later'])
  })

  it.each(['edit twice', 'post and delete'])('returns to the confirmed comment after two failures: %s', async action => {
    const { store, vault, view } = setup()
    await view.ensure(key)
    const edit = action === 'edit twice'
    const original = edit ? view.addComment(newComment('A')) : null
    if (original) expect(await view.wasKept(original)).toBe(true)
    const refused = new DayStateUnreadableError('2026-10')
    vault.modify.mockRejectedValueOnce(refused).mockRejectedValueOnce(refused)
    const first = original ? view.updateComment(original.id, 'B')! : view.addComment(newComment('X'))!
    const second = edit ? view.updateComment(first.id, 'C')! : view.deleteComment(first.id)!
    const outcomes = await Promise.all([view.wasKept(first), view.wasKept(second)])
    view.getStateFor(key).orders = { later: 1 }
    await view.persist(key)
    const expected = edit ? ['A'] : []
    expect({ live: view.getComments().map(c => c.text), disk: textsOf(savedDays(store)[key]) ?? [], outcomes })
      .toEqual({ live: expected, disk: expected, outcomes: [false, false] })
  })

  it('does not confirm a post found only in a failed saveDay', async () => {
    const { store, vault, view } = setup()
    await view.ensure(key)
    vault.modify.mockRejectedValue(new Error('disk full'))
    view.getStateFor(key).orders = { queued: 1 }
    const saving = view.persist(key)
    const post = view.addComment(newComment('mine'))!
    await expect(saving).rejects.toThrow()
    expect({ kept: await view.wasKept(post), disk: textsOf(savedDays(store)[key]), writes: vault.modify.mock.calls.length })
      .toEqual({ kept: false, disk: undefined, writes: 2 })
  })

  it('keeps a recipe checked while a task is added to the same day', async () => {
    const { store, vault, service } = setup()
    await service.loadDay(october(2))
    const calls = holdVault(vault)
    const checking = service.updateDay(october(2), day => {
      day.recipeProgress = { step: { recipePath: 'r.md', checkedStepIds: ['a'], updatedAt: 5 } }
    })
    const writing = await letReadsGoUntilWrite(calls)
    const other = await service.loadDay(october(2))
    other.duplicatedInstances.push({ instanceId: 'new', originalPath: 'task.md' })
    const adding = service.saveDay(october(2), other)
    await settle()
    writing.go()
    await letAllGo(calls, 'the earliest call first')
    await Promise.all([checking, adding])
    expect(savedDays(store)[key]).toMatchObject({
      duplicatedInstances: [{ instanceId: 'new' }], recipeProgress: { step: { checkedStepIds: ['a'] } },
    })
  })

  it.each(['direct', 'store', 'unread store', 'detached copy'])('keeps both duplicates when the first write lands between reading and saving the second via %s', async route => {
    const { store, vault, service } = setup()
    await service.loadDay(october(2))
    const calls = holdVault(vault)
    const first = service.updateDay(october(2), day => {
      day.duplicatedInstances.push({ instanceId: 'A', originalPath: 'a.md' })
      day.recipeProgress = { step: { recipePath: 'r.md', checkedStepIds: ['a'], updatedAt: 5 } }
    })
    const writing = await letReadsGoUntilWrite(calls)
    const otherView = route.includes('store') ? makeDayStore(service) : undefined
    if (route === 'unread store') otherView!.getStateFor(key)
    await otherView?.ensure(key, false)
    const second = otherView?.getStateFor(key) ?? await service.loadDay(october(2))
    second.duplicatedInstances.push({ instanceId: 'B', originalPath: 'b.md' })
    writing.go()
    await first
    expect(savedDays(store)[key]).toMatchObject({
      duplicatedInstances: [{ instanceId: 'A' }],
      recipeProgress: { step: { checkedStepIds: ['a'] } },
    })
    const saving = otherView?.persist(key) ?? service.saveDay(october(2), route === 'detached copy' ? { ...second } : second)
    await letAllGo(calls, 'the earliest call first')
    await saving
    expect(savedDays(store)[key]).toMatchObject({
      duplicatedInstances: [{ instanceId: 'A' }, { instanceId: 'B' }],
      recipeProgress: { step: { checkedStepIds: ['a'] } },
    })
    if (otherView) {
      otherView.getStateFor(key).orders = { later: 1 }
      const later = otherView.persist(key)
      await letAllGo(calls, 'the earliest call first')
      await later
      expect(savedDays(store)[key]).toMatchObject({
        duplicatedInstances: [{ instanceId: 'A' }, { instanceId: 'B' }],
        recipeProgress: { step: { checkedStepIds: ['a'] } },
        orders: { later: 1 },
      })
      second.duplicatedInstances = second.duplicatedInstances.filter(item => item.instanceId !== 'B')
      const removing = otherView.persist(key)
      await letAllGo(calls, 'the earliest call first')
      await removing
      expect(savedDays(store)[key]).toMatchObject({
        duplicatedInstances: [{ instanceId: 'A' }],
        recipeProgress: { step: { checkedStepIds: ['a'] } },
      })
    }
  })

  it('keeps a concurrent deletion and hide when reusing another task', async () => {
    const { plugin, store, vault } = createPlugin()
    const service = new DayStatePersistenceService(plugin)
    plugin.dayStateService = service
    const reused = 'TASKS/y.md'
    const removed = 'TASKS/x.md'
    store.set(reused, '')
    await service.updateDay(october(2), day => {
      day.deletedInstances.push({ path: reused, deletionType: 'temporary', deletedAt: 1000 })
      day.hiddenRoutines.push({ path: reused, hiddenAt: 1000 })
    })
    const calls = holdVault(vault)
    const removing = service.updateDay(october(2), day => {
      day.deletedInstances.push({ path: removed, deletionType: 'temporary', deletedAt: 2000 })
      day.hiddenRoutines.push({ path: removed, hiddenAt: 2000 })
    })
    const writing = await letReadsGoUntilWrite(calls)
    const reusing = new TaskReuseService(plugin).reuseTaskAtDate(reused, key)
    await settle()
    writing.go()
    await letAllGo(calls, 'the earliest call first')
    await Promise.all([removing, reusing])

    const { deletedInstances, hiddenRoutines } = savedDays(store)[key]
    expect({ deletedInstances, hiddenRoutines }).toEqual({
      deletedInstances: [
        { path: reused, deletionType: 'temporary', deletedAt: 1000, restoredAt: expect.any(Number) },
        { path: removed, deletionType: 'temporary', deletedAt: 2000 },
      ],
      hiddenRoutines: [
        { path: reused, hiddenAt: 1000, restoredAt: expect.any(Number) },
        { path: removed, hiddenAt: 2000 },
      ],
    })
  })

  it('reading an empty day does not reject a queued post', async () => {
    const { store, vault, service } = setup()
    await service.loadDay(october(1))
    const calls = holdVault(vault)
    const saving = service.saveDay(october(5), dayWith('first'))
    const writing = await letReadsGoUntilWrite(calls)
    const posting = service.updateDay(october(2), () => dayWith('second')).catch((error: Error) => error)
    await settle()
    await service.loadDay(october(2))
    writing.go()
    await letAllGo(calls, 'the earliest call first')
    await saving
    expect(await posting).toMatchObject({ comments: [{ text: 'second' }] })
    expect(textsOf(savedDays(store)[key])).toEqual(['second'])
  })

  it('protects a partial file and uses the recovered copy once it can be read', async () => {
    const { store, vault, service } = setup()
    vault.modify.mockImplementationOnce(async () => {
      store.set(PATH, '')
      throw new Error('disk full')
    })
    await expect(service.updateDay(october(2), () => dayWith('failed'))).rejects.toThrow()
    await service.loadDay(october(2))
    store.set(PATH, halfWritten())
    await expect(service.saveDay(october(5), dayWith('later'))).rejects.toBeInstanceOf(DayStateUnreadableError)
    expect(store.get(PATH)).toBe(halfWritten())
    store.set(PATH, JSON.stringify({ days: { [key]: dayWith('remote') } }))
    await service.mergeExternalChange('2026-10')
    await service.saveDay(october(5), dayWith('later'))
    expectOtherDayKept(store)
    expect(commentsByDay(store)).toEqual({ '2026-10-01': ['kept comment'], [key]: ['remote'], '2026-10-05': ['later'] })
  })

  describe.each(['sync', 'reload'])('when another device arrives by %s', route => {
    it.each(['empty', 'partial', 'missing'])('keeps both devices after an ordinary write leaves the file %s', async kind => {
      const { store, vault, service } = setup()
      vault.modify.mockImplementationOnce(async (_, text) => {
        if (kind === 'missing') store.delete(PATH)
        else store.set(PATH, kind === 'partial' ? text.slice(0, -8) : '')
        throw new Error('disk full')
      })
      await expect(service.updateDay(october(2), () => dayWith('failed'))).rejects.toThrow()
      store.set(PATH, JSON.stringify({ days: { [key]: dayWith('remote') } }))
      if (route === 'sync') await service.mergeExternalChange('2026-10')
      else service.clearCacheForDate(key)

      const local = textsOf(await service.loadDay(october(1)))
      const remote = textsOf(await service.loadDay(october(2)))
      await service.saveDay(october(5), dayWith('later'))
      expect({ local, remote, disk: commentsByDay(store) }).toEqual({
        local: ['kept comment'],
        remote: ['remote'],
        disk: { '2026-10-01': ['kept comment'], [key]: ['remote'], '2026-10-05': ['later'] },
      })
      expectOtherDayKept(store)
    })
  })

  it('keeps the successful first edit when only the second fails', async () => {
    const { store, vault, view } = setup()
    await view.ensure(key)
    const original = view.addComment(newComment('A'))!
    await view.wasKept(original)
    vault.modify.mockImplementationOnce(async (file, text) => { store.set(file.path, text) })
      .mockRejectedValueOnce(new DayStateUnreadableError('2026-10'))
    const first = view.updateComment(original.id, 'B')!
    const second = view.updateComment(original.id, 'C')!
    expect(await Promise.all([view.wasKept(first), view.wasKept(second)])).toEqual([true, false])
    expect(view.getComments().map(c => c.text)).toEqual(['B'])
    expect(textsOf(savedDays(store)[key])).toEqual(['B'])
  })
})

describe('recovering confirmed days after a failed write', () => {
  const key = '2026-10-02'
  const month = '2026-10'
  const remote = JSON.stringify({ days: { [key]: dayWith('remote') } })
  function setup() {
    const { plugin, store, vault, backups } = createPlugin()
    store.set(PATH, fullFile())
    const service = new DayStatePersistenceService(plugin)
    return { plugin, store, vault, backups, service, view: makeDayStore(service) }
  }

  describe.each(['available', 'full'])('with backup storage %s', backup => {
    it.each(['direct', 'reload and change day'])('recovers an interrupted local write on the next save: %s', async route => {
      const { plugin, store, vault, backups, service } = setup()
      await service.saveDay(october(2), dayWith('confirmed'))
      if (backup === 'full') vault.adapter.write.mockRejectedValueOnce(new Error('ENOSPC'))
      vault.modify.mockImplementationOnce(async (_, text) => {
        store.set(PATH, text.slice(0, -12))
        throw new Error('ENOSPC')
      })
      await expect(service.saveDay(october(3), dayWith('failed'))).rejects.toThrow()
      const copy = [...backups.values()].find(text => text.includes('confirmed'))
      let reloaded
      if (route !== 'direct') {
        service.clearCache()
        reloaded = textsOf(await service.loadDay(october(2)))
        await service.loadDay(october(4))
      }
      const saved = []
      for (const day of [4, 5]) {
        saved.push(await service.saveDay(october(day), dayWith('later-' + day)).then(() => true, () => false))
      }
      const restarted = new DayStatePersistenceService(plugin)
      const shown = []
      for (const day of [1, 2, 3, 4, 5]) shown.push(textsOf(await restarted.loadDay(october(day))))
      expect({ saved, shown, reloaded }).toEqual({
        reloaded: route === 'direct' ? undefined : ['confirmed'],
        saved: [true, true],
        shown: [['kept comment'], ['confirmed'], undefined, ['later-4'], ['later-5']],
      })
      expect(Boolean(copy)).toBe(backup === 'available')
      if (copy) expect(copy).not.toContain('failed')
      expectOtherDayKept(store)
      expect(savedDays(store)['2026-10-03']).toBeUndefined()
    })
  })

  it.each(['process', 'modify'])('recovers the same fragment after a second failure via %s', async method => {
    const { plugin, store, vault, service } = setup()
    await service.saveDay(october(2), dayWith('confirmed'))
    if (method === 'modify') Object.assign(vault, { process: undefined })
    vault.modify.mockImplementationOnce(async (_, text) => {
      store.set(PATH, text.slice(0, -12))
      throw new Error('ENOSPC')
    })
    await expect(service.saveDay(october(3), dayWith('third'))).rejects.toThrow()
    const fragment = store.get(PATH)
    if (method === 'process') vault.process.mockRejectedValueOnce(new Error('still full'))
    vault.modify.mockRejectedValueOnce(new Error('still full'))
    await expect(service.saveDay(october(4), dayWith('fourth'))).rejects.toThrow('still full')
    vault.modify.mockReset().mockImplementation(async (_, text) => { store.set(PATH, text) })
    expect(store.get(PATH)).toBe(fragment)
    const saved = await service.saveDay(october(5), dayWith('later')).then(() => true, () => false)
    const restarted = new DayStatePersistenceService(plugin)
    const shown = []
    for (const day of [1, 2, 3, 4, 5]) shown.push(textsOf(await restarted.loadDay(october(day))))
    expect({ saved, shown }).toEqual({ saved: true, shown: [['kept comment'], ['confirmed'], undefined, undefined, ['later']] })
  })

  it.each(['unchanged day', 'changed day', 'before metadata', 'metadata'] as const)('recovers a prefix after losing the first readback: %s', async cut => {
    const { plugin, vault, service, store } = setup()
    await service.saveDay(october(2), dayWith('confirmed'))
    vault.modify.mockImplementationOnce(async (_, text) => {
      const end = {
        'unchanged day': text.indexOf('confirmed'),
        'changed day': text.indexOf('"text": "failed"') + '"text": "failed"'.length,
        'before metadata': text.indexOf('"metadata"'),
        metadata: text.length - 12,
      }
      store.set(PATH, text.slice(0, end[cut]))
      vault.read.mockRejectedValueOnce(new Error('readback failed'))
      throw new Error('interrupted')
    })
    await expect(service.saveDay(october(3), dayWith('failed'))).rejects.toThrow('interrupted')
    const saved = await service.saveDay(october(5), dayWith('later')).then(() => true, () => false)
    const restarted = new DayStatePersistenceService(plugin)
    const shown = []
    for (const day of [1, 2, 3, 5]) shown.push(textsOf(await restarted.loadDay(october(day))))
    expect({ saved, shown }).toEqual({ saved: true, shown: [['kept comment'], ['confirmed'], undefined, ['later']] })
    expect(commentsByDay(store)).toEqual({ '2026-10-01': ['kept comment'], [key]: ['confirmed'], '2026-10-05': ['later'] })
  })

  it('refuses a one-character difference after losing the first readback', async () => {
    const { vault, service, store } = setup()
    await service.saveDay(october(2), dayWith('confirmed'))
    vault.modify.mockImplementationOnce(async (_, text) => {
      store.set(PATH, text.slice(0, -12).replace('confirmed', 'Confirmed'))
      vault.read.mockRejectedValueOnce(new Error('readback failed'))
      throw new Error('interrupted')
    })
    await expect(service.saveDay(october(3), dayWith('failed'))).rejects.toThrow()
    const fragment = store.get(PATH)
    await expect(service.saveDay(october(5), dayWith('later'))).rejects.toBeInstanceOf(DayStateUnreadableError)
    expect(store.get(PATH)).toBe(fragment)
  })

  it('keeps a rename made while a local fragment is on disk', async () => {
    const { store, vault, service } = setup()
    vault.modify.mockImplementationOnce(async (_, text) => {
      store.set(PATH, text.slice(0, -12))
      throw new Error('interrupted')
    })
    await expect(service.saveDay(october(2), dayWith('failed'))).rejects.toThrow()
    const fragment = store.get(PATH)
    await service.renameTaskPath('TASKS/a.md', 'TASKS/renamed.md')
    expect(store.get(PATH)).toBe(fragment)
    await service.saveDay(october(5), dayWith('later'))
    const days = savedDays(store)
    expect({ path: days['2026-10-01'].deletedInstances[0].path, failed: textsOf(days[key]) })
      .toEqual({ path: 'TASKS/renamed.md', failed: undefined })
    expectOtherDayKept(store)
  })

  it('allows saving again after a read during a temporary lock', async () => {
    const { store, vault, service } = setup()
    vault.modify.mockImplementationOnce(async () => {
      vault.read.mockRejectedValue(new Error('locked'))
      throw new Error('locked')
    })
    await expect(service.saveDay(october(2), dayWith('failed'))).rejects.toThrow()
    await service.loadDay(october(1))
    vault.read.mockImplementation(async file => store.get(file.path) ?? '')
    const saved = await service.saveDay(october(5), dayWith('later')).then(() => true, () => false)
    expect({ saved, days: commentsByDay(store) }).toEqual({
      saved: true, days: { '2026-10-01': ['kept comment'], '2026-10-05': ['later'] },
    })
  })

  it('keeps a removed duplicate absent after losing the reply and readback', async () => {
    const { plugin, store, vault, service } = setup()
    const day = dayWith('confirmed')
    day.duplicatedInstances.push({ instanceId: 'copy', originalPath: 'task.md' })
    await service.saveDay(october(2), day)
    vault.modify.mockImplementationOnce(async (_, text) => {
      store.set(PATH, text)
      vault.read.mockRejectedValueOnce(new Error('readback failed'))
      throw new Error('reply lost')
    })
    await expect(service.updateDay(october(2), state => { state.duplicatedInstances = [] })).rejects.toThrow()
    expect(savedDays(store)[key].duplicatedInstances).toEqual([])
    vault.read.mockReset().mockImplementation(async file => store.get(file.path) ?? '')
    const shown = await service.loadDay(october(2))
    await service.saveDay(october(4), dayWith('later'))
    const restarted = await new DayStatePersistenceService(plugin).loadDay(october(2))
    expect({ shown: shown.duplicatedInstances, restarted: restarted.duplicatedInstances, comments: textsOf(restarted) })
      .toEqual({ shown: [], restarted: [], comments: ['confirmed'] })
  })

  it.each(['changed prefix', 'changed during recovery', 'other prefix'])('keeps the last confirmed month without overwriting incomplete JSON: %s', async kind => {
    const { store, vault, service, backups } = setup()
    await service.saveDay(october(2), dayWith('confirmed'))
    vault.modify.mockImplementationOnce(async (_, text) => {
      store.set(PATH, kind === 'other prefix' ? '{"days":{"elsewhere":' : text.slice(0, -12))
      throw new Error('interrupted')
    })
    await expect(service.saveDay(october(3), dayWith('failed'))).rejects.toThrow()
    service.clearCache()
    const shown = await service.loadDay(october(2))
    const partial = kind === 'other prefix' ? store.get(PATH)! : store.get(PATH)!.slice(0, -1)
    if (kind === 'changed during recovery') {
      vault.process.mockImplementationOnce(async (_, update) => {
        store.set(PATH, partial)
        return update(partial)
      })
    } else store.set(PATH, partial)
    const saving = service.saveDay(october(4), dayWith('later'))
    await expect(saving).rejects.toBeInstanceOf(DayStateUnreadableError)
    expect(store.get(PATH)).toBe(partial)
    expect(textsOf(shown)).toEqual(['confirmed'])
    const copy = [...backups.values()].find(text => text.includes('confirmed'))
    expect(copy).toBeDefined()
    expect(copy).not.toContain('failed')
    await service.restoreMonth(month, copy!)
    await service.saveDay(october(4), dayWith('later'))
    expectOtherDayKept(store)
    expect(textsOf(savedDays(store)[key])).toEqual(['confirmed'])
    expect(textsOf(savedDays(store)['2026-10-04'])).toEqual(['later'])
  })

  it.each(['empty', 'missing', 'partial'])('keeps the original month when restoring a backup leaves it %s', async kind => {
    const { store, vault, service } = setup()
    await service.loadDay(october(1))
    vault.modify.mockImplementationOnce(async (_, text) => {
      if (kind === 'missing') store.delete(PATH)
      else store.set(PATH, kind === 'partial' ? text.slice(0, -8) : '')
      throw new Error('restore failed')
    })
    await expect(service.restoreMonth(month, remote)).rejects.toThrow()
    if (kind === 'partial') {
      expect(textsOf(await service.loadDay(october(1)))).toEqual(['kept comment'])
      store.delete(PATH)
    }
    await service.saveDay(october(4), dayWith('later'))
    expectOtherDayKept(store)
    expect(savedDays(store)[key]).toBeUndefined()
  })

  it.each(['unchanged', 'empty', 'missing', 'partial', 'new arrival', 'before sync'])('keeps both devices after a failed merge: %s', async kind => {
    const { store, vault, service } = setup()
    await service.saveDay(october(2), dayWith('local'))
    store.set(PATH, remote)
    vault.modify.mockImplementationOnce(async (_, text) => {
      if (kind === 'empty') store.set(PATH, '')
      if (kind === 'missing') store.delete(PATH)
      if (kind === 'partial') store.set(PATH, text.slice(0, -10))
      if (kind === 'new arrival') store.set(PATH, JSON.stringify({ days: { [key]: dayWith('third') } }))
      throw new Error('interrupted')
    })
    if (kind === 'before sync') {
      await expect(service.saveDay(october(3), dayWith('failed'))).rejects.toThrow()
    }
    await service.mergeExternalChange(month)
    const expected = kind === 'new arrival' ? ['local', 'remote', 'third'] : ['local', 'remote']
    const shown = textsOf(await service.loadDay(october(2)))
    service.clearCacheForDate(key)
    const reloaded = textsOf(await service.loadDay(october(2)))
    if (kind === 'partial') {
      store.set(PATH, halfWritten())
      await expect(service.saveDay(october(4), dayWith('later'))).rejects.toBeInstanceOf(DayStateUnreadableError)
      expect(store.get(PATH)).toBe(halfWritten())
      store.set(PATH, remote)
      await service.mergeExternalChange(month)
    }
    await service.saveDay(october(4), dayWith('later'))
    expect({ shown, reloaded, disk: textsOf(savedDays(store)[key]) }).toEqual({ shown: expected, reloaded: expected, disk: expected })
    expectOtherDayKept(store)
    expect(textsOf(savedDays(store)['2026-10-03'])).toBeUndefined()
  })

  it('checks the file again if it becomes incomplete after showing both devices', async () => {
    const { store, vault, service } = setup()
    await service.saveDay(october(2), dayWith('local'))
    store.set(PATH, remote)
    vault.modify.mockRejectedValueOnce(new Error('interrupted'))
    await service.mergeExternalChange(month)
    const shown = textsOf(await service.loadDay(october(2)))
    store.set(PATH, halfWritten())
    const refused = await service.saveDay(october(4), dayWith('later')).then(() => false, () => true)
    expect({ refused, untouched: store.get(PATH) === halfWritten(), shown })
      .toEqual({ refused: true, untouched: true, shown: ['local', 'remote'] })
  })

  it('does not flush an in-flight failed post with a different change during reload', async () => {
    const { store, vault, view } = setup()
    await view.ensure(key)
    const calls = holdVault(vault)
    const post = view.addComment(newComment('retry'))!
    const writing = await letReadsGoUntilWrite(calls)
    view.beginWriteBarrier()
    view.getStateFor(key).orders = { later: 1 }
    await view.persist(key)
    const flushing = view.endWriteBarrier()
    writing.fail(new DayStateUnreadableError(month))
    await letAllGo(calls, 'the earliest call first')
    await flushing
    const kept = await view.wasKept(post)
    const beforeRetry = textsOf(savedDays(store)[key]) ?? []
    const retry = view.addComment(newComment('retry'))!
    await letAllGo(calls, 'the earliest call first')
    expect(await view.wasKept(retry)).toBe(true)
    expect({ kept, beforeRetry, afterRetry: textsOf(savedDays(store)[key]) })
      .toEqual({ kept: false, beforeRetry: [], afterRetry: ['retry'] })
    expect(savedDays(store)[key].orders).toEqual({ later: 1 })
  })
})
