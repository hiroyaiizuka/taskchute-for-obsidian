/**
 * LEV-715: closed, reloaded or killed while it saves, Obsidian leaves the
 * plugin's data.json empty or cut short, and the next start went on with the
 * defaults. The settings are kept a second time, and come back from there.
 *
 * The plugin is the real one, from onload on. The disk is made up after what
 * was measured in Obsidian 1.13.7 and 1.16.2: a write empties the file first,
 * one file operation runs at a time, and loadData() answers null for a missing
 * file and undefined for one it cannot read.
 */
type Step = () => void

/** The files of one vault. `stopAfter` is the kill: the steps after it never happen, and nothing answers any more. */
class Disk {
  steps = 0
  stopAfter = Infinity
  readonly writes: string[] = []
  /** Paths whose writes fail, before they touch the file. */
  readonly refused = new Set<string>()
  /** A write empties the file, and then finds no room for the text. */
  full = false
  /** Paths whose writes empty the file and then fail without a word. */
  readonly silentlyLost = new Set<string>()
  /** Paths whose writes leave the file as it was, and say nothing: what Obsidian does with a file it may not write. */
  readonly silentlyRefused = new Set<string>()
  /** Paths that are read only once this is called, as a file that iCloud has yet to fetch. */
  readonly fetched = new Map<string, Promise<void>>()
  onStep: Step = () => undefined
  private last: Promise<unknown> = Promise.resolve()

  constructor(readonly files: Map<string, string> = new Map()) {}

  private queued<T>(run: () => Promise<T>): Promise<T> {
    const result = this.last.then(run, run)
    this.last = result.catch(() => undefined)
    return result
  }

  private step(change: Step): Promise<void> {
    if (this.steps >= this.stopAfter) return new Promise(() => undefined)
    this.steps += 1
    change()
    this.onStep()
    return Promise.resolve()
  }

  write(path: string, text: string): Promise<void> {
    return this.queued(async () => {
      if (this.refused.has(path)) throw new Error(`EACCES: ${path}`)
      this.writes.push(path)
      if (this.silentlyRefused.has(path)) return
      await this.step(() => this.files.set(path, ''))
      if (this.full) throw new Error(`ENOSPC: ${path}`)
      if (this.silentlyLost.has(path)) return
      await this.step(() => this.files.set(path, text.slice(0, Math.floor(text.length / 2))))
      await this.step(() => this.files.set(path, text))
    })
  }

  async read(path: string): Promise<string> {
    await this.fetched.get(path)
    return this.queued(async () => {
      const text = this.files.get(path)
      if (text === undefined) throw new Error(`ENOENT: ${path}`)
      return text
    })
  }

  rename(from: string, to: string): Promise<void> {
    return this.queued(async () => {
      const text = this.files.get(from)
      if (text === undefined) throw new Error(`ENOENT: ${from}`)
      if (this.files.has(to)) throw new Error('Destination file already exists!')
      this.files.delete(from)
      this.files.set(to, text)
    })
  }
}

interface Shown { text: string; button: HTMLButtonElement | null; hidden: boolean }
/** What one start of the plugin is given, and what it did. */
interface Host { disk: Disk; dir: string; notices: Shown[]; registered: string[]; layoutReady: Step[]; cleanups: Step[] }

/** The host the plugin under test runs in, for notices, which know no app. */
const mockNoticesOf: { current: Shown[] } = { current: [] }

jest.mock('obsidian', () => {
  const actual = jest.requireActual<Record<string, unknown>>('obsidian')
  class TAbstractFile {
    name: string
    parent: unknown = null
    constructor(public path: string) { this.name = path.split('/').pop() ?? path }
  }
  class TFolder extends TAbstractFile { children: TAbstractFile[] = [] }
  class TFile extends TAbstractFile {
    extension = 'md'
    basename: string
    stat = { ctime: 0, mtime: 0, size: 0 }
    constructor(p: string) { super(p); this.basename = this.name.replace(/\.md$/, '') }
  }
  class Notice {
    private readonly shown: Shown
    constructor(message: string | DocumentFragment) {
      const box = document.createElement('div')
      box.append(message)
      this.shown = { text: box.textContent ?? '', button: box.querySelector('button'), hidden: false }
      mockNoticesOf.current.push(this.shown)
    }
    hide() { this.shown.hidden = true }
  }
  class Plugin {
    private readonly host: Host
    constructor(public app: { host: Host }, public manifest: unknown) { this.host = app.host }
    private keep(name: string) { this.host.registered.push(name) }
    addRibbonIcon() { this.keep('ribbon'); return document.createElement('div') }
    addCommand(command: unknown) { this.keep('command'); return command }
    addSettingTab() { this.keep('setting tab') }
    registerView() { this.keep('view') }
    registerEvent() { this.keep('event') }
    registerDomEvent() {}
    registerEditorExtension() {}
    registerMarkdownCodeBlockProcessor() {}
    registerObsidianProtocolHandler() {}
    register(cleanup: Step) { this.host.cleanups.push(cleanup) }
    registerInterval(id: number) { this.host.cleanups.push(() => window.clearInterval(id)); return id }
    async loadData(): Promise<unknown> {
      const path = `${this.host.dir}/data.json`
      if (!this.host.disk.files.has(path)) return null
      try {
        return JSON.parse(await this.host.disk.read(path)) as unknown
      } catch {
        return undefined
      }
    }
    saveData(data: unknown): Promise<void> {
      return this.host.disk.write(`${this.host.dir}/data.json`, JSON.stringify(data, null, 2))
    }
  }
  return { ...actual, TAbstractFile, TFolder, TFile, Notice, Plugin, Platform: { isDesktop: true, isDesktopApp: true, isMobile: false } }
})

