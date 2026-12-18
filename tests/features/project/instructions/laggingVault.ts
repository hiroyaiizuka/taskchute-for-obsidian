import { TFile, TFolder, type App } from 'obsidian'
import { parse, stringify } from 'yaml'

/** Called before each write Obsidian makes; throw to fail it, or change the vault to race it. */
export type BeforeWrite = (operation: 'create' | 'createFolder' | 'link' | 'trash' | 'process', path: string) => void | Promise<void>

/**
 * A vault that lags the way the real one does (measured on Obsidian in CI):
 *
 * - what the app writes is on disk and in the file list at once, and the
 *   note's mtime moves with it, but the metadata cache follows only on `index()`;
 * - what another program writes is on disk at once, in the file list only on `sync()`;
 * - a blank file is cached as `{}`, a file not read yet as null;
 * - creating what is already on disk throws;
 * - `index()` tells the `changed` listeners about every file it read.
 *
 * With `dropOwnWrites`, a note the app writes has no cache at all until
 * `index()`, as Obsidian returns while it reads the note again. With
 * `readBack`, each write of the app's is indexed on the next timer turn.
 */
export function laggingVault(initial: Record<string, string>, options: { dropOwnWrites?: boolean; readBack?: boolean } = {}) {
  const files = new Map<string, { text: string; mtime: number }>()
  const folders = new Set<string>()
  const listed = new Map<string, TFile | TFolder>()
  const rootFolder = Object.assign(new TFolder(), { path: '/', name: '', children: [] as (TFile | TFolder)[] })
  const cache = new Map<string, Record<string, unknown>>()
  const resolvedLinks: Record<string, Record<string, number>> = {}
  const unresolvedLinks: Record<string, Record<string, number>> = {}
  const trashed: string[] = []
  const writes: string[] = []
  const changed = new Set<(file: TFile) => void>()
  const hooks: { before: BeforeWrite; afterLink: () => void | Promise<void> } = {
    before: () => undefined,
    afterLink: () => undefined,
  }
  let clock = 1000

  const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
  const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
  const putFolder = (path: string) => {
    if (!path) return
    putFolder(parentOf(path))
    folders.add(path)
  }
  const list = (path: string) => {
    if (!path || listed.has(path)) return
    list(parentOf(path))
    const file = files.get(path)
    const entry = file
      ? Object.assign(new TFile(), {
          path,
          name: nameOf(path),
          basename: nameOf(path).replace(/\.[^.]+$/, ''),
          extension: nameOf(path).split('.').pop(),
          stat: { mtime: file.mtime, ctime: file.mtime, size: Buffer.byteLength(file.text) },
        })
      : Object.assign(new TFolder(), { path, name: nameOf(path), children: [] as (TFile | TFolder)[] })
    const parent = (listed.get(parentOf(path)) as TFolder | undefined) ?? rootFolder
    Object.assign(entry, { parent })
    if (!parent.children.includes(entry)) parent.children.push(entry)
    listed.set(path, entry)
  }
  /** Another program's write: on disk, not yet known to the app. */
  const write = (path: string, text: string) => {
    putFolder(parentOf(path))
    files.set(path, { text, mtime: (clock += 10) })
  }
  /** The file list catches up with the disk. */
  const sync = () => {
    for (const path of [...folders, ...files.keys()]) list(path)
    for (const [path, entry] of [...listed]) {
      const file = files.get(path)
      if (entry instanceof TFile && file) Object.assign(entry.stat, { mtime: file.mtime, size: Buffer.byteLength(file.text) })
      else if (!file && !folders.has(path)) {
        const parent = entry.parent
        if (parent?.children) parent.children = parent.children.filter((child) => child !== entry)
        listed.delete(path)
      }
    }
  }
  const frontmatterOf = (text: string) => text.match(/^---\n([\s\S]*?)\n?---(?:\n|$)/)
  /** The metadata cache catches up with the disk. */
  const index = () => {
    sync()
    cache.clear()
    for (const key of Object.keys(resolvedLinks)) delete resolvedLinks[key]
    for (const key of Object.keys(unresolvedLinks)) delete unresolvedLinks[key]
    for (const [path, { text }] of files) {
      const head = frontmatterOf(text)
      const body = (head ? text.slice(head[0].length) : text).trim()
      const sections = [...(head ? [{ type: 'yaml' }] : []), ...(body ? [{ type: 'paragraph' }] : [])]
      const frontmatter = head ? ((parse(head[1]) as Record<string, unknown> | null) ?? {}) : undefined
      cache.set(path, {
        ...(sections.length ? { sections } : {}),
        ...(frontmatter ? { frontmatter } : {}),
      })
      if (frontmatter) {
        for (const value of Object.values(frontmatter)) {
          if (typeof value !== 'string') continue
          const match = /^\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]$/.exec(value.trim())
          if (!match) continue
          const link = match[1].trim()
          const dest = app.metadataCache.getFirstLinkpathDest(link)
          if (dest) (resolvedLinks[path] ??= {})[dest.path] = 1
          else (unresolvedLinks[path] ??= {})[link] = 1
        }
      }
    }
    for (const path of cache.keys()) {
      const file = listed.get(path)
      if (file instanceof TFile) for (const listener of [...changed]) listener(file)
    }
  }
  const own = (path: string, text: string) => {
    write(path, text)
    list(path)
    Object.assign((listed.get(path) as TFile).stat, { mtime: clock, size: Buffer.byteLength(text) })
    if (options.dropOwnWrites) cache.delete(path)
    if (options.readBack) window.setTimeout(index, 0)
  }
  const textOf = (path: string) => {
    const file = files.get(path)
    if (!file) throw new Error(`ENOENT: ${path}`)
    return file.text
  }
  const remove = (path: string) => {
    for (const key of [...files.keys(), ...folders]) {
      if (key !== path && !key.startsWith(`${path}/`)) continue
      files.delete(key)
      folders.delete(key)
      cache.delete(key)
      const entry = listed.get(key)
      if (entry?.parent?.children) entry.parent.children = entry.parent.children.filter((child) => child !== entry)
      listed.delete(key)
    }
  }
  const rename = (entry: TFile | TFolder, to: string) => {
    const from = entry.path
    putFolder(parentOf(to))
    for (const path of [...files.keys(), ...folders]) {
      if (path !== from && !path.startsWith(`${from}/`)) continue
      const next = to + path.slice(from.length)
      const file = files.get(path)
      if (file) files.set(next, file)
      else folders.add(next)
      files.delete(path)
      folders.delete(path)
      const found = listed.get(path)
      listed.delete(path)
      if (found) {
        Object.assign(found, { path: next, name: nameOf(next), basename: nameOf(next).replace(/\.[^.]+$/, '') })
        listed.set(next, found)
      }
    }
  }

  const adapter = {
    exists: async (path: string) => files.has(path) || folders.has(path) || path.endsWith('inbox'),
    read: async (path: string) => textOf(path),
    stat: async (path: string) => {
      const file = files.get(path)
      if (file) return { type: 'file', mtime: file.mtime, ctime: file.mtime, size: Buffer.byteLength(file.text) }
      return folders.has(path) ? { type: 'folder', mtime: 0, ctime: 0, size: 0 } : null
    },
    list: async (path: string) => {
      const folder = path === '/' ? '' : path
      if (folder && !folders.has(folder)) throw new Error(`ENOENT: ${path}`)
      const inside = (all: Iterable<string>) => [...all].filter((item) => parentOf(item) === folder)
      return { files: inside(files.keys()), folders: inside(folders) }
    },
  }
  const app = {
    vault: {
      adapter,
      getRoot: () => rootFolder,
      getAbstractFileByPath: (path: string) => (path === '/' || path === '' ? rootFolder : listed.get(path) ?? null),
      getMarkdownFiles: () => [...listed.values()].filter((file): file is TFile => file instanceof TFile && file.extension === 'md'),
      read: async (file: TFile) => textOf(file.path),
      cachedRead: async (file: TFile) => textOf(file.path),
      create: async (path: string, text: string) => {
        await hooks.before('create', path)
        if (files.has(path) || folders.has(path)) throw new Error('File already exists.')
        writes.push(path)
        own(path, text)
        return listed.get(path)
      },
      createFolder: async (path: string) => {
        await hooks.before('createFolder', path)
        if (files.has(path) || folders.has(path)) throw new Error('Folder already exists.')
        writes.push(path)
        putFolder(path)
        list(path)
        return listed.get(path)
      },
      process: async (file: TFile, edit: (text: string) => string) => {
        await hooks.before('process', file.path)
        const next = edit(textOf(file.path))
        writes.push(file.path)
        own(file.path, next)
        return next
      },
      rename: async (entry: TFile | TFolder, to: string) => rename(entry, to),
    },
    metadataCache: {
      resolvedLinks,
      unresolvedLinks,
      getFileCache: (file: TFile) => cache.get(file.path) ?? null,
      on: (name: string, listener: (file: TFile) => void) => {
        if (name === 'changed') changed.add(listener)
        return listener
      },
      offref: (ref: (file: TFile) => void) => {
        changed.delete(ref)
      },
      getFirstLinkpathDest: (link: string) => {
        const notes = app.vault.getMarkdownFiles()
        return notes.find((note) => note.path === `${link}.md`) ?? notes.find((note) => note.basename === link) ?? null
      },
    },
    fileManager: {
      processFrontMatter: async (file: TFile, edit: (frontmatter: Record<string, unknown>) => void) => {
        await hooks.before('link', file.path)
        const text = textOf(file.path)
        const head = frontmatterOf(text)
        const frontmatter = (head ? (parse(head[1]) as Record<string, unknown> | null) : null) ?? {}
        edit(frontmatter)
        writes.push(file.path)
        own(file.path, `---\n${stringify(frontmatter, { lineWidth: 0 })}---\n${head ? text.slice(head[0].length) : text}`)
        await hooks.afterLink()
      },
      trashFile: async (entry: TFile | TFolder) => {
        await hooks.before('trash', entry.path)
        trashed.push(entry.path)
        remove(entry.path)
      },
      renameFile: async (entry: TFile | TFolder, to: string) => rename(entry, to),
    },
  }

  for (const [path, text] of Object.entries(initial)) {
    if (path.endsWith('/')) putFolder(path.slice(0, -1))
    else write(path, text)
  }
  index()
  return {
    app: app as unknown as App,
    hooks,
    trashed,
    /** Paths the app wrote, in order. */
    writes,
    write,
    sync,
    index,
    /** A `changed` event for `path` without reading anything: one for an earlier write, arriving late. */
    emitChanged: (path: string) => {
      const file = listed.get(path)
      if (file instanceof TFile) for (const listener of [...changed]) listener(file)
    },
    remove,
    file: (path: string) => listed.get(path) as TFile,
    text: (path: string) => files.get(path)?.text ?? null,
    paths: (under: string) => [...folders, ...files.keys()].filter((path) => path.startsWith(`${under}/`)).sort(),
    link: (path: string): unknown => {
      const head = frontmatterOf(textOf(path))
      return head ? (parse(head[1]) as Record<string, unknown> | null)?.ai_instructions : undefined
    },
  }
}
