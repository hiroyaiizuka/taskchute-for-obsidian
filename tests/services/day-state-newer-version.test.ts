import { Notice, TFile, TFolder } from 'obsidian'
import DayStatePersistenceService from '@/services/DayStatePersistenceService'
import DayStateStoreService from '@/services/DayStateStoreService'
import { DayStateNewerVersionError } from '@/services/dayState/DayStateNewerVersionError'
import type { TaskChutePluginLike } from '@/types'

const PATH = 'LOGS/2026-10-state.json'
const MONTH = '2026-10'
const DAY = new Date(2026, 9, 2)

function createPlugin() {
  const store = new Map<string, string>()
  const fileAt = (path: string) => {
    const file = new TFile()
    file.path = path
    file.name = path.split('/').pop()!
    file.extension = 'json'
    return file
  }
  const vault = {
    getAbstractFileByPath: jest.fn((path: string) => {
      if (path !== 'LOGS') return store.has(path) ? fileAt(path) : null
      const folder = new TFolder()
      folder.path = path
      folder.children = [...store.keys()].map(fileAt)
      return folder
    }),
    read: jest.fn(async (file: TFile) => store.get(file.path) ?? ''),
    create: jest.fn(async (path: string, content: string) => {
      store.set(path, content)
      return fileAt(path)
    }),
    modify: jest.fn(async (file: TFile, content: string) => {
      store.set(file.path, content)
    }),
    adapter: { write: jest.fn(async () => undefined) },
  }
  const plugin = {
    app: { vault },
    settings: { useOrderBasedSort: true, slotKeys: {} },
    pathManager: {
      getLogDataPath: () => 'LOGS',
      ensureFolderExists: jest.fn().mockResolvedValue(undefined),
    },
  } as unknown as TaskChutePluginLike
  return { plugin, store, vault }
}

/** A month with a row and with a key this version doesn't know. */
const fileOf = (version: unknown) =>
  JSON.stringify({
    days: {
      '2026-10-02': {
        hiddenRoutines: [],
        deletedInstances: [],
        duplicatedInstances: [{ instanceId: 'copy-1', originalPath: 'TASKS/a.md' }],
        slotOverrides: {},
        orders: {},
        addedLater: true,
      },
    },
    metadata: { version, lastUpdated: '2026-10-01T00:00:00.000Z' },
  })

const comment = { id: 'c-1', at: 1000, text: 'new comment', updatedAt: 1000 }
const noticeMock = Notice as unknown as jest.Mock

beforeEach(() => {
  noticeMock.mockClear()
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  jest.restoreAllMocks()
})

