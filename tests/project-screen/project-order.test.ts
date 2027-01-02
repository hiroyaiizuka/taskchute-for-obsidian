import { Component, Notice, TFile, TFolder } from 'obsidian'
import { ChatList, type ActiveChat } from '@/features/ai-task/ui/chat/ChatList'
import { FoldedProjects } from '@/features/ai-task/ui/chat/foldedProjects'
import { BotView } from '@/features/bot/ui/BotView'
import { projectMenuActions } from '@/features/project/projectMenuActions'
import { watchPinnedProjects } from '@/features/project/openProjects'
import { PathService } from '@/services/PathService'
import { projectCandidateSection } from '@/settings/sections/projectCandidate'
import type { SectionContext } from '@/settings/types'
import type { TaskChutePluginLike } from '@/types'
import * as confirmations from '@/ui/modals/ConfirmModal'

jest.mock('obsidian', () => ({
  ...jest.requireActual('obsidian'),
  ItemView: class extends jest.requireActual('obsidian').Component {
    containerEl = document.createElement('div')
    contentEl = this.containerEl.createDiv()
    app: unknown
    constructor(leaf: { app: unknown }) {
      super()
      this.app = leaf.app
    }
    registerInterval(id: number) {
      window.clearInterval(id)
    }
    registerEvent(ref: { off(): void }) {
      this.events.push(ref)
    }
    events: { off(): void }[] = []
    unload() {
      this.events.forEach((ref) => ref.off())
    }
  },
  SearchComponent: class {
    input: HTMLInputElement
    constructor(el: HTMLElement) {
      this.input = el.createEl('input')
    }
    setPlaceholder() {
      return this
    }
    onChange(cb: () => void) {
      this.input.addEventListener('input', cb)
      return this
    }
    getValue() {
      return this.input.value
    }
    setValue(value: string) {
      this.input.value = value
      return this
    }
  },
  Menu: jest.requireActual('@tests/support/obsidianMenu').FakeMenu,
}))

beforeAll(() => {
  Element.prototype.removeClasses ??= function (names) {
    this.classList.remove(...names)
  }
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})
beforeEach(() => {
  jest.useFakeTimers()
})
afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
  document.body.replaceChildren()
})

const path = (name: string) => 'Projects/' + name + '.md'
const short = (p: string) => p.slice('Projects/'.length, -3)

const orderKey = 'taskchute-plus.project-order.v1'
const localWrite = 'local:' + orderKey

interface FixtureOptions {
  deferStartupResolve?: boolean
  omitResolvedProperty?: boolean
  unresolvedSeedNames?: string[]
  seedNames?: string[]
  doneNames?: string[]
}

function fixture(
  saved: Record<string, string> = {},
  existing: string[] = [],
  pName = 'P',
  pinnedProjects: string[] = [],
  options: FixtureOptions = {},
) {
  const folder = Object.assign(new TFolder(), { path: 'Projects', children: [] as TFile[] })
  const raw = new Map<TFile, string>()
  const cache = new Map<TFile, { frontmatter?: Record<string, unknown> } | null>()
  const created = new Set<(file: TFile, old: string) => void>()
  const rename = new Set<(file: TFile, old: string) => void>()
  const deleted = new Set<(file: TFile) => void>()
  const metaChanged = new Set<(file: TFile) => void>()
  const metaResolved = new Set<() => void>()

  function add(
    name: string,
    text = '本文 ' + name,
    frontmatter: Record<string, unknown> | null = text.startsWith('---\nstatus: done\n---') ? { status: 'done' } : {},
  ) {
    const file = Object.assign(new TFile(), {
      basename: name,
      name: name + '.md',
      path: path(name),
      extension: 'md',
      parent: folder,
      stat: { ctime: 1, mtime: 1, size: text.length },
    })
    folder.children.push(file)
    raw.set(file, text)
    cache.set(file, frontmatter === null ? null : { frontmatter })
    for (const cb of created) cb(file, '')
    return file
  }

  let a!: TFile
  let b!: TFile
  let p!: TFile
  let quiet!: TFile
  let rightOnly!: TFile
  const talks: TFile[] = []

  if (options.seedNames) {
    const doneSet = new Set(options.doneNames ?? [])
    const unresolvedSet = new Set(options.unresolvedSeedNames ?? [])
    for (const name of options.seedNames) {
      const isDone = doneSet.has(name)
      const isUnresolved = unresolvedSet.has(name) || (options.deferStartupResolve && isDone)
      const file = add(
        name,
        isDone ? `---\nstatus: done\n---\n本文 ${name}` : `本文 ${name}`,
        isUnresolved ? null : isDone ? { status: 'done' } : {},
      )
      talks.push(file)
    }
  } else {
    const unresolvedSet = new Set(options.unresolvedSeedNames ?? [])
    const initialFm = (name: string, done = false) => (unresolvedSet.has(name) ? null : done ? { status: 'done' } : {})
    a = add('A', '本文 A', initialFm('A'))
    b = add('B', '本文 B', initialFm('B'))
    p = add(pName, '本文 ' + pName, initialFm(pName))
    quiet = add('Q', '本文 Q', initialFm('Q'))
    rightOnly = add('R', '---\nstatus: done\n---\n本文 R', initialFm('R', true))
    talks.push(a, b, p, rightOnly, ...existing.map((name) => add(name, '本文 ' + name, initialFm(name))))
  }

  const lookup = (target: string): TFile | null => {
    const found = folder.children.find((f) => f.path === target)
    return found instanceof TFile ? found : null
  }
  const local = new Map(Object.entries(saved))
  const writes: string[] = []
  const input = document.body.createEl('textarea')
  input.value = '編集中の本文'
  const settings = { pinnedProjects, defaultReminderMinutes: 5, projectTitlePrefix: '手元の接頭辞' }
  let disk = JSON.stringify({ ...settings, defaultReminderMinutes: 20, projectTitlePrefix: '保存済み接頭辞' })
  const fail = { local: false, settings: false }
  const noteWrite = jest.fn(() => {
    throw Error('unexpected note write')
  })
  let ready = false
  const layout: (() => void)[] = []
  const metadataCache: {
    resolved?: boolean
    getFileCache: (file: TFile) => { frontmatter?: Record<string, unknown> } | null
    on: (kind: string, cb: (file: TFile) => void) => { off: () => void }
    offref: (ref: { off?: () => void }) => void
  } = {
    ...(options.omitResolvedProperty ? {} : { resolved: !options.deferStartupResolve }),
    getFileCache: (file: TFile) => cache.get(file) ?? null,
    on(kind: string, cb: (file: TFile) => void) {
      if (kind === 'changed') {
        metaChanged.add(cb)
        return { off: () => metaChanged.delete(cb) }
      }
      if (kind === 'resolved') {
        const fn = cb as unknown as () => void
        metaResolved.add(fn)
        return { off: () => metaResolved.delete(fn) }
      }
      return { off: jest.fn() }
    },
    offref(ref: { off?: () => void }) {
      ref?.off?.()
    },
  }
  const app = {
    loadLocalStorage: (key: string) => JSON.parse(local.get(key) ?? 'null') as unknown,
    saveLocalStorage(key: string, value: unknown) {
      writes.push('local:' + key + (fail.local ? ':failed' : ''))
      if (fail.local) throw Error('local rejected')
      local.set(key, JSON.stringify(value))
    },
    vault: {
      getFileByPath: lookup,
      getAbstractFileByPath: (key: string) => (key === folder.path ? folder : lookup(key)),
      modify: noteWrite,
      process: noteWrite,
      delete: noteWrite,
      create: noteWrite,
      trash: noteWrite,
      on(kind: string, cb: (file: TFile, old: string) => void) {
        if (kind === 'rename') {
          rename.add(cb)
          return { off: () => rename.delete(cb) }
        }
        if (kind === 'create') {
          created.add(cb)
          return { off: () => created.delete(cb) }
        }
        if (kind === 'delete') {
          const fn = cb as unknown as (file: TFile) => void
          deleted.add(fn)
          return { off: () => deleted.delete(fn) }
        }
        return { off: () => undefined }
      },
    },
    fileManager: { processFrontMatter: noteWrite, trashFile: noteWrite },
    metadataCache,
    workspace: {
      onLayoutReady: (fn: () => void) => (ready ? fn() : layout.push(fn)),
      requestSaveLayout: jest.fn(),
      getLeavesOfType: () => [],
    },
  }
  const saveSettings = jest.fn(async () => {
    writes.push(fail.settings ? 'settings:failed' : 'settings')
    if (fail.settings) throw Error('settings rejected')
    disk = JSON.stringify(settings)
  })
  const plugin = Object.assign(new Component(), {
    app,
    settings,
    saveSettings,
    pathManager: { getProjectFolderPath: () => folder.path },
    licenseManager: { isActive: () => false },
  }) as unknown as TaskChutePluginLike & Component
  watchPinnedProjects(plugin)
  for (const file of [...folder.children].reverse()) for (const cb of created) cb(file, '')
  ready = true
  layout.forEach((fn) => fn())
  if (options.deferStartupResolve) {
    for (const file of [...folder.children].reverse()) for (const cb of created) cb(file, '')
  }
  const settle = () => Promise.allSettled(saveSettings.mock.results.map((call) => call.value as Promise<void>))

  function finishStartupResolve(skipNames: string[] = []) {
    const skip = new Set(skipNames)
    for (const name of options.doneNames ?? []) {
      if (skip.has(name)) continue
      const file = lookup(path(name))
      if (file) cache.set(file, { frontmatter: { status: 'done' } })
    }
    if ('resolved' in metadataCache) metadataCache.resolved = true
    for (const fn of [...metaResolved]) fn()
  }

  function resolveMetadata(file: TFile, frontmatter: Record<string, unknown>) {
    cache.set(file, { frontmatter })
    for (const cb of [...metaChanged]) cb(file)
  }

  function removeFile(file: TFile) {
    const idx = folder.children.indexOf(file)
    if (idx >= 0) folder.children.splice(idx, 1)
    raw.delete(file)
    cache.delete(file)
    const talkIdx = talks.indexOf(file)
    if (talkIdx >= 0) talks.splice(talkIdx, 1)
    for (const cb of [...deleted]) cb(file)
  }

  function renameP(sameFile = true) {
    const old = p.path
    let target = p
    if (!sameFile) {
      folder.children.splice(folder.children.indexOf(p), 1)
      raw.delete(p)
      cache.delete(p)
      target = Object.assign(new TFile(), { extension: 'md', parent: folder })
      folder.children.push(target)
      raw.set(target, '別の本文')
      cache.set(target, { frontmatter: {} })
      talks[talks.indexOf(p)] = target
    }
    Object.assign(target, { path: path('Z'), name: 'Z.md', basename: 'Z' })
    for (const cb of rename) cb(target, old)
    jest.advanceTimersByTime(300)
  }
  function renameRightOnly() {
    const old = rightOnly.path
    Object.assign(rightOnly, { path: path('S'), name: 'S.md', basename: 'S' })
    for (const cb of rename) cb(rightOnly, old)
    jest.advanceTimersByTime(300)
  }
  function renameFolder() {
    const old = p.path
    p.path = path('New/P')
    const dir = Object.assign(new TFolder(), { path: 'Projects/New', children: [p] })
    for (const cb of rename) cb(dir as unknown as TFile, 'Projects/Old')
    for (const cb of rename) cb(p, old)
    jest.advanceTimersByTime(300)
  }
  const texts = () => Object.fromEntries([...raw].map(([file, text]) => [file.path, text]))
  function replaceP() {
    folder.children.splice(folder.children.indexOf(p), 1)
    raw.delete(p)
    cache.delete(p)
    talks[talks.indexOf(p)] = add('P', '別の本文')
    jest.advanceTimersByTime(300)
  }
  return {
    a,
    b,
    p,
    quiet,
    talks,
    plugin,
    app,
    writes,
    input,
    settings,
    fail,
    noteWrite,
    lookup,
    add,
    finishStartupResolve,
    resolveMetadata,
    removeFile,
    renameP,
    renameFolder,
    replaceP,
    settle,
    texts,
    renameRightOnly,
    stored: () => JSON.parse(disk) as typeof settings,
    local: () => Object.fromEntries(local),
  }
}

