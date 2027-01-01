import type { App, PluginManifest } from 'obsidian'
import { bootstrapPlugin, prepareSettings } from '@/app/bootstrap'
import { reloadRendererOnce } from '@/features/ai-task/registerProcessCleanup'
import { AI_TASK_MANAGER_API_VERSION } from '@/features/ai-task/services/AiTaskManagerApi'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import {
  AI_TASK_RUNTIME_HANDOFF_GRACE_MS,
  forgetRetainedAiTaskManager,
  retainAiTaskManager,
  scheduleAiTaskManagerHotReloadHandoff,
} from '@/features/ai-task/services/AiTaskRuntimeLease'
import TaskChutePlusPlugin from '@/main'

jest.mock('obsidian', () => ({
  ...jest.requireActual<object>('obsidian'),
  // The shared mock's constructor returns a plain object, which hides onload.
  Plugin: class {
    constructor(readonly app: unknown, readonly manifest: unknown) {}
    registerEvent() {}
  },
}))
/** The instances that went on to start, whichever copy of the modules they came from. */
const mockWentOn: unknown[] = []
jest.mock('@/app/bootstrap', () => ({
  prepareSettings: jest.fn(async () => ({})),
  bootstrapPlugin: jest.fn(async (plugin: unknown) => {
    mockWentOn.push(plugin)
    return { viewController: { getView: () => undefined } }
  }),
}))
jest.mock('@/features/ai-task/AiTaskAmbientRuntime', () => ({
  createAiTaskAmbientScheduler: () => ({ start: async () => undefined, dispose: () => undefined }),
}))

const ID = 'taskchute-plus'
const LIST = '.obsidian/community-plugins.json'
const CORE = '.obsidian/core-plugins.json'
const APP = '.obsidian/app.json'
const LOOKS = '.obsidian/appearance.json'
const WRITE_MS = 20

const BEFORE = {
  [LIST]: `["${ID}","other"]`,
  [CORE]: '{"graph":true}',
  [APP]: '{"vimMode":false}',
  [LOOKS]: '{"theme":"obsidian"}',
}
const SAVED = {
  [LIST]: `["${ID}","other","added"]`,
  [CORE]: '{"graph":false}',
  [APP]: '{"vimMode":true}',
  [LOOKS]: '{"theme":"moonstone"}',
}
/** The releases up to 3.0.1 leave a trace here until the window closes. */
const REGISTRY = '__taskchutePlusAiTaskPendingDisposalRegistryV1__'
const LATEST_START = '__taskchutePlusLatestStartV1__'
const STORES = ['plugins', 'internalPlugins', 'vault'] as const
type Store = (typeof STORES)[number]

/**
 * Obsidian 1.13.7 as it was measured: one queue for every file operation,
 * a write that empties the file first, a failed write that nobody hears of,
 * vault settings saved as two files one after the other. Asked again, the
 * vault starts its second over; the other two keep the time of the first.
 */
class FakeObsidian {
  readonly events: string[] = []
  readonly files = new Map<string, string>(Object.entries(BEFORE))
  /** What the next window would read at worst: a write that begins before this one closes may leave its file empty. */
  filesAtReload?: Record<string, string>
  onReload?: () => void
  /** A page can call the reload off on `beforeunload`. */
  staysOpen = false
  /** The file whose writes fail. */
  writeFails?: string
  writeHangs = false
  writeMs = WRITE_MS
  /** How long a read of the plugin list takes, and one of main.js. */
  listReadMs = 0
  mainReadMs = 0
  /** The instance of this plugin that Obsidian has loaded. */
  loaded?: TaskChutePlusPlugin
  private closed = false
  private last: Promise<unknown> = Promise.resolve()

  readonly plugins = {
    enabledPlugins: new Set([ID, 'other', 'added']),
    requestSaveConfig: this.debounce((): Promise<void> => this.write(LIST, JSON.stringify([...this.plugins.enabledPlugins])), 1000),
  }
  readonly internalPlugins = {
    requestSaveConfig: this.debounce(() => this.write(CORE, '{"graph":false}'), 500),
  }
  readonly vault = {
    configDir: '.obsidian',
    adapter: {
      exists: (path: string) => this.queue(async () => this.files.has(path)),
      read: (path: string) => this.queue(async () => {
        const content = this.files.get(path) ?? ''
        const ms = path === LIST ? this.listReadMs : path === 'main.js' ? this.mainReadMs : 0
        if (ms) await new Promise((resolve) => setTimeout(resolve, ms))
        return content
      }),
    },
    requestSaveConfig: this.debounce(async (): Promise<void> => {
      await this.vault.adapter.exists('.obsidian')
      await this.write(APP, '{"vimMode":true}')
      await this.write(LOOKS, '{"theme":"moonstone"}')
    }, 1000, true),
  }
  readonly workspace = {
    on: () => ({}),
    onLayoutReady: () => undefined,
    getLeavesOfType: () => [],
  }
  readonly commands = {
    executeCommandById: (id: string) => {
      this.events.push(id)
      this.filesAtReload ??= Object.fromEntries(this.files)
      // The longest that was measured until the window closed. Nothing moves after that.
      if (!this.staysOpen) setTimeout(() => { this.closed = true }, 35)
      this.onReload?.()
    },
  }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const run = () => (this.closed ? new Promise<T>(() => undefined) : work())
    const next = this.last.then(run, run)
    this.last = next
    return next
  }

  private write(path: string, content: string): Promise<void> {
    return this.queue(async () => {
      this.events.push(`write ${path}`)
      this.files.set(path, '')
      if (this.filesAtReload) this.filesAtReload[path] = ''
      if (this.writeHangs) await new Promise(() => undefined)
      await new Promise((resolve) => setTimeout(resolve, this.writeMs))
      if (path !== this.writeFails) this.files.set(path, content)
    })
  }

  private debounce(save: () => Promise<void>, ms: number, startsOver = false) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const take = () => {
      clearTimeout(timer)
      const booked = timer !== undefined
      timer = undefined
      return booked
    }
    return Object.assign(() => {
      if (startsOver) take()
      timer ??= setTimeout(() => { take(); void save() }, ms)
    }, {
      run: () => (take() ? save() : undefined),
      cancel: () => void take(),
    })
  }
}

