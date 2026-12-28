/**
 * Moves issue and hypothesis notes to the trash, and brings them back.
 *
 * The tasks for a trashed note stay, without their link to it: a link left
 * there would quietly lead to the next note made with the same title.
 */
import { getFrontMatterInfo, normalizePath, stringifyYaml, TFile } from 'obsidian'
import { parseFrontmatterFromContent, readTaskFrontmatter } from '@/utils/taskFrontmatter'
import { isFileInFolder, listFilesInFolder } from '@/utils/vaultFiles'
import { readWikilinkPath } from '@/utils/wikilink'
import { ISSUE_GOAL_KEY, ISSUE_PARENT_KEY, ISSUE_PROJECT_KEY, readIssueFields, TASK_ISSUE_KEY } from './IssueConfig'
import { createNumbered, folderOf, inTurn, linkTo, resolveLink, type IssueApp } from './IssueNoteFiles'
import { readFreshTree } from './IssueNoteReader'
import { ancestors, type IssueNode } from './IssueTreeModel'

/** The note a link led to. The file has its name of today; `path` is the one the link was written for. */
interface LinkedFile {
  file: TFile
  path: string
}

const LINK_KEYS = [ISSUE_PARENT_KEY, ISSUE_GOAL_KEY, ISSUE_PROJECT_KEY] as const

export interface TrashedIssue {
  file: TFile
  path: string
  content: string
  /** Where its links led. */
  links: Partial<Record<(typeof LINK_KEYS)[number], LinkedFile>>
  /** The last write that reported a failure: the note may be there all the same. */
  tried?: { path: string; content: string }
}

export interface UnlinkedTask {
  file: TFile
  /** The issue or hypothesis it was for, and its `issue` as it was written. */
  issue: LinkedFile
  value: unknown
  /** Set once its link is back, or was found replaced by hand. */
  settled?: boolean
}

/** What was trashed and unlinked. Restoring marks in it what is done, so keep and pass the same object. */
export interface IssueTrashBackup {
  /** In the order they were trashed. */
  issues: TrashedIssue[]
  tasks: UnlinkedTask[]
}

export interface IssueRestoreResult {
  files: TFile[]
  /**
   * Paths, as the backup has them, of notes that are gone and that it does not
   * make: each came back before, or was still there when the trashing stopped.
   * A link of their tasks that is not back yet stays out.
   */
  missingIssues: string[]
  /** Paths of tasks that are gone, so their link could not be put back. */
  missingTasks: string[]
}

/**
 * How long Obsidian's cache may still have a task as it was before its last
 * write. Reading every task instead would be slow on a phone with thousands.
 */
const CACHE_MAY_LAG_MS = 60_000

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
 * stops partway.
 */
export function trashIssues(
  app: IssueApp,
  folders: { issues: string; tasks: string },
  files: readonly TFile[],
): Promise<IssueTrashBackup> {
  return inTurn(app, async () => {
    const { byPath } = await readFreshTree(app, folders.issues)
    const given = new Map<IssueNode, TFile>()
    for (const file of files) {
      const node = byPath.get(file.path)
      if (!node || app.vault.getAbstractFileByPath(file.path) !== file) {
        throw new Error(`Not an issue or hypothesis note: ${file.path}`)
      }
      given.set(node, file)
    }
    const left = [...given.keys()].flatMap((node) => node.children).filter((child) => !given.has(child))
    if (left.length > 0) throw new IssueHasChildrenError(left.map(({ issue }) => issue.path))

    const tasks = await findTasks(app, folders, new Set(files))
    const lowestFirst = [...given].sort(([left], [right]) => ancestors(right).length - ancestors(left).length)
    const backup: IssueTrashBackup = { issues: [], tasks: [] }
    try {
      for (const [, file] of lowestFirst) {
        for (const task of tasks.get(file) ?? []) await unlinkTask(app, task, file, backup)
        await trashNote(app, file, backup)
      }
    } catch (error) {
      throw new IssueTrashError(backup, error)
    }
    return backup
  })
}

function linkedIssue(app: IssueApp, task: TFile, frontmatter: Record<string, unknown> | undefined): TFile | null {
  return resolveLink(app, readWikilinkPath(frontmatter?.[TASK_ISSUE_KEY]), task.path)
}

/**
 * The tasks of each issue: those in the task folder, and notes elsewhere that
 * Obsidian's link index has. Not found, and left as it is: a note outside the
 * task folder whose `issue` is a plain path, which the index does not have, or
 * a link written a moment ago, which it does not have yet.
 */
async function findTasks(
  app: IssueApp,
  folders: { issues: string; tasks: string },
  issues: ReadonlySet<TFile>,
): Promise<Map<TFile, TFile[]>> {
  const candidates = new Set(listFilesInFolder(app, folders.tasks, { markdownOnly: true }))
  for (const [path, targets] of Object.entries(app.metadataCache.resolvedLinks)) {
    if (![...issues].some((issue) => targets[issue.path])) continue
    const note = app.vault.getAbstractFileByPath(path)
    if (note instanceof TFile) candidates.add(note)
  }
  const found = new Map<TFile, TFile[]>()
  for (const task of candidates) {
    if (isFileInFolder(task, folders.issues)) continue
    const cache = app.metadataCache.getFileCache(task)
    // A clock ahead of this one counts as just now.
    const justWritten = Date.now() - task.stat.mtime < CACHE_MAY_LAG_MS
    const issue = linkedIssue(app, task, cache && !justWritten ? cache.frontmatter : await readTaskFrontmatter(app, task))
    if (issue && issues.has(issue)) found.set(issue, [...(found.get(issue) ?? []), task])
  }
  return found
}

