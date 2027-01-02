/**
 * Moves issue and hypothesis notes to the trash, and brings them back.
 *
 * The notes and tasks that name a trashed note are left as they are. Their
 * mark keeps them from a new note of the same title (see IssueRefs), and has
 * them belong to the old one again once it is back.
 */
import { normalizePath, type TFile } from 'obsidian'
import { parseFrontmatterFromContent } from '@/utils/taskFrontmatter'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { readWikilinkPath } from '@/utils/wikilink'
import { ISSUE_GOAL_KEY, ISSUE_ID_KEY, ISSUE_PARENT_KEY, ISSUE_PROJECT_KEY } from './IssueConfig'
import { createNumbered, fileAt, folderOf, inTurn, linkTo, readFreshFrontmatter, resolveLink, type IssueApp } from './IssueNoteFiles'
import { readFreshNotes, type IssueNote } from './IssueNoteReader'
import { followRef, nameKey, PARENT_REF, readId, TASK_REF, writeRef, type NewRef, type RefKeys } from './IssueRefs'
import { ancestors, buildIssueTree, type IssueNode } from './IssueTreeModel'

const LINK_KEYS = [ISSUE_PARENT_KEY, ISSUE_GOAL_KEY, ISSUE_PROJECT_KEY] as const

type Frontmatter = Record<string, unknown>
type LinkKey = (typeof LINK_KEYS)[number]
type LinkFields = Partial<Record<LinkKey, unknown>>

export interface TrashedIssue {
  file: TFile
  path: string
  content: string
  /** The notes its links led to. Each has its name of today. */
  links: Partial<Record<LinkKey, TFile>>
  /** The path of the last write that reported a failure: the note may be there all the same. */
  triedPath?: string
  /** Its links as the first restore that got to them left them. Any other value since is a person's. */
  settled?: LinkFields
}

/** What was trashed. Restoring marks in it what was tried, so keep and pass the same object. */
export interface IssueTrashBackup {
  folders: { issues: string; tasks: string }
  /** In the order they were trashed. */
  issues: TrashedIssue[]
}

export interface IssueRestoreResult {
  files: TFile[]
  /** Paths, as the backup has them, of notes that are gone and that it does not make: each came back before. */
  missingIssues: string[]
  /**
   * Paths of today of the notes with a goal or project that is not known to be
   * the one they had: it was left out, or leads to a note that may only have
   * the same name. Also of those whose fields cannot be read any more.
   */
  unsureIssues: string[]
}

/** Each trashed file and the one it came back as, for every backup: its notes may be trashed and restored on their own. */
const cameBackAs = new WeakMap<TFile, TFile>()
/** Those files: two notes with the same text never come back as one. */
const cameBack = new WeakSet<TFile>()

/** Notes that would lose the issue they are under. */
export class IssueHasChildrenError extends Error {
  readonly name = 'IssueHasChildrenError'

  constructor(readonly childPaths: readonly string[]) {
    super('An issue with notes under it cannot be trashed without them')
  }
}

/** Stopped partway. `backup` holds what was done until then, for `restore`. */
export class IssueTrashError extends Error {
  readonly name = 'IssueTrashError'

  constructor(
    readonly backup: IssueTrashBackup,
    readonly reason: unknown,
  ) {
    super(`Could not trash every note: ${reason instanceof Error ? reason.message : String(reason)}`)
  }
}

/**
 * Trashes the notes given and no others, the lower ones first. Refuses, with
 * nothing written, when a note that is not given is under one of them in the
 * tree: give what `subtree` lists. Throws {@link IssueTrashError} when it
 * stops partway. One that `isStillWanted` says no to, as its file has it now,
 * is left out.
 */
export function trashIssues(
  app: IssueApp,
  folders: IssueTrashBackup['folders'],
  files: readonly TFile[],
  isStillWanted: (note: IssueNote) => boolean = () => true,
): Promise<IssueTrashBackup> {
  return inTurn(app, async () => {
    const { notes, ids } = await readFreshNotes(app, folders.issues)
    const { byPath } = buildIssueTree(notes)
    const given = new Map<IssueNode, TFile>()
    for (const file of files) {
      const node = byPath.get(file.path)
      if (!node || fileAt(app, file.path) !== file) throw new Error(`Not an issue or hypothesis note: ${file.path}`)
      if (notes.some((note) => note.file === file && isStillWanted(note))) given.set(node, file)
    }
    const left = [...given.keys()].flatMap((node) => node.children).filter((child) => !given.has(child))
    if (left.length > 0) throw new IssueHasChildrenError(left.map(({ issue }) => issue.path))

    // From before the first one goes: in a loop, a parent can be in the trash before its note is.
    const parentOf = (frontmatter: Frontmatter | undefined) => {
      const path = followRef(ids, frontmatter, PARENT_REF)?.path
      return notes.find((note) => note.path === path)?.file
    }
    const lowestFirst = [...given].sort(([left], [right]) => ancestors(right).length - ancestors(left).length)
    const backup: IssueTrashBackup = { folders, issues: [] }
    try {
      for (const [, file] of lowestFirst) await trashNote(app, file, parentOf, backup)
    } catch (error) {
      throw new IssueTrashError(backup, error)
    }
    return backup
  })
}