// The key that signTestToken signs with, in place of the real one.
jest.mock('@/features/license/config', () => ({
  ...jest.requireActual<Record<string, unknown>>('../../src/features/license/config'),
  LICENSE_PUBLIC_KEY: jest.requireActual<{ GOLDEN_PUBLIC_KEY: string }>('../../src/features/license/token/goldenVector').GOLDEN_PUBLIC_KEY,
}))

import { TFile, TFolder } from 'obsidian'
import TaskChutePlusPlugin from '@/main'
import { BotRunner } from '@/features/bot/BotRunner'
import { DEFAULT_SETTINGS } from '@/settings'
import { signTestToken } from '@tests/features/license/signTestToken'

type Layout = 'root' | 'folder'
const LAYOUTS = ['root', 'folder'] as const

/** Made-up settings of somebody who changed a good part of them. */
const own = (layout: Layout = 'root') => ({
  ...DEFAULT_SETTINGS,
  locationMode: layout === 'root' ? 'vaultRoot' : 'specifiedFolder',
  ...(layout === 'root' ? {} : { specifiedFolder: 'Work' }),
  projectsFolder: 'Plans',
  folderNames: { task: 'Tasks', log: 'Logs', review: 'Reviews' },
  useOrderBasedSort: true,
  slotKeys: { 'tc-task-example': '9:00-13:00' },
  customSections: [{ hour: 0, minute: 0 }, { hour: 9, minute: 0 }, { hour: 13, minute: 0 }],
  estimateEnabled: true,
  backupIntervalHours: 6,
  backupRetentionDays: 30,
  defaultReminderMinutes: 15,
  aiTaskEnabled: true,
  aiTaskLogRetentionDays: 365,
  activeRunnerMachineName: 'Example computer',
  googleCalendar: { enabled: true, defaultDurationMinutes: 30, includeNoteContent: true },
})

const DIR = '.obsidian/plugins/taskchute-plus'
const FILE = `${DIR}/data.json`
const COPY = `${DIR}/data-backup.json`
const text = (value: unknown) => JSON.stringify(value, null, 2)
const BROKEN = {
  empty: () => '',
  'cut short': (whole: string) => whole.slice(0, Math.floor(whole.length / 2)),
} as const
const BROKEN_KINDS = ['empty', 'cut short'] as const

const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms)
/** Longer than the second a start keeps reading, and the second after which remembered folder names are saved. */
const LONG = 1300

const parse = (value: string | undefined): Record<string, unknown> | undefined => {
  try { return value === undefined ? undefined : (JSON.parse(value) as Record<string, unknown>) } catch { return undefined }
}

