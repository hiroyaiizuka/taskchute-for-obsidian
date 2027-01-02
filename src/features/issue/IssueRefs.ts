/**
 * Which issue a note is under, or a task is for (LEV-756).
 *
 * A link alone does not say: a note made later can have the name of one that
 * is gone. So each issue has a mark that stays the same, `note_id`, and the
 * notes under it have that mark beside their link. They belong to it only
 * while exactly one note has both the mark and the name. Anything else leads
 * nowhere, and says why.
 */
import type { TFile } from 'obsidian'
import { readWikilinkPath } from '@/utils/wikilink'
import { ISSUE_ID_KEY, ISSUE_PARENT_ID_KEY, ISSUE_PARENT_KEY, TASK_ISSUE_ID_KEY, TASK_ISSUE_KEY } from './IssueConfig'
import { fileAt, linkTo, listIssueFiles, readFreshFrontmatter, resolveLink, type IssueApp } from './IssueNoteFiles'

type Frontmatter = Record<string, unknown>

/** The two fields that say together where a note belongs. */
export interface RefKeys {
  link: string
  id: string
}

export const PARENT_REF: RefKeys = { link: ISSUE_PARENT_KEY, id: ISSUE_PARENT_ID_KEY }
export const TASK_REF: RefKeys = { link: TASK_ISSUE_KEY, id: TASK_ISSUE_ID_KEY }

/**
 * - `unreadable`: the field is no link, as `[[A]]` without quotes is none.
 * - `unconfirmed`: a link with no mark, as one written by hand has.
 * - `missing`: no note has the mark.
 * - `renamed`: the one note with the mark has another name now, at `path`.
 * - `ambiguous`: several notes have the mark, and the name does not settle it.
 */
export type RefProblem =
  | { reason: 'unreadable' | 'unconfirmed' | 'missing' | 'ambiguous' }
  | { reason: 'renamed'; path: string }

export type Followed = { path: string; problem: null } | { path: null; problem: RefProblem }

/** The paths of the notes with each mark. A note duplicated in Obsidian has the mark of the first one. */
export type IssueIds = ReadonlyMap<string, readonly string[]>

/** The mark in a field. Null when it is not set, or has a shape that is none. */
export function readId(value: unknown): string | null {
  if (typeof value === 'number') return String(value)
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

export function groupById(notes: Iterable<{ path: string; id: string | null }>): IssueIds {
  const ids = new Map<string, string[]>()
  for (const { path, id } of notes) if (id !== null) ids.set(id, [...(ids.get(id) ?? []), path])
  return ids
}

/** As Obsidian's cache has them. */
export function cachedIds(app: IssueApp, folder: string): IssueIds {
  return groupById(listIssueFiles(app, folder).map((file) => ({ path: file.path, id: cachedId(app, file) })))
}

function cachedId(app: IssueApp, file: TFile): string | null {
  return readId(app.metadataCache.getFileCache(file)?.frontmatter?.[ISSUE_ID_KEY])
}

/** Where the fields lead. Null when they name nothing. */
export function followRef(ids: IssueIds, frontmatter: Frontmatter | null | undefined, keys: RefKeys): Followed | null {
  const value = frontmatter?.[keys.link]
  if (isBlank(value)) return null
  const link = readWikilinkPath(value)
  if (link === null) return nowhere({ reason: 'unreadable' })
  const id = readId(frontmatter?.[keys.id])
  if (id === null) return nowhere({ reason: 'unconfirmed' })
  const marked = ids.get(id) ?? []
  const named = marked.filter((path) => nameKey(path) === nameKey(link))
  if (named.length === 1) return { path: named[0], problem: null }
  if (marked.length === 0) return nowhere({ reason: 'missing' })
  return nowhere(marked.length === 1 ? { reason: 'renamed', path: marked[0] } : { reason: 'ambiguous' })
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
}

function nowhere(problem: RefProblem): Followed {
  return { path: null, problem }
}

/**
 * The name of a note, to compare one in a link with one on the disk: without
 * folders, and cut where a link is cut, as `C# …` is at its `#`.
 */
export function nameKey(pathOrLink: string): string {
  const name = pathOrLink.slice(pathOrLink.lastIndexOf('/') + 1).replace(/(?:\.md)+$/i, '')
  return (readWikilinkPath(name) ?? name).normalize('NFC').toLowerCase()
}

/**
 * Nothing can be made to belong to the note: another one has both its name and
 * its mark (`shared`), its mark is something else, which is not ours to
 * replace (`unreadable`), or it is not the one that was seen (`changed`).
 */
export class IssueMarkError extends Error {
  readonly name = 'IssueMarkError'

  constructor(
    readonly path: string,
    readonly reason: 'shared' | 'unreadable' | 'changed',
  ) {
    super(`The mark of ${path} is ${reason}`)
  }
}

/**
 * An issue as it was when it was chosen: the note the screen shows, not one
 * read again for the press. Its file may hold another issue by now.
 */
export interface SeenIssue {
  file: TFile
  /** Null when it had no mark, and only its file tells it from another. */
  id: string | null
}

/** Another issue is in the file of the one that was seen. */
export function isReplaced(error: unknown): boolean {
  return error instanceof IssueMarkError && error.reason === 'changed'
}

/** What to write into a note, so that it belongs to `target`. */
export interface NewRef {
  target: TFile
  id: string
}

/** Gives `seen` a mark when it has none yet. Throws {@link IssueMarkError}. */
export async function newRef(app: IssueApp, folder: string, seen: SeenIssue): Promise<NewRef> {
  const target = seen.file
  const id = await ensureId(app, seen)
  if (id === null) throw new IssueMarkError(target.path, 'unreadable')
  const isShared = listIssueFiles(app, folder).some(
    (file) => file !== target && cachedId(app, file) === id && nameKey(file.path) === nameKey(target.path),
  )
  if (isShared) throw new IssueMarkError(target.path, 'shared')
  return { target, id }
}

async function ensureId(app: IssueApp, { file, id: seenId }: SeenIssue): Promise<string | null> {
  const known = readId((await readFreshFrontmatter(app, file))?.[ISSUE_ID_KEY])
  // Before a mark is given: another issue is not to get one.
  const isSeen = seenId === null ? fileAt(app, file.path) === file : known === seenId
  if (!isSeen) throw new IssueMarkError(file.path, 'changed')
  if (known !== null) return known
  let id: string | null = null
  await app.fileManager.processFrontMatter(file, (frontmatter: Frontmatter) => {
    if (isBlank(frontmatter[ISSUE_ID_KEY])) frontmatter[ISSUE_ID_KEY] = newId()
    id = readId(frontmatter[ISSUE_ID_KEY])
  })
  return id
}

export function newId(): string {
  return crypto.randomUUID()
}

/** Writes the mark, and the link too unless it is one that Obsidian takes to the note already: its alias stays. */
export function writeRef(app: IssueApp, frontmatter: Frontmatter, keys: RefKeys, { target, id }: NewRef, sourcePath: string): void {
  const written = frontmatter[keys.link]
  if (!isWikilink(written) || resolveLink(app, readWikilinkPath(written), sourcePath) !== target) {
    frontmatter[keys.link] = linkTo(app, target, sourcePath)
  }
  frontmatter[keys.id] = id
}

export function clearRef(frontmatter: Frontmatter, keys: RefKeys): void {
  delete frontmatter[keys.link]
  delete frontmatter[keys.id]
}

/** Obsidian keeps only these up to date when their note is renamed. */
function isWikilink(value: unknown): boolean {
  return typeof value === 'string' && /^\s*\[\[.*\]\]\s*$/.test(value)
}
