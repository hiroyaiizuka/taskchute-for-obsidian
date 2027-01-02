/**
 * A vault that says what Obsidian says when a note is made, changed or removed,
 * and one TaskChute view open on it (LEV-627).
 *
 * Real: the view with its task loading, day state, timers and drawing. Fake:
 * the vault, a map of files that fires `create` / `modify` / `delete` and the
 * metadata cache's `changed` for every write, whoever made it, and `rename`.
 */

import { getFrontMatterInfo, parseYaml, TFile, TFolder, WorkspaceLeaf, type App } from 'obsidian'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { DayStatePersistenceService } from '@/services/DayStatePersistenceService'
import type { TaskChutePluginLike, TaskInstance } from '@/types'

export const TASKS = 'TaskChute/Task'
const LOG_DATA = 'TaskChute/Log'

type Listener = (...args: unknown[]) => unknown
interface Ref {
  events: Events
  name: string
  listener: Listener
}

class Events {
  private readonly listeners = new Map<string, Set<Listener>>()

  on(name: string, listener: Listener): Ref {
    const set = this.listeners.get(name) ?? new Set<Listener>()
    set.add(listener)
    this.listeners.set(name, set)
    return { events: this, name, listener }
  }

  offref(ref: Ref): void {
    this.listeners.get(ref.name)?.delete(ref.listener)
  }

  emit(name: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(name) ?? [])]) listener(...args)
  }
}

export type Frontmatter = Record<string, unknown>

export class NoteVault {
  readonly files = new Map<string, { file: TFile; text: string }>()
  /** Every write to a note, by path, from the test or the plugin. */
  readonly noteWrites: string[] = []
  /** Notes the metadata cache has not read yet. */
  private readonly unread = new Set<string>()
  private readonly vaultEvents = new Events()
  private readonly cacheEvents = new Events()

  readonly adapter = {
    exists: async (path: string) => this.files.has(path) || this.folder(path) !== null,
    read: async (path: string) => {
      const found = this.files.get(path)
      if (!found) throw new Error(`ENOENT: ${path}`)
      return found.text
    },
    write: async (path: string, text: string) => void this.write(path, text),
    remove: async (path: string) => this.remove(path),
    mkdir: async () => undefined,
    list: async (path: string) => {
      const inside = [...this.files.keys()].filter((name) => name.startsWith(`${path}/`))
      const depth = path.split('/').length
      const folders = inside.filter((name) => name.split('/').length > depth + 1)
      return {
        files: inside.filter((name) => name.split('/').length === depth + 1),
        folders: [...new Set(folders.map((name) => name.split('/').slice(0, depth + 1).join('/')))],
      }
    },
    stat: async (path: string) => (this.files.has(path) ? { ctime: 1, mtime: Date.now(), size: 1 } : null),
    getBasePath: () => '/vault',
  }

  readonly app = {
    vault: {
      adapter: this.adapter,
      getAbstractFileByPath: (path: string) => this.files.get(path)?.file ?? this.folder(path),
      getMarkdownFiles: () => [...this.files.values()].map(({ file }) => file).filter((file) => file.extension === 'md'),
      getFiles: () => [...this.files.values()].map(({ file }) => file),
      read: async (file: TFile) => this.adapter.read(file.path),
      cachedRead: async (file: TFile) => this.adapter.read(file.path),
      modify: async (file: TFile, text: string) => void this.write(file.path, text),
      create: async (path: string, text: string) => this.write(path, text),
      createFolder: async () => undefined,
      delete: async (file: TFile) => this.remove(file.path),
      on: (name: string, listener: Listener) => this.vaultEvents.on(name, listener),
      offref: (ref: Ref) => this.vaultEvents.offref(ref),
    },
    metadataCache: {
      getFileCache: (file: TFile) =>
        this.files.has(file.path) && !this.unread.has(file.path) ? { frontmatter: this.frontmatter(file.path) } : null,
      fileToLinktext: (file: TFile) => file.basename,
      on: (name: string, listener: Listener) => this.cacheEvents.on(name, listener),
      offref: (ref: Ref) => this.cacheEvents.offref(ref),
    },
    fileManager: {
      trashFile: async (file: TFile) => this.remove(file.path),
      processFrontMatter: async (file: TFile, change: (frontmatter: Frontmatter) => void) => {
        const frontmatter = this.frontmatter(file.path)
        change(frontmatter)
        this.note(file.path, frontmatter, this.body(file.path))
      },
    },
    workspace: { getLeavesOfType: () => [], on: () => ({}), onLayoutReady: (run: () => void) => run() },
  } as unknown as App