function makeApp(host: Host, layout: Layout) {
  const entries = new Map<string, TFile | TFolder>()
  const add = (entryPath: string, folder: boolean) => {
    const Entry = (folder ? TFolder : TFile) as unknown as new (p: string) => TFile & TFolder
    const entry = new Entry(entryPath)
    entries.set(entryPath, entry)
    const parent = entries.get(entryPath.split('/').slice(0, -1).join('/')) as TFolder | undefined
    parent?.children.push(entry)
    return entry
  }
  const base = layout === 'root' ? '' : 'Work/'
  if (layout === 'folder') add('Work', true)
  for (const folder of ['TaskChute', 'TaskChute/Tasks', 'TaskChute/Logs', 'TaskChute/Reviews']) add(base + folder, true)
  add('Plans', true)
  add(`${base}TaskChute/Tasks/Water the plants.md`, false)
  const find = (p: string) => entries.get(p) ?? null
  const all = (type: typeof TFile | typeof TFolder) => [...entries.values()].filter((entry) => entry instanceof type)
  const ref = {}
  return {
    host,
    vault: {
      configDir: host.dir.split('/')[0],
      getAbstractFileByPath: find,
      getFileByPath: (p: string) => (find(p) instanceof TFile ? find(p) : null),
      getFolderByPath: (p: string) => (find(p) instanceof TFolder ? find(p) : null),
      getMarkdownFiles: () => all(TFile),
      getFiles: () => all(TFile),
      getAllLoadedFiles: () => [...entries.values()],
      getName: () => 'Example',
      createFolder: (p: string) => { host.disk.writes.push(p); return Promise.resolve(add(p, true)) },
      create: (p: string) => { host.disk.writes.push(p); return Promise.resolve(add(p, false)) },
      read: () => Promise.resolve(''),
      cachedRead: () => Promise.resolve(''),
      modify: (file: TFile) => { host.disk.writes.push(file.path); return Promise.resolve() },
      process: (file: TFile) => { host.disk.writes.push(file.path); return Promise.resolve('') },
      on: () => ref, off: () => undefined, offref: () => undefined,
      adapter: {
        exists: (p: string) => Promise.resolve(entries.has(p) || host.disk.files.has(p)),
        read: (p: string) => host.disk.read(p),
        write: (p: string, value: string) => host.disk.write(p, value),
        rename: (from: string, to: string) => host.disk.rename(from, to),
        mkdir: () => Promise.resolve(),
        stat: () => Promise.resolve(null), list: () => Promise.resolve({ files: [], folders: [] }),
        getFullPath: (p: string) => p, getBasePath: () => '/example',
      },
    },
    workspace: {
      layoutReady: false,
      onLayoutReady(callback: Step) { if (this.layoutReady) callback(); else host.layoutReady.push(callback) },
      getLeavesOfType: () => [], on: () => ref, off: () => undefined, offref: () => undefined, trigger: () => undefined,
    },
    metadataCache: {
      resolved: true,
      getFileCache: () => ({ frontmatter: { taskId: 'tc-task-example' } }), getCache: () => null, getFirstLinkpathDest: () => null,
      resolvedLinks: {}, on: () => ref, off: () => undefined, offref: () => undefined,
    },
    fileManager: { processFrontMatter: () => Promise.resolve(), trashFile: () => Promise.resolve() },
    loadLocalStorage: (key: string) => JSON.parse(window.localStorage.getItem(`example-${key}`) ?? 'null') as unknown,
    saveLocalStorage: (key: string, value: unknown) => { window.localStorage.setItem(`example-${key}`, JSON.stringify(value)) },
    plugins: { plugins: {}, enabledPlugins: new Set<string>() },
  }
}

const running: Array<{ plugin: TaskChutePlusPlugin; host: Host }> = []

function openVault(files: Record<string, string>, layout: Layout = 'root', dir = DIR) {
  const host: Host = { disk: new Disk(new Map(Object.entries(files))), dir, notices: [], registered: [], layoutReady: [], cleanups: [] }
  const app = makeApp(host, layout)
  const Plugin = TaskChutePlusPlugin as unknown as new (app: unknown, manifest: unknown) => TaskChutePlusPlugin
  const load = () => {
    const plugin = new Plugin(app, { id: 'taskchute-plus', version: '3.2.0', dir })
    running.push({ plugin, host })
    mockNoticesOf.current = host.notices
    return { plugin, loaded: plugin.onload() }
  }
  const layoutReady = () => {
    app.workspace.layoutReady = true
    for (const callback of host.layoutReady.splice(0)) callback()
  }
  const readable = (path: string) => parse(host.disk.files.get(path))
  return { host, disk: host.disk, load, layoutReady, readable }
}

function unload({ plugin, host }: (typeof running)[number]) {
  plugin.onunload()
  for (const cleanup of host.cleanups.splice(0).reverse()) cleanup()
}

/** A start of Obsidian up to where nothing more happens by itself. */
async function start(files: Record<string, string>, layout: Layout = 'root', dir = DIR) {
  const vault = openVault(files, layout, dir)
  const { plugin, loaded } = vault.load()
  await wait(LONG)
  await loaded
  vault.layoutReady()
  await wait(LONG)
  return { ...vault, plugin }
}

const settingsOf = (plugin: TaskChutePlusPlugin) => plugin.settings as unknown as Record<string, unknown>
const change = (plugin: TaskChutePlusPlugin, version: number) => {
  plugin.settings.defaultReminderMinutes = version
  return plugin.saveSettings()
}
const versionIn = (files: Map<string, string>, path: string) => parse(files.get(path))?.defaultReminderMinutes as number | undefined

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => {
  for (const one of running.splice(0)) unload(one)
  window.localStorage.clear()
  jest.useRealTimers()
})