describe('a month written by a newer version of the plugin', () => {
  it.each(['2', '2.0', 2])('is shown but not written over (version %p)', async (version) => {
    const { plugin, store, vault } = createPlugin()
    store.set(PATH, fileOf(version))
    const service = new DayStatePersistenceService(plugin)

    const day = await service.loadDay(DAY)
    expect(day.duplicatedInstances.map((row) => row.instanceId)).toEqual(['copy-1'])
    await expect(service.saveDay(DAY, { ...day, comments: [comment] })).rejects.toBeInstanceOf(
      DayStateNewerVersionError,
    )

    expect(store.get(PATH)).toBe(fileOf(version))
    expect(vault.modify).not.toHaveBeenCalled()
    expect((await service.loadDay(DAY)).comments).toBeUndefined()
    expect(noticeMock).toHaveBeenCalledTimes(1)
  })

  it('is not written over when it arrived after the month was loaded', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, fileOf('1.0'))
    const service = new DayStatePersistenceService(plugin)
    const day = await service.loadDay(DAY)
    store.set(PATH, fileOf('2'))

    await expect(service.saveDay(DAY, { ...day, comments: [comment] })).rejects.toBeInstanceOf(
      DayStateNewerVersionError,
    )

    expect(store.get(PATH)).toBe(fileOf('2'))
  })

  it('is not written over by a merge of the changes made meanwhile', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, fileOf('2'))
    const service = new DayStatePersistenceService(plugin)
    const day = await service.loadDay(DAY)

    await expect(
      service.mergeAndSaveMonth(MONTH, new Map([['2026-10-02', { ...day, comments: [comment] }]])),
    ).rejects.toBeInstanceOf(DayStateNewerVersionError)

    expect(store.get(PATH)).toBe(fileOf('2'))
  })

  it('replaces what was loaded when it arrives by sync', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, fileOf('1.0'))
    const service = new DayStatePersistenceService(plugin)
    await service.loadDay(new Date(2026, 9, 5))
    store.set(PATH, fileOf('2'))

    const { merged, affectedDateKeys } = await service.mergeExternalChange(MONTH)

    expect(merged?.metadata.version).toBe('2')
    expect(affectedDateKeys.sort()).toEqual(['2026-10-02', '2026-10-05'])
    expect(store.get(PATH)).toBe(fileOf('2'))
  })

  it('can be written again once the file is back in a known version', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, fileOf('2'))
    const service = new DayStatePersistenceService(plugin)
    const day = await service.loadDay(DAY)
    store.set(PATH, fileOf('1.0'))
    await service.mergeExternalChange(MONTH)

    await service.saveDay(DAY, { ...day, comments: [comment] })

    expect(store.get(PATH)).toContain('new comment')
  })

  it('keeps its paths when a task note is renamed, while the other months follow', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, fileOf('2'))
    store.set('LOGS/2020-09-state.json', fileOf('1.0'))
    const service = new DayStatePersistenceService(plugin)

    await service.renameTaskPath('TASKS/a.md', 'TASKS/b.md')

    expect(store.get(PATH)).toBe(fileOf('2'))
    expect(store.get('LOGS/2020-09-state.json')).toContain('TASKS/b.md')
    expect(noticeMock).toHaveBeenCalledTimes(1)
  })

  it('is not replaced by a backup, nor put back from one', async () => {
    const { plugin, store } = createPlugin()
    const service = new DayStatePersistenceService(plugin)
    store.set(PATH, fileOf('2'))
    await expect(service.restoreMonth(MONTH, fileOf('1.0'))).rejects.toBeInstanceOf(DayStateNewerVersionError)
    expect(store.get(PATH)).toBe(fileOf('2'))

    store.set(PATH, fileOf('1.0'))
    await expect(service.restoreMonth(MONTH, fileOf('2'))).rejects.toBeInstanceOf(DayStateNewerVersionError)
    expect(store.get(PATH)).toBe(fileOf('1.0'))
  })

  it('does not raise an error from a change made on the list', async () => {
    const { plugin, store } = createPlugin()
    store.set(PATH, fileOf('2'))
    const dayStore = new DayStateStoreService({
      dayStateService: new DayStatePersistenceService(plugin),
      getCurrentDateString: () => '2026-10-02',
      parseDateString: () => DAY,
    })
    await dayStore.ensure('2026-10-02')

    dayStore.setDeleted([{ path: 'TASKS/a.md', instanceId: 'copy-1', deletionType: 'temporary', deletedAt: 1 }])
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(store.get(PATH)).toBe(fileOf('2'))
    expect(noticeMock).toHaveBeenCalledTimes(1)
  })
})

describe('a month of a version the plugin knows', () => {
  it.each(['1.0', '1', undefined, 'unknown'])('is written as before (version %p)', async (version) => {
    const { plugin, store } = createPlugin()
    store.set(PATH, fileOf(version))
    const service = new DayStatePersistenceService(plugin)
    const day = await service.loadDay(DAY)

    await service.saveDay(DAY, { ...day, comments: [comment] })

    expect(store.get(PATH)).toContain('new comment')
    expect(noticeMock).not.toHaveBeenCalled()
  })
})
