import { Notice, TFile } from 'obsidian'
import DayStatePersistenceService from '@/services/DayStatePersistenceService'
import DayStateStoreService from '@/services/DayStateStoreService'
import type { DayState, TaskChutePluginLike } from '@/types'

const PATH = 'LOGS/2026-10-state.json'

function createPlugin() {
  const store = new Map<string, string>()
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
  return { plugin, store, vault }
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

  it('shows an empty file as an empty month and writes into it', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, '')
    const dayStore = makeDayStore(new DayStatePersistenceService(plugin))

    const day = await dayStore.ensure('2026-10-02')
    expect(day.comments).toBeUndefined()
    await dayStore.addCommentTo('2026-10-02', newComment('new comment'))
    await flush()
    expect(savedDays(store)['2026-10-02']?.comments?.map((c) => c.text)).toEqual(['new comment'])
    expect(noticeMock).not.toHaveBeenCalled()
  })
})