type Fixture = ReturnType<typeof fixture>

async function open(f: Fixture) {
  const service = {
    store: { loaded: true, bots: [], waiting: () => 0, onChange: () => () => undefined },
    runner: { waitingCount: () => 0 },
    chats: { canOpen: false },
  }
  const view = new BotView({ app: f.app } as never, f.plugin, service as never, jest.fn())
  document.body.append(view.containerEl)
  await view.onOpen()
  const createIn = jest.fn()
  const list = new ChatList(document.body.createDiv(), {
    active: () =>
      f.talks.map((file, i): ActiveChat => ({
        project: file.path,
        runId: String(i),
        startedAt: i + 1,
        title: file.basename,
        state: 'idle',
        host: 'codex',
        snippet: '',
      })),
    projectMenu: projectMenuActions(f.plugin),
    folded: new FoldedProjects(f.plugin.app),
    projectName: String,
    goalName: String,
    history: () => undefined,
    known: () => new Map(),
    elsewhere: () => [],
    selected: () => ({}),
    openActive: jest.fn(),
    openPast: jest.fn(),
    openElsewhere: jest.fn(),
    close: jest.fn(),
    createIn,
    createForGoal: jest.fn(),
    chooseProject: jest.fn(),
  })
  list.render()
  function snapshot() {
    const rows = Array.from(view.contentEl.querySelectorAll<HTMLElement>('[data-project]'))
    const center = rows.map((el) => short(el.dataset.project!))
    const pinned = rows.filter((el) => el.dataset.pinned).map((el) => short(el.dataset.project!))
    const right = Array.from(list.el.querySelectorAll<HTMLElement>('[data-note]:not(.is-hidden)'), (el) =>
      short(el.dataset.note!),
    )
    expect(f.noteWrite).not.toHaveBeenCalled()
    expect(f.input.value).toBe('編集中の本文')
    return { center, right, pinned }
  }
  async function pin() {
    view.contentEl.querySelector<HTMLElement>('[data-project="Projects/P.md"] .bot-view__more')!.click()
    document.querySelector<HTMLElement>('.menu-item[data-icon="pin"]')!.click()
    await f.settle()
  }
  async function close() {
    list.destroy()
    list.el.remove()
    await view.onClose()
    view.unload()
    view.containerEl.remove()
  }
  type Side = 'center' | 'right'
  const handle = (side: Side, name: string) =>
    side === 'center'
      ? view.contentEl.querySelector<HTMLElement>(`[data-project="${path(name)}"] .bot-view__open`)!
      : list.el.querySelector<HTMLElement>(`[data-note="${path(name)}"]:not(.is-hidden) .ai-chat__group-head`)!
  function drag(side: Side, from: string, to: string) {
    const source = handle(side, from)
    const event = (type: string) => new Event(type, { bubbles: true, cancelable: true })
    if (source.dispatchEvent(event('dragstart'))) {
      const target = handle(side, to)
      if (!target.dispatchEvent(event('dragover'))) target.dispatchEvent(event('drop'))
    }
    source.dispatchEvent(event('dragend'))
  }
  function key(side: Side, name: string, keyName: string) {
    const target = handle(side, name)
    target.focus()
    target.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, altKey: true, bubbles: true, cancelable: true }))
  }
  function search(side: Side, query: string) {
    const input =
      side === 'center'
        ? view.contentEl.querySelector<HTMLInputElement>('.bot-view__search input')!
        : list.el.querySelector<HTMLInputElement>('.ai-chat__list-search input')!
    input.value = query
    input.dispatchEvent(new Event('input'))
    list.render()
  }
  return { snapshot, pin, close, list, view, handle, key, drag, search, createIn }
}

