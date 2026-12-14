import { TFile, type App } from 'obsidian'
import type { PathManagerLike, TaskData } from '@/types'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { readTaskFrontmatter } from '@/utils/taskFrontmatter'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { readWikilinkPath } from '@/utils/wikilink'
import { resolveTaskProjectFile } from './instructions/ProjectInstructionsProvider'

export interface TaskProjectContext {
  app: Pick<App, 'vault' | 'metadataCache'>
  plugin: { pathManager: Pick<PathManagerLike, 'getProjectFolderPath'> }
}

type Destination = { project: unknown; projectPath: unknown; target: Pick<TFile, 'path'> }

// A sync can replace both the TFile and the board row. Scope the guard to
// the vault, path and task ID. Legacy notes without an ID only match each other.
const destinations = new WeakMap<App['vault'], Map<string, Destination>>()
const previousKeys = new WeakMap<TFile, { key: string; id?: string }>()

function taskDestination(vault: App['vault'], file: TFile, metadata: Record<string, unknown>) {
  let records = destinations.get(vault)
  if (!records) {
    records = new Map<string, Destination>()
    destinations.set(vault, records)
  }
  const id = extractTaskIdFromFrontmatter(metadata)
  const key = JSON.stringify([file.path, id])
  // Obsidian preserves the TFile across moves.
  const previous = previousKeys.get(file)
  if (previous && previous.id === id && previous.key !== key) {
    const known = records.get(previous.key)
    if (known) {
      records.delete(previous.key)
      records.set(key, known)
    }
  }
  if (previous?.key !== key) previousKeys.set(file, { key, id })
  return { records, key }
}

export function rememberTaskProject(
  vault: App['vault'],
  file: TFile,
  metadata: Record<string, unknown>,
  target: TFile | null,
): void {
  const { records, key } = taskDestination(vault, file, metadata)
  if (target) records.set(key, { project: metadata.project, projectPath: metadata.project_path, target })
  else records.delete(key)
}

function projectFile(
  { app, plugin }: TaskProjectContext,
  taskPath: string,
  metadata?: Record<string, unknown>,
): TFile | null {
  const explicit = metadata?.project_path
  if (typeof explicit === 'string' && explicit.trim()) {
    // A broken explicit path must not fall through to a short link.
    return resolveTaskProjectFile(app, taskPath, { project_path: explicit })
  }
  const project = metadata?.project
  if (typeof project !== 'string') return null
  // The old picker used the actual basename. A trailing ".md" or "#2"
  // can therefore be part of the name, even when a shorter note exists.
  const value = project.trim()
  const literal = (value.match(/^\[\[(.*)\]\]$/u)?.[1] ?? value).split('|')[0].trim()
  if (!literal) return null
  const link = readWikilinkPath(project)
  if (literal.includes('/') && (literal !== link || /\.md$/iu.test(literal))) {
    // A # in the folder is not a heading delimiter. Try the actual path
    // before interpreting a heading or extension on the final component.
    const heading = literal.indexOf('#', literal.lastIndexOf('/'))
    const base = heading < 0 ? literal : literal.slice(0, heading).trim()
    for (const name of new Set([literal, base, base.replace(/\.md$/iu, '')])) {
      const path = `${name}.md`
      const exact = resolveTaskProjectFile(app, taskPath, { project_path: path })
        ?? app.metadataCache.getFirstLinkpathDest(path, taskPath)
      if (exact instanceof TFile && exact.basename === name.split('/').pop()) return exact
    }
  }
  if (link?.includes('/')) return resolveTaskProjectFile(app, taskPath, metadata)
  // Aliases and headings don't qualify a short link. Never use Obsidian's
  // nearest same-named sibling as the write destination.
  const folder = plugin.pathManager.getProjectFolderPath()
  const files = listFilesInFolder(app, folder, { markdownOnly: true })
  for (const name of new Set([literal, link, link?.replace(/\.md$/iu, '')])) {
    if (!name) continue
    const matches = files.filter(file => file.basename === name && file.path !== taskPath)
    if (matches.length) return matches.length === 1 ? matches[0] : null
  }
  return null
}

export function taskProjectFields(
  context: TaskProjectContext,
  taskPath: string,
  metadata?: Record<string, unknown>,
  fromNote = false,
): Pick<TaskData, 'project' | 'projectPath' | 'projectTitle'> {
  const project = metadata?.project
  const file = projectFile(context, taskPath, metadata)
  let note = file?.extension === 'md' && file.path !== taskPath ? file : undefined
  const task = context.app.vault.getAbstractFileByPath(taskPath)
  if (task instanceof TFile && metadata) {
    const { records, key } = taskDestination(context.app.vault, task, metadata)
    const known = records.get(key)
    if (known && known.project === project && known.projectPath === metadata.project_path) {
      // A deletion must not turn Atlas#2 into a heading on Atlas, or pick
      // another folder's Atlas. A restored target can resolve again.
      if (note?.path !== known.target.path) note = undefined
      else known.target = note
    } else if (!known || fromNote) {
      // A stale cache must not displace a binding verified against the note.
      rememberTaskProject(context.app.vault, task, metadata, note ?? null)
    }
  }
  return {
    project: typeof project === 'string' && project.trim() ? project : undefined,
    projectPath: note?.path,
    projectTitle: note?.basename,
  }
}

/** Both fields must come from the same read, including when either was removed. */
export function copyTaskProject(frontmatter: Record<string, unknown>, current?: Record<string, unknown>): void {
  for (const key of ['project', 'project_path']) {
    if (current && key in current) frontmatter[key] = current[key]
    else delete frontmatter[key]
  }
}

/** Refresh just the link. Duplicates may have their own schedule and reminders. */
export async function refreshTaskProject(context: TaskProjectContext, task: TaskData): Promise<boolean> {
  const { app } = context
  const file = app.vault.getAbstractFileByPath(task.path)
  const metadata = file instanceof TFile ? await readTaskFrontmatter(app, file) : undefined
  const id = extractTaskIdFromFrontmatter(metadata)
  const current = task.taskId && id !== task.taskId ? undefined : metadata
  // The task note itself may have been re-created since this row was loaded.
  if (file instanceof TFile && current && task.projectPath && task.taskId === id) {
    const { records, key } = taskDestination(app.vault, file, current)
    if (!records.has(key)) records.set(key, {
      project: task.project ?? task.frontmatter?.project,
      projectPath: task.frontmatter?.project_path,
      target: { path: task.projectPath },
    })
  }
  Object.assign(task, taskProjectFields(context, task.path, current, true))
  task.frontmatter = { ...task.frontmatter }
  copyTaskProject(task.frontmatter, current)
  // A failed read or an unverified identity is not an instruction to unlink.
  return current !== undefined
}

export function projectLogFields(task: TaskData) {
  return {
    project_path: task.projectPath || null,
    project: task.projectTitle ? `[[${task.projectTitle}]]` : null,
  }
}
