/** What making, renaming, trashing and restoring issue notes share. */
import { normalizePath, TFile, TFolder, type App } from 'obsidian'
import { parseFrontmatterFromContent } from '@/utils/taskFrontmatter'
import { listFilesInFolder } from '@/utils/vaultFiles'

export type IssueApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'>

export function listIssueFiles(app: IssueApp, folder: string): TFile[] {
  return listFilesInFolder(app, folder, { markdownOnly: true })
}

/** The fields as the note has them now; the metadata cache learns of a write only a moment later. */
export async function readFreshFrontmatter(app: IssueApp, file: TFile): Promise<Record<string, unknown> | undefined> {
  return parseFrontmatterFromContent(await app.vault.read(file))
}

/** The last piece of work of each vault that writes to several notes, whichever repository started it. */
const turns = new WeakMap<object, Promise<unknown>>()

/** Runs one at a time: a second press waits, and then finds the work of the first done. */
export function inTurn<T>(app: IssueApp, work: () => Promise<T>): Promise<T> {
  const turn = (turns.get(app.vault) ?? Promise.resolve()).then(work, work)
  turns.set(app.vault, turn)
  return turn
}

export function resolveLink(app: IssueApp, link: string | null, sourcePath: string): TFile | null {
  const file = link ? app.metadataCache.getFirstLinkpathDest(link, sourcePath) : null
  return file instanceof TFile ? file : null
}

/** A wikilink Obsidian keeps up to date when `target` is renamed. */
export function linkTo(app: IssueApp, target: TFile, sourcePath: string): string {
  return `[[${app.metadataCache.fileToLinktext(target, sourcePath, true)}]]`
}

export function fileAt(app: IssueApp, path: string | null): TFile | null {
  const file = path === null ? null : app.vault.getAbstractFileByPath(path)
  return file instanceof TFile ? file : null
}

export function folderOf(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')))
}

/** Whether something other than `except` has this path, by the rules of a disk that ignores case and how letters are composed. */
export function isNameTaken(app: IssueApp, path: string, except?: TFile): boolean {
  const key = (each: string) => each.normalize('NFC').toLowerCase()
  const folder = app.vault.getAbstractFileByPath(folderOf(path) || '/')
  return folder instanceof TFolder && folder.children.some((child) => child !== except && key(child.path) === key(path))
}

/** What Obsidian says when the disk has a file it did not know of. */
export function isAlreadyThere(error: unknown): boolean {
  return error instanceof Error && /already exists/i.test(error.message)
}

/** Names lost to another writer before giving up. */
const MAX_LOST_NAMES = 50

/**
 * Makes a note in one write, never over another one: `nameOf(2)`, `nameOf(3)`
 * … are tried while the name is taken. Makes the folder when it is not there.
 */
export async function createNumbered(
  app: IssueApp,
  folder: string,
  nameOf: (number?: number) => string,
  content: string,
): Promise<TFile> {
  await ensureFolder(app, folder)
  let lost = 0
  for (let number = 1; ; number += 1) {
    const path = normalizePath(`${folder}/${nameOf(number === 1 ? undefined : number)}`)
    if (isNameTaken(app, path)) continue
    try {
      return await app.vault.create(path, content)
    } catch (error) {
      lost += 1
      if (!isAlreadyThere(error) || lost > MAX_LOST_NAMES) throw error
    }
  }
}

async function ensureFolder(app: IssueApp, folder: string): Promise<void> {
  if (!folder || app.vault.getAbstractFileByPath(folder)) return
  try {
    await app.vault.createFolder(folder)
  } catch (error) {
    if (!isAlreadyThere(error)) throw error
  }
}