describe('1. a file that is empty or cut short: the settings come back from the copy, and nothing else is written', () => {
  test.each(LAYOUTS.flatMap((layout) => BROKEN_KINDS.map((kind) => [kind, layout] as const)))('%s, TaskChute in %s', async (kind, layout) => {
    const kept = own(layout)
    const { plugin, readable, disk, host } = await start({ [FILE]: BROKEN[kind](text(kept)), [COPY]: text(kept) }, layout)

    expect(settingsOf(plugin)).toEqual(kept)
    expect(readable(FILE)).toEqual(kept)
    expect(readable(COPY)).toEqual(kept)
    expect(disk.writes.filter((path) => !path.startsWith(DIR))).toEqual([])
    expect(host.notices).toHaveLength(1)
    expect(host.registered).toContain('view')
  })

  test('a file that is whole again within the second is used, without a word', async () => {
    const kept = own()
    const vault = openVault({ [FILE]: '', [COPY]: text({ ...kept, defaultReminderMinutes: 1 }) })
    const { plugin, loaded } = vault.load()
    await wait(300)
    vault.disk.files.set(FILE, text(kept))
    await wait(LONG)
    await loaded

    expect(settingsOf(plugin)).toEqual(kept)
    expect(vault.host.notices).toEqual([])
  })
})

describe('2. the copy is written before the file: killed at any moment of a save, the copy is as new as the file or newer', () => {
  test('and the next start has the last settings saved, or those being saved', async () => {
    const before = { [FILE]: text({ ...own(), defaultReminderMinutes: 10 }), [COPY]: text({ ...own(), defaultReminderMinutes: 10 }) }
    const outcomes = []
    for (let stopAfter = 0; stopAfter < 14; stopAfter += 1) {
      const vault = openVault(before)
      const { plugin, loaded } = vault.load()
      await loaded
      vault.disk.steps = 0
      vault.disk.stopAfter = stopAfter
      let saved = 10
      void (async () => {
        for (const version of [11, 12]) {
          await change(plugin, version)
          saved = version
        }
      })()
      await wait(100)
      const { files } = vault.disk
      const [file, copy] = [versionIn(files, FILE), versionIn(files, COPY)]
      const next = await start(Object.fromEntries(files))
      outcomes.push({ stopAfter, saved, file, copy, next: next.plugin.settings?.defaultReminderMinutes })
    }

    expect(outcomes.filter(({ file }) => file === undefined).length).toBeGreaterThan(0)
    expect(outcomes.filter(({ file, copy }) => file === undefined && copy === undefined)).toEqual([])
    expect(outcomes.filter(({ file, copy }) => copy !== undefined && file !== undefined && copy < file)).toEqual([])
    expect(outcomes.filter(({ saved, next }) => next !== saved && next !== saved + 1)).toEqual([])
    expect(outcomes.at(-1)).toMatchObject({ saved: 12, next: 12 })
  })
})

test('3. a file that can be read is always used, also when the copy looks newer', async () => {
  const [file, newer] = [own(), { ...own(), defaultReminderMinutes: 99 }]
  const { plugin, readable, host } = await start({ [FILE]: text(file), [COPY]: text(newer) })

  expect(settingsOf(plugin)).toEqual(file)
  expect(readable(FILE)).toEqual(file)
  expect(host.notices).toEqual([])
})

test('3. a file that can be read is not written again, and the copy only where it differs', async () => {
  const file = text(own())
  const same = await start({ [FILE]: file, [COPY]: file })
  expect(same.disk.writes).toEqual([])

  const none = await start({ [FILE]: file })
  expect(none.disk.writes).toEqual([COPY])
  expect(none.readable(COPY)).toEqual(own())
})

describe('3. a file that can be read starts the plugin without waiting for the copy', () => {
  /** A copy that is not there to be read before `arrive`. */
  const startWithoutCopy = async () => {
    const vault = openVault({ [FILE]: text(own()), [COPY]: text({ ...own(), defaultReminderMinutes: 1 }) })
    let arrive: Step = () => undefined
    vault.disk.fetched.set(COPY, new Promise((resolve) => { arrive = resolve }))
    const { plugin, loaded } = vault.load()
    await loaded
    return { ...vault, plugin, arrive }
  }

  test('and saves the settings meanwhile', async () => {
    const { plugin, disk, host } = await startWithoutCopy()
    expect(settingsOf(plugin)).toEqual(own())
    expect(host.registered).toContain('view')

    await change(plugin, 20)
    expect([FILE, COPY].map((path) => versionIn(disk.files, path))).toEqual([20, 20])
  })

  test('and a copy that can be read later is brought up to the file as it is by then', async () => {
    const { plugin, disk, arrive } = await startWithoutCopy()
    disk.refused.add(COPY)
    await change(plugin, 20)
    disk.refused.clear()
    expect([FILE, COPY].map((path) => versionIn(disk.files, path))).toEqual([20, 1])

    arrive()
    await wait(LONG)
    expect([FILE, COPY].map((path) => versionIn(disk.files, path))).toEqual([20, 20])
  })
})