async function unlinkTask(app: IssueApp, task: TFile, issue: TFile, backup: IssueTrashBackup): Promise<void> {
  await app.fileManager.processFrontMatter(task, (frontmatter: Record<string, unknown>) => {
    if (linkedIssue(app, task, frontmatter) !== issue) return
    backup.tasks.push({ file: task, issue: { file: issue, path: issue.path }, value: frontmatter[TASK_ISSUE_KEY] })
    delete frontmatter[TASK_ISSUE_KEY]
  })
}

async function trashNote(app: IssueApp, file: TFile, backup: IssueTrashBackup): Promise<void> {
  const { path } = file
  const content = await app.vault.read(file)
  const { parentLink, goalLink, projectLink } = readIssueFields(parseFrontmatterFromContent(content))
  const linked = (link: string | null): LinkedFile | undefined => {
    const to = resolveLink(app, link, path)
    return to ? { file: to, path: to.path } : undefined
  }
  const links = { [ISSUE_PARENT_KEY]: linked(parentLink), [ISSUE_GOAL_KEY]: linked(goalLink), [ISSUE_PROJECT_KEY]: linked(projectLink) }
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

/**
 * Brings the notes back, the upper ones first, and then the links of their
 * tasks. A note whose place is taken gets a number. Links are pointed at the
 * name their note has now, renamed or numbered; one whose note is gone, or
 * still in the trash, comes back as it was written. After a failure, or a
 * second press, the same backup restores only what is still missing. A note
 * deleted after it came back, or after trashing it failed, stays deleted, and
 * its tasks wait for their link until another backup brings it back.
 */
export function restoreIssues(app: IssueApp, backup: IssueTrashBackup): Promise<IssueRestoreResult> {
  return inTurn(app, async () => {
    const files: TFile[] = []
    const missing = new Map<TFile, string>()
    for (const issue of [...backup.issues].reverse()) {
      if (!cameBackAs.has(issue.file)) {
        const back = await restoreNote(app, issue)
        cameBackAs.set(issue.file, back)
        cameBack.add(back)
      }
      const today = fileToday(app, issue.file)
      if (today) files.push(today)
      else missing.set(issue.file, issue.path)
    }

    const missingTasks: string[] = []
    const failures: unknown[] = []
    for (const task of backup.tasks) {
      if (task.settled) continue
      if (!fileToday(app, task.issue.file)) {
        missing.set(task.issue.file, task.issue.path)
        continue
      }
      // By path: a task renamed since has its new one here, and one that a sync replaced is another object.
      const file = app.vault.getAbstractFileByPath(task.file.path)
      if (!(file instanceof TFile)) {
        missingTasks.push(task.file.path)
        continue
      }
      try {
        await relinkTask(app, file, task)
        task.settled = true
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length > 0) throw failures[0]
    return { files, missingIssues: [...missing.values()], missingTasks }
  })
}

async function restoreNote(app: IssueApp, issue: TrashedIssue): Promise<TFile> {
  // Back already: from the trash by hand, or by a write that reported a failure.
  for (const { path, content } of [issue, ...(issue.tried ? [issue.tried] : [])]) {
    const there = app.vault.getAbstractFileByPath(path)
    if (there instanceof TFile && !cameBack.has(there) && (await app.vault.read(there)) === content) return there
  }
  const folder = folderOf(issue.path)
  const base = issue.path.slice(folder === '' ? 0 : folder.length + 1).replace(/\.md$/, '')
  const content = withLinks(app, issue)
  let name = ''
  const nameOf = (number?: number) => (name = number === undefined ? `${base}.md` : `${base} ${number}.md`)
  try {
    return await createNumbered(app, folder, nameOf, content)
  } catch (error) {
    issue.tried = { path: normalizePath(`${folder}/${name}`), content }
    throw error
  }
}

/** The note's text, each link that no longer leads to its note pointed at it. */
function withLinks(app: IssueApp, { content, path, links }: TrashedIssue): string {
  const frontmatter = parseFrontmatterFromContent(content) as Record<string, unknown> | undefined
  const changed: Record<string, unknown> = {}
  for (const key of LINK_KEYS) {
    const link = currentLink(app, frontmatter?.[key], path, links[key])
    if (link !== frontmatter?.[key]) changed[key] = link
  }
  if (Object.keys(changed).length === 0) return content
  const { from, to } = getFrontMatterInfo(content)
  const yaml = stringifyYaml({ ...frontmatter, ...changed }).trimEnd()
  return `${content.slice(0, from)}${yaml}\n${content.slice(to).replace(/^\r?\n/, '')}`
}

async function relinkTask(app: IssueApp, file: TFile, task: UnlinkedTask): Promise<void> {
  await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
    const now = frontmatter[TASK_ISSUE_KEY]
    // Linked again by hand since: that choice stays.
    if (now !== undefined && now !== null && now !== '') return
    frontmatter[TASK_ISSUE_KEY] = currentLink(app, task.value, file.path, task.issue)
  })
}

/** `value` as it was written, or a new link when its note has another name now, or `value` leads to another note. */
function currentLink(app: IssueApp, value: unknown, sourcePath: string, linked: LinkedFile | undefined): unknown {
  const target = linked && fileToday(app, linked.file)
  if (!target) return value
  const leadsTo = resolveLink(app, readWikilinkPath(value), sourcePath)
  const same = target.path === linked.path && (leadsTo === null || leadsTo === target)
  return same ? value : linkTo(app, target, sourcePath)
}

/** `file`, or the one it came back as; null while it is in the trash, or gone. */
function fileToday(app: IssueApp, file: TFile): TFile | null {
  let at = file
  for (let back = cameBackAs.get(at); back && back !== at; back = cameBackAs.get(at)) at = back
  return app.vault.getAbstractFileByPath(at.path) === at ? at : null
}