test('release: real menu and rename subscription save the whole in-memory settings', async () => {
  const f = fixture()
  const ui = await open(f)
  expect(ui.snapshot()).toEqual({ center: ['A', 'B', 'P', 'Q'], right: ['A', 'B', 'P', 'R'], pinned: [] })
  expect(f.writes).toEqual([])
  await ui.pin()
  expect(ui.snapshot()).toEqual({ center: ['P', 'A', 'B', 'Q'], right: ['P', 'A', 'B', 'R'], pinned: ['P'] })
  expect(f.stored().defaultReminderMinutes).toBe(5)
  f.renameP()
  await f.settle()
  ui.list.render()
  expect(ui.snapshot()).toEqual({ center: ['Z', 'A', 'B', 'Q'], right: ['Z', 'A', 'B', 'R'], pinned: ['Z'] })
  f.talks.push(f.add('P', '別の本文'))
  jest.advanceTimersByTime(300)
  ui.list.render()
  expect(ui.snapshot()).toEqual({ center: ['Z', 'P', 'A', 'B', 'Q'], right: ['Z', 'P', 'A', 'B', 'R'], pinned: ['Z'] })
  expect(f.texts()).toMatchObject({ [path('P')]: '別の本文', [path('Z')]: '本文 P' })
  ui.handle('right', 'P').querySelectorAll('button')[1].click()
  expect(ui.createIn).toHaveBeenCalledWith(path('P'))
  expect(f.writes).toEqual(['settings', 'settings', localWrite])
  expect(f.stored().pinnedProjects).toEqual([path('Z')])
  await ui.close()
})

test('probe: common rows follow command-center order', async () => {
  const f = fixture()
  const ui = await open(f)
  const { center, right } = ui.snapshot()
  await ui.close()
  expect(right.filter((n) => center.includes(n))).toEqual(center.filter((n) => right.includes(n)))
})

test('drag and keyboard from both lists preserve hidden slots, drafts, notes and disk settings', async () => {
  const f = fixture()
  const ui = await open(f)
  const texts = f.texts()
  const disk = f.stored()
  ui.snapshot()
  ui.drag('center', 'B', 'A')
  expect(ui.snapshot()).toEqual({ center: ['B', 'A', 'P', 'Q'], right: ['B', 'A', 'P', 'R'], pinned: [] })
  expect(f.writes).toEqual([localWrite])
  ui.drag('right', 'P', 'A')
  expect(ui.snapshot()).toEqual({ center: ['B', 'P', 'A', 'Q'], right: ['B', 'P', 'A', 'R'], pinned: [] })
  expect(f.writes).toEqual([localWrite, localWrite])
  ui.key('center', 'Q', 'ArrowUp')
  expect(ui.snapshot()).toEqual({ center: ['B', 'P', 'Q', 'A'], right: ['B', 'P', 'A', 'R'], pinned: [] })
  expect(document.activeElement).toBe(ui.handle('center', 'Q'))
  ui.key('right', 'A', 'ArrowUp')
  const moved = { center: ['B', 'A', 'Q', 'P'], right: ['B', 'A', 'P', 'R'], pinned: [] }
  expect(ui.snapshot()).toEqual(moved)
  expect(document.activeElement).toBe(ui.handle('right', 'A'))
  expect(f.writes).toEqual(Array(4).fill(localWrite))
  expect(f.stored()).toEqual(disk)
  expect(f.stored().defaultReminderMinutes).toBe(20)
  expect(f.texts()).toEqual(texts)
  await ui.close()
  const reopened = await open(f)
  expect(reopened.snapshot()).toEqual(moved)
  expect(f.writes).toHaveLength(4)
  await reopened.close()
  const restored = fixture(f.local())
  const cold = await open(restored)
  expect(cold.snapshot()).toEqual(moved)
  expect(restored.writes).toEqual([])
  await cold.close()
})

test('search disables moves and rejected local save leaves both lists unchanged', async () => {
  const f = fixture()
  const ui = await open(f)
  ui.drag('center', 'A', 'B')
  const before = ui.snapshot()
  const local = f.local()
  const texts = f.texts()
  const disk = f.stored()
  for (const side of ['center', 'right'] as const) {
    ui.search(side, 'A')
    expect(ui.snapshot()[side]).toEqual(['A'])
    expect(ui.handle(side, 'A').dispatchEvent(new Event('dragstart', { cancelable: true }))).toBe(false)
    ui.key(side, 'A', 'ArrowUp')
    ui.search(side, '')
  }
  expect(f.writes).toEqual([localWrite])
  f.fail.local = true
  ui.drag('right', 'P', 'B')
  expect(ui.snapshot()).toEqual(before)
  expect(f.writes).toEqual([localWrite, localWrite + ':failed'])
  expect(f.local()).toEqual(local)
  expect(f.stored()).toEqual(disk)
  expect(f.texts()).toEqual(texts)
  await ui.close()
})

test('a replaced file at the same path retains its slot but not the previous pin', async () => {
  const f = fixture()
  f.settings.pinnedProjects = [path('P')]
  const ui = await open(f)
  expect(ui.snapshot().center).toEqual(['P', 'A', 'B', 'Q'])
  f.replaceP()
  ui.list.render()
  expect(ui.snapshot()).toEqual({ center: ['A', 'B', 'P', 'Q'], right: ['A', 'B', 'P', 'R'], pinned: [] })
  expect(f.writes).toEqual([])
  await ui.close()
})

test('an unreadable order is not overwritten', async () => {
  const damaged = { [orderKey]: '{' }
  const f = fixture(damaged)
  const ui = await open(f)
  const before = ui.snapshot()
  ui.key('center', 'A', 'ArrowDown')
  expect(ui.snapshot()).toEqual(before)
  expect(f.writes).toEqual([])
  expect(f.local()).toEqual(damaged)
  await ui.close()
})

test('a reserved destination holds order but the confirmed pin follows the file through reload', async () => {
  const f = fixture({ [orderKey]: JSON.stringify(['A', 'P', 'B', 'Z', 'Q', 'R'].map(path)) })
  const ui = await open(f)
  await ui.pin()
  ui.snapshot()
  f.renameP()
  await f.settle()
  ui.list.render()
  const renamed = ui.snapshot()
  ui.key('right', 'Z', 'ArrowUp')
  ui.drag('center', 'B', 'A')
  const moved = ui.snapshot()
  await ui.close()
  const next = fixture(f.local(), ['Z'])
  next.settings.pinnedProjects = f.stored().pinnedProjects
  const reopened = await open(next)
  const reused = reopened.snapshot()
  await reopened.close()
  expect(renamed).toEqual({ center: ['Z', 'A', 'B', 'Q'], right: ['Z', 'A', 'B', 'R'], pinned: ['Z'] })
  expect(moved).toEqual({ center: ['Z', 'B', 'A', 'Q'], right: ['Z', 'B', 'A', 'R'], pinned: ['Z'] })
  expect(f.stored().pinnedProjects).toEqual([path('Z')])
  expect(reused.pinned).toEqual(['Z'])
  expect(reused.right).toEqual(['Z', 'B', 'P', 'A', 'R'])
  expect(next.writes).toEqual([])
  expect(f.local()[orderKey]).toBe(JSON.stringify(['B', 'P', 'A', 'Z', 'Q', 'R'].map(path)))
  expect(f.writes).toEqual(['settings', 'settings', localWrite])
  expect(f.texts()[path('Z')]).toBe('本文 P')
})