test('4. without a file nothing comes back from the copy: the start is that of a new user', async () => {
  const fresh = await start({})
  const { plugin, host } = await start({ [COPY]: text(own()) })

  expect(settingsOf(plugin)).toEqual(settingsOf(fresh.plugin))
  expect(plugin.settings.customSections).toBeUndefined()
  expect(host.notices).toEqual([])
})

describe('5. without a copy TaskChute does not start and says so: nothing is written until the button is pressed', () => {
  const press = async ({ host, layoutReady }: Pick<Awaited<ReturnType<typeof start>>, 'host' | 'layoutReady'>) => {
    host.notices.find((notice) => notice.button)?.button?.click()
    await wait(50)
    layoutReady()
    await wait(LONG)
  }

  test.each([['no copy', {}], ['a copy that is cut short', { [COPY]: '{"slotKeys":' }]] as const)('%s', async (_, copy) => {
    const files = { [FILE]: '{"locationMode":"vault', ...copy }
    const vault = await start(files)
    const { disk, host, plugin } = vault

    expect(Object.fromEntries(disk.files)).toEqual(files)
    expect(disk.writes).toEqual([])
    expect(host.registered).toEqual([])
    expect(host.notices).toHaveLength(1)
    expect(host.notices[0].button).not.toBeNull()
    // What the button does, and that a sync under way is better waited for.
    expect(host.notices[0].text).toMatch(/sync is still running, wait [^]*resets all TaskChute settings to their defaults/)

    await press(vault)

    const kept = [...disk.files.keys()].filter((path) => path !== FILE && path !== COPY)
    expect(kept).toHaveLength(1)
    expect(disk.files.get(kept[0])).toBe(files[FILE])
    expect(plugin.settings.backupRetentionDays).toBe(DEFAULT_SETTINGS.backupRetentionDays)
    expect(vault.readable(FILE)).toMatchObject({ slotKeys: {} })
    expect(host.registered).toContain('view')
  })

  test.each([['the file became whole', FILE], ['a sync brought the copy', COPY]])('pressed after %s, the button starts with those settings', async (_, path) => {
    const vault = await start({ [FILE]: '' })
    vault.disk.files.set(path, text(own()))
    await press(vault)

    expect(settingsOf(vault.plugin)).toEqual(own())
    expect([...vault.disk.files.keys()].filter((path) => path !== FILE && path !== COPY)).toEqual([])
  })

  test.each([['without a copy', {}], ['with one', { [COPY]: text(own()) }]])('turned off while the file is read again, the plugin does not go on to start: %s', async (_, copy) => {
    const vault = openVault({ [FILE]: '', ...copy })
    const { loaded } = vault.load()
    await wait(300)
    unload(running.pop()!)
    await wait(LONG)
    await loaded

    expect(vault.host.registered).toEqual([])
    expect(vault.host.notices).toEqual([])
    expect(vault.disk.writes).toEqual([])
  })

  test('the notice goes when the plugin is turned off', async () => {
    const { host } = await start({ [FILE]: '' })
    unload(running.pop()!)

    expect(host.notices.map(({ hidden }) => hidden)).toEqual([true])
  })
})

test('6. each of two vaults gets its own settings back', async () => {
  const [one, two] = [{ ...own(), projectsFolder: 'One' }, { ...own('folder'), projectsFolder: 'Two' }]
  const vaults = [openVault({ [FILE]: '', [COPY]: text(one) }), openVault({ [FILE]: '', [COPY]: text(two) }, 'folder')]
    .map((vault) => ({ ...vault, ...vault.load() }))
  await wait(LONG)
  for (const { layoutReady } of vaults) layoutReady()
  await wait(LONG)

  expect(vaults.map(({ plugin }) => plugin.settings.projectsFolder)).toEqual(['One', 'Two'])
  expect(vaults.map(({ readable }) => readable(FILE))).toEqual([one, two])
  expect(vaults.map(({ readable }) => readable(COPY))).toEqual([one, two])
})

