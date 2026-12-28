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
  /** Its text as it came back, or as this backup last wrote it: a link that differs from it was changed by hand. */
  back?: string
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
  /**
   * Paths of today of the notes with a parent, goal or project that is not
   * known to be the one they had. The link was left out, or leads to a note
   * that may only have the same name.
   */
  unsureIssues: string[]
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
 * name their note has now, renamed or numbered. One whose note is gone, or
 * still in the trash, comes back as it was written while it leads nowhere, and
 * stays out while it would lead to another note of that name: the same backup
 * puts it in once its note is back. A note that a person took out of the trash
 * is written only to point such a link at its note, and only while its text is
 * as it was. After a failure, or a second press, the same backup restores only
 * what is still missing. A note deleted after it came back, or after trashing
 * it failed, stays deleted, and its tasks wait for their link until another
 * backup brings it back.
 */
export function restoreIssues(app: IssueApp, backup: IssueTrashBackup): Promise<IssueRestoreResult> {
  return inTurn(app, async () => {
    const files: TFile[] = []
    const missing = new Map<TFile, string>()
    const unsureIssues: string[] = []
    const failures: unknown[] = []
    for (const issue of [...backup.issues].reverse()) {
      if (!cameBackAs.has(issue.file)) {
        const back = await restoreNote(app, issue)
        cameBackAs.set(issue.file, back)
        cameBack.add(back)
      }
      const today = fileToday(app, issue.file)
      if (!today) {
        missing.set(issue.file, issue.path)
        continue
      }
      files.push(today)
      try {
        if (await relinkNote(app, today, issue)) unsureIssues.push(today.path)
      } catch (error) {
        failures.push(error)
      }
    }

    const missingTasks: string[] = []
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
    return { files, missingIssues: [...missing.values()], missingTasks, unsureIssues }
  })
}

async function restoreNote(app: IssueApp, issue: TrashedIssue): Promise<TFile> {
  // Back already: from the trash by hand, or by a write that reported a failure.
  for (const { path, content } of [issue, ...(issue.tried ? [issue.tried] : [])]) {
    const there = app.vault.getAbstractFileByPath(path)
    if (there instanceof TFile && !cameBack.has(there) && (await app.vault.read(there)) === content) {
      issue.back = content
      return there
    }
  }
  const folder = folderOf(issue.path)
  const base = issue.path.slice(folder === '' ? 0 : folder.length + 1).replace(/\.md$/, '')
  const content = withLinks(app, issue)
  let name = ''
  const nameOf = (number?: number) => (name = number === undefined ? `${base}.md` : `${base} ${number}.md`)
  try {
    const file = await createNumbered(app, folder, nameOf, content)
    issue.back = content
    return file
  } catch (error) {
    issue.tried = { path: normalizePath(`${folder}/${name}`), content }
    throw error
  }
}

/** The text for a new note: each link pointed at its note, or taken out while that is gone and it would lead to another. */
function withLinks(app: IssueApp, { content, path, links }: TrashedIssue): string {
  const written = fieldsOf(content)
  const changed: ChangedLinks = {}
  for (const key of LINK_KEYS) {
    const linked = links[key]
    const value = written?.[key]
    const leadsElsewhere = linked && !fileToday(app, linked.file) && resolveLink(app, readWikilinkPath(value), path)
    const link = leadsElsewhere ? undefined : currentLink(app, value, path, linked)
    if (link !== value) changed[key] = link
  }
  // As it was written, if need be: whoever puts it back looks at its links again.
  return withFields(content, changed) ?? content
}

/**
 * Points the links of a note that is back at their notes, but for those that
 * were changed by hand since. True when one is still out, or leads to a note
 * that is not known to be its own.
 */
async function relinkNote(app: IssueApp, file: TFile, issue: TrashedIssue): Promise<boolean> {
  const before = await app.vault.read(file)
  let relinked = relink(app, before, file.path, issue)
  if (relinked.content === before) return relinked.unsure
  let latest = before
  await app.vault.process(file, (now) => {
    latest = now
    relinked = relink(app, now, file.path, issue)
    return relinked.content
  })
  // Changed by hand just before, and so not written: it stays told apart.
  if (relinked.content !== latest) issue.back = relinked.content
  return relinked.unsure
}