test('folder then child rename keeps both pins movable and writes once per change', async () => {
  const f = fixture({ [orderKey]: JSON.stringify(['A', 'Old/P', 'B', 'Q', 'R'].map(path)) }, [], 'Old/P')
  f.settings.pinnedProjects = [path('A'), f.p.path]
  const ui = await open(f)
  ui.snapshot()
  f.renameFolder()
  await f.settle()
  ui.list.render()
  const renamed = ui.snapshot()
  ui.key('center', 'New/P', 'ArrowUp')
  const moved = ui.snapshot()
  expect(renamed.pinned).toEqual(['A', 'New/P'])
  expect(moved).toEqual({ center: ['New/P', 'A', 'B', 'Q'], right: ['New/P', 'A', 'B', 'R'], pinned: ['New/P', 'A'] })
  expect(f.stored().pinnedProjects).toEqual([path('A'), path('New/P')])
  expect(f.writes).toEqual([localWrite, 'settings', localWrite])
  await ui.close()
})

test('renaming a pinned completed project keeps its right-only slot and allows moving it', async () => {
  const f = fixture({ [orderKey]: JSON.stringify(['B', 'A', 'Q', 'R', 'P'].map(path)) }, [], 'P', ['A', 'R'].map(path))
  const ui = await open(f)
  const center = ['A', 'B', 'Q', 'P']
  expect(ui.snapshot()).toEqual({ center, right: ['A', 'R', 'B', 'P'], pinned: ['A'] })
  expect(f.writes).toEqual([])
  const body = f.texts()[path('R')]
  f.renameRightOnly()
  await f.settle()
  ui.list.render()
  const renamed = ui.snapshot()
  const afterRename = f.local()[orderKey]
  ui.key('right', 'S', 'ArrowUp')
  const moved = ui.snapshot()
  await ui.close()
  expect(f.stored().pinnedProjects).toEqual(['A', 'S'].map(path))
  expect(renamed).toEqual({ center, right: ['A', 'S', 'B', 'P'], pinned: ['A'] })
  expect(afterRename).toBe(JSON.stringify(['B', 'A', 'Q', 'S', 'P'].map(path)))
  expect(moved).toEqual({ center, right: ['S', 'A', 'B', 'P'], pinned: ['A'] })
  expect(f.local()[orderKey]).toBe(JSON.stringify(['B', 'S', 'Q', 'A', 'P'].map(path)))
  expect(f.writes).toEqual([localWrite, 'settings', localWrite])
  expect(f.texts()[path('S')]).toBe(body)
  expect(f.texts()[path('R')]).toBeUndefined()
})

test('a different file in a rename notification cannot take the pin', async () => {
  const f = fixture()
  const ui = await open(f)
  await ui.pin()
  f.renameP(false)
  ui.list.render()
  expect(ui.snapshot().pinned).toEqual([])
  expect(f.stored().pinnedProjects).not.toContain(path('Z'))
  expect(f.writes.filter((w) => w === 'settings')).toHaveLength(1)
  await ui.close()
})

test('creation before the first move survives reload without writing for startup enumeration', async () => {
  const f = fixture()
  f.settings.pinnedProjects = [path('P')]
  const ui = await open(f)
  expect(ui.snapshot().center).toEqual(['P', 'A', 'B', 'Q'])
  expect(f.writes).toEqual([])
  f.talks.push(f.add('Z'))
  jest.advanceTimersByTime(300)
  ui.list.render()
  const made = ui.snapshot()
  await ui.close()
  const next = fixture(f.local(), ['Z'])
  next.settings.pinnedProjects = [path('P')]
  const reopened = await open(next)
  const restored = reopened.snapshot()
  await reopened.close()
  expect(made).toEqual({ center: ['P', 'Z', 'A', 'B', 'Q'], right: ['P', 'Z', 'A', 'B', 'R'], pinned: ['P'] })
  expect(restored).toEqual(made)
  expect(f.writes).toEqual([localWrite])
  expect(next.writes).toEqual([])
  expect(f.stored().defaultReminderMinutes).toBe(20)
})

test('startup batch arrival with existing [B, A] order appends unrecorded C, excludes Done, and writes zero times', async () => {
  const f = fixture(
    { [orderKey]: JSON.stringify(['B', 'A'].map(path)) },
    [],
    'P',
    [],
    { deferStartupResolve: true, seedNames: ['A', 'B', 'C', 'Done'], doneNames: ['Done'] },
  )
  const ui = await open(f)
  f.finishStartupResolve()
  expect(ui.snapshot()).toEqual({
    center: ['B', 'A', 'C'],
    right: ['B', 'A', 'C', 'Done'],
    pinned: [],
  })
  expect(f.writes).toEqual([])
  await ui.close()
})

test('post-ready create with initially null metadata cache ignores done, instructions, and deleted files, and places only todo under pins in both lists', async () => {
  const f = fixture()
  f.settings.pinnedProjects = [path('P')]
  const ui = await open(f)
  expect(ui.snapshot()).toEqual({ center: ['P', 'A', 'B', 'Q'], right: ['P', 'A', 'B', 'R'], pinned: ['P'] })
  expect(f.writes).toEqual([])

  const doneNote = f.add('DoneNote', '---\nstatus: done\n---\n本文 DoneNote', null)
  const doneChat = f.add('DoneChat', '---\nstatus: completed\n---\n本文 DoneChat', null)
  f.talks.push(doneChat)
  const inst = f.add('Inst', '---\ntaskchute_kind: project-instructions\n---\n指示', null)
  const vanished = f.add('Vanished', '---\nstatus: todo\n---\n消える', null)

  jest.advanceTimersByTime(300)
  ui.list.render()
  expect(f.writes).toEqual([])

  f.removeFile(vanished)
  f.resolveMetadata(vanished, { status: 'todo' })
  f.resolveMetadata(doneNote, { status: 'done' })
  f.resolveMetadata(doneChat, { status: 'completed' })
  f.resolveMetadata(inst, { taskchute_kind: 'project-instructions' })
  jest.advanceTimersByTime(300)
  ui.list.render()

  expect(f.writes).toEqual([])
  expect(f.local()).toEqual({})
  expect(ui.snapshot()).toEqual({
    center: ['P', 'A', 'B', 'Q'],
    right: ['P', 'A', 'B', 'R', 'DoneChat'],
    pinned: ['P'],
  })

  const todoNew = f.add('TodoNew', '---\nstatus: todo\n---\n本文 TodoNew', null)
  f.talks.push(todoNew)
  expect(f.writes).toEqual([])

  f.resolveMetadata(todoNew, { status: 'todo' })
  expect(f.writes).toEqual([localWrite])
  expect(ui.snapshot()).toEqual({
    center: ['P', 'TodoNew', 'A', 'B', 'Q'],
    right: ['P', 'TodoNew', 'A', 'B', 'R', 'DoneChat'],
    pinned: ['P'],
  })
  const savedPaths = JSON.parse(f.local()[orderKey]) as string[]
  expect(savedPaths[0]).toBe(path('TodoNew'))
  expect(savedPaths).not.toContain(path('DoneNote'))
  expect(savedPaths).not.toContain(path('Inst'))
  expect(savedPaths).not.toContain(path('Vanished'))
  await ui.close()
})