test('7. at no moment can neither be read: killed again right after the settings came back, they come back again', async () => {
  const kept = own()
  const both = new Set<string>()
  const outcomes = []
  for (let stopAfter = 0; stopAfter < 16; stopAfter += 1) {
    const vault = openVault({ [FILE]: '', [COPY]: text(kept) })
    vault.disk.stopAfter = stopAfter
    vault.disk.onStep = () => {
      if (!vault.readable(FILE) && !vault.readable(COPY)) both.add(`stop ${stopAfter}, step ${vault.disk.steps}`)
    }
    const { plugin, loaded } = vault.load()
    void loaded.then(() => {
      vault.layoutReady()
      return change(plugin, 20)
    })
    await wait(2 * LONG)
    const next = await start(Object.fromEntries(vault.disk.files))
    outcomes.push({ stopAfter, next: next.plugin.settings?.defaultReminderMinutes, sections: next.plugin.settings?.customSections })
  }

  expect([...both]).toEqual([])
  expect(outcomes.filter(({ next }) => next !== 15 && next !== 20)).toEqual([])
  expect(outcomes.filter(({ sections }) => sections?.length !== 3)).toEqual([])
  expect(outcomes.at(-1)).toMatchObject({ next: 20 })
})

test('7. a save of the file that failed is made good before the copy is touched', async () => {
  const { plugin, disk, readable } = await start({ [FILE]: '', [COPY]: text(own()) })
  disk.refused.add(FILE)
  await change(plugin, 20).catch(() => undefined)
  disk.files.set(FILE, '')
  await change(plugin, 21).catch(() => undefined)
  expect(readable(COPY)).toBeDefined()

  disk.refused.clear()
  disk.writes.length = 0
  await change(plugin, 22)

  expect(disk.writes).toEqual([FILE, COPY])
  expect([FILE, COPY].map((path) => versionIn(disk.files, path))).toEqual([22, 22])
})

test('7. a repair that failed without a word leaves the copy alone', async () => {
  const vault = openVault({ [FILE]: '', [COPY]: text(own()) })
  vault.disk.silentlyLost.add(FILE)
  const { plugin, loaded } = vault.load()
  await wait(LONG)
  await loaded
  await change(plugin, 20)
  expect(vault.disk.writes).toEqual([FILE, FILE])
  expect(vault.readable(COPY)).toEqual(own())

  vault.disk.silentlyLost.clear()
  await change(plugin, 21)
  expect([FILE, COPY].map((path) => versionIn(vault.disk.files, path))).toEqual([21, 21])
})

test('7. after a save that broke the file without a word, no moment of the next save leaves neither to be read', async () => {
  const outcomes = []
  for (let stopAfter = 0; stopAfter < 10; stopAfter += 1) {
    const { plugin, disk, readable } = await start({ [FILE]: text(own()), [COPY]: text(own()) })
    disk.silentlyLost.add(FILE)
    await change(plugin, 20)
    expect([readable(FILE), versionIn(disk.files, COPY)]).toEqual([undefined, 20])

    disk.silentlyLost.clear()
    disk.steps = 0
    disk.stopAfter = stopAfter
    void change(plugin, 21)
    await wait(100)
    const next = await start(Object.fromEntries(disk.files))
    outcomes.push({ stopAfter, next: next.plugin.settings?.defaultReminderMinutes })
  }

  expect(outcomes.filter(({ next }) => next !== 20 && next !== 21)).toEqual([])
  expect(outcomes.at(-1)).toMatchObject({ next: 21 })
})

test('8. a copy that cannot be written stops no save, nor those after it', async () => {
  const { plugin, disk } = await start({ [FILE]: text(own()), [COPY]: text(own()) })
  disk.refused.add(COPY)
  await change(plugin, 20)
  expect(versionIn(disk.files, FILE)).toBe(20)

  disk.refused.clear()
  await change(plugin, 21)
  expect([FILE, COPY].map((path) => versionIn(disk.files, path))).toEqual([21, 21])
})

test('8. a file that cannot be written fails its own save, and not the next', async () => {
  const { plugin, disk } = await start({ [FILE]: text(own()), [COPY]: text(own()) })
  disk.refused.add(FILE)
  await expect(change(plugin, 20)).rejects.toThrow('EACCES')

  disk.refused.clear()
  await change(plugin, 21)
  expect(versionIn(disk.files, FILE)).toBe(21)
})