  /** Writes a note as Obsidian would see it: the file event, then the cache's `changed`. */
  write(path: string, text: string, { indexed = true } = {}): TFile {
    const found = this.files.get(path)
    const file = found?.file ?? nameFile(Object.assign(new TFile(), { path }))
    file.stat = { ctime: 1, mtime: Date.now(), size: text.length }
    this.files.set(path, { file, text })
    if (file.extension === 'md') this.noteWrites.push(path)
    if (!indexed) this.unread.add(path)
    this.vaultEvents.emit(found ? 'modify' : 'create', file)
    if (indexed && file.extension === 'md') this.index(path)
    return file
  }

  /** The metadata cache has read the note. */
  index(path: string): void {
    const found = this.files.get(path)
    if (!found) return
    this.unread.delete(path)
    this.cacheEvents.emit('changed', found.file, found.text, { frontmatter: this.frontmatter(path) })
  }

  note(path: string, frontmatter: Frontmatter, body = '\n# Note\n', options: { indexed?: boolean } = {}): TFile {
    const fields = Object.entries(frontmatter).map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    return this.write(path, ['---', ...fields, '---', body].join('\n'), options)
  }

  remove(path: string): void {
    const found = this.files.get(path)
    if (!found) return
    this.files.delete(path)
    this.vaultEvents.emit('delete', found.file)
    this.cacheEvents.emit('deleted', found.file, null)
  }

  /**
   * Renames a note or a folder of notes. Only what was renamed is named in the
   * event, as Obsidian may do for a folder, and the metadata cache says nothing.
   */
  rename(from: string, to: string): void {
    const moved = [...this.files].filter(([path]) => path === from || path.startsWith(`${from}/`))
    if (moved.length === 0) throw new Error(`Nothing at ${from}`)
    for (const [path, found] of moved) {
      this.files.delete(path)
      found.file.path = to + path.slice(from.length)
      this.files.set(nameFile(found.file).path, found)
    }
    this.vaultEvents.emit('rename', this.files.get(to)?.file ?? this.folder(to), from)
  }

  frontmatter(path: string): Frontmatter {
    const info = getFrontMatterInfo(this.files.get(path)?.text ?? '')
    return info.exists ? ((parseYaml(info.frontmatter) as Frontmatter | null) ?? {}) : {}
  }

  body(path: string): string {
    const text = this.files.get(path)?.text ?? ''
    const info = getFrontMatterInfo(text)
    return info.exists ? text.slice(info.contentStart) : text
  }

  private folder(path: string): TFolder | null {
    const inside = [...this.files.keys()].filter((name) => name.startsWith(`${path}/`))
    if (inside.length === 0) return null
    const names = new Set(inside.map((name) => `${path}/${name.slice(path.length + 1).split('/')[0]}`))
    const children = [...names].map((name) => this.files.get(name)?.file ?? this.folder(name))
    return Object.assign(new TFolder(), { path, children })
  }
}