test('reordering still saves after a right-only completed project extends a loaded or saved order with no fresh open projects', async () => {
  jest.mocked(Notice).mockClear()
  const f = fixture({ [orderKey]: JSON.stringify(['A', 'B', 'P', 'Q'].map(path)) })
  const ui = await open(f)
  expect(ui.snapshot()).toEqual({ center: ['A', 'B', 'P', 'Q'], right: ['A', 'B', 'P', 'R'], pinned: [] })
  expect(f.writes).toEqual([])

  ui.drag('center', 'B', 'A')
  expect(Notice).not.toHaveBeenCalled()
  expect(ui.snapshot()).toEqual({ center: ['B', 'A', 'P', 'Q'], right: ['B', 'A', 'P', 'R'], pinned: [] })
  expect(f.writes).toEqual([localWrite])
  expect(JSON.parse(f.local()[orderKey])).toEqual(['B', 'A', 'P', 'Q', 'R'].map(path))

  const r2 = f.add('R2', '---\nstatus: done\n---\n本文 R2')
  f.talks.push(r2)
  ui.list.render()
  ui.drag('right', 'P', 'A')
  expect(Notice).not.toHaveBeenCalled()
  expect(ui.snapshot()).toEqual({ center: ['B', 'P', 'A', 'Q'], right: ['B', 'P', 'A', 'R', 'R2'], pinned: [] })
  expect(f.writes).toEqual([localWrite, localWrite])
  expect(JSON.parse(f.local()[orderKey])).toEqual(['B', 'P', 'A', 'Q', 'R', 'R2'].map(path))
  await ui.close()
})

test('startup without metadataCache.resolved waits for per-file getFileCache via changed events before finalizing order', async () => {
  const f = fixture(
    { [orderKey]: JSON.stringify(['B', 'A'].map(path)) },
    [],
    'P',
    [],
    {
      omitResolvedProperty: true,
      seedNames: ['A', 'B', 'C', 'Done', 'Inst'],
      doneNames: ['Done'],
      unresolvedSeedNames: ['C', 'Done', 'Inst'],
    },
  )
  expect('resolved' in f.app.metadataCache).toBe(false)
  f.talks.pop()
  const ui = await open(f)
  expect(f.writes).toEqual([])

  f.resolveMetadata(f.lookup(path('Done'))!, { status: 'done' })
  f.resolveMetadata(f.lookup(path('Inst'))!, { taskchute_kind: 'project-instructions' })
  expect(f.writes).toEqual([])

  f.resolveMetadata(f.lookup(path('C'))!, { status: 'todo' })
  jest.advanceTimersByTime(300)
  expect(ui.snapshot()).toEqual({
    center: ['B', 'A', 'C'],
    right: ['B', 'A', 'C', 'Done'],
    pinned: [],
  })
  expect(f.writes).toEqual([])

  f.talks.push(f.add('After'))
  ui.list.render()
  expect(f.writes).toEqual([localWrite])
  expect(ui.snapshot()).toEqual({
    center: ['After', 'B', 'A', 'C'],
    right: ['After', 'B', 'A', 'C', 'Done'],
    pinned: [],
  })
  await ui.close()
})

test('renaming a pinned project before startup metadata resolution finishes preserves the pin', async () => {
  const f = fixture({}, [], 'P', [path('P')], {
    omitResolvedProperty: true,
    unresolvedSeedNames: ['R'],
  })
  f.renameP(true)
  await f.settle()
  expect(f.settings.pinnedProjects).toEqual([path('Z')])
  expect(f.stored().pinnedProjects).toEqual([path('Z')])

  const ui = await open(f)
  f.resolveMetadata(f.lookup(path('R'))!, { status: 'done' })
  jest.advanceTimersByTime(300)
  expect(ui.snapshot()).toEqual({
    center: ['Z', 'A', 'B', 'Q'],
    right: ['Z', 'A', 'B', 'R'],
    pinned: ['Z'],
  })
  expect(f.writes).toEqual(['settings'])
  await ui.close()
})

test('drag survives a mid-drag list redraw and dragover refuses crossing the pin boundary', async () => {
  const f = fixture({}, [], 'P', [path('P')])
  const ui = await open(f)
  expect(ui.snapshot()).toEqual({ center: ['P', 'A', 'B', 'Q'], right: ['P', 'A', 'B', 'R'], pinned: ['P'] })

  for (const side of ['center', 'right'] as const) {
    const unpinned = ui.handle(side, 'B')
    const pinnedTarget = ui.handle(side, 'P')
    const unpinnedTarget = ui.handle(side, 'A')
    expect(unpinned.dispatchEvent(new Event('dragstart', { bubbles: true, cancelable: true }))).toBe(true)

    const overPinned = new Event('dragover', { bubbles: true, cancelable: true })
    pinnedTarget.dispatchEvent(overPinned)
    expect(overPinned.defaultPrevented).toBe(false)

    const overUnpinned = new Event('dragover', { bubbles: true, cancelable: true })
    unpinnedTarget.dispatchEvent(overUnpinned)
    expect(overUnpinned.defaultPrevented).toBe(true)

    unpinned.dispatchEvent(new Event('dragend', { bubbles: true, cancelable: true }))
  }
  expect(f.writes).toEqual([])

  const detachedSource = ui.handle('center', 'B')
  expect(detachedSource.dispatchEvent(new Event('dragstart', { bubbles: true, cancelable: true }))).toBe(true)

  ui.view.onAiTaskSettingsChanged()
  expect(detachedSource.isConnected).toBe(false)

  const freshTarget = ui.handle('center', 'A')
  expect(freshTarget.isConnected).toBe(true)
  const overFresh = new Event('dragover', { bubbles: true, cancelable: true })
  freshTarget.dispatchEvent(overFresh)
  expect(overFresh.defaultPrevented).toBe(true)
  freshTarget.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }))
  detachedSource.dispatchEvent(new Event('dragend', { bubbles: true, cancelable: true }))

  expect(ui.snapshot()).toEqual({
    center: ['P', 'B', 'A', 'Q'],
    right: ['P', 'B', 'A', 'R'],
    pinned: ['P'],
  })
  expect(f.writes).toEqual([localWrite])
  await ui.close()
})

test('startup resolved event unblocks reordering despite an uncacheable note and pin menu stays available during startup indexing except for held or replaced files', async () => {
  const f = fixture({}, [], 'P', [], {
    omitResolvedProperty: true,
    unresolvedSeedNames: ['Broken'],
    seedNames: ['A', 'B', 'Broken', 'P'],
  })
  const ui = await open(f)

  const menuTitles = (name: string) => {
    document.querySelectorAll('.menu').forEach((el) => el.remove())
    ui.view.contentEl.querySelector<HTMLElement>(`[data-project="${path(name)}"] .bot-view__more`)!.click()
    return Array.from(document.querySelectorAll('.menu .menu-item-title'), (el) => el.textContent)
  }

  expect(menuTitles('A')).toContain('Pin')

  f.finishStartupResolve(['Broken'])
  expect(f.app.metadataCache.getFileCache(f.lookup(path('Broken'))!)).toBeNull()

  ui.drag('center', 'B', 'A')
  expect(ui.snapshot().center).toEqual(['B', 'A', 'P', 'Broken'])
  expect(f.writes).toEqual([localWrite])
  expect(JSON.parse(f.local()[orderKey])).toEqual(['B', 'A', 'P'].map(path))
  await ui.close()

  const f2 = fixture({ [orderKey]: JSON.stringify(['A', 'P', 'B', 'Z', 'Q', 'R'].map(path)) })
  const ui2 = await open(f2)
  const titlesFor = (name: string) => {
    document.querySelectorAll('.menu').forEach((el) => el.remove())
    ui2.view.contentEl.querySelector<HTMLElement>(`[data-project="${path(name)}"] .bot-view__more`)!.click()
    return Array.from(document.querySelectorAll('.menu .menu-item-title'), (el) => el.textContent)
  }
  f2.renameP(true)
  expect(titlesFor('Z')).not.toContain('Pin')
  await ui2.close()

  const f3 = fixture({}, [], 'P', [path('P')])
  const ui3 = await open(f3)
  f3.replaceP()
  ui3.list.render()
  document.querySelectorAll('.menu').forEach((el) => el.remove())
  ui3.view.contentEl.querySelector<HTMLElement>(`[data-project="${path('P')}"] .bot-view__more`)!.click()
  const replacedTitles = Array.from(document.querySelectorAll('.menu .menu-item-title'), (el) => el.textContent)
  expect(replacedTitles).not.toContain('Pin')
  expect(replacedTitles).not.toContain('Unpin')
  await ui3.close()
})