describe('8. a file that Obsidian does not write, without a word', () => {
  test('left as it was: the change is in the copy, the next start has the file, and the next save is in both', async () => {
    const { plugin, disk } = await start({ [FILE]: text(own()), [COPY]: text(own()) })
    disk.silentlyRefused.add(FILE)
    await change(plugin, 20)
    await change(plugin, 21)
    expect([FILE, COPY].map((path) => versionIn(disk.files, path))).toEqual([15, 21])
    const next = await start(Object.fromEntries(disk.files))
    expect(next.plugin.settings.defaultReminderMinutes).toBe(15)

    disk.silentlyRefused.clear()
    await change(plugin, 22)
    expect([FILE, COPY].map((path) => versionIn(disk.files, path))).toEqual([22, 22])
  })

  test('left broken: the next start has the settings of the save that broke it, not those of later ones', async () => {
    const { plugin, disk } = await start({ [FILE]: text(own()), [COPY]: text(own()) })
    disk.silentlyLost.add(FILE)
    await change(plugin, 20)
    await change(plugin, 21)
    const next = await start(Object.fromEntries(disk.files))

    expect(next.plugin.settings.defaultReminderMinutes).toBe(20)
    expect(next.host.notices).toHaveLength(1)
  })
})

test('8. after a full disk broke both files, the next start does not write defaults over them', async () => {
  const { plugin, disk } = await start({ [FILE]: text(own()), [COPY]: text(own()) })
  disk.full = true
  await expect(change(plugin, 20)).rejects.toThrow('ENOSPC')
  const left = Object.fromEntries(disk.files)
  expect(left).toEqual({ [FILE]: '', [COPY]: '' })

  const next = await start(left)
  expect(next.disk.writes).toEqual([])
  expect(next.host.notices.map(({ button }) => button !== null)).toEqual([true])
})

test('9. of many saves at once the last settings are in both files, with what changed while they waited', async () => {
  const { plugin, disk, readable } = await start({ [FILE]: text(own()), [COPY]: text(own()) })
  const saves = [20, 21, 22, 23].map((version) => change(plugin, version))
  await saves[0]
  plugin.settings.projectsFolder = 'Later'
  saves.push(plugin.saveSettings(), change(plugin, 24))
  await Promise.all(saves)

  expect([FILE, COPY].map((path) => versionIn(disk.files, path))).toEqual([24, 24])
  expect(readable(FILE)).toEqual(settingsOf(plugin))
  expect(readable(COPY)).toEqual(settingsOf(plugin))
})

test('9. turned off and on in the middle of a save, the plugin starts with the settings being saved', async () => {
  const vault = await start({ [FILE]: text(own()), [COPY]: text(own()) })
  void change(vault.plugin, 20)
  void change(vault.plugin, 21)
  unload(running.pop()!)
  const { plugin, loaded } = vault.load()
  await wait(LONG)
  await loaded

  expect(plugin.settings.defaultReminderMinutes).toBe(21)
})

test('9. what is read while saves wait is what the last of them wrote', async () => {
  const { plugin } = await start({ [FILE]: text(own()), [COPY]: text(own()) })
  void change(plugin, 20)
  void change(plugin, 21)

  expect(await plugin.loadData()).toMatchObject({ defaultReminderMinutes: 21 })
})

