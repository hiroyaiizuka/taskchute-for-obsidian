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
  const link = readWikilinkPath(project)
  if (!link || typeof project !== 'string') return null
  if (link.includes('/') || project.includes('|') || project.includes('#')) {
    return resolveTaskProjectFile(app, taskPath, metadata)
  }
  // Older pickers stored only a basename, even if Obsidian would resolve it
  // to a sibling of the task. Only a unique project is safe to write to.
  const folder = plugin.pathManager.getProjectFolderPath()
  const name = link.replace(/\.md$/iu, '')
  const matches = listFilesInFolder(app, folder, { markdownOnly: true })
    .filter(file => file.basename === name && file.path !== taskPath)
  return matches.length === 1 ? matches[0] : null
}

export function taskProjectFields(
  context: TaskProjectContext,
  taskPath: string,
  metadata?: Record<string, unknown>,
): Pick<TaskData, 'project' | 'projectPath' | 'projectTitle'> {
  const project = metadata?.project
  const file = projectFile(context, taskPath, metadata)
  const note = file?.extension === 'md' && file.path !== taskPath ? file : undefined
  return {
    project: typeof project === 'string' && project.trim() ? project : undefined,
    projectPath: note?.path,
    projectTitle: note?.basename,
  }
}

/** Refresh just the link. Duplicates may have their own schedule and reminders. */
export async function refreshTaskProject(context: TaskProjectContext, task: TaskData): Promise<boolean> {
  const { app } = context
  const file = app.vault.getAbstractFileByPath(task.path)
  const metadata = file instanceof TFile ? await readTaskFrontmatter(app, file) : undefined
  const id = extractTaskIdFromFrontmatter(metadata)
  const current = task.taskId && id !== task.taskId ? undefined : metadata
  Object.assign(task, taskProjectFields(context, task.path, current))
  const frontmatter = { ...task.frontmatter }
  for (const key of ['project', 'project_path']) {
    if (current && key in current) frontmatter[key] = current[key]
    else delete frontmatter[key]
  }
  task.frontmatter = frontmatter
  // A failed read or an unverified identity is not an instruction to unlink.
  return current !== undefined
}

export function projectLogFields(task: TaskData) {
  return {
    project_path: task.projectPath || null,
    project: task.projectTitle ? `[[${task.projectTitle}]]` : null,
  }
}