test('ignores external dataTransfer drops after a detached drag source misses its row dragend and clears state on document dragend', async () => {
  const f = fixture()
  const ui = await open(f)
  const detached = ui.handle('center', 'B')
  expect(detached.dispatchEvent(new Event('dragstart', { bubbles: true, cancelable: true }))).toBe(true)

  ui.view.onAiTaskSettingsChanged()
  expect(detached.isConnected).toBe(false)

  const target = ui.handle('center', 'A')
  const foreignOver = Object.assign(new Event('dragover', { bubbles: true, cancelable: true }), {
    dataTransfer: { types: ['Files'] },
  })
  target.dispatchEvent(foreignOver)
  expect(foreignOver.defaultPrevented).toBe(false)

  const foreignDrop = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), {
    dataTransfer: { types: ['Files'] },
  })
  target.dispatchEvent(foreignDrop)
  expect(foreignDrop.defaultPrevented).toBe(false)
  expect(ui.snapshot().center).toEqual(['A', 'B', 'P', 'Q'])
  expect(f.writes).toEqual([])

  document.dispatchEvent(new Event('dragend', { bubbles: true }))
  const staleOver = new Event('dragover', { bubbles: true, cancelable: true })
  target.dispatchEvent(staleOver)
  expect(staleOver.defaultPrevented).toBe(false)
  await ui.close()
})

const conflictVault =
  (savedOrder?: string[], withSingularConflict = true, initialPins: string[] = []) => {
    const mkFolder = (p: string, parent?: TFolder): TFolder =>
      Object.assign(Object.create(TFolder.prototype) as TFolder, { path: p, parent, children: [] as (TFolder | TFile)[] })
    const group = mkFolder('TaskChute')
    const singular = mkFolder('TaskChute/Project', group)
    const plural = mkFolder('TaskChute/Projects', group)
    const work = mkFolder('Work')
    group.children.push(...(withSingularConflict ? [singular, plural] : [plural]))
    const files = new Map<string, TFile>()
    const created = new Set<(file: TFile) => void>()

    const makeFile = (dir: TFolder, name: string) => {
      const full = `${dir.path}/${name}.md`
      const file = Object.assign(Object.create(TFile.prototype) as TFile, {
        basename: name,
        name: `${name}.md`,
        path: full,
        extension: 'md',
        parent: dir,
        stat: { ctime: 1, mtime: 1, size: 10 },
      })
      dir.children.push(file)
      files.set(full, file)
      for (const cb of created) cb(file)
      return file
    }

    const legacy = withSingularConflict ? makeFile(singular, 'Legacy') : null
    const alpha = makeFile(plural, 'Alpha')
    const beta = makeFile(plural, 'Beta')
    const zeta = makeFile(plural, 'Zeta')

    const local = new Map<string, string>()
    if (savedOrder) local.set(orderKey, JSON.stringify(savedOrder))
    const localWrites: string[] = []
    let layoutReady = false
    const layoutCbs: (() => void)[] = []

    const app = {
      loadLocalStorage: (k: string) => JSON.parse(local.get(k) ?? 'null') as unknown,
      saveLocalStorage(k: string, value: unknown) {
        localWrites.push(k)
        local.set(k, JSON.stringify(value))
      },
      vault: {
        getFileByPath: (p: string) => files.get(p) ?? null,
        getAbstractFileByPath: (p: string) => {
          if (p === group.path) return group
          if (withSingularConflict && p === singular.path) return singular
          if (p === plural.path) return plural
          if (p === work.path) return work
          return files.get(p) ?? null
        },
        adapter: {
          list: async (p: string) => ({
            files:
              withSingularConflict && legacy && p === singular.path
                ? [legacy.path]
                : p === plural.path
                  ? [alpha.path, beta.path, zeta.path]
                  : [],
            folders: [],
          }),
        },
        on(kind: string, cb: (file: TFile) => void) {
          if (kind === 'create') {
            created.add(cb)
            return { off: () => created.delete(cb) }
          }
          return { off: () => undefined }
        },
      },
      metadataCache: {
        resolved: true,
        getFileCache: () => ({ frontmatter: { status: 'todo' } }),
        on: () => ({ off: () => undefined }),
        offref: () => undefined,
      },
      workspace: {
        get layoutReady() {
          return layoutReady
        },
        onLayoutReady: (fn: () => void) => (layoutReady ? fn() : layoutCbs.push(fn)),
        requestSaveLayout: jest.fn(),
        getLeavesOfType: () => [],
      },
    }

    const settings: { pinnedProjects: string[]; folderNames?: Record<string, string> } = {
      pinnedProjects: [...initialPins],
    }
    const saveSettings = jest.fn(async () => undefined)
    const cleanups: (() => void)[] = []
    const plugin = Object.assign(new Component(), {
      app,
      settings,
      saveSettings,
      licenseManager: { isActive: () => false },
      register(cb: () => void) {
        cleanups.push(cb)
      },
      unload() {
        while (cleanups.length > 0) cleanups.pop()?.()
      },
    }) as unknown as TaskChutePluginLike & SectionContext['plugin']
    const pathManager = new PathService(plugin)
    let activeVerified = 0
    let activeChosen = 0
    const origOnVerified = pathManager.onFolderVerified.bind(pathManager)
    const origOnChosen = pathManager.onFolderChosen.bind(pathManager)
    jest.spyOn(pathManager, 'onFolderVerified').mockImplementation((listener) => {
      activeVerified += 1
      const off = origOnVerified(listener)
      return () => {
        activeVerified -= 1
        off()
      }
    })
    jest.spyOn(pathManager, 'onFolderChosen').mockImplementation((listener) => {
      activeChosen += 1
      const off = origOnChosen(listener)
      return () => {
        activeChosen -= 1
        off()
      }
    })
    plugin.pathManager = pathManager

    watchPinnedProjects(plugin)
    layoutReady = true
    layoutCbs.forEach((fn) => fn())

    const service = {
      store: { loaded: true, bots: [], waiting: () => 0, onChange: () => () => undefined },
      runner: { waitingCount: () => 0 },
      chats: { canOpen: false },
    }
    const view = new BotView({ app } as never, plugin, service as never, jest.fn())
    document.body.append(view.containerEl)

    const chatEntries: ActiveChat[] = [
      ...(legacy
        ? [{ project: legacy.path, runId: '1', startedAt: 10, title: 'Legacy', state: 'idle' as const, host: 'codex' as const, snippet: '' }]
        : []),
      { project: zeta.path, runId: '2', startedAt: 30, title: 'Zeta', state: 'idle', host: 'codex', snippet: '' },
      { project: alpha.path, runId: '3', startedAt: 20, title: 'Alpha', state: 'idle', host: 'codex', snippet: '' },
    ]
    const list = new ChatList(document.body.createDiv(), {
      active: () => chatEntries,
      projectMenu: projectMenuActions(plugin),
      folded: new FoldedProjects(plugin.app),
      projectName: String,
      goalName: String,
      history: () => undefined,
      known: () => new Map(),
      elsewhere: () => [],
      selected: () => ({}),
      openActive: jest.fn(),
      openPast: jest.fn(),
      openElsewhere: jest.fn(),
      close: jest.fn(),
      createIn: jest.fn(),
      createForGoal: jest.fn(),
      chooseProject: jest.fn(),
    })

    const centerPaths = () => Array.from(view.contentEl.querySelectorAll<HTMLElement>('[data-project]'), (el) => el.dataset.project!)
    const rightPaths = () => Array.from(list.el.querySelectorAll<HTMLElement>('[data-note]:not(.is-hidden)'), (el) => el.dataset.note!)
    const close = async () => {
      list.destroy()
      list.el.remove()
      await view.onClose()
      view.unload()
      view.containerEl.remove()
      plugin.unload()
      pathManager.dispose()
    }

    return {
      app,
      plugin,
      settings,
      saveSettings,
      pathManager,
      view,
      list,
      plural,
      work,
      makeFile,
      chatEntries,
      local,
      localWrites,
      centerPaths,
      rightPaths,
      listenerCounts: () => ({ verified: activeVerified, chosen: activeChosen }),
      close,
    }
  }

