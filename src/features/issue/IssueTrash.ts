/**
 * Moves issue and hypothesis notes to the trash, and brings them back.
 *
 * The tasks for a trashed note stay, without their link to it: a link left
 * there would quietly lead to the next note made with the same title.
 */
import { getFrontMatterInfo, stringifyYaml, TFile } from 'obsidian'
import { parseFrontmatterFromContent, readTaskFrontmatter } from '@/utils/taskFrontmatter'
import { isFileInFolder, listFilesInFolder } from '@/utils/vaultFiles'
import { readWikilinkPath } from '@/utils/wikilink'
import { ISSUE_PARENT_KEY, readIssueFields, TASK_ISSUE_KEY } from './IssueConfig'
import { createNumbered, folderOf, linkTo, readFreshFields, resolveLink, type IssueApp } from './IssueNoteFiles'

export interface TrashedIssue {
  path: string
  content: string
  /** The note its `parent_issue` led to. */
  parentPath: string | null
  /** Set once it is back. */
  restored?: TFile
}

export interface UnlinkedTask {
  file: TFile
  /** The issue or hypothesis it was for, and its `issue` as it was written. */
  issuePath: string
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
  /** Paths of tasks that are gone, so their link could not be put back. */
  missingTasks: string[]
}

/** Notes that would lose the issue they are under. */
export class IssueHasChildrenError extends Error {
  readonly name = 'IssueHasChildrenError'

