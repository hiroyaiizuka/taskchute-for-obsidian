import { TFile, TFolder, getFrontMatterInfo, type App, type TAbstractFile } from 'obsidian'
import { parse, stringify } from 'yaml'

type Fields = Record<string, unknown>
export type VaultCall = 'read' | 'create' | 'createFolder' | 'process' | 'processFrontMatter' | 'trash' | 'rename'

/** Up to its alias or heading, which stay as they are. */
const WIKILINK = /\[\[([^\]|#]+)/g

const nameKey = (path: string) => path.normalize('NFC').toLowerCase()
const parentPath = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

/**
 * A vault in memory whose notes are text only: fields are read from the text
 * and written back into it, so a write that harms a note shows in the text.
 */
export class IssueVault {
  private readonly disk = new Map<string, string>()
  private readonly entries = new Map<string, TAbstractFile>()
  private readonly indexed = new Map<string, Fields | undefined>()
  private readonly failures: { call: VaultCall; path: string; after: boolean }[] = []
  private readonly interruptions: { call: VaultCall; path: string; run: () => void }[] = []
  /** False: the metadata cache keeps what it has, as it does for a moment after every write. */
  indexing = true
  /** Whether the disk takes names that differ only in case, or in composed letters, as one. */
  foldsNames = true
  /** Obsidian's own setting: a rename takes the links to the note along, unless a person said no. */
  updatesLinks = true

  readonly app = {
    vault: {
      adapter: { exists: async (path: string) => this.onDisk(path) !== undefined || this.entries.get(path) instanceof TFolder },
      getAbstractFileByPath: (path: string) => this.entries.get(path) ?? null,
      read: async (file: TFile) => this.during('read', file.path, () => this.text(file.path)),
      create: async (path: string, text: string) =>
        this.during('create', path, () => {
          if (this.onDisk(path) !== undefined) throw new Error('File already exists.')
          if (!(this.entries.get(parentPath(path)) instanceof TFolder)) throw new Error(`ENOENT: no such file or directory, open '${path}'`)
          return this.add(path, text)
        }),
      createFolder: async (path: string) =>
        this.during('createFolder', path, () => {
          if (this.entries.has(path)) throw new Error('Folder already exists.')
          return this.folder(path)
        }),
      process: async (file: TFile, change: (text: string) => string) =>
        this.during('process', file.path, () => {
          const text = change(this.text(file.path))
          this.write(file.path, text)
          return text
        }),
    },
    metadataCache: {
      getFileCache: (file: TFile) => (this.indexed.has(file.path) ? { frontmatter: this.indexed.get(file.path) } : null),
      getFirstLinkpathDest: (link: string) => this.resolve(link),
      fileToLinktext: (file: TFile) =>
        this.files().filter((other) => other.basename === file.basename).length > 1
          ? file.path.replace(/\.md$/, '')
          : file.basename,
    },
    fileManager: {
      processFrontMatter: async (file: TFile, change: (fields: Fields) => void) =>
        this.during('processFrontMatter', file.path, () => {
          const text = this.text(file.path)
          const fields = this.fields(file.path) ?? {}
          change(fields)
          const info = getFrontMatterInfo(text)
          const body = info.exists ? text.slice(info.contentStart) : text
          this.write(file.path, Object.keys(fields).length > 0 ? `---\n${stringify(fields)}---\n${body}` : body)
        }),
      renameFile: async (file: TFile, path: string) =>
        this.during('rename', file.path, () => {
          const taken = this.onDisk(path)
          if (taken !== undefined && taken !== file.path) throw new Error('Destination file already exists!')
          const text = this.text(file.path)
          const links = this.linksTo(file)
          this.remove(file.path)
          this.place(file, path)
          this.write(path, text)
          if (this.updatesLinks) this.relink(links, file)
        }),
      trashFile: async (file: TFile) => this.during('trash', file.path, () => this.remove(file.path)),
    },
  } as unknown as App

  /** The link path of every `[[ ]]` to the note: a plain path is no link to Obsidian. */
  private linksTo(file: TFile): Set<string> {
    const links = [...this.disk.values()].flatMap((text) => [...text.matchAll(WIKILINK)].map(([, link]) => link))
    return new Set(links.filter((link) => this.resolve(link) === file))
  }

  private relink(links: ReadonlySet<string>, file: TFile): void {
    for (const [path, text] of [...this.disk]) {
      const now = text.replace(WIKILINK, (all, link: string) => (links.has(link) ? `[[${this.app.metadataCache.fileToLinktext(file, path)}` : all))
      if (now !== text) this.write(path, now)
    }
  }

  constructor(notes: Record<string, string> = {}) {
    for (const [path, text] of Object.entries(notes)) this.add(path, text)
  }

  /** Puts a note there, as another app or a person would. */
  add(path: string, text: string): TFile {
    this.folder(parentPath(path))
    const file = new TFile()
    this.place(file, path)
    this.write(path, text)
    return file
  }

  /** A note whose fields Obsidian cannot read, so that it has none of them. */
  addUnread(path: string, text: string): TFile {
    const file = this.add(path, '')
    this.disk.set(path, text)
    return file
  }

  /** On the disk, but not known to Obsidian yet. */
  addUnseen(path: string, text: string): void {
    this.disk.set(path, text)
  }

  write(path: string, text: string): void {
    this.disk.set(path, text)
    this.writtenAgo(path, 0)
    if (this.indexing) this.index(path)
  }

  /** Makes the note's last write that long ago; less than nothing is a clock ahead of this one. */
  writtenAgo(path: string, milliseconds: number): void {
    this.file(path).stat = { ctime: 0, mtime: Date.now() - milliseconds, size: 0 }
  }

  remove(path: string): void {
    const entry = this.entries.get(path)
    if (entry?.parent) entry.parent.children = entry.parent.children.filter((child) => child !== entry)
    this.entries.delete(path)
    this.disk.delete(path)
    this.indexed.delete(path)
  }

  /** Another app renames the note: Obsidian knows neither of the new file nor that the old one is gone. */
  renameOnDisk(from: string, to: string): void {
    this.disk.set(to, this.text(from))
    this.disk.delete(from)
  }

  /** Obsidian finds a note that is on the disk, and has not read it yet. */
  find(path: string): void {
    const { indexing } = this
    this.indexing = false
    this.add(path, this.text(path))
    this.indexing = indexing
  }

  /** Obsidian has read the note. */
  readIn(path: string): void {
    this.index(path)
  }

  removeFolder(path: string): void {
    for (const each of [...this.entries.keys()]) if (each.startsWith(`${path}/`)) this.remove(each)
    this.remove(path)
  }

  /** The next `call` on `path` fails; with `after`, once it has done its work. */
  failOnce(call: VaultCall, path: string, after = false): void {
    this.failures.push({ call, path, after })
  }

  /** `run` happens just before the next `call` on `path` gets to the note. */
  beforeOnce(call: VaultCall, path: string, run: () => void): void {
    this.interruptions.push({ call, path, run })
  }

  file(path: string): TFile {
    const file = this.entries.get(path)
    if (!(file instanceof TFile)) throw new Error(`No such note: ${path}`)
    return file
  }

  text(path: string): string {
    const text = this.disk.get(path)
    if (text === undefined) throw new Error(`ENOENT: no such file or directory, open '${path}'`)
    return text
  }

  fields(path: string): Fields | undefined {
    const info = getFrontMatterInfo(this.text(path))
    return info.exists ? ((parse(info.frontmatter) as Fields | null) ?? {}) : undefined
  }

  /** Every note with its text, to compare a whole vault before and after. */
  snapshot(): Record<string, string> {
    return Object.fromEntries([...this.disk].sort(([left], [right]) => (left < right ? -1 : 1)))
  }

  has(path: string): boolean {
    return this.entries.has(path)
  }

  private async during<T>(call: VaultCall, path: string, work: () => T): Promise<T> {
    await Promise.resolve()
    const interruption = this.take(this.interruptions, call, path)
    interruption?.run()
    const failure = this.take(this.failures, call, path)
    if (failure && !failure.after) throw new Error(`${call} failed`)
    const done = work()
    if (failure) throw new Error(`${call} failed`)
    return done
  }

  private take<E extends { call: VaultCall; path: string }>(list: E[], call: VaultCall, path: string): E | undefined {
    const at = list.findIndex((each) => each.call === call && each.path === path)
    return at < 0 ? undefined : list.splice(at, 1)[0]
  }

  private index(path: string): void {
    this.indexed.set(path, this.fields(path))
  }

  private onDisk(path: string): string | undefined {
    const key = (each: string) => (this.foldsNames ? nameKey(each) : each)
    return [...this.disk.keys()].find((each) => key(each) === key(path))
  }

  private files(): TFile[] {
    return [...this.entries.values()].filter((entry): entry is TFile => entry instanceof TFile)
  }

  /** As Obsidian does, whatever the case: a path first, and then a name in any folder. */
  private resolve(link: string): TFile | null {
    const files = this.files().map((file) => ({ file, path: nameKey(file.path) }))
    const wanted = [nameKey(link), nameKey(`${link}.md`)]
    const found = files.find(({ path }) => wanted.includes(path)) ?? files.find(({ path }) => wanted.some((name) => path.endsWith(`/${name}`)))
    return found?.file ?? null
  }

  private folder(path: string): TFolder {
    const known = this.entries.get(path)
    if (known instanceof TFolder) return known
    const parent = path === '' ? null : this.folder(parentPath(path))
    // The mock's own constructor gives a plain object, which is no TFolder to instanceof.
    const folder = Object.assign(Object.create(TFolder.prototype) as TFolder, { path, name: path.slice(path.lastIndexOf('/') + 1), children: [], parent })
    parent?.children.push(folder)
    this.entries.set(path, folder)
    return folder
  }

  private place(file: TFile, path: string): void {
    const name = path.slice(path.lastIndexOf('/') + 1)
    const dot = name.lastIndexOf('.')
    Object.assign(file, { path, name, basename: name.slice(0, dot), extension: name.slice(dot + 1), parent: this.folder(parentPath(path)) })
    file.parent?.children.push(file)
    this.entries.set(path, file)
  }
}