test('Project files location enables reordering without a note change during a folder conflict', async () => {
  const legacy = 'TaskChute/Project/Legacy.md'
  const other = 'TaskChute/Projects/Zeta.md'
  const saved = [legacy, 'Work/B.md', other, 'Work/A.md']
  const v = conflictVault(saved, true, [legacy])
  v.makeFile(v.work, 'A')
  v.makeFile(v.work, 'B')
  await v.view.onOpen()
  v.list.render()
  expect(v.pathManager.getProjectFolderPath()).toBeNull()
  expect(v.centerPaths()).toEqual([])

  await projectCandidateSection.handlers!.projectsFolder.write('Work', {
    app: v.plugin.app,
    plugin: v.plugin,
    update: jest.fn(),
    refreshDomState: jest.fn(),
  })
  expect(v.pathManager.getProjectFolderPath()).toBe('Work')
  expect(v.localWrites).toEqual([])
  expect(v.centerPaths()).toEqual(['Work/B.md', 'Work/A.md'])

  const button = v.view.contentEl.querySelector<HTMLElement>('[data-project="Work/A.md"] .bot-view__open')!
  button.focus()
  button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }))
  expect(v.centerPaths()).toEqual(['Work/A.md', 'Work/B.md'])
  expect(v.localWrites).toEqual([orderKey])
  expect(JSON.parse(v.local.get(orderKey)!)).toEqual([legacy, 'Work/A.md', other, 'Work/B.md'])
  expect(v.settings.pinnedProjects).toEqual([legacy])
  expect(v.saveSettings).toHaveBeenCalledTimes(1)
  await v.close()
})

test('conflicting TaskChute/Project and TaskChute/Projects keep saved order untouched while undecided and redraw sorted upon folder choice', async () => {
  const v1 = conflictVault()
  await v1.view.onOpen()
  v1.list.render()
  await v1.pathManager.verifyGroupFolderPath('project')

  expect(v1.pathManager.getProjectFolderPath()).toBeNull()
  expect(v1.centerPaths()).toEqual([])
  expect(v1.localWrites).toEqual([])

  const zetaHead = v1.list.el.querySelector<HTMLElement>('[data-note="TaskChute/Projects/Zeta.md"] .ai-chat__group-head')!
  zetaHead.focus()
  zetaHead.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }))
  expect(v1.localWrites).toEqual([])
  expect(v1.local.has(orderKey)).toBe(false)

  await v1.pathManager.chooseFolderName('project', 'Projects')
  expect(v1.pathManager.getProjectFolderPath()).toBe('TaskChute/Projects')
  expect(v1.localWrites).toEqual([])
  expect(v1.centerPaths()).toEqual([
    'TaskChute/Projects/Alpha.md',
    'TaskChute/Projects/Beta.md',
    'TaskChute/Projects/Zeta.md',
  ])
  expect(v1.rightPaths().filter((p) => p.startsWith('TaskChute/Projects/'))).toEqual([
    'TaskChute/Projects/Alpha.md',
    'TaskChute/Projects/Zeta.md',
  ])
  expect(v1.list.el.querySelector('[data-note="TaskChute/Projects/Alpha.md"] [aria-haspopup="menu"]')).not.toBeNull()
  expect(v1.list.el.querySelector('[data-note="TaskChute/Project/Legacy.md"] [aria-haspopup="menu"]')).toBeNull()

  const betaBtn = v1.view.contentEl.querySelector<HTMLElement>('[data-project="TaskChute/Projects/Beta.md"] .bot-view__open')!
  betaBtn.focus()
  betaBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }))
  expect(v1.localWrites).toEqual([orderKey])
  expect(JSON.parse(v1.local.get(orderKey)!)).toEqual([
    'TaskChute/Projects/Beta.md',
    'TaskChute/Projects/Alpha.md',
    'TaskChute/Projects/Zeta.md',
  ])
  await v1.close()

  const initialSaved = ['TaskChute/Project/Legacy.md', 'TaskChute/Projects/Zeta.md', 'TaskChute/Projects/Alpha.md']
  const initialPins = ['TaskChute/Project/Legacy.md', 'TaskChute/Projects/Alpha.md']
  const v2 = conflictVault(initialSaved, true, initialPins)
  expect(v2.listenerCounts()).toEqual({ verified: 1, chosen: 1 })
  await v2.view.onOpen()
  v2.list.render()
  await v2.pathManager.verifyGroupFolderPath('project')

  const alphaHead = v2.list.el.querySelector<HTMLElement>('[data-note="TaskChute/Projects/Alpha.md"] .ai-chat__group-head')!
  alphaHead.focus()
  alphaHead.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }))
  expect(v2.localWrites).toEqual([])
  expect(JSON.parse(v2.local.get(orderKey)!)).toEqual(initialSaved)
  expect(v2.settings.pinnedProjects).toEqual(initialPins)

  await v2.pathManager.chooseFolderName('project', 'Projects')
  expect(v2.localWrites).toEqual([])
  expect(v2.settings.pinnedProjects).toEqual(initialPins)
  expect(v2.centerPaths()).toEqual([
    'TaskChute/Projects/Alpha.md',
    'TaskChute/Projects/Zeta.md',
    'TaskChute/Projects/Beta.md',
  ])
  expect(v2.rightPaths()).toEqual([
    'TaskChute/Projects/Alpha.md',
    'TaskChute/Projects/Zeta.md',
    'TaskChute/Project/Legacy.md',
  ])

  const v2Beta = v2.view.contentEl.querySelector<HTMLElement>('[data-project="TaskChute/Projects/Beta.md"] .bot-view__open')!
  v2Beta.focus()
  v2Beta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }))
  expect(JSON.parse(v2.local.get(orderKey)!)).toEqual([
    'TaskChute/Project/Legacy.md',
    'TaskChute/Projects/Beta.md',
    'TaskChute/Projects/Alpha.md',
    'TaskChute/Projects/Zeta.md',
  ])

  document.querySelectorAll('.menu').forEach((el) => el.remove())
  v2.view.contentEl.querySelector<HTMLElement>('[data-project="TaskChute/Projects/Beta.md"] .bot-view__more')!.click()
  document.querySelector<HTMLElement>('.menu-item[data-icon="pin"]')!.click()
  await Promise.resolve()
  expect(v2.settings.pinnedProjects).toEqual([
    'TaskChute/Project/Legacy.md',
    'TaskChute/Projects/Alpha.md',
    'TaskChute/Projects/Beta.md',
  ])

  v2.makeFile(v2.plural, 'Fresh')
  expect(v2.centerPaths()).toEqual([
    'TaskChute/Projects/Beta.md',
    'TaskChute/Projects/Alpha.md',
    'TaskChute/Projects/Fresh.md',
    'TaskChute/Projects/Zeta.md',
  ])
  expect(JSON.parse(v2.local.get(orderKey)!)).toContain('TaskChute/Project/Legacy.md')
  await v2.close()
  expect(v2.listenerCounts()).toEqual({ verified: 0, chosen: 0 })

  const v3 = conflictVault(
    ['TaskChute/Projects/Beta.md', 'TaskChute/Projects/Alpha.md'],
    false,
    ['TaskChute/Projects/Alpha.md'],
  )
  expect(v3.listenerCounts()).toEqual({ verified: 1, chosen: 1 })
  await v3.view.onOpen()
  v3.list.render()
  expect(v3.pathManager.getProjectFolderPath()).toBeNull()
  expect(v3.centerPaths()).toEqual([])

  await v3.pathManager.verifyGroupFolderPath('project')
  expect(v3.pathManager.getProjectFolderPath()).toBe('TaskChute/Projects')
  expect(v3.localWrites).toEqual([])
  expect(v3.centerPaths()).toEqual([
    'TaskChute/Projects/Alpha.md',
    'TaskChute/Projects/Beta.md',
    'TaskChute/Projects/Zeta.md',
  ])

  v3.makeFile(v3.plural, 'Fresh')
  expect(v3.localWrites).toEqual([orderKey])
  expect(v3.centerPaths()).toEqual([
    'TaskChute/Projects/Alpha.md',
    'TaskChute/Projects/Fresh.md',
    'TaskChute/Projects/Beta.md',
    'TaskChute/Projects/Zeta.md',
  ])
  await v3.close()
  expect(v3.listenerCounts()).toEqual({ verified: 0, chosen: 0 })
})