async function trashNote(
  app: IssueApp,
  file: TFile,
  parentOf: (frontmatter: Frontmatter | undefined) => TFile | undefined,
  backup: IssueTrashBackup,
): Promise<void> {
  const { path } = file
  const content = await app.vault.read(file)
  const frontmatter = parseFrontmatterFromContent(content)
  const linked = (key: string) => leadsTo(app, frontmatter?.[key], path) ?? undefined
  const links = {
    [ISSUE_PARENT_KEY]: parentOf(frontmatter),
    [ISSUE_GOAL_KEY]: linked(ISSUE_GOAL_KEY),
    [ISSUE_PROJECT_KEY]: linked(ISSUE_PROJECT_KEY),
  }
  const trashed: TrashedIssue = { file, path, content, links }
  try {
    await app.fileManager.trashFile(file)
  } catch (error) {
    // Gone all the same: this is the only copy that is sure to be left.
    if (!(await app.vault.adapter.exists(path).catch(() => false))) backup.issues.push(trashed)
    throw error
  }
  backup.issues.push(trashed)
}

interface RestoredIssue {
  issue: TrashedIssue
  today: TFile
}

/**
 * Brings the notes back as they were written, the upper ones first. One whose
 * place is taken gets a number. Then the links that Obsidian would take to
 * another note are pointed at the one they are for: those of the restored
 * notes, and those of the notes and tasks that belong to them. A link that was
 * changed by hand since stays. After a failure, or a second press, the same
 * backup restores only what is still missing. A note deleted after it came
 * back stays deleted.
 */
export function restoreIssues(app: IssueApp, backup: IssueTrashBackup): Promise<IssueRestoreResult> {
  return inTurn(app, async () => {
    const failures: unknown[] = []
    const attempt = (work: () => Promise<void>) => work().catch((error: unknown) => void failures.push(error))

    const upperFirst = [...backup.issues].reverse()
    await attempt(async () => {
      for (const issue of upperFirst) {
        if (cameBackAs.has(issue.file)) continue
        const back = await restoreNote(app, issue)
        cameBackAs.set(issue.file, back)
        cameBack.add(back)
      }
    })
    const isStopped = failures.length > 0

    const result: IssueRestoreResult = { files: [], missingIssues: [], unsureIssues: [] }
    const restored: RestoredIssue[] = []
    for (const issue of upperFirst) {
      const today = fileToday(app, issue.file)
      if (!today) {
        result.missingIssues.push(issue.path)
        continue
      }
      result.files.push(today)
      restored.push({ issue, today })
      await attempt(async () => {
        if (await relinkNote(app, today, issue)) result.unsureIssues.push(today.path)
      })
    }
    // Not while one is missing: it may have been made all the same, and is known by its text then.
    if (!isStopped) for (const write of await findLostRefs(app, backup.folders, restored)) await attempt(write)
    if (failures.length > 0) throw failures[0]
    return result
  })
}

async function restoreNote(app: IssueApp, issue: TrashedIssue): Promise<TFile> {
  // Back already: from the trash by hand, or by a write that reported a failure.
  for (const path of [issue.path, issue.triedPath ?? issue.path]) {
    const there = fileAt(app, path)
    if (there && !cameBack.has(there) && (await app.vault.read(there)) === issue.content) return there
  }
  const folder = folderOf(issue.path)
  const base = issue.path.slice(folder === '' ? 0 : folder.length + 1).replace(/\.md$/, '')
  let name = ''
  const nameOf = (number?: number) => (name = number === undefined ? `${base}.md` : `${base} ${number}.md`)
  try {
    return await createNumbered(app, folder, nameOf, issue.content)
  } catch (error) {
    issue.triedPath = normalizePath(`${folder}/${name}`)
    throw error
  }
}

/** Points the links of a restored note at their notes. True when one of them is not known to lead to its own. */
async function relinkNote(app: IssueApp, file: TFile, issue: TrashedIssue): Promise<boolean> {
  const written = parseFrontmatterFromContent(issue.content)
  const now = parseFrontmatterFromContent(await app.vault.read(file))
  if (written && !now) return true
  let done = relink(app, { ...now }, written, file.path, issue)
  if (done.changed.length > 0) {
    try {
      await app.fileManager.processFrontMatter(file, (frontmatter: Frontmatter) => {
        done = relink(app, frontmatter, written, file.path, issue)
      })
    } catch (error) {
      // Written all the same? Else the next press would take it for a choice made by hand.
      const there = await readFreshFrontmatter(app, file).catch(() => undefined)
      if (there && done.changed.every((key) => isSameValue(there[key], done.settled[key]))) issue.settled = done.settled
      throw error
    }
  }
  issue.settled = done.settled
  return done.isUnsure
}