describe('finishing Obsidian settings saves before the reload of an update', () => {
  const retained: AiTaskManager[] = []
  let warn: jest.SpyInstance

  beforeEach(() => {
    jest.useFakeTimers()
    jest.mocked(prepareSettings).mockClear()
    jest.mocked(bootstrapPlugin).mockClear()
    mockWentOn.length = 0
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => {
    for (const manager of retained.splice(0)) forgetRetainedAiTaskManager(manager)
    for (const key of [REGISTRY, LATEST_START]) Reflect.deleteProperty(window, key)
    jest.useRealTimers()
    warn.mockRestore()
  })

  /** Leaves a manager of `runtimeApiVersion` behind, as the release before does. */
  function leaveManager(obsidian: FakeObsidian, runtimeApiVersion: number): void {
    const manager = {
      runtimeApiVersion,
      terminalBrokerProtocol: 2,
      isDisposed: () => false,
      prepareForRendererReload: () => obsidian.events.push('detach'),
    } as unknown as AiTaskManager
    retainAiTaskManager(obsidian, manager)
    retained.push(manager)
  }
  function start(obsidian: FakeObsidian, Plugin = TaskChutePlusPlugin) {
    const plugin = new Plugin(obsidian as unknown as App, { id: ID } as PluginManifest)
    obsidian.loaded = plugin
    return { plugin, loaded: plugin.onload() }
  }
  function update(obsidian: FakeObsidian) {
    leaveManager(obsidian, AI_TASK_MANAGER_API_VERSION - 1)
    return start(obsidian)
  }

  /** The switch under Settings → Community plugins, step by step as Obsidian 1.13.7 was seen to do it. */
  function toggleOff(obsidian: FakeObsidian): void {
    obsidian.plugins.enabledPlugins.delete(ID)
    obsidian.plugins.requestSaveConfig()
    obsidian.loaded?.onunload()
    obsidian.loaded = undefined
  }
  async function toggleOn(obsidian: FakeObsidian, Plugin = TaskChutePlusPlugin): Promise<void> {
    await obsidian.vault.adapter.read('main.js')
    await start(obsidian, Plugin).loaded
    await obsidian.vault.adapter.read('styles.css')
    obsidian.plugins.enabledPlugins.add(ID)
    obsidian.plugins.requestSaveConfig()
  }
  function toggleOther({ plugins }: FakeObsidian): void {
    if (!plugins.enabledPlugins.delete('other')) plugins.enabledPlugins.add('other')
    plugins.requestSaveConfig()
  }
  /** main.js as Obsidian evaluates it when it reads it once more: another copy of every module. */
  function readAgain(): typeof TaskChutePlusPlugin {
    let Plugin = TaskChutePlusPlugin
    jest.isolateModules(() => {
      Plugin = jest.requireActual<{ default: typeof TaskChutePlusPlugin }>('@/main').default
    })
    return Plugin
  }
  /**
   * An update loads this plugin, which is switched off and on while main.js is
   * read. There is no instance to unload yet, so a second one joins the first:
   * they start after 100 and 200 ms.
   */
  function loadTwice(obsidian: FakeObsidian): typeof TaskChutePlusPlugin {
    const Second = readAgain()
    obsidian.mainReadMs = 100
    void obsidian.vault.adapter.read('main.js').then(() => start(obsidian))
    toggleOff(obsidian)
    void toggleOn(obsidian, Second)
    return Second
  }

  test('runs the booked saves to their end, then detaches, then reloads', async () => {
    const obsidian = new FakeObsidian()
    obsidian.plugins.requestSaveConfig()
    obsidian.internalPlugins.requestSaveConfig()
    obsidian.vault.requestSaveConfig()

    update(obsidian)
    await jest.advanceTimersByTimeAsync(5_000)

    expect(obsidian.events).toEqual([
      `write ${LIST}`, `write ${CORE}`, `write ${APP}`, `write ${LOOKS}`, 'detach', 'app:reload',
    ])
    expect(obsidian.filesAtReload).toEqual({
      [LIST]: `["${ID}","other","added"]`,
      [CORE]: '{"graph":false}',
      [APP]: '{"vimMode":true}',
      [LOOKS]: '{"theme":"moonstone"}',
    })
    expect(warn).not.toHaveBeenCalled()
  })

  test.each([0, WRITE_MS / 2, WRITE_MS + 5])('waits for saves already under way for %i ms', async (ms) => {
    const obsidian = new FakeObsidian()
    obsidian.vault.requestSaveConfig()
    obsidian.plugins.requestSaveConfig()
    await jest.advanceTimersByTimeAsync(1_000 + ms)
    expect([...obsidian.files.values()]).toContain('')

    update(obsidian)
    await jest.advanceTimersByTimeAsync(5_000)

    expect(obsidian.events.slice(-2)).toEqual(['detach', 'app:reload'])
    expect(obsidian.filesAtReload).toEqual({
      [LIST]: `["${ID}","other","added"]`,
      [CORE]: '{"graph":true}',
      [APP]: '{"vimMode":true}',
      [LOOKS]: '{"theme":"moonstone"}',
    })
  })

  // A slow disk: the first round writes four files and lasts 1.3 s. A change
  // made meanwhile is written by Obsidian's own timer, behind the last read.
  test.each<[string, number, (obsidian: FakeObsidian) => void]>([
    ['the plugin list', 250, ({ plugins }) => {
      plugins.enabledPlugins.delete('added')
      plugins.requestSaveConfig()
    }],
    ['core-plugins.json', 750, ({ internalPlugins }) => internalPlugins.requestSaveConfig()],
    ['app.json', 250, ({ vault }) => vault.requestSaveConfig()],
  ])('waits for a save of %s that begins behind the last read', async (_, ms, change) => {
    const obsidian = new FakeObsidian()
    obsidian.writeMs = 300
    obsidian.listReadMs = 100
    obsidian.plugins.requestSaveConfig()
    obsidian.internalPlugins.requestSaveConfig()
    obsidian.vault.requestSaveConfig()
    update(obsidian)
    await jest.advanceTimersByTimeAsync(ms)

    change(obsidian)
    await jest.advanceTimersByTimeAsync(2_999 - ms)

    expect(obsidian.events.slice(-2)).toEqual(['detach', 'app:reload'])
    expect(obsidian.filesAtReload).toEqual({
      [LIST]: JSON.stringify([...obsidian.plugins.enabledPlugins]),
      [CORE]: '{"graph":false}',
      [APP]: '{"vimMode":true}',
      [LOOKS]: '{"theme":"moonstone"}',
    })
    expect(warn).not.toHaveBeenCalled()
  })

  test('writes out a change that is still booked when the first round ends', async () => {
    const obsidian = new FakeObsidian()
    obsidian.internalPlugins.requestSaveConfig()
    update(obsidian)
    await jest.advanceTimersByTimeAsync(WRITE_MS / 2)

    obsidian.plugins.requestSaveConfig()
    await jest.advanceTimersByTimeAsync(500)

    expect(obsidian.events).toEqual([`write ${CORE}`, `write ${LIST}`, 'detach', 'app:reload'])
    expect(obsidian.filesAtReload?.[LIST]).toBe(`["${ID}","other","added"]`)
  })

  type Slow = {
    writeMs: number
    listReadMs?: number
    booked?: readonly Store[]
    /** When another plugin is switched off, then on again, and so on. */
    toggles?: number[]
  }
  test.each<[string, Slow, Record<string, string>]>([
    ['a save of 3.1 s', { writeMs: 3_100, booked: ['plugins'] }, { ...BEFORE, [LIST]: SAVED[LIST] }],
    ['four files of 0.8 s each', { writeMs: 800, booked: STORES }, SAVED],
    [
      'four files of 0.72 s each, and another plugin switched off at 2.7 s',
      { writeMs: 720, booked: STORES, toggles: [2_700] },
      { ...SAVED, [LIST]: `["${ID}","added"]` },
    ],
    [
      'a read of 2.9 s, and another plugin switched off at 2.7 s',
      { writeMs: 200, listReadMs: 2_900, toggles: [2_700] },
      { ...BEFORE, [LIST]: `["${ID}","added"]` },
    ],
    [
      'a save of 1.5 s, a read of 2.5 s, and another plugin switched off at 2.4 s',
      { writeMs: 1_500, listReadMs: 2_500, booked: ['plugins'], toggles: [2_400] },
      { ...BEFORE, [LIST]: SAVED[LIST] },
    ],
    [
      'a save of 1 s, a read of 2.3 s, and another plugin switched off at 1.8 s',
      { writeMs: 1_000, listReadMs: 2_300, booked: ['plugins'], toggles: [1_800] },
      { ...BEFORE, [LIST]: `["${ID}","added"]` },
    ],
    [
      'four files of 0.9 s each, and another plugin switched every 0.7 s',
      { writeMs: 900, booked: STORES, toggles: Array.from({ length: 12 }, (_, turn) => 700 * (turn + 1)) },
      { ...SAVED, [LIST]: `["${ID}","added","other"]` },
    ],
  ])('leaves every file whole after %s', async (_, { writeMs, listReadMs = 0, booked = [], toggles = [] }, files) => {
    const obsidian = new FakeObsidian()
    Object.assign(obsidian, { writeMs, listReadMs })
    for (const store of booked) obsidian[store].requestSaveConfig()
    for (const ms of toggles) setTimeout(() => toggleOther(obsidian), ms)

    update(obsidian)
    await jest.advanceTimersByTimeAsync(10_000)

    expect(obsidian.filesAtReload).toEqual(files)
  })

  test.each([
    ['saves', 2_999, SAVED[CORE]],
    ['drops', 3_000, BEFORE[CORE]],
  ])('%s a change that is still booked when a round begins after %i ms', async (_, ms, core) => {
    const obsidian = new FakeObsidian()
    obsidian.writeMs = ms
    obsidian.plugins.requestSaveConfig()
    update(obsidian)
    await jest.advanceTimersByTimeAsync(2_900)

    obsidian.internalPlugins.requestSaveConfig()
    await jest.advanceTimersByTimeAsync(10_000)

    expect(obsidian.filesAtReload).toEqual({ ...BEFORE, [LIST]: SAVED[LIST], [CORE]: core })
  })

  // Two files of 2.05 s each, so the first round ends at 4.1 s. Obsidian's own
  // timer would save the first two changes before that, and cut them at 8 s.
  test.each([2_300, 3_050, 4_000])('begins no save after 3 s for a change made at %i ms', async (ms) => {
    const obsidian = new FakeObsidian()
    obsidian.writeMs = 2_050
    obsidian.plugins.requestSaveConfig()
    obsidian.internalPlugins.requestSaveConfig()
    update(obsidian)
    await jest.advanceTimersByTimeAsync(ms)

    obsidian.vault.requestSaveConfig()
    await jest.advanceTimersByTimeAsync(10_000)

    expect(obsidian.events).toEqual([`write ${LIST}`, `write ${CORE}`, 'detach', 'app:reload'])
    expect(obsidian.filesAtReload).toEqual({ ...BEFORE, [LIST]: SAVED[LIST], [CORE]: SAVED[CORE] })
    expect(warn).not.toHaveBeenCalled()
  })

  test('waits for a save that begins behind a read of 0.55 s, and reloads without a warning soon after 3 s', async () => {
    const obsidian = new FakeObsidian()
    obsidian.listReadMs = 550
    update(obsidian)
    obsidian.internalPlugins.requestSaveConfig()

    await jest.advanceTimersByTimeAsync(4_000)

    expect(obsidian.events).toEqual([`write ${CORE}`, 'detach', 'app:reload'])
    expect(obsidian.filesAtReload).toEqual({ ...BEFORE, [CORE]: SAVED[CORE] })
    expect(warn).not.toHaveBeenCalled()
  })

  test('writes nothing when no save is booked', async () => {
    const obsidian = new FakeObsidian()
    update(obsidian)
    await jest.advanceTimersByTimeAsync(5_000)
    expect(obsidian.events).toEqual(['detach', 'app:reload'])
  })

  test('neither saves nor waits when the runtime can be taken over', async () => {
    const obsidian = new FakeObsidian()
    const exists = jest.spyOn(obsidian.vault.adapter, 'exists')
    obsidian.plugins.requestSaveConfig()

    leaveManager(obsidian, AI_TASK_MANAGER_API_VERSION)
    start(obsidian)

    // onload goes on in the same tick, as it did before.
    expect(prepareSettings).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(900)
    expect(obsidian.events).toEqual([])
    expect(exists).not.toHaveBeenCalled()
  })

  test.each([LIST, CORE, APP, LOOKS])('detaches and reloads with a warning when the write of %s fails', async (path) => {
    const obsidian = new FakeObsidian()
    obsidian.writeFails = path
    for (const store of STORES) obsidian[store].requestSaveConfig()

    update(obsidian)
    await jest.advanceTimersByTimeAsync(500)

    expect(obsidian.events.slice(-2)).toEqual(['detach', 'app:reload'])
    expect(obsidian.filesAtReload).toEqual({ ...SAVED, [path]: '' })
    expect(warn).toHaveBeenCalledTimes(1)
  })

  test('waits for the other saves, with a warning, when one is rejected', async () => {
    const obsidian = new FakeObsidian()
    let booked = true
    obsidian.plugins.requestSaveConfig.run = () => {
      if (!booked) return undefined
      booked = false
      return Promise.reject(new Error('refused'))
    }
    obsidian.vault.requestSaveConfig()

    update(obsidian)
    await jest.advanceTimersByTimeAsync(500)

    expect(obsidian.events).toEqual([`write ${APP}`, `write ${LOOKS}`, 'detach', 'app:reload'])
    expect(obsidian.filesAtReload?.[LOOKS]).toBe('{"theme":"moonstone"}')
    expect(warn).toHaveBeenCalledTimes(1)
  })

  test.each(STORES.flatMap((store): [Store, string, () => unknown][] => [
    [store, 'throws', () => { throw new Error('refused') }],
    [store, 'answers with no Promise', () => 17],
  ]))('waits for every save begun, with a warning, when run of %s %s', async (store, _, answer) => {
    const obsidian = new FakeObsidian()
    obsidian.writeMs = 100
    obsidian.listReadMs = 50
    for (const name of STORES) obsidian[name].requestSaveConfig()
    const { requestSaveConfig } = obsidian[store]
    const { run } = requestSaveConfig
    let calls = 0
    Object.assign(requestSaveConfig, {
      run: () => {
        void run()
        // Counted, as a wait without an end would hang Jest.
        return ++calls < 20 ? answer() : undefined
      },
    })

    update(obsidian)
    await jest.advanceTimersByTimeAsync(10)
    // Obsidian's own timer would save this at 510 ms, while the window reloads.
    obsidian.internalPlugins.requestSaveConfig()
    await jest.advanceTimersByTimeAsync(5_000)

    expect(obsidian.filesAtReload).toEqual(SAVED)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(calls).toBeLessThan(20)
  })

  test('waits for a save begun in a later round when run answers with no Promise', async () => {
    const obsidian = new FakeObsidian()
    const { run } = obsidian.plugins.requestSaveConfig
    Object.assign(obsidian.plugins.requestSaveConfig, { run: () => (run() ? 17 : undefined) })
    obsidian.internalPlugins.requestSaveConfig()
    update(obsidian)
    await jest.advanceTimersByTimeAsync(WRITE_MS / 2)

    obsidian.plugins.requestSaveConfig()
    await jest.advanceTimersByTimeAsync(500)

    expect(obsidian.filesAtReload).toEqual({ ...BEFORE, [LIST]: SAVED[LIST], [CORE]: SAVED[CORE] })
    expect(warn).toHaveBeenCalledTimes(1)
  })

  test('detaches and reloads with a warning after 8 s, cutting the file, when a save does not end', async () => {
    const obsidian = new FakeObsidian()
    obsidian.writeHangs = true
    obsidian.plugins.requestSaveConfig()

    update(obsidian)
    await jest.advanceTimersByTimeAsync(7_999)
    expect(obsidian.events).toEqual([`write ${LIST}`])
    await jest.advanceTimersByTimeAsync(2)

    expect(obsidian.events).toEqual([`write ${LIST}`, 'detach', 'app:reload'])
    expect(obsidian.filesAtReload).toEqual({ ...BEFORE, [LIST]: '' })
    expect(warn).toHaveBeenCalledTimes(1)
  })

  test('leaves later changes to Obsidian after the 8 s when the window stays open', async () => {
    const obsidian = new FakeObsidian()
    obsidian.staysOpen = true
    obsidian.writeMs = 8_500
    obsidian.plugins.requestSaveConfig()
    update(obsidian)
    await jest.advanceTimersByTimeAsync(8_200)
    expect(obsidian.events).toContain('app:reload')

    obsidian.writeMs = WRITE_MS
    obsidian.internalPlugins.requestSaveConfig()
    await jest.advanceTimersByTimeAsync(1_000)

    expect(obsidian.files.get(CORE)).toBe(SAVED[CORE])
  })

  test.each(STORES.flatMap((store) => [
    [store, 'requestSaveConfig'],
    [store, 'run'],
    [store, 'cancel'],
  ] as const))(
    'detaches and reloads at once with a warning, saving nothing, when %s has no %s',
    async (store, missing) => {
      const obsidian = new FakeObsidian()
      obsidian.plugins.requestSaveConfig()
      obsidian.vault.requestSaveConfig()
      Object.assign(missing === 'requestSaveConfig' ? obsidian[store] : obsidian[store].requestSaveConfig, { [missing]: undefined })

      update(obsidian)
      await jest.advanceTimersByTimeAsync(1)

      expect(obsidian.events).toEqual(['detach', 'app:reload'])
      expect(warn).toHaveBeenCalledTimes(1)
    },
  )

  test('detaches and reloads when Obsidian has no plugin stores at all', async () => {
    const obsidian = new FakeObsidian()
    Object.assign(obsidian, { plugins: undefined, internalPlugins: undefined })
    update(obsidian)
    await jest.advanceTimersByTimeAsync(1)
    expect(obsidian.events).toEqual(['detach', 'app:reload'])
    expect(warn).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['is empty', []],
    ['lacks this plugin', ['other', 'added']],
  ])('drops the booked list save when the list %s, and still runs the others', async (_, enabled) => {
    const obsidian = new FakeObsidian()
    obsidian.plugins.enabledPlugins = new Set(enabled)
    obsidian.plugins.requestSaveConfig()
    obsidian.internalPlugins.requestSaveConfig()

    update(obsidian)
    await jest.advanceTimersByTimeAsync(5_000)

    expect(obsidian.events).toEqual([`write ${CORE}`, 'detach', 'app:reload'])
    expect(obsidian.filesAtReload?.[LIST]).toBe(`["${ID}","other"]`)
  })

  test('waits for the list save of the switch-off when it is already under way', async () => {
    const obsidian = new FakeObsidian()
    obsidian.plugins.enabledPlugins.delete(ID)
    obsidian.plugins.requestSaveConfig()
    await jest.advanceTimersByTimeAsync(1_000 + WRITE_MS / 2)
    expect(obsidian.files.get(LIST)).toBe('')

    update(obsidian)
    await jest.advanceTimersByTimeAsync(500)

    expect(obsidian.events).toEqual([`write ${LIST}`, 'detach', 'app:reload'])
    expect(obsidian.filesAtReload?.[LIST]).toBe('["other","added"]')
  })

  test.each([
    ['short', WRITE_MS],
    ['long', 300],
  ])('drops a list save booked during a %s round while the list lacks this plugin', async (_, writeMs) => {
    const obsidian = new FakeObsidian()
    obsidian.writeMs = writeMs
    obsidian.plugins.enabledPlugins.delete(ID)
    obsidian.internalPlugins.requestSaveConfig()
    obsidian.vault.requestSaveConfig()
    update(obsidian)
    await jest.advanceTimersByTimeAsync(writeMs / 2)

    obsidian.plugins.requestSaveConfig()
    await jest.advanceTimersByTimeAsync(2_500)

    expect(obsidian.events).toEqual([`write ${CORE}`, `write ${APP}`, `write ${LOOKS}`, 'detach', 'app:reload'])
    expect(obsidian.filesAtReload?.[LIST]).toBe(`["${ID}","other"]`)
  })

  test.each([
    ['during the wait', 100, 200],
    ['after its first 3 s', 3_100, 2_000],
  ])('stays off, and so does another plugin, when both are switched off %s', async (_, ms, writeMs) => {
    const obsidian = new FakeObsidian()
    obsidian.writeMs = writeMs
    obsidian.vault.requestSaveConfig()
    const { loaded } = update(obsidian)
    await jest.advanceTimersByTimeAsync(ms)

    toggleOther(obsidian)
    toggleOff(obsidian)
    await jest.advanceTimersByTimeAsync(10_000)
    await loaded

    expect(obsidian.files.get(LIST)).toBe('["added"]')
    expect(obsidian.events).toEqual([`write ${APP}`, `write ${LOOKS}`, `write ${LIST}`])
    expect(prepareSettings).not.toHaveBeenCalled()
    expect(bootstrapPlugin).not.toHaveBeenCalled()
  })

  test.each<[string, (obsidian: FakeObsidian) => void]>([
    ['nothing else changes', () => undefined],
    ['core-plugins.json changes as the window reloads', ({ internalPlugins }) => internalPlugins.requestSaveConfig()],
    ['app.json changes as the window reloads', ({ vault }) => vault.requestSaveConfig()],
  ])('leaves every file whole when switched off and on at once during the wait, and %s', async (_, change) => {
    const obsidian = new FakeObsidian()
    obsidian.writeMs = 200
    obsidian.listReadMs = 10
    obsidian.onReload = () => change(obsidian)
    obsidian.vault.requestSaveConfig()
    update(obsidian)
    await jest.advanceTimersByTimeAsync(100)

    toggleOff(obsidian)
    void toggleOn(obsidian)
    await jest.advanceTimersByTimeAsync(5_000)

    expect(obsidian.filesAtReload).toEqual({ ...BEFORE, [APP]: SAVED[APP], [LOOKS]: SAVED[LOOKS] })
  })

  test('starts once when the same instance is switched off and on during the wait', async () => {
    const obsidian = new FakeObsidian()
    obsidian.writeMs = 200
    obsidian.listReadMs = 10
    obsidian.onReload = () => obsidian.internalPlugins.requestSaveConfig()
    obsidian.vault.requestSaveConfig()
    const { plugin } = update(obsidian)
    await jest.advanceTimersByTimeAsync(100)

    plugin.onunload()
    void plugin.onload()
    await jest.advanceTimersByTimeAsync(5_000)

    expect(obsidian.events).toEqual([`write ${APP}`, `write ${LOOKS}`, 'detach', 'app:reload'])
    expect(prepareSettings).toHaveBeenCalledTimes(1)
    expect(bootstrapPlugin).toHaveBeenCalledTimes(1)
  })

  // Obsidian lists a plugin once its onload is over, whatever happened meanwhile.
  test('is listed again when switched off while it is switched on, until it is switched off once more', async () => {
    const obsidian = new FakeObsidian()
    obsidian.writeMs = 200
    obsidian.plugins.enabledPlugins.delete(ID)
    obsidian.vault.requestSaveConfig()
    leaveManager(obsidian, AI_TASK_MANAGER_API_VERSION - 1)
    void toggleOn(obsidian)
    await jest.advanceTimersByTimeAsync(100)
    toggleOff(obsidian)
    await jest.advanceTimersByTimeAsync(5_000)
    expect(obsidian.files.get(LIST)).toBe(`["other","added","${ID}"]`)

    toggleOff(obsidian)
    await jest.advanceTimersByTimeAsync(5_000)

    expect(obsidian.files.get(LIST)).toBe('["other","added"]')
    expect(obsidian.events).not.toContain('app:reload')
  })

  describe.each(['3.1.3', '3.0.1'])('loaded twice by an update from %s', (release) => {
    function updated(): FakeObsidian {
      const obsidian = new FakeObsidian()
      leaveManager(obsidian, AI_TASK_MANAGER_API_VERSION - 1)
      if (release === '3.0.1') Object.assign(window, { [REGISTRY]: new WeakMap() })
      return obsidian
    }

    test.each<[string, number, Store, Record<string, string>]>([
      ['app.json changed just before', 0, 'vault', { [APP]: SAVED[APP], [LOOKS]: SAVED[LOOKS] }],
      ['core-plugins.json changes during the wait', 205, 'internalPlugins', { [CORE]: SAVED[CORE] }],
    ])('reloads once, with every file whole, when %s', async (_, ms, store, saved) => {
      const obsidian = updated()
      obsidian.writeMs = 150
      obsidian.listReadMs = 10
      setTimeout(() => obsidian[store].requestSaveConfig(), ms)
      await jest.advanceTimersByTimeAsync(0)

      loadTwice(obsidian)
      await jest.advanceTimersByTimeAsync(10_000)

      expect(obsidian.filesAtReload).toEqual({ ...BEFORE, ...saved })
      expect(obsidian.events.filter((event) => !event.startsWith('write'))).toEqual(['detach', 'app:reload'])
    })

    test('goes on with the second instance alone, and leaves later changes to Obsidian, when the window stays open', async () => {
      const obsidian = updated()
      obsidian.staysOpen = true
      const Second = loadTwice(obsidian)
      await jest.advanceTimersByTimeAsync(3_200)
      expect(mockWentOn.map((plugin) => plugin instanceof Second)).toEqual([true])

      obsidian.internalPlugins.requestSaveConfig()
      await jest.advanceTimersByTimeAsync(1_000)

      expect(obsidian.files.get(CORE)).toBe(SAVED[CORE])
    })

    test('stays off, without a reload, when the second instance is switched off during the wait', async () => {
      const obsidian = updated()
      obsidian.writeMs = 150
      obsidian.vault.requestSaveConfig()
      loadTwice(obsidian)
      await jest.advanceTimersByTimeAsync(300)

      toggleOff(obsidian)
      await jest.advanceTimersByTimeAsync(5_000)

      expect(obsidian.events.filter((event) => !event.startsWith('write'))).toEqual([])
      expect(mockWentOn).toEqual([])
    })
  })

  test('starts at once every time, as before, when no earlier release remains', async () => {
    const obsidian = new FakeObsidian()
    for (const store of STORES) obsidian[store].requestSaveConfig()
    const exists = jest.spyOn(obsidian.vault.adapter, 'exists')

    start(obsidian)
    toggleOff(obsidian)
    start(obsidian)
    // Loaded twice, with no unload between the two.
    start(obsidian, readAgain())
    await jest.advanceTimersByTimeAsync(0)

    expect(mockWentOn).toHaveLength(3)
    expect(exists).not.toHaveBeenCalled()
    expect(obsidian.events).toEqual([])
    expect(window).not.toHaveProperty(LATEST_START)
  })

  test('detaches at once when a reload is already on its way', async () => {
    const obsidian = new FakeObsidian()
    obsidian.plugins.requestSaveConfig()
    reloadRendererOnce(obsidian)

    update(obsidian)

    expect(obsidian.events).toEqual(['detach'])
    await jest.advanceTimersByTimeAsync(1)
    expect(obsidian.events).toEqual(['detach', 'app:reload'])
  })

  describe('with an AI that the release before would end 10 s after it was switched off', () => {
    /** Switches the release before off, with an AI running: its 10 s count from here. */
    function switchOff(obsidian: FakeObsidian): void {
      let disposed = false
      const manager = {
        runtimeApiVersion: AI_TASK_MANAGER_API_VERSION - 1,
        terminalBrokerProtocol: 2,
        isDisposed: () => disposed,
        dispose: () => {
          disposed = true
          obsidian.events.push('AI ended')
        },
        prepareForRendererReload: () => obsidian.events.push('detach'),
      } as unknown as AiTaskManager
      retainAiTaskManager(obsidian, manager)
      scheduleAiTaskManagerHotReloadHandoff(manager)
      retained.push(manager)
    }

    test.each([
      ['8 s later, with saves of 2.5 s', 8_000, 1_250, [APP, LOOKS]],
      ['50 ms before that', 9_950, 400, [APP, LOOKS]],
      ['50 ms before that, with saves of 7.8 s', 9_950, 3_900, [APP, LOOKS]],
      ['50 ms before that, with a save that outlasts the limit', 9_950, 9_000, [APP]],
    ])('detaches the AI and does not end it when this one starts %s', async (_, ms, writeMs, written) => {
      const obsidian = new FakeObsidian()
      obsidian.writeMs = writeMs
      switchOff(obsidian)
      await jest.advanceTimersByTimeAsync(ms)
      obsidian.vault.requestSaveConfig()

      start(obsidian)
      await jest.advanceTimersByTimeAsync(20_000)

      expect(obsidian.events).toEqual([...written.map((path) => `write ${path}`), 'detach', 'app:reload'])
    })

    test('ends the AI 10 s after a start that was switched off during the wait', async () => {
      const obsidian = new FakeObsidian()
      obsidian.plugins.requestSaveConfig()
      switchOff(obsidian)
      const { plugin } = start(obsidian)
      await jest.advanceTimersByTimeAsync(WRITE_MS / 2)
      plugin.onunload()
      await jest.advanceTimersByTimeAsync(AI_TASK_RUNTIME_HANDOFF_GRACE_MS - WRITE_MS / 2 - 1)
      expect(obsidian.events).toEqual([`write ${LIST}`])

      await jest.advanceTimersByTimeAsync(1)

      expect(obsidian.events).toEqual([`write ${LIST}`, 'AI ended'])
      expect(jest.getTimerCount()).toBe(0)
    })

    test('ends the AI once, 10 s after the second start, when it is loaded twice and then switched off', async () => {
      const obsidian = new FakeObsidian()
      obsidian.writeMs = 150
      switchOff(obsidian)
      obsidian.vault.requestSaveConfig()
      loadTwice(obsidian)
      await jest.advanceTimersByTimeAsync(300)
      toggleOff(obsidian)
      // Past the limits of both waits.
      await jest.advanceTimersByTimeAsync(8_000)
      expect(jest.getTimerCount()).toBe(1)

      await jest.advanceTimersByTimeAsync(AI_TASK_RUNTIME_HANDOFF_GRACE_MS + 200 - 8_300 - 1)
      expect(obsidian.events.filter((event) => !event.startsWith('write'))).toEqual([])
      await jest.advanceTimersByTimeAsync(1)

      expect(obsidian.events.filter((event) => !event.startsWith('write'))).toEqual(['AI ended'])
      expect(jest.getTimerCount()).toBe(0)
    })

    test('leaves one timer for the AI however often this one is switched on and off', async () => {
      const obsidian = new FakeObsidian()
      switchOff(obsidian)
      for (let turn = 0; turn < 3; turn += 1) {
        obsidian.plugins.requestSaveConfig()
        const { plugin } = start(obsidian)
        await jest.advanceTimersByTimeAsync(WRITE_MS / 2)
        plugin.onunload()
      }
      // Past the limits of the three waits that were given up.
      await jest.advanceTimersByTimeAsync(8_000)
      expect(jest.getTimerCount()).toBe(1)

      await jest.advanceTimersByTimeAsync(AI_TASK_RUNTIME_HANDOFF_GRACE_MS)

      expect(obsidian.events.filter((event) => !event.startsWith('write'))).toEqual(['AI ended'])
      expect(jest.getTimerCount()).toBe(0)
    })
  })

  test.each([
    { writeMs: 7_900, atReload: SAVED[LIST], warnings: 0 },
    { writeMs: 8_100, atReload: '', warnings: 1 },
  ])('updating from API 12 while a finite plugin list write takes $writeMs ms', async ({ writeMs, atReload, warnings }) => {
    const obsidian = new FakeObsidian()
    obsidian.writeMs = writeMs
    obsidian.plugins.requestSaveConfig()
    leaveManager(obsidian, 12)
    start(obsidian)

    await jest.advanceTimersByTimeAsync(7_899)
    expect(obsidian.events).toEqual([`write ${LIST}`])
    await jest.advanceTimersByTimeAsync(301)
    expect(obsidian.events).toEqual([`write ${LIST}`, 'detach', 'app:reload'])
    expect(obsidian.filesAtReload?.[LIST]).toBe(atReload)
    expect(obsidian.files.get(LIST)).toBe(SAVED[LIST])
    expect(warn).toHaveBeenCalledTimes(warnings)
  })

  test('after retiring API 12 the next window and a plugin toggle request no more reloads', async () => {
    const previous = new FakeObsidian()
    leaveManager(previous, 12)
    start(previous)
    await jest.advanceTimersByTimeAsync(1_500)
    expect(previous.events).toEqual(['detach', 'app:reload'])

    const next = new FakeObsidian()
    const Current = readAgain()
    await start(next, Current).loaded
    leaveManager(next, 13)
    toggleOff(next)
    await toggleOn(next, readAgain())
    await jest.advanceTimersByTimeAsync(12_000)
    expect(next.events.filter(event => !event.startsWith('write'))).toEqual([])
  })
})
