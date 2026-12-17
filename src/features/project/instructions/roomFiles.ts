import type { App } from 'obsidian'

/**
 * A room's files as they are on disk. Obsidian's own list can be behind (a
 * sync that has just run), and Mac and Windows take "site" and "Site" for one
 * folder, so whether something is there is always asked of the disk.
 */
export interface DiskEntry {
  /** The path as the disk spells it. */
  path: string
  folder: boolean
}

/** What an attempt made: each path with the text it wrote, null for a folder. Folders come before what is in them. */
export type MadeFiles = Map<string, string | null>

type RoomApp = Pick<App, 'vault' | 'fileManager'>

/** A path for comparing: letter case and Unicode form aside. */
export function foldPath(path: string): string {
  return path.normalize('NFC').toLowerCase()
}

export function parentPath(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')))
}

/** What `folder` holds under `name`, the exact spelling first; null when nothing. */
export async function entryIn(app: RoomApp, folder: string, name: string): Promise<DiskEntry | null> {
  const { files, folders } = await app.vault.adapter.list(folder)
  const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
  const same = [...folders.map((path) => ({ path, folder: true })), ...files.map((path) => ({ path, folder: false }))]
    .filter(({ path }) => foldPath(nameOf(path)) === foldPath(name))
  return same.find(({ path }) => nameOf(path) === name) ?? same[0] ?? null
}

export async function findOnDisk(app: RoomApp, path: string): Promise<DiskEntry | null> {
  let at: DiskEntry = { path: '/', folder: true }
  for (const name of path.split('/')) {
    const next: DiskEntry | null = at.folder ? await entryIn(app, at.path, name) : null
    if (!next) return null
    at = next
  }
  return at
}

/** Makes the folders of `path` that are missing. Returns the path as the disk spells it. */
export async function ensureFolderOnDisk(app: RoomApp, path: string): Promise<string> {
  let at = '/'
  for (const name of path.split('/')) {
    const found = await entryIn(app, at, name)
    if (found && !found.folder) throw new Error(`Not a folder: ${found.path}`)
    const next: string = found?.path ?? (at === '/' ? name : `${at}/${name}`)
    if (!found) await app.vault.createFolder(next)
    at = next
  }
  return at
}

/**
 * Trashes what an attempt made, and only that: a file changed since stays,
 * and so does a folder that holds anything else.
 */
export async function takeBack(app: RoomApp, made: MadeFiles): Promise<void> {
  const { adapter } = app.vault
  const untouched = async (path: string): Promise<boolean> => {
    const text = made.get(path)
    if (text === undefined) return false
    if (text !== null) return (await adapter.read(path)) === text
    const { files, folders } = await adapter.list(path)
    for (const child of [...files, ...folders]) if (!(await untouched(child))) return false
    return true
  }
  const gone: string[] = []
  for (const path of made.keys()) {
    if (gone.some((folder) => path.startsWith(`${folder}/`))) continue
    try {
      const file = app.vault.getAbstractFileByPath(path)
      if (!file || !(await untouched(path))) continue
      await app.fileManager.trashFile(file)
      gone.push(path)
    } catch (error) {
      console.warn('[ProjectInstructions] Could not remove the half-made AI room', error)
    }
  }
}