function relink(
  app: IssueApp,
  frontmatter: Frontmatter,
  written: Frontmatter | undefined,
  path: string,
  { links, settled }: TrashedIssue,
): { isUnsure: boolean; changed: LinkKey[]; settled: LinkFields } {
  const before = settled ?? written
  const done = { isUnsure: false, changed: [] as LinkKey[], settled: {} as LinkFields }
  for (const key of LINK_KEYS) {
    const value = frontmatter[key]
    done.settled[key] = before?.[key]
    // Changed by hand since: that choice stays.
    if (!isSameValue(value, before?.[key])) continue
    const isParent = key === ISSUE_PARENT_KEY
    // Under another issue of the same name by now. The mark is never changed here.
    if (isParent && readId(frontmatter[PARENT_REF.id]) !== readId(written?.[PARENT_REF.id])) continue

    const linked = links[key]
    const target = linked ? fileToday(app, linked) : null
    const there = leadsTo(app, value, path)
    const isLeftOut = settled !== undefined && linked !== undefined && isSameValue(value, undefined)
    if (there === target && !isLeftOut) continue
    // What the person has seen since is not rewritten: it may be their choice, and no mark tells.
    const mayWrite = isParent || !settled || !there
    if (target && mayWrite) {
      frontmatter[key] = done.settled[key] = linkTo(app, target, path)
      done.changed.push(key)
    } else if (!isParent) {
      // Another note of that name, and no mark to tell them apart, as a parent has.
      done.isUnsure = true
      if (linked && !settled) {
        delete frontmatter[key]
        done.settled[key] = undefined
        done.changed.push(key)
      }
    }
  }
  return done
}

/** A field that is empty is as good as none. */
function isSameValue(left: unknown, right: unknown): boolean {
  return (left ?? null) === (right ?? null)
}

/**
 * The writes that take the notes and tasks of the restored ones along, where
 * their link leads elsewhere by now: to a note made in the place of one that
 * is back under a number. Found in Obsidian's cache: there can be thousands.
 */
async function findLostRefs(
  app: IssueApp,
  folders: IssueTrashBackup['folders'],
  restored: readonly RestoredIssue[],
): Promise<(() => Promise<void>)[]> {
  const refKey = (id: string | null, name: string) => `${id} ${nameKey(name)}`
  const byRef = new Map<string, NewRef>()
  for (const { issue, today } of restored) {
    const id = readId(parseFrontmatterFromContent(issue.content)?.[ISSUE_ID_KEY])
    if (id !== null) byRef.set(refKey(id, issue.path), { target: today, id })
  }
  if (byRef.size === 0) return []
  const { ids } = await readFreshNotes(app, folders.issues)

  const lostRef = (file: TFile, keys: RefKeys, frontmatter: Frontmatter | undefined): NewRef | undefined => {
    const value = frontmatter?.[keys.link]
    const ref = byRef.get(refKey(readId(frontmatter?.[keys.id]), readWikilinkPath(value) ?? ''))
    if (!ref || leadsTo(app, value, file.path) === ref.target) return undefined
    // It may belong to another note with the same mark by now.
    const path = followRef(ids, frontmatter, keys)?.path ?? ref.target.path
    return path === ref.target.path ? ref : undefined
  }
  const writes: (() => Promise<void>)[] = []
  for (const [folder, keys] of [[folders.issues, PARENT_REF], [folders.tasks, TASK_REF]] as const) {
    for (const file of listFilesInFolder(app, folder, { markdownOnly: true })) {
      if (!lostRef(file, keys, app.metadataCache.getFileCache(file)?.frontmatter)) continue
      writes.push(() =>
        app.fileManager.processFrontMatter(file, (frontmatter: Frontmatter) => {
          const ref = lostRef(file, keys, frontmatter)
          if (ref) writeRef(app, frontmatter, keys, ref, file.path)
        }),
      )
    }
  }
  return writes
}

/** Where Obsidian takes a link, whatever its mark says. */
function leadsTo(app: IssueApp, value: unknown, sourcePath: string): TFile | null {
  return resolveLink(app, readWikilinkPath(value), sourcePath)
}

/** `file`, or the one it came back as; null while it is in the trash, or gone. */
function fileToday(app: IssueApp, file: TFile): TFile | null {
  let at = file
  for (let back = cameBackAs.get(at); back && back !== at; back = cameBackAs.get(at)) at = back
  return fileAt(app, at.path) === at ? at : null
}