/** The list on the left, with its projects that are taken off it. */
async function openHiding(f: Fixture) {
  const ui = await open(f)
  const root = ui.view.contentEl
  let reply: (confirmed: boolean) => void = () => undefined
  const confirm = jest.spyOn(confirmations, 'showConfirmModal')
    .mockImplementation(() => new Promise((resolve) => { reply = resolve }))
  const row = (name: string) => root.querySelector<HTMLElement>(`[data-project="${path(name)}"]`)!
  const heading = () => root.querySelector<HTMLElement>('.bot-view__hidden-projects')
  const choose = async (name: string, icon: string) => {
    row(name).querySelector<HTMLElement>('.bot-view__more')!.click()
    document.querySelector<HTMLElement>(`.menu-item[data-icon="${icon}"]`)!.click()
    await f.settle()
  }
  const answer = async (confirmed: boolean) => {
    reply(confirmed)
    await f.settle()
  }
  const settings = f.settings as typeof f.settings & { hiddenProjects?: string[] }
  return {
    ...ui, root, row, heading, settings, confirm, answer,
    ask: (name: string) => choose(name, 'eye-off'),
    hide: async (name: string) => {
      await choose(name, 'eye-off')
      await answer(true)
    },
    show: (name: string) => choose(name, 'eye'),
    focused: () => document.activeElement?.closest<HTMLElement>('[data-project]')?.dataset.project,
  }
}

const inOrder = (names: string[]) => ({ [orderKey]: JSON.stringify(names.map(path)) })

test('a project taken off the list keeps its pin and its place, and no note is written', async () => {
  const f = fixture(inOrder(['A', 'B', 'P', 'Q', 'R']), [], 'P', [path('P')])
  const ui = await openHiding(f)
  const texts = f.texts()
  const before = ui.snapshot()
  expect(before.center).toEqual(['P', 'A', 'B', 'Q'])

  await ui.hide('P')
  expect(ui.focused()).toBe(path('A'))
  await ui.hide('B')
  expect(ui.focused()).toBe(path('Q'))
  expect(ui.snapshot()).toEqual({ center: ['A', 'Q'], right: before.right, pinned: [] })
  ui.key('center', 'Q', 'ArrowUp')
  expect(ui.snapshot().center).toEqual(['Q', 'A'])

  ui.heading()!.click()
  await ui.show('B')
  expect(ui.focused()).toBe(path('B'))
  expect(ui.snapshot().center).toEqual(['Q', 'B', 'A', 'P'])
  await ui.show('P')
  expect(ui.confirm).toHaveBeenCalledTimes(2)
  expect(ui.focused()).toBe(path('P'))
  expect(ui.snapshot()).toMatchObject({ center: ['P', 'Q', 'B', 'A'], pinned: ['P'] })
  expect(ui.heading()).toBeNull()
  expect(f.texts()).toEqual(texts)
  await ui.close()
})

test('the projects off the list are at its end, folded, and a search finds them', async () => {
  const f = fixture(inOrder(['A', 'B', 'P', 'Q', 'R']))
  const ui = await openHiding(f)
  expect(ui.heading()).toBeNull()
  await ui.hide('B')
  await ui.hide('Q')
  expect(ui.focused()).toBe(path('P'))
  expect(ui.heading()!.textContent).toContain('2')
  expect(ui.heading()!.getAttribute('aria-expanded')).toBe('false')
  expect(ui.snapshot().center).toEqual(['A', 'P'])

  ui.heading()!.click()
  expect(document.activeElement).toBe(ui.heading())
  expect(ui.heading()!.getAttribute('aria-expanded')).toBe('true')
  expect(ui.snapshot().center).toEqual(['A', 'P', 'B', 'Q'])
  ui.heading()!.click()

  ui.search('center', 'b')
  expect(ui.snapshot().center).toEqual(['B'])
  expect(ui.heading()!.getAttribute('aria-expanded')).toBe('true')
  ui.search('center', 'a')
  expect(ui.snapshot().center).toEqual(['A'])
  expect(ui.heading()).toBeNull()
  ui.search('center', '')
  expect(ui.snapshot().center).toEqual(['A', 'P'])
  await ui.close()
})

test('a project stays off the list after a reload, and the mark follows its note', async () => {
  const f = fixture(inOrder(['A', 'Old/P', 'B', 'Q', 'R']), [], 'Old/P')
  const ui = await openHiding(f)
  await ui.hide('Old/P')
  f.renameFolder()
  await f.settle()
  expect(ui.settings.hiddenProjects).toEqual([path('New/P')])
  expect(ui.snapshot().center).toEqual(['A', 'B', 'Q'])
  await ui.close()

  const next = fixture(f.local(), [], 'New/P')
  Object.assign(next.settings, f.stored())
  const again = await openHiding(next)
  expect(again.snapshot().center).toEqual(['A', 'B', 'Q'])
  next.renameP()
  await next.settle()
  expect(again.settings.hiddenProjects).toEqual([path('Z')])
  next.removeFile(next.p)
  await next.settle()
  expect(again.settings.hiddenProjects).toEqual([])
  next.add('Z', 'Another note')
  jest.advanceTimersByTime(300)
  expect(again.snapshot().center).toEqual(['Z', 'A', 'B', 'Q'])
  await again.close()
})

test('a project is taken off the list only after the answer', async () => {
  const f = fixture(inOrder(['A', 'B', 'P', 'Q', 'R']))
  const ui = await openHiding(f)
  const before = ui.snapshot()
  jest.mocked(Notice).mockClear()
  await ui.ask('B')
  expect(ui.confirm).toHaveBeenCalledTimes(1)
  expect(ui.confirm.mock.calls[0][1].title).toContain('B')
  expect(ui.confirm.mock.calls[0][1].destructive).toBeFalsy()
  expect(ui.settings.hiddenProjects ?? []).toEqual([])
  expect(ui.snapshot()).toEqual(before)

  await ui.answer(false)
  expect(ui.settings.hiddenProjects ?? []).toEqual([])
  expect(ui.snapshot()).toEqual(before)
  expect(ui.focused()).toBe(path('B'))
  expect(f.writes).toEqual([])

  await ui.ask('B')
  await ui.answer(true)
  expect(ui.settings.hiddenProjects).toEqual([path('B')])
  expect(Notice).not.toHaveBeenCalled()
  await ui.close()
})

test.each(['deleted', 'renamed', 'plugin off'])('an answer that comes after the project is %s takes nothing off the list', async (change) => {
  const f = fixture(inOrder(['A', 'B', 'P', 'Q', 'R']))
  const ui = await openHiding(f)
  await ui.ask('P')
  if (change === 'deleted') f.removeFile(f.p)
  if (change === 'renamed') f.renameP()
  if (change === 'plugin off') Object.assign(f.plugin, { aiTaskLifecycleActive: false })
  await ui.answer(true)
  expect(ui.settings.hiddenProjects ?? []).toEqual([])
  await ui.close()
})