  constructor(readonly children: readonly TFile[]) {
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

/** The last trash or restore of each vault, whichever repository started it. */
const turns = new WeakMap<object, Promise<unknown>>()

/** Runs one at a time: a second press waits, and then finds the work of the first done. */
function inTurn<T>(app: IssueApp, work: () => Promise<T>): Promise<T> {
  const turn = (turns.get(app.vault) ?? Promise.resolve()).then(work, work)
  turns.set(app.vault, turn)
  return turn
}

/**
 * Trashes the notes given and no others, the lower ones first. Refuses, with
 * nothing written, when a note that is not given is under one of the issues.
 * Throws {@link IssueTrashError} when it stops partway.
 */
export function trashIssues(app: IssueApp, folder: string, files: readonly TFile[]): Promise<IssueTrashBackup> {
  return inTurn(app, async () => {
    const given = new Set(files)
    const notes = new Map<TFile, { isIssue: boolean; parent: TFile | null }>()
    for (const file of listFilesInFolder(app, folder, { markdownOnly: true })) {
      const fields = await readFreshFields(app, file)
      notes.set(file, { isIssue: fields.type === 'question', parent: resolveLink(app, fields.parentLink, file.path) })
    }
    for (const file of given) {
      if (!notes.has(file)) throw new Error(`Not an issue or hypothesis note: ${file.path}`)
    }
    const left = [...notes].filter(
      ([file, { parent }]) => !given.has(file) && parent !== null && given.has(parent) && notes.get(parent)?.isIssue,
    )
    if (left.length > 0) throw new IssueHasChildrenError(left.map(([file]) => file))

    const tasks = await findTasks(app, folder, given)
    const backup: IssueTrashBackup = { issues: [], tasks: [] }
    try {
      for (const file of lowestFirst(given, (each) => notes.get(each)?.parent ?? null)) {
        for (const task of tasks.get(file) ?? []) await unlinkTask(app, task, file, backup)
        await trashNote(app, file, backup)
      }
    } catch (error) {
      throw new IssueTrashError(backup, error)
    }
    return backup
  })
}

function lowestFirst(files: ReadonlySet<TFile>, parentOf: (file: TFile) => TFile | null): TFile[] {
  const depth = (file: TFile): number => {
    // A loop written by hand ends the walk.
    const above = new Set([file])
    for (let at = parentOf(file); at && files.has(at) && !above.has(at); at = parentOf(at)) above.add(at)
    return above.size
  }
  return [...files].sort((left, right) => depth(right) - depth(left))
}

function linkedIssue(app: IssueApp, task: TFile, frontmatter: Record<string, unknown> | undefined): TFile | null {
  return resolveLink(app, readWikilinkPath(frontmatter?.[TASK_ISSUE_KEY]), task.path)
}

/** Read from every note, not from the link index, which has no plain paths. */
async function findTasks(app: IssueApp, folder: string, issues: ReadonlySet<TFile>): Promise<Map<TFile, TFile[]>> {
  const found = new Map<TFile, TFile[]>()
  for (const task of app.vault.getMarkdownFiles()) {
    if (isFileInFolder(task, folder)) continue
    const cache = app.metadataCache.getFileCache(task)
    const issue = linkedIssue(app, task, cache ? cache.frontmatter : await readTaskFrontmatter(app, task))
    if (issue && issues.has(issue)) found.set(issue, [...(found.get(issue) ?? []), task])
  }
  return found
}

async function unlinkTask(app: IssueApp, task: TFile, issue: TFile, backup: IssueTrashBackup): Promise<void> {
  await app.fileManager.processFrontMatter(task, (frontmatter: Record<string, unknown>) => {
    if (linkedIssue(app, task, frontmatter) !== issue) return
    backup.tasks.push({ file: task, issuePath: issue.path, value: frontmatter[TASK_ISSUE_KEY] })
    delete frontmatter[TASK_ISSUE_KEY]
  })
}

async function trashNote(app: IssueApp, file: TFile, backup: IssueTrashBackup): Promise<void> {
  const { path } = file
  const content = await app.vault.read(file)
  const { parentLink } = readIssueFields(parseFrontmatterFromContent(content))
  const trashed: TrashedIssue = { path, content, parentPath: resolveLink(app, parentLink, path)?.path ?? null }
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
 * tasks. A note whose place is taken gets a number, and the notes and tasks
 * of the same backup are pointed at its new name. After a failure, or a
 * second press, the same backup restores only what is still missing.
 */
export function restoreIssues(app: IssueApp, backup: IssueTrashBackup): Promise<IssueRestoreResult> {
  return inTurn(app, async () => {
    const restoredAt = (path: string | null) => backup.issues.find((issue) => issue.path === path)?.restored ?? null
    const files: TFile[] = []
    for (const issue of [...backup.issues].reverse()) {
      issue.restored ??= await restoreNote(app, issue, restoredAt(issue.parentPath))
      files.push(issue.restored)
    }

    const missingTasks: string[] = []
    const failures: unknown[] = []
    for (const task of backup.tasks) {
      if (task.settled) continue
      // By path: a task renamed since has its new one here, and one that a sync replaced is another object.
      const file = app.vault.getAbstractFileByPath(task.file.path)
      if (!(file instanceof TFile)) {
        missingTasks.push(task.file.path)
        continue
      }
      try {
        await relinkTask(app, file, task, restoredAt(task.issuePath))
        task.settled = true
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length > 0) throw failures[0]
    return { files, missingTasks }
  })
}

async function restoreNote(app: IssueApp, issue: TrashedIssue, parent: TFile | null): Promise<TFile> {
  // Back already, from the trash by hand or by a write that reported a failure.
  const there = app.vault.getAbstractFileByPath(issue.path)
  if (there instanceof TFile && (await app.vault.read(there)) === issue.content) return there
  const folder = folderOf(issue.path)
  const base = issue.path.slice(folder === '' ? 0 : folder.length + 1).replace(/\.md$/, '')
  const nameOf = (number?: number) => (number === undefined ? `${base}.md` : `${base} ${number}.md`)
  return createNumbered(app, folder, nameOf, withParent(app, issue, parent))
}

/** The note's text, its `parent_issue` pointed at `parent` where the link as written no longer leads there. */
function withParent(app: IssueApp, issue: TrashedIssue, parent: TFile | null): string {
  const { content, path, parentPath } = issue
  const frontmatter = parseFrontmatterFromContent(content) as Record<string, unknown> | undefined
  const link = currentLink(app, frontmatter?.[ISSUE_PARENT_KEY], path, parentPath, parent)
  if (link === frontmatter?.[ISSUE_PARENT_KEY]) return content
  const { from, to } = getFrontMatterInfo(content)
  const yaml = stringifyYaml({ ...frontmatter, [ISSUE_PARENT_KEY]: link }).trimEnd()
  return `${content.slice(0, from)}${yaml}\n${content.slice(to).replace(/^\r?\n/, '')}`
}

async function relinkTask(app: IssueApp, file: TFile, task: UnlinkedTask, issue: TFile | null): Promise<void> {
  await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
    const now = frontmatter[TASK_ISSUE_KEY]
    // Linked again by hand since: that choice stays.
    if (now !== undefined && now !== null && now !== '') return
    frontmatter[TASK_ISSUE_KEY] = currentLink(app, task.value, file.path, task.issuePath, issue)
  })
}

/** `value` as it was written, or a new link when `target`, once at `path`, moved or `value` now leads to another note. */
function currentLink(app: IssueApp, value: unknown, sourcePath: string, path: string | null, target: TFile | null): unknown {
  if (!target) return value
  const leadsTo = resolveLink(app, readWikilinkPath(value), sourcePath)
  const same = target.path === path && (leadsTo === null || leadsTo === target)
  return same ? value : linkTo(app, target, sourcePath)
}
