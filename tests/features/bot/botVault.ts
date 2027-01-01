import { TFile, TFolder, type App, type TAbstractFile } from 'obsidian'

type VaultEvent = 'create' | 'modify' | 'delete' | 'rename'

/** A vault in memory, with the calls the Bots' notes are read and written by. */
export class BotVault {
  readonly texts = new Map<string, string>()
  private readonly entries = new Map<string, TAbstractFile>()
  private readonly listeners = new Map<VaultEvent, Set<(...args: unknown[]) => void>>()
  private readonly storage = new Map<string, unknown>()
  private clock = 1

  readonly app = {
    loadLocalStorage: (key: string) => this.storage.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) => {
      if (value === null || value === undefined) this.storage.delete(key)
      else this.storage.set(key, JSON.parse(JSON.stringify(value)))
    },
    vault: {
      getAbstractFileByPath: (path: string) => this.entries.get(path) ?? null,
      read: async (file: TFile) => this.text(file.path),
      create: async (path: string, text: string) => this.add(path, text),
      modify: async (file: TFile, text: string) => this.write(file.path, text),
      process: async (file: TFile, change: (text: string) => string) => {
        const text = change(this.text(file.path))
        this.write(file.path, text)
        return text
      },
      on: (event: VaultEvent, listener: (...args: unknown[]) => void) => {
        const heard = this.listeners.get(event) ?? new Set()
        this.listeners.set(event, heard.add(listener))
        return { event, listener }
      },
      offref: ({ event, listener }: { event: VaultEvent; listener: (...args: unknown[]) => void }) =>
        this.listeners.get(event)?.delete(listener),
    },
    fileManager: {
      renameFile: async (entry: TAbstractFile, path: string) => this.rename(entry.path, path),
      trashFile: async (entry: TAbstractFile) => this.remove(entry.path),
    },
  } as unknown as App

  readonly paths = {
    ensureFolderExists: async (path: string) => void this.folder(path),
    getAiPath: () => 'TaskChute/AI',
  }

  text(path: string): string {
    const text = this.texts.get(path)
    if (text === undefined) throw new Error(`No such note: ${path}`)
    return text
  }

  /** The only note in a folder. */
  only(folder: string): string {
    const found = [...this.texts.keys()].filter((path) => path.startsWith(`${folder}/`))
    if (found.length !== 1) throw new Error(`${found.length} notes in ${folder}`)
    return found[0]
  }

  add(path: string, text: string): TFile {
    if (this.entries.has(path)) throw new Error(`There already: ${path}`)
    const name = path.slice(path.lastIndexOf('/') + 1)
    const dot = name.lastIndexOf('.')
    const file = Object.assign(new TFile(), {
      path,
      name,
      basename: name.slice(0, dot),
      extension: name.slice(dot + 1),
      stat: { mtime: this.clock++, ctime: 0, size: text.length },
    })
    this.put(file)
    this.texts.set(path, text)
    this.tell('create', file)
    return file
  }

  write(path: string, text: string): void {
    const file = this.entries.get(path) as TFile
    file.stat.mtime = this.clock++
    this.texts.set(path, text)
    this.tell('modify', file)
  }

  rename(from: string, to: string): void {
    const moved = this.entries.get(from)
    if (!moved) return
    for (const [path, entry] of [...this.entries]) {
      if (path !== from && !path.startsWith(`${from}/`)) continue
      const next = to + path.slice(from.length)
      this.entries.delete(path)
      entry.path = next
      entry.name = next.slice(next.lastIndexOf('/') + 1)
      this.entries.set(next, entry)
      const text = this.texts.get(path)
      if (text === undefined) continue
      this.texts.delete(path)
      this.texts.set(next, text)
    }
    this.tell('rename', moved, from)
  }

  private remove(path: string): void {
    const removed = this.entries.get(path)
    for (const at of [...this.entries.keys()].filter((entry) => entry === path || entry.startsWith(`${path}/`))) {
      this.entries.delete(at)
      this.texts.delete(at)
    }
    const parent = this.entries.get(path.slice(0, path.lastIndexOf('/'))) as TFolder | undefined
    if (parent) parent.children = parent.children.filter((child) => child !== removed)
    this.tell('delete', removed)
  }

  private folder(path: string): TFolder {
    const known = this.entries.get(path)
    if (known) return known as TFolder
    const folder = Object.assign(new TFolder(), { path, name: path.slice(path.lastIndexOf('/') + 1), children: [] })
    this.put(folder)
    return folder
  }

  private put(entry: TAbstractFile): void {
    this.entries.set(entry.path, entry)
    const slash = entry.path.lastIndexOf('/')
    if (slash > 0) this.folder(entry.path.slice(0, slash)).children.push(entry)
  }

  private tell(event: VaultEvent, ...args: unknown[]): void {
    this.listeners.get(event)?.forEach((listener) => listener(...args))
  }
}