describe('9. the computer for the Bots, chosen while they read the settings to see which it is', () => {
  const HERE = { id: 'example-this', name: 'Example this' }
  const storeOf = (bot: object) => ({ bots: [bot], bot: () => bot, loaded: true, reload: async () => undefined, settleJobs: async () => undefined, runs: () => [], items: () => [], tell: () => undefined, onChange: () => () => undefined })

  test.each([['turned on', false], ['turned off', true]])('%s, it stays so', async (_, before) => {
    const chosen = { activeRunnerMachineId: before ? HERE.id : null, activeRunnerMachineName: before ? HERE.name : undefined }
    window.localStorage.setItem('taskchute-plus.device-id', HERE.id)
    const { plugin, readable } = await start({ [FILE]: text({ ...own(), ...chosen }) })
    const bots = new BotRunner(plugin, storeOf({ id: 'example', archived: true, jobs: [] }) as never)
    const stop = bots.start()
    await wait(10)
    expect(bots.host).toBe(before ? 'here' : 'none')

    // It looks at once when Obsidian is come back to, and every minute.
    window.dispatchEvent(new Event('focus'))
    await (before ? bots.stopHere() : bots.runHere())
    window.dispatchEvent(new Event('focus'))
    await wait(10)
    stop()

    expect(bots.host).toBe(before ? 'none' : 'here')
    const names = [settingsOf(plugin), readable(FILE), readable(COPY)].map((one) => [Boolean(one?.activeRunnerMachineId), Boolean(one?.activeRunnerMachineName)])
    expect(names).toEqual(Array.from({ length: 3 }, () => [!before, !before]))
  })

  test('turned on during the first look, a job that passed while another computer had them is not made up for', async () => {
    jest.setSystemTime(new Date(2026, 0, 14, 9, 30))
    window.localStorage.setItem('taskchute-plus.device-id', HERE.id)
    const { plugin } = await start({ [FILE]: text({ ...own(), activeRunnerMachineId: 'example-other' }) })
    const job = { id: 'job', name: 'job', on: true, problem: null, kind: 'look', days: [0, 1, 2, 3, 4, 5, 6], times: ['09:00'] }
    // This computer had them until yesterday.
    plugin.app.saveLocalStorage('taskchute-plus.bot-handled.v1', { 'example:job': { at: new Date(2026, 0, 13, 9, 0).getTime(), times: '0,1,2,3,4,5,6 09:00' } })
    const bots = new BotRunner(plugin, storeOf({ id: 'example', archived: false, jobs: [job], host: null }) as never)
    Object.defineProperty(bots, 'canRun', { get: () => bots.host === 'here' })
    const run = jest.spyOn(bots, 'run').mockResolvedValue()
    const load = plugin.loadData.bind(plugin)
    let pressed: Promise<void> | undefined
    plugin.loadData = () => {
      const read = load()
      pressed ??= bots.runHere()
      return read
    }
    const stop = bots.start()
    await wait(10)
    await pressed
    expect(bots.host).toBe('here')
    expect(run).not.toHaveBeenCalled()

    // The next time comes.
    jest.setSystemTime(new Date(2026, 0, 15, 9, 5))
    window.dispatchEvent(new Event('focus'))
    await wait(10)
    stop()
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('10. the license code is not in the copy', () => {
  const CODE = 'TEST-0000-CODE'

  test('a code an older version left in the settings goes to this device, and into no copy', async () => {
    const { disk, readable } = await start({ [FILE]: text({ ...own(), licenseCode: CODE }) })

    expect(readable(COPY)).toEqual(own())
    expect([...disk.files.values()].join()).not.toContain(CODE)
    expect(window.localStorage.getItem('taskchute-plus.license-code')).toContain(CODE)
  })

  test('where this device cannot keep the code, it stays in the file alone', async () => {
    const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError') })
    try {
      const { plugin, disk, readable } = await start({ [FILE]: text({ ...own(), licenseCode: CODE }) })
      await change(plugin, 20)
      expect(readable(FILE)?.licenseCode).toBe(CODE)
      expect(versionIn(disk.files, COPY)).toBe(20)
      expect(disk.files.get(COPY)).not.toContain(CODE)
    } finally {
      setItem.mockRestore()
    }
  })

  test('settings that came back leave the license of this device as it is', async () => {
    const now = Math.floor(Date.now() / 1000)
    const deviceId = 'example-device'
    const token = signTestToken({ deviceId, issuedAt: now - 60, expiresAt: now + 7 * 24 * 60 * 60 })
    window.localStorage.setItem('taskchute-plus.license-code', JSON.stringify({ code: CODE }))
    window.localStorage.setItem('taskchute-plus.license-device-state', JSON.stringify({ deviceId, token }))
    const { plugin } = await start({ [FILE]: '', [COPY]: text(own()) })

    expect(plugin.settings.customSections).toHaveLength(3)
    expect(plugin.licenseManager?.isActive()).toBe(true)
    expect(plugin.licenseManager?.getStoredCode()).toBe(CODE)
  })

  test('without a license on this device the settings come back all the same, and the AI stays off', async () => {
    const { plugin } = await start({ [FILE]: '', [COPY]: text(own()) })

    expect(plugin.licenseManager?.isActive()).toBe(false)
    expect(plugin.settings.aiTaskEnabled).toBe(true)
    expect(plugin.aiTaskManager).toBeUndefined()
  })
})

test('11. the copy has every setting but the license code', async () => {
  const everything = { ...own('folder'), licenseCode: 'TEST-0000-CODE' }
  const { readable } = await start({ [FILE]: text(everything) }, 'folder')

  const missing = Object.keys(everything).filter((key) => !(key in (readable(COPY) ?? {})))
  expect(missing).toEqual(['licenseCode'])
})

test('12. the copy is beside the file, also where the configuration folder has another name', async () => {
  const dir = '.config-example/plugins/taskchute-plus'
  const { plugin, disk } = await start({ [`${dir}/data.json`]: '', [`${dir}/data-backup.json`]: text(own()) }, 'root', dir)
  await change(plugin, 20)

  expect(settingsOf(plugin)).toMatchObject({ customSections: own().customSections })
  expect([...disk.files.keys()].sort()).toEqual([`${dir}/data-backup.json`, `${dir}/data.json`])
  expect(versionIn(disk.files, `${dir}/data-backup.json`)).toBe(20)
})
