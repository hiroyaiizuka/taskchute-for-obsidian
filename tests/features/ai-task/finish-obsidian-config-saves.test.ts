import type { App, PluginManifest } from 'obsidian'
import { bootstrapPlugin, prepareSettings } from '@/app/bootstrap'
import { CONFIG_SAVE_WAIT_LIMIT_MS } from '@/features/ai-task/finishObsidianConfigSaves'
import { reloadRendererOnce } from '@/features/ai-task/registerProcessCleanup'
import { AI_TASK_MANAGER_API_VERSION } from '@/features/ai-task/services/AiTaskManagerApi'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import {
  AI_TASK_RUNTIME_HANDOFF_GRACE_MS,
  forgetRetainedAiTaskManager,
  retainAiTaskManager,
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
jest.mock('@/app/bootstrap', () => ({
  prepareSettings: jest.fn(async () => ({})),
  bootstrapPlugin: jest.fn(async () => ({ viewController: { getView: () => undefined } })),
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

/**
 * Obsidian 1.13.7 as it was measured: one queue for every file operation,
 * a write that empties the file first, a failed write that nobody hears of,
 * vault settings saved as two files one after the other.
 */
class FakeObsidian {
  readonly events: string[] = []
  readonly files = new Map<string, string>([
    [LIST, `["${ID}","other"]`],
    [CORE, '{"graph":true}'],
    [APP, '{"vimMode":false}'],
    [LOOKS, '{"theme":"obsidian"}'],
  ])
  /** What the next window would read. */
  filesAtReload?: Record<string, string>
  writeFails = false
  writeHangs = false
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
      read: (path: string) => this.queue(async () => this.files.get(path) ?? ''),
    },
    requestSaveConfig: this.debounce(async (): Promise<void> => {
      await this.vault.adapter.exists('.obsidian')
      await this.write(APP, '{"vimMode":true}')
      await this.write(LOOKS, '{"theme":"moonstone"}')
    }, 1000),
  }
  readonly workspace = {
    on: () => ({}),
    onLayoutReady: () => undefined,
    getLeavesOfType: () => [],
  }
  readonly commands = {
    executeCommandById: (id: string) => {
      this.events.push(id)
      this.filesAtReload = Object.fromEntries(this.files)
    },
  }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.last.then(work, work)
    this.last = next
    return next
  }

  private write(path: string, content: string): Promise<void> {
    return this.queue(async () => {
      this.events.push(`write ${path}`)
      this.files.set(path, '')
      if (this.writeHangs) await new Promise(() => undefined)
      await new Promise((resolve) => setTimeout(resolve, WRITE_MS))
      if (!this.writeFails) this.files.set(path, content)
    })
  }

  private debounce(save: () => Promise<void>, ms: number) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const take = () => {
      clearTimeout(timer)
      const booked = timer !== undefined
      timer = undefined
      return booked
    }
    return Object.assign(() => { timer ??= setTimeout(() => { take(); void save() }, ms) }, {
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
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => {
    for (const manager of retained.splice(0)) forgetRetainedAiTaskManager(manager)
    jest.useRealTimers()
    warn.mockRestore()
  })

  /** Starts this release where a manager of `runtimeApiVersion` was left behind. */
  function startAfter(obsidian: FakeObsidian, runtimeApiVersion: number) {
    const manager = {
      runtimeApiVersion,
      terminalBrokerProtocol: 2,
      isDisposed: () => false,
      prepareForRendererReload: () => obsidian.events.push('detach'),
    } as unknown as AiTaskManager
    const app = obsidian as unknown as App
    retainAiTaskManager(app, manager)
    retained.push(manager)
    const plugin = new TaskChutePlusPlugin(app, { id: ID } as PluginManifest)
    return { plugin, loaded: plugin.onload() }
  }
  const update = (obsidian: FakeObsidian) => startAfter(obsidian, AI_TASK_MANAGER_API_VERSION - 1)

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

    startAfter(obsidian, AI_TASK_MANAGER_API_VERSION)

    // onload goes on in the same tick, as it did before.
    expect(prepareSettings).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(900)
    expect(obsidian.events).toEqual([])
    expect(exists).not.toHaveBeenCalled()
  })

  test('detaches and reloads with a warning when a save fails', async () => {
    const obsidian = new FakeObsidian()
    obsidian.writeFails = true
    obsidian.plugins.requestSaveConfig()

    update(obsidian)
    await jest.advanceTimersByTimeAsync(WRITE_MS + 1)

    expect(obsidian.events).toEqual([`write ${LIST}`, 'detach', 'app:reload'])
    expect(warn).toHaveBeenCalledTimes(1)
  })

  test('detaches and reloads with a warning at the limit, well before the old runtime ends its AI', async () => {
    const obsidian = new FakeObsidian()
    obsidian.writeHangs = true
    obsidian.plugins.requestSaveConfig()

    update(obsidian)
    await jest.advanceTimersByTimeAsync(CONFIG_SAVE_WAIT_LIMIT_MS - 1)
    expect(obsidian.events).toEqual([`write ${LIST}`])
    await jest.advanceTimersByTimeAsync(2)

    expect(obsidian.events).toEqual([`write ${LIST}`, 'detach', 'app:reload'])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(CONFIG_SAVE_WAIT_LIMIT_MS).toBeLessThan(AI_TASK_RUNTIME_HANDOFF_GRACE_MS / 2)
  })

  test.each(['plugins', 'internalPlugins', 'vault'] as const)(
    'detaches and reloads at once with a warning, saving nothing, when %s has no requestSaveConfig',
    async (store) => {
      const obsidian = new FakeObsidian()
      obsidian.plugins.requestSaveConfig()
      obsidian.vault.requestSaveConfig()
      Object.assign(obsidian[store], { requestSaveConfig: undefined })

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

  test('does not detach, reload or start when the plugin is switched off during the wait', async () => {
    const obsidian = new FakeObsidian()
    obsidian.plugins.requestSaveConfig()

    const { plugin, loaded } = update(obsidian)
    await jest.advanceTimersByTimeAsync(WRITE_MS / 2)
    plugin.onunload()
    await jest.advanceTimersByTimeAsync(5_000)
    await loaded

    expect(obsidian.events).toEqual([`write ${LIST}`])
    expect(prepareSettings).not.toHaveBeenCalled()
    expect(bootstrapPlugin).not.toHaveBeenCalled()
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
})
