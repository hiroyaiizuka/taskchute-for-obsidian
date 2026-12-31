import { TFile } from 'obsidian'
import DayStatePersistenceService from '@/services/DayStatePersistenceService'
import type { TaskChutePluginLike } from '@/types'

describe('DayStatePersistenceService.renameTaskPath', () => {
  const createPlugin = () => {
    const store = new Map<string, string>()

    const createFile = (path: string) => {
      const file = new TFile()
      file.path = path
      Object.setPrototypeOf(file, TFile.prototype)
      return file
    }

    const vault = {
      getAbstractFileByPath: jest.fn((path: string) =>
        store.has(path) ? createFile(path) : null,
      ),
      read: jest.fn(async (file: TFile) => store.get(file.path) ?? ''),
      create: jest.fn(async (path: string, content: string) => {
        store.set(path, content)
        return createFile(path)
      }),
      modify: jest.fn(async (file: TFile, content: string) => {
        store.set(file.path, content)
      }),
      adapter: {
        read: jest.fn(async (path: string) => store.get(path) ?? ''),
        write: jest.fn(async (path: string, content: string) => {
          store.set(path, content)
        }),
      },
    }

    const pathManager = {
      getTaskFolderPath: () => 'TASKS',
      getProjectFolderPath: () => 'PROJECTS',
      getLogDataPath: () => 'LOGS',
      getReviewDataPath: () => 'REVIEWS',
      ensureFolderExists: jest.fn().mockResolvedValue(undefined),
      getLogYearPath: jest.fn((year: string | number) => `LOGS/${year}`),
      ensureYearFolder: jest.fn(async () => undefined),
      validatePath: jest.fn(() => ({ valid: true })),
    }

    const plugin = {
      app: { vault },
      settings: {
        useOrderBasedSort: true,
        slotKeys: {},
      },
      pathManager,
      routineAliasService: {
        loadAliases: jest.fn().mockResolvedValue({}),
      },
      dayStateService: {} as unknown,
      saveSettings: jest.fn().mockResolvedValue(undefined),
    } as unknown as TaskChutePluginLike

    return { plugin, store, pathManager, vault }
  }

  // The fixtures below live in 2025-09, and collectStateFiles' fallback only
  // probes the twelve months before today (the vault mock has no folder listing,
  // so that fallback is the path taken). Pin the clock inside the fixture month
  // instead of letting the suite age out of the window.
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2025-09-14T00:00:00.000Z') })
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('updates stored state files and cache entries', async () => {
    const { plugin, store, vault } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    store.set(
      'LOGS/2025-09-state.json',
      JSON.stringify(
        {
          days: {
            '2025-09-14': {
              hiddenRoutines: [{ path: 'TASKS/old.md', instanceId: null }],
              deletedInstances: [
                { path: 'TASKS/old.md', deletionType: 'temporary', timestamp: 1 },
              ],
              duplicatedInstances: [
                {
                  instanceId: 'dup-1',
                  originalPath: 'TASKS/old.md',
                },
              ],
              slotOverrides: { 'TASKS/old.md': '8:00-12:00' },
              orders: { 'TASKS/old.md::none': 200 },
              recipeProgress: {
                'task:TASKS/old.md::RECIPES/a.md': {
                  recipePath: 'RECIPES/a.md',
                  checkedStepIds: ['step-a'],
                  stepsUpdatedAt: 90,
                  updatedAt: 789,
                },
              },
            },
          },
          metadata: {
            version: '1.0',
            lastUpdated: '2025-09-14T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    const targetDate = new Date('2025-09-14T00:00:00.000Z')
    await service.loadDay(targetDate)

    await service.renameTaskPath('TASKS/old.md', 'TASKS/new.md')

    expect(vault.modify).toHaveBeenCalled()

    const updatedPayload = JSON.parse(store.get('LOGS/2025-09-state.json') ?? '{}')
    const day = updatedPayload.days['2025-09-14']
    expect(day.slotOverrides['TASKS/new.md']).toBe('8:00-12:00')
    expect(day.slotOverrides['TASKS/old.md']).toBeUndefined()
    expect(day.orders['TASKS/new.md::none']).toBe(200)
    expect(day.recipeProgress['task:TASKS/new.md::RECIPES/a.md']?.checkedStepIds).toEqual(['step-a'])
    expect(day.recipeProgress['task:TASKS/old.md::RECIPES/a.md']).toBeUndefined()
    expect(day.hiddenRoutines[0]?.path).toBe('TASKS/new.md')
    expect(day.deletedInstances[0]?.path).toBe('TASKS/new.md')
    expect(day.duplicatedInstances[0]?.originalPath).toBe('TASKS/new.md')

    const cached = await service.loadDay(targetDate)
    expect(cached.slotOverrides['TASKS/new.md']).toBe('8:00-12:00')
  })

  it('knows its own writes, renames too, from those of another device', async () => {
    const { plugin, store } = createPlugin()
    const service = new DayStatePersistenceService(plugin)
    const [day, path] = [new Date(2025, 8, 14), 'LOGS/2025-09-state.json']
    const state = await service.loadDay(day)
    await service.saveDay(day, { ...state, orders: { 'TASKS/old.md::none': 200 } })
    expect(await service.isCurrent('2025-09')).toBe(true)
    await service.renameTaskPath('TASKS/old.md', 'TASKS/new.md')
    expect(store.get(path)).toContain('TASKS/new.md::none')
    expect(await service.isCurrent('2025-09')).toBe(true)

    store.set(path, String(store.get(path)).replace('200', '300'))
    expect(await service.isCurrent('2025-09')).toBe(false)
    await service.mergeExternalChange('2025-09')
    expect(await service.isCurrent('2025-09')).toBe(true)
  })

  it('does not know a month that it read but did not take in', async () => {
    const { plugin, store, vault } = createPlugin()
    const service = new DayStatePersistenceService(plugin)
    const [day, path] = [new Date(2025, 8, 14), 'LOGS/2025-09-state.json']
    const text = (order: number) => JSON.stringify({ days: { '2025-09-14': { orders: { 'TASKS/a.md::none': order } } }, metadata: {} })
    const read = vault.read.bind(vault)
    let release = () => undefined as void
    const later = new Promise<void>((done) => { release = done })
    store.set(path, text(100))
    const first = service.loadDay(day)
    vault.read = (async (file: Parameters<typeof read>[0]) => {
      await later
      return await read(file)
    }) as typeof vault.read
    const second = service.loadDay(day)
    await first
    store.set(path, text(200))
    release()
    expect((await second).orders).toEqual({ 'TASKS/a.md::none': 100 })
    vault.read = read
    expect(await service.isCurrent('2025-09')).toBe(false)

    const half = text(200).slice(0, -5)
    store.set(path, half)
    await service.mergeExternalChange('2025-09')
    expect(await service.isCurrent('2025-09')).toBe(false)
    store.set(path, text(200))
    await service.mergeExternalChange('2025-09')
    expect(await service.isCurrent('2025-09')).toBe(true)
  })

  it('updates recipe progress keys and recipePath when a recipe note path changes', async () => {
    const { plugin, store, vault } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    store.set(
      'LOGS/2025-09-state.json',
      JSON.stringify(
        {
          days: {
            '2025-09-14': {
              hiddenRoutines: [],
              deletedInstances: [],
              duplicatedInstances: [],
              slotOverrides: {},
              orders: {},
              recipeProgress: {
                'task:task-1::RECIPES/old.md': {
                  recipePath: 'RECIPES/old.md',
                  checkedStepIds: ['step-a'],
                  stepsUpdatedAt: 90,
                  stepOrder: ['step-a'],
                  completedAtByStepId: { 'step-a': '2025-09-14T10:00:00.000Z' },
                  checkedQualityCheckIds: ['quality-a'],
                  qualityChecksUpdatedAt: 95,
                  qualityCheckOrder: ['quality-a'],
                  completedAtByQualityCheckId: { 'quality-a': '2025-09-14T10:05:00.000Z' },
                  updatedAt: 100,
                },
              },
            },
          },
          metadata: {
            version: '1.0',
            lastUpdated: '2025-09-14T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    await service.renameTaskPath('RECIPES/old.md', 'RECIPES/new.md')

    expect(vault.modify).toHaveBeenCalled()

    const updatedPayload = JSON.parse(store.get('LOGS/2025-09-state.json') ?? '{}')
    const progress = updatedPayload.days['2025-09-14'].recipeProgress
    expect(progress['task:task-1::RECIPES/new.md']).toEqual({
      recipePath: 'RECIPES/new.md',
      checkedStepIds: ['step-a'],
      stepsUpdatedAt: 90,
      stepOrder: ['step-a'],
      completedAtByStepId: { 'step-a': '2025-09-14T10:00:00.000Z' },
      checkedQualityCheckIds: ['quality-a'],
      qualityChecksUpdatedAt: 95,
      qualityCheckOrder: ['quality-a'],
      completedAtByQualityCheckId: { 'quality-a': '2025-09-14T10:05:00.000Z' },
      updatedAt: 100,
    })
    expect(progress['task:task-1::RECIPES/old.md']).toBeUndefined()
  })

  it('records local write hash so self-writes are not detected as external changes', async () => {
    const { plugin, store, vault } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    store.set(
      'LOGS/2025-09-state.json',
      JSON.stringify(
        {
          days: {
            '2025-09-14': {
              hiddenRoutines: [{ path: 'TASKS/old.md', instanceId: null }],
              deletedInstances: [],
              duplicatedInstances: [],
              slotOverrides: { 'TASKS/old.md': '8:00-12:00' },
              orders: {},
            },
          },
          metadata: {
            version: '1.0',
            lastUpdated: '2025-09-14T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    // Capture the content written via vault.modify
    let writtenContent = ''
    vault.modify = jest.fn(async (file: TFile, content: string) => {
      writtenContent = content
      store.set(file.path, content)
    })

    await service.renameTaskPath('TASKS/old.md', 'TASKS/new.md')

    expect(vault.modify).toHaveBeenCalled()
    // The written content should be consumable as a local write (not external)
    expect(service.consumeLocalStateWrite('LOGS/2025-09-state.json', writtenContent)).toBe(true)
  })

  it('clears local write hash when vault.modify fails', async () => {
    const { plugin, store, vault } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    store.set(
      'LOGS/2025-10-state.json',
      JSON.stringify(
        {
          days: {
            '2025-10-01': {
              hiddenRoutines: [{ path: 'TASKS/old.md', instanceId: null }],
              deletedInstances: [],
              duplicatedInstances: [],
              slotOverrides: {},
              orders: {},
            },
          },
          metadata: {
            version: '1.0',
            lastUpdated: '2025-10-01T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    vault.modify = jest.fn().mockRejectedValue(new Error('disk full'))

    await service.renameTaskPath('TASKS/old.md', 'TASKS/new.md')

    // After failure, no local write hash should remain
    const anyContent = JSON.stringify({ anything: true })
    expect(service.consumeLocalStateWrite('LOGS/2025-10-state.json', anyContent)).toBe(false)
  })

  it('keeps existing local write hashes when rename fails before vault.modify', async () => {
    const { plugin, store, vault } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    store.set(
      'LOGS/2025-09-state.json',
      JSON.stringify(
        {
          days: {
            '2025-09-14': {
              hiddenRoutines: [{ path: 'TASKS/old.md', instanceId: null }],
              deletedInstances: [],
              duplicatedInstances: [],
              slotOverrides: { 'TASKS/old.md': '8:00-12:00' },
              orders: {},
            },
          },
          metadata: {
            version: '1.0',
            lastUpdated: '2025-09-14T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    let firstWrittenContent = ''
    vault.modify = jest.fn(async (file: TFile, content: string) => {
      if (!firstWrittenContent) {
        firstWrittenContent = content
      }
      store.set(file.path, content)
    })

    await service.renameTaskPath('TASKS/old.md', 'TASKS/intermediate.md')

    store.set('LOGS/2025-09-state.json', '{invalid-json')
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await service.renameTaskPath('TASKS/intermediate.md', 'TASKS/new.md')
    } finally {
      warnSpy.mockRestore()
    }

    expect(vault.modify).toHaveBeenCalledTimes(1)
    expect(firstWrittenContent).not.toBe('')
    expect(service.consumeLocalStateWrite('LOGS/2025-09-state.json', firstWrittenContent)).toBe(true)
  })
})

describe('DayStatePersistenceService.loadDay', () => {
  const createPlugin = () => {
    const store = new Map<string, string>()

    const createFile = (path: string) => {
      const file = new TFile()
      file.path = path
      Object.setPrototypeOf(file, TFile.prototype)
      return file
    }

    const vault = {
      getAbstractFileByPath: jest.fn((path: string) =>
        store.has(path) ? createFile(path) : null,
      ),
      read: jest.fn(async (file: TFile) => store.get(file.path) ?? ''),
      create: jest.fn(async (path: string, content: string) => {
        store.set(path, content)
        return createFile(path)
      }),
      modify: jest.fn(async (file: TFile, content: string) => {
        store.set(file.path, content)
      }),
    }

    const pathManager = {
      getTaskFolderPath: () => 'TASKS',
      getProjectFolderPath: () => 'PROJECTS',
      getLogDataPath: () => 'LOGS',
      getReviewDataPath: () => 'REVIEWS',
      ensureFolderExists: jest.fn().mockResolvedValue(undefined),
      getLogYearPath: jest.fn((year: string | number) => `LOGS/${year}`),
      ensureYearFolder: jest.fn(async () => undefined),
      validatePath: jest.fn(() => ({ valid: true })),
    }

    const plugin = {
      app: { vault },
      settings: {
        useOrderBasedSort: true,
        slotKeys: {},
      },
      pathManager,
      routineAliasService: {
        loadAliases: jest.fn().mockResolvedValue({}),
      },
      dayStateService: {} as unknown,
      saveSettings: jest.fn().mockResolvedValue(undefined),
    } as unknown as TaskChutePluginLike

    return { plugin, store, pathManager, vault }
  }

  it('does not create month files when loading missing day state', async () => {
    const { plugin, store, vault } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    const date = new Date('2026-01-09T00:00:00.000Z')
    const state = await service.loadDay(date)

    expect(vault.create).not.toHaveBeenCalled()
    expect(vault.modify).not.toHaveBeenCalled()
    expect(store.size).toBe(0)
    expect(state.hiddenRoutines).toEqual([])
    expect(state.deletedInstances).toEqual([])
    expect(state.duplicatedInstances).toEqual([])
    expect(state.slotOverrides).toEqual({})
    expect(state.orders).toEqual({})
  })

  it('does not modify existing month files when the day entry is missing', async () => {
    const { plugin, store, vault } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    store.set(
      'LOGS/2026-01-state.json',
      JSON.stringify(
        {
          days: {
            '2026-01-08': {
              hiddenRoutines: [{ path: 'TASKS/foo.md', instanceId: null }],
              deletedInstances: [],
              duplicatedInstances: [],
              slotOverrides: {},
              orders: {},
            },
          },
          metadata: {
            version: '1.0',
            lastUpdated: '2026-01-08T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )
    const before = store.get('LOGS/2026-01-state.json')

    const date = new Date('2026-01-09T00:00:00.000Z')
    await service.loadDay(date)

    expect(vault.modify).not.toHaveBeenCalled()
    expect(store.get('LOGS/2026-01-state.json')).toBe(before)
  })

  it('restores slotOverridesMeta and ordersMeta when loading day state', async () => {
    const { plugin, store } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    store.set(
      'LOGS/2026-01-state.json',
      JSON.stringify(
        {
          days: {
            '2026-01-09': {
              hiddenRoutines: [],
              deletedInstances: [],
              duplicatedInstances: [],
              slotOverrides: {
                'TASKS/foo.md': '8:00-12:00',
              },
              slotOverridesMeta: {
                'TASKS/foo.md': { slotKey: '8:00-12:00', updatedAt: 1700000000000 },
              },
              orders: {
                'TASKS/foo.md::none': 200,
              },
              ordersMeta: {
                'TASKS/foo.md::none': { order: 200, updatedAt: 1700000000000 },
              },
            },
          },
          metadata: {
            version: '1.0',
            lastUpdated: '2026-01-09T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    const date = new Date('2026-01-09T00:00:00.000Z')
    const state = await service.loadDay(date)

    expect(state.slotOverridesMeta).toEqual({
      'TASKS/foo.md': { slotKey: '8:00-12:00', updatedAt: 1700000000000 },
    })
    expect(state.ordersMeta).toEqual({
      'TASKS/foo.md::none': { order: 200, updatedAt: 1700000000000 },
    })
  })

  it('creates month files when saving day state', async () => {
    const { plugin, store, vault } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    const date = new Date('2026-01-09T00:00:00.000Z')
    await service.saveDay(date, {
      hiddenRoutines: [{ path: 'TASKS/foo.md', instanceId: null }],
      deletedInstances: [],
      duplicatedInstances: [],
      slotOverrides: {},
      orders: {},
    })

    expect(vault.create).toHaveBeenCalled()
    expect(store.has('LOGS/2026-01-state.json')).toBe(true)
  })
})

describe('DayStatePersistenceService.mergeExternalChange', () => {
  const createPlugin = () => {
    const store = new Map<string, string>()

    const createFile = (path: string) => {
      const file = new TFile()
      file.path = path
      Object.setPrototypeOf(file, TFile.prototype)
      return file
    }

    const vault = {
      getAbstractFileByPath: jest.fn((path: string) =>
        store.has(path) ? createFile(path) : null,
      ),
      read: jest.fn(async (file: TFile) => store.get(file.path) ?? ''),
      create: jest.fn(async (path: string, content: string) => {
        store.set(path, content)
        return createFile(path)
      }),
      modify: jest.fn(async (file: TFile, content: string) => {
        store.set(file.path, content)
      }),
    }

    const pathManager = {
      getTaskFolderPath: () => 'TASKS',
      getProjectFolderPath: () => 'PROJECTS',
      getLogDataPath: () => 'LOGS',
      getReviewDataPath: () => 'REVIEWS',
      ensureFolderExists: jest.fn().mockResolvedValue(undefined),
      getLogYearPath: jest.fn((year: string | number) => `LOGS/${year}`),
      ensureYearFolder: jest.fn(async () => undefined),
      validatePath: jest.fn(() => ({ valid: true })),
    }

    const plugin = {
      app: { vault },
      settings: {
        useOrderBasedSort: true,
        slotKeys: {},
      },
      pathManager,
      routineAliasService: {
        loadAliases: jest.fn().mockResolvedValue({}),
      },
      dayStateService: {} as unknown,
      saveSettings: jest.fn().mockResolvedValue(undefined),
    } as unknown as TaskChutePluginLike

    return { plugin, store, vault }
  }

  it('preserves ordersMeta in merged day state', async () => {
    const { plugin, store } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    const date = new Date('2026-01-09T00:00:00.000Z')
    await service.saveDay(date, {
      hiddenRoutines: [],
      deletedInstances: [],
      duplicatedInstances: [],
      slotOverrides: {},
      orders: { 'TASKS/foo.md::none': 100 },
      ordersMeta: {
        'TASKS/foo.md::none': { order: 100, updatedAt: 1000 },
      },
    })

    store.set(
      'LOGS/2026-01-state.json',
      JSON.stringify(
        {
          days: {
            '2026-01-09': {
              hiddenRoutines: [],
              deletedInstances: [],
              duplicatedInstances: [],
              slotOverrides: {},
              orders: { 'TASKS/foo.md::none': 200 },
              ordersMeta: {
                'TASKS/foo.md::none': { order: 200, updatedAt: 2000 },
              },
            },
          },
          metadata: {
            version: '1.0',
            lastUpdated: '2026-01-09T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    const result = await service.mergeExternalChange('2026-01')

    expect(result.merged?.days['2026-01-09']?.ordersMeta).toEqual({
      'TASKS/foo.md::none': { order: 200, updatedAt: 2000 },
    })
  })

  it('keeps order value aligned with newer ordersMeta', async () => {
    const { plugin, store } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    const date = new Date('2026-01-10T00:00:00.000Z')
    await service.saveDay(date, {
      hiddenRoutines: [],
      deletedInstances: [],
      duplicatedInstances: [],
      slotOverrides: {},
      orders: { 'TASKS/foo.md::none': 300 },
      ordersMeta: {
        'TASKS/foo.md::none': { order: 300, updatedAt: 2000 },
      },
    })

    store.set(
      'LOGS/2026-01-state.json',
      JSON.stringify(
        {
          days: {
            '2026-01-10': {
              hiddenRoutines: [],
              deletedInstances: [],
              duplicatedInstances: [],
              slotOverrides: {},
              orders: { 'TASKS/foo.md::none': 100 },
              ordersMeta: {
                'TASKS/foo.md::none': { order: 100, updatedAt: 1000 },
              },
            },
          },
          metadata: {
            version: '1.0',
            lastUpdated: '2026-01-10T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    const result = await service.mergeExternalChange('2026-01')

    expect(result.merged?.days['2026-01-10']?.orders['TASKS/foo.md::none']).toBe(300)
    expect(result.merged?.days['2026-01-10']?.ordersMeta).toEqual({
      'TASKS/foo.md::none': { order: 300, updatedAt: 2000 },
    })
  })

  it('preserves local-only orders when remote has empty orders without ordersMeta', async () => {
    const { plugin, store } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    const date = new Date('2026-01-12T00:00:00.000Z')
    await service.saveDay(date, {
      hiddenRoutines: [],
      deletedInstances: [],
      duplicatedInstances: [],
      slotOverrides: {},
      orders: { 'TASKS/foo.md::none': 150 },
    })

    store.set(
      'LOGS/2026-01-state.json',
      JSON.stringify(
        {
          days: {
            '2026-01-12': {
              hiddenRoutines: [],
              deletedInstances: [],
              duplicatedInstances: [],
              slotOverrides: {},
              orders: {},
            },
          },
          metadata: {
            version: '1.0',
            lastUpdated: '2026-01-12T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    const result = await service.mergeExternalChange('2026-01')

    // Local-only keys are preserved: absence in remote orders
    // does not imply deletion (deletion propagates via deletedInstances)
    expect(result.merged?.days['2026-01-12']?.orders).toEqual({ 'TASKS/foo.md::none': 150 })
  })

  it('applies remote permanent deletion tombstone and marks date as affected', async () => {
    const { plugin, store } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    const date = new Date('2026-01-14T00:00:00.000Z')
    await service.saveDay(date, {
      hiddenRoutines: [],
      deletedInstances: [],
      duplicatedInstances: [],
      slotOverrides: {},
      orders: {},
    })

    store.set(
      'LOGS/2026-01-state.json',
      JSON.stringify(
        {
          days: {
            '2026-01-14': {
              hiddenRoutines: [],
              deletedInstances: [
                {
                  taskId: 'tc-task-remote',
                  path: 'TASKS/remote-deleted.md',
                  deletionType: 'permanent',
                  deletedAt: 2500,
                },
              ],
              duplicatedInstances: [],
              slotOverrides: {},
              orders: {},
            },
          },
          metadata: {
            version: '1.0',
            lastUpdated: '2026-01-14T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    const result = await service.mergeExternalChange('2026-01')

    expect(result.affectedDateKeys).toContain('2026-01-14')
    expect(result.merged?.days['2026-01-14']?.deletedInstances).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          taskId: 'tc-task-remote',
          path: 'TASKS/remote-deleted.md',
          deletionType: 'permanent',
          deletedAt: 2500,
        }),
      ]),
    )
  })

  it('removes duplicatedInstances when a matching temporary deletion exists', async () => {
    const { plugin, store } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    const date = new Date('2026-01-11T00:00:00.000Z')
    await service.saveDay(date, {
      hiddenRoutines: [],
      deletedInstances: [
        {
          instanceId: 'dup-1',
          path: 'TASKS/dup.md',
          deletionType: 'temporary',
          deletedAt: 2000,
        },
      ],
      duplicatedInstances: [],
      slotOverrides: {},
      orders: {},
    })

    store.set(
      'LOGS/2026-01-state.json',
      JSON.stringify(
        {
          days: {
            '2026-01-11': {
              hiddenRoutines: [],
              deletedInstances: [],
              duplicatedInstances: [
                {
                  instanceId: 'dup-1',
                  originalPath: 'TASKS/dup.md',
                  timestamp: 1000,
                  createdMillis: 1000,
                },
              ],
              slotOverrides: {},
              orders: {},
            },
          },
          metadata: {
            version: '1.0',
            lastUpdated: '2026-01-11T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    const result = await service.mergeExternalChange('2026-01')

    const mergedDay = result.merged?.days['2026-01-11']
    expect(mergedDay?.duplicatedInstances).toHaveLength(0)
  })

  it('does not persist when duplicate conflicts do not change merged local day', async () => {
    const { plugin, store, vault } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    const date = new Date('2026-01-13T00:00:00.000Z')
    await service.saveDay(date, {
      hiddenRoutines: [],
      deletedInstances: [],
      duplicatedInstances: [
        {
          instanceId: 'dup-1',
          originalPath: 'TASKS/dup.md',
          timestamp: 1000,
          createdMillis: 1000,
          slotKey: '8:00-12:00',
        },
      ],
      slotOverrides: {},
      orders: {},
    })

    vault.modify.mockClear()

    store.set(
      'LOGS/2026-01-state.json',
      JSON.stringify(
        {
          days: {
            '2026-01-13': {
              hiddenRoutines: [],
              deletedInstances: [],
              duplicatedInstances: [
                {
                  instanceId: 'dup-1',
                  originalPath: 'TASKS/dup.md',
                  timestamp: 1000,
                  createdMillis: 1000,
                  slotKey: '12:00-16:00',
                },
              ],
              slotOverrides: {},
              orders: {},
            },
          },
          metadata: {
            version: '1.0',
            lastUpdated: '2026-01-13T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    const result = await service.mergeExternalChange('2026-01')

    expect(vault.modify).not.toHaveBeenCalled()
    expect(result.affectedDateKeys).toEqual([])
    expect(result.merged?.days['2026-01-13']?.duplicatedInstances).toEqual([
      expect.objectContaining({
        instanceId: 'dup-1',
        slotKey: '8:00-12:00',
      }),
    ])
  })
})

describe('DayStatePersistenceService local write tracking', () => {
  const createPlugin = () => {
    const store = new Map<string, string>()

    const createFile = (path: string) => {
      const file = new TFile()
      file.path = path
      Object.setPrototypeOf(file, TFile.prototype)
      return file
    }

    const vault = {
      getAbstractFileByPath: jest.fn((path: string) =>
        store.has(path) ? createFile(path) : null,
      ),
      read: jest.fn(async (file: TFile) => store.get(file.path) ?? ''),
      create: jest.fn(async (path: string, content: string) => {
        store.set(path, content)
        return createFile(path)
      }),
      modify: jest.fn(async (file: TFile, content: string) => {
        store.set(file.path, content)
      }),
    }

    const pathManager = {
      getTaskFolderPath: () => 'TASKS',
      getProjectFolderPath: () => 'PROJECTS',
      getLogDataPath: () => 'LOGS',
      getReviewDataPath: () => 'REVIEWS',
      ensureFolderExists: jest.fn().mockResolvedValue(undefined),
      getLogYearPath: jest.fn((year: string | number) => `LOGS/${year}`),
      ensureYearFolder: jest.fn(async () => undefined),
      validatePath: jest.fn(() => ({ valid: true })),
    }

    const plugin = {
      app: { vault },
      settings: {
        useOrderBasedSort: true,
        slotKeys: {},
      },
      pathManager,
      routineAliasService: {
        loadAliases: jest.fn().mockResolvedValue({}),
      },
      dayStateService: {} as unknown,
      saveSettings: jest.fn().mockResolvedValue(undefined),
    } as unknown as TaskChutePluginLike

    return { plugin, store, pathManager, vault }
  }

  it('consumes local write markers after saving state (hash-based)', async () => {
    const { plugin, store } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    const date = new Date('2026-02-01T00:00:00.000Z')
    await service.saveDay(date, {
      hiddenRoutines: [{ path: 'TASKS/foo.md', instanceId: null }],
      deletedInstances: [],
      duplicatedInstances: [],
      slotOverrides: {},
      orders: {},
    })

    const path = 'LOGS/2026-02-state.json'
    // Read the actual content that was written to the store
    const writtenContent = store.get(path) ?? ''
    // With matching content, consume returns true
    expect(service.consumeLocalStateWrite(path, writtenContent)).toBe(true)
    // After consuming, same content should return false (hash was removed)
    expect(service.consumeLocalStateWrite(path, writtenContent)).toBe(false)
  })

  it('consumeLocalStateWrite returns false when content is omitted', async () => {
    const { plugin } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    const date = new Date('2026-02-01T00:00:00.000Z')
    await service.saveDay(date, {
      hiddenRoutines: [{ path: 'TASKS/foo.md', instanceId: null }],
      deletedInstances: [],
      duplicatedInstances: [],
      slotOverrides: {},
      orders: {},
    })

    const path = 'LOGS/2026-02-state.json'
    // Without content, returns false (safe side: treat as external change)
    expect(service.consumeLocalStateWrite(path)).toBe(false)
  })

  it('consumeLocalStateWrite returns false when content differs', async () => {
    const { plugin } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    const date = new Date('2026-02-01T00:00:00.000Z')
    await service.saveDay(date, {
      hiddenRoutines: [{ path: 'TASKS/foo.md', instanceId: null }],
      deletedInstances: [],
      duplicatedInstances: [],
      slotOverrides: {},
      orders: {},
    })

    const path = 'LOGS/2026-02-state.json'
    // With different content (external change), returns false
    expect(service.consumeLocalStateWrite(path, '{"different": "content"}')).toBe(false)
  })

  it('does not consume local write hash recorded after event timestamp', async () => {
    const { plugin, store } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    const date = new Date('2026-02-01T00:00:00.000Z')
    const eventTimestamp = Date.now() - 1000

    await service.saveDay(date, {
      hiddenRoutines: [{ path: 'TASKS/foo.md', instanceId: null }],
      deletedInstances: [],
      duplicatedInstances: [],
      slotOverrides: {},
      orders: {},
    })

    const path = 'LOGS/2026-02-state.json'
    const writtenContent = store.get(path) ?? ''

    // Hash recorded after event timestamp should not be consumed
    expect(service.consumeLocalStateWrite(path, writtenContent, eventTimestamp)).toBe(false)

    // Without timestamp guard, the same local write marker is consumable
    expect(service.consumeLocalStateWrite(path, writtenContent)).toBe(true)
  })

  it('records local writes before modifying existing files (hash-based)', async () => {
    const { plugin, store, vault } = createPlugin()
    store.set(
      'LOGS/2026-03-state.json',
      JSON.stringify(
        {
          days: {
            '2026-03-01': {
              hiddenRoutines: [],
              deletedInstances: [],
              duplicatedInstances: [],
              slotOverrides: {},
              orders: {},
            },
          },
          metadata: {
            version: '1.0',
            lastUpdated: '2026-03-01T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    const service = new DayStatePersistenceService(plugin)
    vault.modify = jest.fn(async (file: TFile, content: string) => {
      // With matching content, consume returns true
      expect(service.consumeLocalStateWrite(file.path, content)).toBe(true)
      store.set(file.path, content)
    })

    const date = new Date('2026-03-01T00:00:00.000Z')
    await service.saveDay(date, {
      hiddenRoutines: [{ path: 'TASKS/foo.md', instanceId: null }],
      deletedInstances: [],
      duplicatedInstances: [],
      slotOverrides: {},
      orders: {},
    })

    expect(vault.modify).toHaveBeenCalled()
  })

  it.each(['saveDay', 'updateDay', 'mergeDayState'] as const)('%s keeps the marker and rejects when the adapter throws after writing', async method => {
    const { plugin, store, vault } = createPlugin()
    const service = new DayStatePersistenceService(plugin)

    store.set(
      'LOGS/2026-03-state.json',
      JSON.stringify(
        {
          days: {
            '2026-03-01': {
              hiddenRoutines: [],
              deletedInstances: [],
              duplicatedInstances: [],
              slotOverrides: {},
              orders: {},
            },
          },
          metadata: {
            version: '1.0',
            lastUpdated: '2026-03-01T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    )

    let writtenContent = ''
    vault.modify = jest.fn(async (file: TFile, content: string) => {
      writtenContent = content
      store.set(file.path, content)
      throw new Error('post-write failure')
    })

    const date = new Date('2026-03-01T00:00:00.000Z')
    const state = {
      hiddenRoutines: [{ path: 'TASKS/foo.md', instanceId: null }],
      deletedInstances: [],
      duplicatedInstances: [],
      slotOverrides: {},
      orders: {},
    }
    const saving = method === 'updateDay' ? service.updateDay(date, () => state) : service[method](date, state)
    await expect(saving).rejects.toThrow('post-write failure')

    expect(writtenContent).not.toBe('')
    expect(service.consumeLocalStateWrite('LOGS/2026-03-state.json', writtenContent)).toBe(true)
  })
})
