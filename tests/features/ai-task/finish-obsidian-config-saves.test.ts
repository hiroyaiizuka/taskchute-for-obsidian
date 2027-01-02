import { getLanguage, type App, type PluginManifest } from 'obsidian'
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
import { readDraft, writeDraft } from '@/features/ai-task/chat/ChatDraftStore'
import { ConversationStore } from '@/features/ai-task/chat/ConversationStore'
import { Obsidian } from './renamedNoteHarness'
import { FakeAcpClient } from './chat/fakeAcpClient'
import { setObsidianLanguage } from '@tests/utils/locale'

const mockNotices: { text: string; duration: number; hide: jest.Mock }[] = []
jest.mock('obsidian', () => ({
  ...jest.requireActual<object>('obsidian'),
  Notice: class {
    hide = jest.fn()
    constructor(readonly text: string, readonly duration: number) { mockNotices.push(this) }
  },
  // The shared mock's constructor returns a plain object, which hides onload.
  Plugin: class {
    constructor(readonly app: unknown, readonly manifest: unknown) {}
    registerEvent() {}
    register() {}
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
jest.mock('@/features/goal/proposal/UnappliedProposalWatcher', () => ({
  watchUnappliedProposals: () => () => undefined,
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
  /** What waits for the layout, while it is not there yet. */
  private beforeLayout?: (() => void)[]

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
    onLayoutReady: (callback: () => void) => {
      if (this.beforeLayout) this.beforeLayout.push(callback)
      else callback()
    },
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

  holdLayout(): void {
    this.beforeLayout = []
  }
  finishLayout(): void {
    const callbacks = this.beforeLayout ?? []
    this.beforeLayout = undefined
    for (const callback of callbacks) callback()
  }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const run = () => (this.closed ? new Promise<T>(() => undefined) : work())
    const next = this.last.then(run, run)
    this.last = next
    return next
  }

  write(path: string, content: string): Promise<void> {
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

/** How long the processes of a runtime that had none are looked at once it is let go of. */
const LOOK_MS = 50

/**
 * The API version tells how the update reloads. Up to 3, as every stable release
 * so far, it does so while the plugin starts. From 4 on, the releases with chats,
 * it starts nothing and reloads afterwards (LEV-864).
 */
describe.each([3, 14])('finishing Obsidian settings saves before the reload of an update from API %i', (api) => {
  /** How many instances go on to start beside the reload. */
  const goesOn = api === 3 ? 1 : 0
  /** How often it waits for the saves: once more when the old runtime is gone. */
  const waits = api === 3 ? 1 : 2
  const lookMs = api === 3 ? 0 : LOOK_MS
  /** With the plugin started, Obsidian lists it, and the wait saves that list too. */
  const listed = api === 3 ? {} : { [LIST]: `["other","added","${ID}"]` }
  /** What Node.js has open in the window. */
  let open: string[]
  const retained: AiTaskManager[] = []
  let warn: jest.SpyInstance

  beforeEach(() => {
    jest.useFakeTimers()
    mockNotices.length = 0
    jest.mocked(prepareSettings).mockClear()
    jest.mocked(bootstrapPlugin).mockClear()
    mockWentOn.length = 0
    open = []
    jest.spyOn(process as unknown as { getActiveResourcesInfo(): string[] }, 'getActiveResourcesInfo').mockImplementation(() => open)
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => {
    for (const manager of retained.splice(0)) forgetRetainedAiTaskManager(manager)
    for (const key of [REGISTRY, LATEST_START]) Reflect.deleteProperty(window, key)
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  /** Leaves a manager of `runtimeApiVersion` behind, as the release before does. */
  function leaveManager(obsidian: FakeObsidian, from: number | 'none' = api, onDetach?: () => void): void {
    const manager = {
      runtimeApiVersion: from === 'none' ? undefined : from,
      terminalBrokerProtocol: 2,
      isDisposed: () => false,
      prepareForRendererReload: () => {
        obsidian.events.push('detach')
        onDetach?.()
      },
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
    leaveManager(obsidian)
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
    await jest.advanceTimersByTimeAsync(10_000 * waits)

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

    await jest.advanceTimersByTimeAsync(4_000 * waits)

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
    expect(warn).toHaveBeenCalledTimes(waits)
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
    expect(warn).toHaveBeenCalledTimes(waits)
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

  test('asks for a restart without reloading or starting a second runtime when a save never ends', async () => {
    const obsidian = new FakeObsidian()
    obsidian.writeHangs = true
    obsidian.plugins.requestSaveConfig()

    const { loaded } = update(obsidian)
    await jest.advanceTimersByTimeAsync(7_999)
    expect(obsidian.events).toEqual([`write ${LIST}`])
    expect(mockNotices).toHaveLength(0)
    await jest.advanceTimersByTimeAsync(2)
    expect(mockNotices).toMatchObject([{ text: 'Updating TaskChute. Waiting for Obsidian to save settings…', duration: 0 }])
    await jest.advanceTimersByTimeAsync(51_998)
    expect(mockNotices).toHaveLength(1)
    expect(mockNotices[0].hide).not.toHaveBeenCalled()
    await jest.advanceTimersByTimeAsync(1)
    await loaded
    expect(obsidian.events).toEqual([`write ${LIST}`])
    expect(obsidian.filesAtReload).toBeUndefined()
    expect(prepareSettings).not.toHaveBeenCalled()
    expect(mockWentOn).toEqual([])
    expect(mockNotices[0].hide).toHaveBeenCalledTimes(1)
    expect(mockNotices).toHaveLength(2)
    expect(mockNotices[1]).toMatchObject({ text: 'Settings are still being saved. You can no longer control AI tasks from the previous version here. AI tasks in a terminal may keep running for a while. Wait about a minute, then restart Obsidian.', duration: 0 })
    expect(mockNotices[1].hide).not.toHaveBeenCalled()
    expect(jest.getTimerCount()).toBe(0)
  })

  test('leaves later changes to Obsidian after a slow save when the window stays open', async () => {
    const obsidian = new FakeObsidian()
    obsidian.staysOpen = true
    obsidian.writeMs = 8_500
    obsidian.plugins.requestSaveConfig()
    update(obsidian)
    await jest.advanceTimersByTimeAsync(8_200)
    expect(obsidian.events).toEqual([`write ${LIST}`])
    await jest.advanceTimersByTimeAsync(301 + lookMs)
    expect(obsidian.events).toEqual([`write ${LIST}`, 'detach', 'app:reload'])
    expect(obsidian.filesAtReload).toEqual({ ...BEFORE, [LIST]: SAVED[LIST] })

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
      await jest.advanceTimersByTimeAsync(1 + lookMs)

      expect(obsidian.events).toEqual(['detach', 'app:reload'])
      expect(warn).toHaveBeenCalledTimes(waits)
    },
  )

  test('detaches and reloads when Obsidian has no plugin stores at all', async () => {
    const obsidian = new FakeObsidian()
    Object.assign(obsidian, { plugins: undefined, internalPlugins: undefined })
    update(obsidian)
    await jest.advanceTimersByTimeAsync(1 + lookMs)
    expect(obsidian.events).toEqual(['detach', 'app:reload'])
    expect(warn).toHaveBeenCalledTimes(waits)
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

    expect(obsidian.filesAtReload).toEqual({ ...BEFORE, ...listed, [APP]: SAVED[APP], [LOOKS]: SAVED[LOOKS] })
  })

  test('reloads once when the same instance is switched off and on during the wait', async () => {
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
    expect(prepareSettings).toHaveBeenCalledTimes(goesOn)
    expect(bootstrapPlugin).toHaveBeenCalledTimes(goesOn)
  })

  // Obsidian lists a plugin once its onload is over, whatever happened meanwhile.
  test('stays off when it is switched off while it is switched on, if need be once more', async () => {
    const obsidian = new FakeObsidian()
    obsidian.writeMs = 200
    obsidian.plugins.enabledPlugins.delete(ID)
    obsidian.vault.requestSaveConfig()
    leaveManager(obsidian)
    void toggleOn(obsidian)
    await jest.advanceTimersByTimeAsync(100)
    if (api === 3) {
      toggleOff(obsidian)
      await jest.advanceTimersByTimeAsync(5_000)
      expect(obsidian.files.get(LIST)).toBe(`["other","added","${ID}"]`)
    }

    toggleOff(obsidian)
    await jest.advanceTimersByTimeAsync(5_000)

    expect(obsidian.files.get(LIST)).toBe('["other","added"]')
    expect(obsidian.events).not.toContain('app:reload')
  })

  describe.each([false, true])('loaded twice by an update, the trace of 3.0.1 in the window: %s', (trace) => {
    function updated(): FakeObsidian {
      const obsidian = new FakeObsidian()
      leaveManager(obsidian)
      if (trace) Object.assign(window, { [REGISTRY]: new WeakMap() })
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

      expect(obsidian.filesAtReload).toEqual({ ...BEFORE, ...listed, ...saved })
      expect(obsidian.events.filter((event) => !event.startsWith('write'))).toEqual(['detach', 'app:reload'])
    })

    test('goes on with the second instance at most, and leaves later changes to Obsidian, when the window stays open', async () => {
      const obsidian = updated()
      obsidian.staysOpen = true
      const Second = loadTwice(obsidian)
      await jest.advanceTimersByTimeAsync(3_200)
      expect(mockWentOn.map((plugin) => plugin instanceof Second)).toEqual(goesOn ? [true] : [])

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

  describe('updating from a release without broker verification', () => {
    function legacyManager() {
      const broker = { closing: false, sendToken: jest.fn() }
      const dispatcher = { broker, shutdown: () => broker.sendToken() }
      const old = {
        disposed: false,
        isDisposed: () => old.disposed,
        dispose: jest.fn(() => dispatcher.shutdown()),
        disposeAndWait: jest.fn(),
        prepareForRendererReload: jest.fn(),
        deps: { terminal: { dispatcher } },
      }
      return { old, broker, manager: old as unknown as AiTaskManager }
    }

    function handoff(obsidian: FakeObsidian, withTimer = true) {
      const legacy = legacyManager()
      retainAiTaskManager(obsidian, legacy.manager)
      retained.push(legacy.manager)
      if (withTimer) scheduleAiTaskManagerHotReloadHandoff(legacy.manager)
      obsidian.plugins.requestSaveConfig()
      return legacy
    }

    test.each(['never', 'late', 'no timer'])('detaches without disposal or reload at the save deadline (%s)', async how => {
      const obsidian = new FakeObsidian()
      const { old, broker } = handoff(obsidian, how !== 'no timer')
      obsidian.writeHangs = how === 'never'
      obsidian.writeMs = 75_000
      start(obsidian)
      await jest.advanceTimersByTimeAsync(59_999)
      expect(old.prepareForRendererReload).not.toHaveBeenCalled()
      await jest.advanceTimersByTimeAsync(1)
      const atDeadline = old.prepareForRendererReload.mock.calls.length
      await jest.advanceTimersByTimeAsync(20_000)
      expect(broker.sendToken).not.toHaveBeenCalled()
      expect(old.dispose).not.toHaveBeenCalled()
      expect(old.disposeAndWait).not.toHaveBeenCalled()
      expect(atDeadline).toBe(1)
      expect(old.prepareForRendererReload).toHaveBeenCalledTimes(1)
      expect(old.disposed).toBe(true)
      expect(broker.closing).toBe(true)
      expect(obsidian.events).toEqual([`write ${LIST}`])
      expect(mockWentOn).toEqual([])
      if (how !== 'never') expect(obsidian.files.get(LIST)).toBe(SAVED[LIST])
      expect(jest.getTimerCount()).toBe(0)
    })

    test('reloads once on the next start after detaching the old manager', async () => {
      const obsidian = new FakeObsidian()
      const { old, broker } = handoff(obsidian)
      obsidian.writeMs = 75_000
      start(obsidian)
      await jest.advanceTimersByTimeAsync(80_000)
      expect(obsidian.events).toEqual([`write ${LIST}`])
      obsidian.writeMs = WRITE_MS
      toggleOff(obsidian)
      void toggleOn(obsidian, readAgain())
      await jest.advanceTimersByTimeAsync(12_000)
      expect(broker.sendToken).not.toHaveBeenCalled()
      expect(old.dispose).not.toHaveBeenCalled()
      expect(old.prepareForRendererReload).toHaveBeenCalledTimes(1)
      expect(obsidian.events.filter(event => event === 'app:reload')).toHaveLength(1)
      expect(mockWentOn).toHaveLength(1)
    })

    test.each([true, false])('keeps a pending legacy shutdown from bypassing the save wait (hangs: %s)', async hangs => {
      const obsidian = new FakeObsidian()
      const { old, broker, manager } = legacyManager()
      old.disposed = true
      const pending = new Set([manager])
      Object.assign(window, { [REGISTRY]: new WeakMap([[obsidian, pending]]) })
      obsidian.writeHangs = hangs
      obsidian.writeMs = 59_900
      obsidian.plugins.requestSaveConfig()
      start(obsidian)
      await jest.advanceTimersByTimeAsync(80_000)
      expect(pending.size).toBe(0)
      expect(broker.closing).toBe(true)
      expect(broker.sendToken).not.toHaveBeenCalled()
      expect(old.dispose).not.toHaveBeenCalled()
      expect(old.disposeAndWait).not.toHaveBeenCalled()
      expect(obsidian.events).toEqual(hangs ? [`write ${LIST}`] : [`write ${LIST}`, 'app:reload'])
      expect(mockWentOn).toHaveLength(hangs ? 0 : 1)
      if (!hangs) expect(obsidian.filesAtReload?.[LIST]).toBe(SAVED[LIST])
    })

    test('detaches and reloads once when the save finishes at 59.9 s', async () => {
      const obsidian = new FakeObsidian()
      const { old, broker } = handoff(obsidian)
      obsidian.writeMs = 59_900
      start(obsidian)
      await jest.advanceTimersByTimeAsync(70_001)
      expect(old.prepareForRendererReload).toHaveBeenCalledTimes(1)
      expect(broker.sendToken).not.toHaveBeenCalled()
      expect(old.dispose).not.toHaveBeenCalled()
      expect(broker.closing).toBe(true)
      expect(obsidian.filesAtReload).toEqual({ ...BEFORE, [LIST]: SAVED[LIST] })
      expect(obsidian.events).toEqual([`write ${LIST}`, 'app:reload'])
    })
  })

  // Told to reload while a plugin was starting, the window crashed now and then (LEV-864).
  if (api > 3) describe('reloading only once the plugin has started', () => {
    test('ends its onload before anything is saved, detached or reloaded, and starts nothing of its own', async () => {
      const obsidian = new FakeObsidian()
      obsidian.plugins.requestSaveConfig()

      const { loaded } = update(obsidian)
      void loaded.then(() => obsidian.events.push('onload is over'))
      await jest.advanceTimersByTimeAsync(5_000)

      expect(obsidian.events).toEqual(['onload is over', `write ${LIST}`, 'detach', 'app:reload'])
      expect(prepareSettings).not.toHaveBeenCalled()
      expect(mockWentOn).toEqual([])
    })

    // Obsidian lists the plugin once onload is over, so these saves now come in the same wait.
    test.each([
      ['while main.js is read', 0],
      ['as onload ends', 100],
      ['as the plugin is listed', 110],
      ['while the list is written', 160],
      ['while the files are read back', 205],
    ])('saves core-plugins.json whole beside the list when a core plugin is switched %s', async (_, ms) => {
      const obsidian = new FakeObsidian()
      Object.assign(obsidian, { mainReadMs: 100, listReadMs: 10, writeMs: 100 })
      leaveManager(obsidian)
      toggleOff(obsidian)
      void toggleOn(obsidian)
      setTimeout(() => obsidian.internalPlugins.requestSaveConfig(), ms)

      await jest.advanceTimersByTimeAsync(10_000)

      expect(obsidian.filesAtReload).toEqual({ ...BEFORE, [LIST]: `["other","added","${ID}"]`, [CORE]: SAVED[CORE] })
      expect(obsidian.events.slice(-2)).toEqual(['detach', 'app:reload'])
      expect(obsidian.events.filter((event) => event === `write ${CORE}`)).toHaveLength(1)
    })

    // Another plugin can call the reload off. This one then waits to be switched on again.
    test('starts when it is switched off and on in a window whose reload was called off', async () => {
      const obsidian = new FakeObsidian()
      obsidian.staysOpen = true
      update(obsidian)
      await jest.advanceTimersByTimeAsync(20_000)
      expect(obsidian.events).toEqual(['detach', 'app:reload'])
      expect(mockWentOn).toEqual([])

      for (const times of [1, 2]) {
        const Again = readAgain()
        toggleOff(obsidian)
        await toggleOn(obsidian, Again)
        await jest.advanceTimersByTimeAsync(5_000)

        expect(mockWentOn).toHaveLength(times)
        expect(mockWentOn.at(-1)).toBe(obsidian.loaded)
        expect(obsidian.loaded).toBeInstanceOf(Again)
      }
      // Asked for again, the reload would come while the plugin starts.
      expect(obsidian.events.filter((event) => !event.startsWith('write'))).toEqual(['detach', 'app:reload'])
    })

    describe('once the old runtime is let go of', () => {
      const LIMIT_MS = 3_000
      const asked = (obsidian: FakeObsidian) => obsidian.events.filter((event) => !event.startsWith('write'))

      /** Lets go of a runtime whose AI takes `ms` to close, and stops right after that. */
      async function letGo(ms = LIMIT_MS * 2): Promise<FakeObsidian> {
        const obsidian = new FakeObsidian()
        open = ['ProcessWrap', 'PipeWrap', 'PipeWrap', 'TTYWrap']
        update(obsidian)
        setTimeout(() => { open = ['PipeWrap', 'PipeWrap'] }, ms - 30)
        setTimeout(() => { open = [] }, ms)
        await jest.advanceTimersByTimeAsync(0)
        expect(obsidian.events).toEqual(['detach'])
        return obsidian
      }

      test('reloads when its processes and then their pipes have closed', async () => {
        const obsidian = await letGo(200)
        await jest.advanceTimersByTimeAsync(200 + LOOK_MS - 1)
        expect(obsidian.events).toEqual(['detach'])
        await jest.advanceTimersByTimeAsync(2)
        expect(obsidian.events).toEqual(['detach', 'app:reload'])
      })

      test.each(['goes on', 'cannot be seen'])('reloads after 3 s all the same when a process %s', async (how) => {
        if (how === 'cannot be seen') jest.spyOn(process as unknown as { getActiveResourcesInfo(): string[] | undefined }, 'getActiveResourcesInfo').mockReturnValue(undefined)
        const obsidian = await letGo()
        await jest.advanceTimersByTimeAsync(LIMIT_MS - 1)
        expect(obsidian.events).toEqual(['detach'])
        await jest.advanceTimersByTimeAsync(2)
        expect(obsidian.events).toEqual(['detach', 'app:reload'])
      })

      test('saves what was changed meanwhile, and waits for what the old runtime writes', async () => {
        const obsidian = new FakeObsidian()
        open = ['ProcessWrap']
        obsidian.writeMs = 400
        leaveManager(obsidian, api, () => void obsidian.write('chats.jsonl', 'all of it'))
        start(obsidian)
        setTimeout(() => { open = [] }, 100)
        await jest.advanceTimersByTimeAsync(50)
        obsidian.internalPlugins.requestSaveConfig()
        await jest.advanceTimersByTimeAsync(5_000)

        expect(obsidian.events).toEqual(['detach', 'write chats.jsonl', `write ${CORE}`, 'app:reload'])
        expect(obsidian.filesAtReload).toEqual({ ...BEFORE, 'chats.jsonl': 'all of it', [CORE]: SAVED[CORE] })
      })

      test('stays off without a reload when it is switched off, and reloads once when it is switched on again', async () => {
        const obsidian = await letGo()
        toggleOff(obsidian)
        await jest.advanceTimersByTimeAsync(20_000)
        expect(asked(obsidian)).toEqual(['detach'])

        void toggleOn(obsidian, readAgain())
        await jest.advanceTimersByTimeAsync(20_000)
        expect(asked(obsidian)).toEqual(['detach', 'app:reload'])
        expect(obsidian.filesAtReload?.[LIST]).toBe(`["other","added","${ID}"]`)
        expect(mockWentOn).toEqual([])
        expect(jest.getTimerCount()).toBe(0)
      })

      test.each(['off and on', 'the same instance', 'a second instance'])('reloads once, starting nothing, when it is loaded again: %s', async (how) => {
        const obsidian = await letGo()
        const first = obsidian.loaded!
        await jest.advanceTimersByTimeAsync(LIMIT_MS / 2)
        if (how === 'off and on') toggleOff(obsidian)
        if (how === 'the same instance') {
          first.onunload()
          void first.onload()
        } else void toggleOn(obsidian, readAgain())
        await jest.advanceTimersByTimeAsync(20_000)

        expect(asked(obsidian)).toEqual(['detach', 'app:reload'])
        expect(mockWentOn).toEqual([])
        expect(jest.getTimerCount()).toBe(0)
      })

      test('asks for a restart when a save then takes more than 60 s, and reloads once when it is switched off and on', async () => {
        const obsidian = await letGo(100)
        obsidian.writeMs = 61_000
        obsidian.internalPlugins.requestSaveConfig()
        await jest.advanceTimersByTimeAsync(500 + 60_200)
        expect(asked(obsidian)).toEqual(['detach'])
        expect(mockNotices.at(-1)?.text).toMatch(/restart Obsidian\.$/u)
        expect(mockNotices.at(-1)?.hide).not.toHaveBeenCalled()

        obsidian.writeMs = WRITE_MS
        toggleOff(obsidian)
        void toggleOn(obsidian, readAgain())
        await jest.advanceTimersByTimeAsync(20_000)
        expect(asked(obsidian)).toEqual(['detach', 'app:reload'])
        expect(obsidian.filesAtReload?.[CORE]).toBe(SAVED[CORE])
        expect(mockWentOn).toEqual([])
        for (const notice of mockNotices) expect(notice.hide).toHaveBeenCalledTimes(1)
      })

      test.each(['reloads', 'is switched off and on', 'is loaded twice', 'waits 60 s for a save'])('keeps the words of a chat, and sends none again, when the window %s', async (how) => {
        const app = new Obsidian('chat')
        const path = app.aiTask('Report', 'tc-report')
        await app.openView()
        await app.play(path)
        const [run] = app.manager.getRuns()
        const chat = app.manager.getConversation(run.id)!
        const timers = app.timers()
        const prompt = jest.spyOn(FakeAcpClient.prototype, 'prompt')
        try {
          chat.send({ text: 'Waiting', attachments: [] })
          expect(chat.phase.kind).toBe('working')
          expect(chat.queue).toMatchObject([{ text: 'Waiting' }])
          app.closeViews()
          jest.useFakeTimers({ now: Date.now() })
          const obsidian = new FakeObsidian()
          const old = app.manager
          Object.assign(old, { runtimeApiVersion: api })
          const detach = jest.spyOn(old, 'prepareForRendererReload')
          retainAiTaskManager(obsidian, old)
          retained.push(old)
          scheduleAiTaskManagerHotReloadHandoff(old)
          open = ['ProcessWrap']
          start(obsidian)
          await jest.advanceTimersByTimeAsync(500)
          expect(detach).toHaveBeenCalledTimes(1)
          if (how === 'is switched off and on') toggleOff(obsidian)
          if (how === 'is switched off and on' || how === 'is loaded twice') void toggleOn(obsidian, readAgain())
          if (how === 'waits 60 s for a save') {
            obsidian.writeMs = 75_000
            obsidian.internalPlugins.requestSaveConfig()
          }
          await jest.advanceTimersByTimeAsync(70_000)
          expect(asked(obsidian)).toEqual(how === 'waits 60 s for a save' ? [] : ['app:reload'])
          expect(detach).toHaveBeenCalledTimes(1)

          const reopened = app.reload({ crash: true })
          await jest.advanceTimersByTimeAsync(500)
          await reopened
          const again = app.manager.getConversation(run.id)!
          expect(again.items.map((item) => ('text' in item ? item.text : item.kind))).toEqual([
            'Do the thing', 'Delivery unconfirmed. Resending may create a duplicate.', 'Waiting', 'Not sent',
          ])
          expect(again.undelivered?.text).toBe('Waiting')
          expect(app.timers()).toEqual(timers)
          expect(prompt).not.toHaveBeenCalled()
        } finally {
          app.closeViews()
          app.manager.dispose()
        }
      })
    })

    test('keeps the plugin on when it is switched on again after the list was saved without it', async () => {
      const obsidian = new FakeObsidian()
      leaveManager(obsidian)
      toggleOff(obsidian)
      await jest.advanceTimersByTimeAsync(1_500)
      expect(obsidian.files.get(LIST)).toBe('["other","added"]')

      void toggleOn(obsidian)
      await jest.advanceTimersByTimeAsync(5_000)

      expect(obsidian.events.slice(-2)).toEqual(['detach', 'app:reload'])
      expect(obsidian.filesAtReload?.[LIST]).toBe(`["other","added","${ID}"]`)
    })

    test('waits for the layout, then for the saves, and keeps the AI of the release before alive meanwhile', async () => {
      const obsidian = new FakeObsidian()
      obsidian.holdLayout()
      obsidian.writeMs = 59_000
      const { old } = leaveRunningAi(obsidian)
      start(obsidian)
      await jest.advanceTimersByTimeAsync(25_000)
      expect(obsidian.events).toEqual([])

      obsidian.plugins.requestSaveConfig()
      obsidian.finishLayout()
      await jest.advanceTimersByTimeAsync(58_999)
      expect(obsidian.events).toEqual([`write ${LIST}`])
      await jest.advanceTimersByTimeAsync(2 + LOOK_MS)

      expect(obsidian.events).toEqual([`write ${LIST}`, 'detach', 'app:reload'])
      expect(obsidian.filesAtReload?.[LIST]).toBe(SAVED[LIST])
      expect(old.dispose).not.toHaveBeenCalled()
      await jest.advanceTimersByTimeAsync(20_000)
      expect(jest.getTimerCount()).toBe(0)
    })

    test('calls the reload off when it is switched off before the layout is there, and lets the AI end after its grace', async () => {
      const obsidian = new FakeObsidian()
      obsidian.holdLayout()
      const { old } = leaveRunningAi(obsidian)
      const { plugin } = start(obsidian)
      await jest.advanceTimersByTimeAsync(12_000)

      plugin.onunload()
      obsidian.finishLayout()
      await jest.advanceTimersByTimeAsync(AI_TASK_RUNTIME_HANDOFF_GRACE_MS)

      expect(obsidian.events).toEqual([])
      expect(old.dispose).toHaveBeenCalledTimes(1)
      expect(mockWentOn).toEqual([])
      expect(jest.getTimerCount()).toBe(0)
    })

    test('leaves no timer behind when it is switched off and the layout never comes', async () => {
      const obsidian = new FakeObsidian()
      obsidian.holdLayout()
      const { old } = leaveRunningAi(obsidian)
      const { plugin } = start(obsidian)
      await jest.advanceTimersByTimeAsync(300_000)
      expect(old.dispose).not.toHaveBeenCalled()

      plugin.onunload()
      await jest.advanceTimersByTimeAsync(AI_TASK_RUNTIME_HANDOFF_GRACE_MS)

      expect(old.dispose).toHaveBeenCalledTimes(1)
      expect(obsidian.events).toEqual([])
      expect(jest.getTimerCount()).toBe(0)
    })

    test('reloads once when it is loaded twice before the layout is there', async () => {
      const obsidian = new FakeObsidian()
      obsidian.holdLayout()
      leaveRunningAi(obsidian)
      loadTwice(obsidian)
      await jest.advanceTimersByTimeAsync(2_000)

      obsidian.finishLayout()
      await jest.advanceTimersByTimeAsync(20_000)

      expect(obsidian.events.filter((event) => !event.startsWith('write'))).toEqual(['detach', 'app:reload'])
      expect(mockWentOn).toEqual([])
      expect(jest.getTimerCount()).toBe(0)
    })

    /** The release before, switched off with an AI running: it would end it in 10 s. */
    function leaveRunningAi(obsidian: FakeObsidian) {
      const old = {
        runtimeApiVersion: api,
        terminalBrokerProtocol: 2,
        disposed: false,
        isDisposed: () => old.disposed,
        dispose: jest.fn(() => { old.disposed = true }),
        prepareForRendererReload: () => obsidian.events.push('detach'),
      }
      const manager = old as unknown as AiTaskManager
      retainAiTaskManager(obsidian, manager)
      scheduleAiTaskManagerHotReloadHandoff(manager)
      retained.push(manager)
      return { old }
    }
  })

  describe('with an AI that the release before would end 10 s after it was switched off', () => {
    /** Switches the release before off, with an AI running: its 10 s count from here. */
    function switchOff(obsidian: FakeObsidian): void {
      let disposed = false
      const manager = {
        runtimeApiVersion: api,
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
      ['50 ms before that, with two files of 9 s each', 9_950, 9_000, [APP, LOOKS]],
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

      await jest.advanceTimersByTimeAsync(AI_TASK_RUNTIME_HANDOFF_GRACE_MS + (goesOn ? 200 : 201) - 8_300 - 1)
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

    test.each([7_900, 8_000, 8_100, 9_000, 15_000, 30_000, 59_000, 59_900])(
      'keeps the AI alive and reloads once with all files intact after %i ms', async ms => {
        const obsidian = new FakeObsidian()
        switchOff(obsidian)
        obsidian.writeMs = ms
        obsidian.plugins.requestSaveConfig()
        start(obsidian)
        await jest.advanceTimersByTimeAsync(ms - 1)
        expect(obsidian.events).toEqual([`write ${LIST}`])
        expect(mockNotices).toHaveLength(ms > 8_000 ? 1 : 0)
        await jest.advanceTimersByTimeAsync(2 + lookMs)
        expect(obsidian.filesAtReload).toEqual({ ...BEFORE, [LIST]: SAVED[LIST] })
        await jest.advanceTimersByTimeAsync(11_000)
        expect(obsidian.events).toEqual([`write ${LIST}`, 'detach', 'app:reload'])
        expect(mockNotices).toHaveLength(ms > 8_000 ? 1 : 0)
        if (ms > 8_000) expect(mockNotices[0].hide).toHaveBeenCalledTimes(1)
        expect(jest.getTimerCount()).toBe(0)
      },
    )

    test.each([7_900, 8_100, 59_900])('finishes all four settings files in %i ms before reloading once', async ms => {
      const obsidian = new FakeObsidian()
      switchOff(obsidian)
      obsidian.writeMs = ms / 4
      for (const store of STORES) obsidian[store].requestSaveConfig()
      start(obsidian)
      await jest.advanceTimersByTimeAsync(ms + 1 + lookMs)
      expect(obsidian.filesAtReload).toEqual(SAVED)
      expect(obsidian.events).toEqual([
        `write ${LIST}`, `write ${CORE}`, `write ${APP}`, `write ${LOOKS}`, 'detach', 'app:reload',
      ])
    })

    test('stops cancelling writes and renewing the AI grace after 60 s, even when a save finishes later', async () => {
      const obsidian = new FakeObsidian()
      switchOff(obsidian)
      obsidian.writeMs = 61_000
      obsidian.plugins.requestSaveConfig()
      start(obsidian)
      await jest.advanceTimersByTimeAsync(60_000)
      obsidian.writeMs = WRITE_MS
      obsidian.internalPlugins.requestSaveConfig()
      await jest.advanceTimersByTimeAsync(9_999)
      expect(obsidian.events).toEqual([`write ${LIST}`, `write ${CORE}`])
      await jest.advanceTimersByTimeAsync(1)
      expect(obsidian.events).toEqual([`write ${LIST}`, `write ${CORE}`, 'AI ended'])
      expect(Object.fromEntries(obsidian.files)).toEqual({ ...BEFORE, [LIST]: SAVED[LIST], [CORE]: SAVED[CORE] })
      expect(mockNotices).toHaveLength(2)
      expect(mockNotices[1].hide).not.toHaveBeenCalled()
      expect(mockWentOn).toEqual([])
      expect(jest.getTimerCount()).toBe(0)
    })

    test.each(['saved', 'dismissed', 'rejected', 'truncated', 'missing', 'hung'])(
      'never claims completion or reloads after the timeout when the save is %s', async outcome => {
        const obsidian = new FakeObsidian()
        obsidian.writeMs = 61_000
        obsidian.writeHangs = outcome === 'hung'
        if (outcome === 'truncated') obsidian.writeFails = LIST
        if (outcome === 'missing') obsidian.files.delete(LOOKS)
        if (outcome === 'rejected') obsidian.internalPlugins.requestSaveConfig.run = () => Promise.reject(new Error('refused'))
        obsidian.plugins.requestSaveConfig()
        update(obsidian)
        await jest.advanceTimersByTimeAsync(60_000)
        const warning = mockNotices[1]
        expect(warning).toMatchObject({ text: 'Settings are still being saved. You can no longer control AI tasks from the previous version here. AI tasks in a terminal may keep running for a while. Wait about a minute, then restart Obsidian.', duration: 0 })
        if (outcome === 'dismissed') warning.hide()
        await jest.advanceTimersByTimeAsync(60_000)
        expect(obsidian.events).toEqual([`write ${LIST}`])
        expect(mockWentOn).toEqual([])
        expect(mockNotices).toHaveLength(2)
        expect(warning.hide).toHaveBeenCalledTimes(outcome === 'dismissed' ? 1 : 0)
        expect(jest.getTimerCount()).toBe(0)
      },
    )

    test.each(['off', 'off and on', 'second instance'])('clears the timeout notice on %s before a late save finishes', async how => {
      const obsidian = new FakeObsidian()
      obsidian.writeMs = 61_000
      obsidian.plugins.requestSaveConfig()
      const { plugin } = update(obsidian)
      await jest.advanceTimersByTimeAsync(60_000)
      if (how !== 'second instance') plugin.onunload()
      if (how !== 'off') start(obsidian, readAgain())
      await jest.advanceTimersByTimeAsync(2_000)
      expect(mockNotices).toHaveLength(2)
      for (const notice of mockNotices) expect(notice.hide).toHaveBeenCalledTimes(1)
      expect(obsidian.events).toEqual(how === 'off' ? [`write ${LIST}`] : [`write ${LIST}`, 'detach', 'app:reload'])
      expect(mockWentOn).toHaveLength(how === 'off' ? 0 : goesOn)
      expect(jest.getTimerCount()).toBe(0)
    })

    test('a delayed timer cannot allow a late save to reload the window', async () => {
      const obsidian = new FakeObsidian()
      obsidian.writeMs = 9_000
      obsidian.plugins.requestSaveConfig()
      update(obsidian)
      await jest.advanceTimersByTimeAsync(8_500)
      const clock = jest.spyOn(window.performance, 'now').mockReturnValue(61_000)
      try {
        await jest.advanceTimersByTimeAsync(1_000)
        expect(obsidian.events).toEqual([`write ${LIST}`])
        expect(mockNotices).toHaveLength(2)
        expect(mockWentOn).toEqual([])
      } finally {
        clock.mockRestore()
      }
    })

    test('keeps the original grace period when switched off just before 8 s', async () => {
      const obsidian = new FakeObsidian()
      switchOff(obsidian)
      obsidian.writeMs = 9_000
      obsidian.plugins.requestSaveConfig()
      const { plugin } = start(obsidian)
      await jest.advanceTimersByTimeAsync(7_900)
      plugin.onunload()
      await jest.advanceTimersByTimeAsync(2_100)
      expect(obsidian.events).toEqual([`write ${LIST}`, 'AI ended'])
      expect(mockNotices).toHaveLength(0)
      expect(jest.getTimerCount()).toBe(0)
    })

    test.each(['off', 'off and on', 'second instance'])('cleans up the long wait on %s', async how => {
      const obsidian = new FakeObsidian()
      switchOff(obsidian)
      obsidian.writeMs = 18_000
      obsidian.plugins.requestSaveConfig()
      const first = start(obsidian)
      await jest.advanceTimersByTimeAsync(9_000)
      expect(mockNotices).toHaveLength(1)
      if (how !== 'second instance') first.plugin.onunload()
      if (how !== 'off') start(obsidian, readAgain())
      await jest.advanceTimersByTimeAsync(0)
      expect(mockNotices[0].hide).toHaveBeenCalledTimes(1)
      await jest.advanceTimersByTimeAsync(70_000)
      expect(obsidian.events).toEqual(how === 'off'
        ? [`write ${LIST}`, 'AI ended'] : [`write ${LIST}`, 'detach', 'app:reload'])
      expect(mockWentOn).toHaveLength(how === 'off' ? 0 : goesOn)
      for (const notice of mockNotices) expect(notice.hide).toHaveBeenCalledTimes(1)
      expect(jest.getTimerCount()).toBe(0)
    })

    test.each([61_000, 71_000])('starts a fresh wait when switched back on at %i ms after a timeout', async ms => {
      const obsidian = new FakeObsidian()
      switchOff(obsidian)
      obsidian.writeMs = 60_500
      obsidian.plugins.requestSaveConfig()
      start(obsidian)
      await jest.advanceTimersByTimeAsync(ms)
      expect(mockNotices).toHaveLength(2)
      toggleOff(obsidian)
      obsidian.writeMs = 9_000
      obsidian.internalPlugins.requestSaveConfig()
      void toggleOn(obsidian, readAgain())
      await jest.advanceTimersByTimeAsync(8_500)
      expect(mockNotices[1].hide).toHaveBeenCalledTimes(1)
      expect(mockNotices).toHaveLength(3)
      expect(mockWentOn).toEqual([])
      await jest.advanceTimersByTimeAsync(12_000)
      expect(obsidian.events.filter(event => event === 'app:reload')).toHaveLength(1)
      expect(mockWentOn).toHaveLength(goesOn)
      expect(mockNotices[2].hide).toHaveBeenCalledTimes(1)
      expect(jest.getTimerCount()).toBe(0)
    })

    test('preserves drafts, waiting words and the running task across disposal and restart after a timeout', async () => {
      const app = new Obsidian('chat')
      const path = app.aiTask('Report', 'tc-report')
      await app.openView()
      await app.play(path)
      const [run] = app.manager.getRuns()
      const chat = app.manager.getConversation(run.id)!
      const storage = app['device'].storage()
      const projects = () => new ConversationStore({}, storage, chatId => ({
        chatId, subjectId: 'project', host: 'claude', role: 'coordinator', path: 'Project.md', history: '', sessionId: null,
      }), () => true)
      const project = projects()
      expect(project.reserve('project', { text: 'Project draft' }, undefined, 'thread').status).toBe('editable')
      project.close()
      writeDraft(storage, { id: run.id, text: 'Right draft' })
      const timers = app.timers()
      expect(timers).toMatchObject([{ taskPath: path }])
      const prompt = jest.spyOn(FakeAcpClient.prototype, 'prompt')
      try {
        chat.send({ text: 'Waiting', attachments: [] })
        expect(chat.queue).toMatchObject([{ text: 'Waiting' }])
        app.closeViews()
        jest.useFakeTimers({ now: Date.now() })
        const obsidian = new FakeObsidian()
        const legacy = app.manager
        Object.assign(legacy, { runtimeApiVersion: api })
        retainAiTaskManager(obsidian, legacy)
        retained.push(legacy)
        scheduleAiTaskManagerHotReloadHandoff(legacy)
        obsidian.writeMs = 61_000
        obsidian.plugins.requestSaveConfig()
        start(obsidian)
        await jest.advanceTimersByTimeAsync(69_999)
        expect(legacy.isDisposed()).toBe(false)
        await jest.advanceTimersByTimeAsync(1)
        expect(legacy.isDisposed()).toBe(true)
        expect(mockWentOn).toEqual([])
        const reopened = app.reload({ crash: true })
        await jest.advanceTimersByTimeAsync(500)
        await reopened
        expect(app.timers()).toEqual(timers)
        expect(app.states()).toEqual({ Report: 'running' })
        expect(readDraft(storage, run.id).text).toBe('Right draft')
        expect(app.manager.getConversation(run.id)?.undelivered?.text).toBe('Waiting')
        expect(projects().open('thread')).toMatchObject({ view: { draft: { text: 'Project draft' } } })
        expect(prompt).not.toHaveBeenCalled()
      } finally {
        prompt.mockRestore()
        app.closeViews()
        app.manager.dispose()
      }
    })

    test('shows the slow save and restart notices in Japanese before bootstrap', async () => {
      jest.mocked(getLanguage).mockReturnValue('ja')
      try {
        const obsidian = new FakeObsidian()
        obsidian.writeHangs = true
        obsidian.plugins.requestSaveConfig()
        update(obsidian)
        await jest.advanceTimersByTimeAsync(60_000)
        expect(mockNotices.map(notice => notice.text)).toEqual([
          'TaskChute の更新中です。設定の保存を待っています。',
          '設定の保存が終わっていません。前のバージョンで実行中の AI は、ここから操作できなくなります。ターミナルの AI は、しばらく動き続けることがあります。1分ほど待ってから、Obsidian を開き直してください。',
        ])
      } finally {
        setObsidianLanguage('en')
      }
    })
  })

  test.each([
    ['none', 'reloads while it starts'],
    [2, 'reloads while it starts'],
    [3, 'reloads while it starts'],
    [4, 'reloads once it has started'],
    [14, 'reloads once it has started'],
    [15, 'takes the runtime over'],
  ] as const)('an update from API %s %s', async (from, how) => {
    const obsidian = new FakeObsidian()
    leaveManager(obsidian, from)
    await start(obsidian).loaded
    const atEndOfOnload = [...obsidian.events]
    await jest.advanceTimersByTimeAsync(5_000)

    expect(atEndOfOnload).toEqual(how === 'reloads while it starts' ? ['detach'] : [])
    expect(obsidian.events).toEqual(how === 'takes the runtime over' ? [] : ['detach', 'app:reload'])
    expect(mockWentOn).toHaveLength(how === 'reloads once it has started' ? 0 : 1)
  })

  test.each([
    { writeMs: 7_900, atReload: SAVED[LIST], warnings: 0 },
    { writeMs: 8_100, atReload: SAVED[LIST], warnings: 0 },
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

  test('after retiring API 13 the next window and a plugin toggle request no more reloads', async () => {
    const previous = new FakeObsidian()
    leaveManager(previous, 13)
    start(previous)
    await jest.advanceTimersByTimeAsync(1_500)
    expect(previous.events).toEqual(['detach', 'app:reload'])

    const next = new FakeObsidian()
    const Current = readAgain()
    await start(next, Current).loaded
    leaveManager(next, AI_TASK_MANAGER_API_VERSION)
    toggleOff(next)
    await toggleOn(next, readAgain())
    await jest.advanceTimersByTimeAsync(12_000)
    expect(next.events.filter(event => !event.startsWith('write'))).toEqual([])
  })
})

// From then on every update from a 3.2.x release reloads once the plugin has started. "Update all" is
// writing the files of the next plugin by then, and the reload can leave them half-written. See
// retainsChatsOfEarlierRelease (LEV-864).
test('before the manager API goes above 15, an update has to hold back the plugin files Obsidian writes until it reloads', () => {
  expect(AI_TASK_MANAGER_API_VERSION).toBe(15)
})