function nameFile(file: TFile): TFile {
  file.name = file.path.replace(/^.*\//, '')
  file.extension = file.name.replace(/^.*\./, '')
  file.basename = file.name.replace(/\.[^.]*$/, '')
  return file
}

export function todayKey(): string {
  const now = new Date()
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
}

export function createPlugin(vault: NoteVault): TaskChutePluginLike {
  const plugin = {
    app: vault.app,
    settings: { slotKeys: {}, useOrderBasedSort: true },
    saveSettings: async () => undefined,
    pathManager: {
      getTaskFolderPath: () => TASKS,
      getProjectFolderPath: () => 'TaskChute/Project',
      getLogDataPath: () => LOG_DATA,
      getReviewDataPath: () => 'TaskChute/Review',
      ensureFolderExists: async () => undefined,
      getLogYearPath: (year: string | number) => `${LOG_DATA}/${year}`,
      ensureYearFolder: async (year: string | number) => `${LOG_DATA}/${year}`,
      validatePath: () => ({ valid: true }),
    },
    routineAliasService: { getRouteNameFromAlias: (name: string) => name, loadAliases: async () => ({}) },
    manifest: { id: 'taskchute-plus' },
    _notify: () => undefined,
  } as unknown as TaskChutePluginLike
  plugin.dayStateService = new DayStatePersistenceService(plugin)
  return plugin
}

/** The view, open on today, listening as it does once shown. */
export async function openView(vault: NoteVault, plugin = createPlugin(vault)): Promise<TaskChuteView> {
  const view = mountView(vault, plugin)
  await view.reloadTasksAndRestore({ runBoundaryCheck: true, clearDayStateCache: 'all' })
  return view
}

/** The view before its list is read. */
export function mountView(vault: NoteVault, plugin = createPlugin(vault)): TaskChuteView {
  const leaf = { containerEl: document.createElement('div') } as unknown as WorkspaceLeaf
  const view = new TaskChuteView(leaf, plugin)
  // The mocked ItemView's registerDomEvent drops listeners; without it the rows get real ones.
  ;(view as unknown as { registerDomEvent?: unknown }).registerDomEvent = undefined
  const registered: Ref[] = []
  registeredEvents.set(view, registered)
  ;(view as unknown as { registerEvent(ref: Ref): void }).registerEvent = (ref) => void registered.push(ref)
  view.containerEl = document.createElement('div')
  view.app = vault.app
  view.taskList = view.containerEl.createDiv({ cls: 'task-list' })
  const now = new Date()
  view.currentDate = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  ;(view as unknown as { setupEventListeners(): void }).setupEventListeners()
  return view
}

/** Events each view handed to `registerEvent`, which Obsidian lets go of when the view closes. */
const registeredEvents = new WeakMap<TaskChuteView, Ref[]>()

export async function closeView(view: TaskChuteView): Promise<void> {
  // The mocked ItemView sets its own onClose on each view, hiding the view's.
  await TaskChuteView.prototype.onClose.call(view)
  for (const ref of registeredEvents.get(view)?.splice(0) ?? []) ref.events.offref(ref)
}

/** What the list shows: each row's note, slot and name, in order. */
export function drawnRows(view: TaskChuteView): Array<{ path: string; slot: string; name: string }> {
  return Array.from(view.taskList.querySelectorAll<HTMLElement>('.task-item')).map((row) => ({
    path: row.dataset.taskPath ?? '',
    slot: row.dataset.slot ?? '',
    name: row.querySelector('.task-name')?.textContent?.trim() ?? '',
  }))
}

export function row(view: TaskChuteView, path: string): TaskInstance {
  const found = view.taskInstances.find((inst) => inst.task.path === path)
  if (!found) throw new Error(`No row for ${path}`)
  return found
}

/** Counts the view's loads and how many ran at once. */
export function countLoads(view: TaskChuteView): { readonly count: number; readonly mostAtOnce: number } {
  const original = view.loadTasks.bind(view)
  const tally = { count: 0, mostAtOnce: 0 }
  let running = 0
  view.loadTasks = async (options) => {
    tally.count += 1
    running += 1
    tally.mostAtOnce = Math.max(tally.mostAtOnce, running)
    try {
      await original(options)
    } finally {
      running -= 1
    }
  }
  return tally
}