function relink(app: IssueApp, now: string, path: string, { content, links, back = content }: TrashedIssue): { content: string; unsure: boolean } {
  const [written, cameBackWith, fields] = [content, back, now].map(fieldsOf)
  const changed: ChangedLinks = {}
  let unsure = false
  for (const key of LINK_KEYS) {
    if ((fields?.[key] ?? '') !== (cameBackWith?.[key] ?? '')) continue
    const linked = links[key]
    const leftOut = linked !== undefined && !cameBackWith?.[key]
    const value = leftOut ? written?.[key] : fields?.[key]
    const leadsTo = resolveLink(app, readWikilinkPath(value), path)
    const target = linked && fileToday(app, linked.file)
    if (!target) {
      unsure ||= leftOut || leadsTo !== null
      continue
    }
    const link = currentLink(app, value, path, linked)
    if (!leftOut && (link === value || leadsTo === target)) continue
    if (fields && (leftOut || now === back)) changed[key] = link
    else unsure = true
  }
  const relinked = withFields(now, changed)
  return { content: relinked ?? now, unsure: unsure || relinked === null }
}

type ChangedLinks = Partial<Record<(typeof LINK_KEYS)[number], unknown>>

function fieldsOf(content: string): Record<string, unknown> | undefined {
  return parseFrontmatterFromContent(content)
}

/**
 * `content` with these links, and without those that are undefined. Null when
 * that cannot be written without a change to anything else. A link that it has
 * no field for yet has all its fields written anew.
 */
function withFields(content: string, changed: ChangedLinks): string | null {
  const entries = Object.entries(changed)
  if (entries.length === 0) return content
  const { exists, frontmatter, contentStart } = getFrontMatterInfo(content)
  const body = exists ? content.slice(contentStart) : content
  const fields = fieldsOf(content) ?? {}
  const wanted = Object.fromEntries(Object.entries({ ...fields, ...changed }).filter(([, value]) => value !== undefined))

  let written: string
  if (entries.every(([key]) => key in fields)) {
    const change = isJson(frontmatter) ? changeInJson : changeInYaml
    const head = entries.reduce((text, [key, link]) => change(text, key, link), content.slice(0, contentStart))
    written = (/^---\s*---\s*$/.test(head) ? '' : head) + body
  } else {
    written = `---\n${stringifyYaml(wanted).trimEnd()}\n---\n${body}`
  }
  const now = getFrontMatterInfo(written)
  const sameBody = (now.exists ? written.slice(now.contentStart) : written) === body
  return sameBody && JSON.stringify(fieldsOf(written) ?? {}) === JSON.stringify(wanted) ? written : null
}

function isJson(fields: string): boolean {
  try {
    JSON.parse(fields)
    return true
  } catch {
    return false
  }
}

/** Fields as JSON are in one object, and may all be in one line. */
function changeInJson(fields: string, key: string, link: unknown): string {
  let depth = 0
  let from = 0
  let comma = -1
  for (const { 0: token, index } of fields.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],]/g)) {
    const closes = token === '}' || token === ']'
    if (depth === 1 && (closes || token === ',')) {
      const member = /^(\s*("(?:[^"\\]|\\.)*")\s*:\s*)[^]*?(\s*)$/.exec(fields.slice(from, index))
      if (member && JSON.parse(member[2]) === key) {
        if (link !== undefined) return fields.slice(0, from) + member[1] + JSON.stringify(link) + member[3] + fields.slice(index)
        // One comma goes with it: the one after it or, for the last, the one before it.
        return closes ? fields.slice(0, comma < 0 ? from : comma) + member[3] + fields.slice(index) : fields.slice(0, from) + fields.slice(index + 1)
      }
      comma = index
      from = index + 1
    }
    if (closes) depth -= 1
    else if (token === '{' || token === '[') {
      depth += 1
      if (depth === 1) from = index + 1
    }
  }
  return fields
}

/** The value may go on in the lines below, indented. A comment after it, or on lines of its own, is not a part of it. */
function changeInYaml(fields: string, key: string, link: unknown): string {
  const name = `^(?:${key}|"${key}"|'${key}')[ \\t]*:`
  if (link === undefined) return fields.replace(new RegExp(`${name}.*(?:\\r?\\n[ \\t]+.*)*\\r?\\n`, 'm'), '')
  const line = '(?:(?![ \\t]+#)[^\\r\\n])*'
  const value = `"(?:[^"\\\\]|\\\\[^])*"|'(?:[^']|'')*'|${line}(?:\\r?\\n[ \\t]+(?![ \\t#])${line})*`
  return fields.replace(new RegExp(`(${name})([ \\t]*)(?:${value})`, 'm'), (_all, start: string, space: string) => `${start}${space || ' '}${JSON.stringify(link)}`)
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
