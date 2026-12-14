import { TFile, type App } from 'obsidian'
import type { TaskData } from '@/types'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { readTaskFrontmatter } from '@/utils/taskFrontmatter'
import { resolveTaskProjectFile } from './instructions/ProjectInstructionsProvider'

type ProjectApp = Pick<App, 'vault' | 'metadataCache'>

export function taskProjectFields(
  app: ProjectApp,
  taskPath: string,
  metadata?: Record<string, unknown>,
): Pick<TaskData, 'project' | 'projectPath' | 'projectTitle'> {
  const project = metadata?.project
  const explicit = metadata?.project_path
  // A broken explicit path must not fall through to another file of the same name.
  const file = resolveTaskProjectFile(app, taskPath, typeof explicit === 'string' && explicit.trim()
    ? { project_path: explicit }
    : metadata)
  // Never infer a write destination from the basename of a broken link.
  const note = file?.extension === 'md' && file.path !== taskPath ? file : undefined
  return {
    project: typeof project === 'string' && project.trim() ? project : undefined,
    projectPath: note?.path,
    projectTitle: note?.basename,
  }
}

/** Refresh just the link. Duplicates may have their own schedule and reminders. */
export async function refreshTaskProject(app: ProjectApp, task: TaskData): Promise<void> {
  const file = app.vault.getAbstractFileByPath(task.path)
  const metadata = file instanceof TFile ? await readTaskFrontmatter(app, file) : undefined
  const id = extractTaskIdFromFrontmatter(metadata)
  const current = task.taskId && id && id !== task.taskId ? undefined : metadata
  Object.assign(task, taskProjectFields(app, task.path, current))
  const frontmatter = { ...task.frontmatter }
  for (const key of ['project', 'project_path']) {
    if (current && key in current) frontmatter[key] = current[key]
    else delete frontmatter[key]
  }
  task.frontmatter = frontmatter
}

export function projectLogFields(task: TaskData) {
  return {
    project_path: task.projectPath || null,
    project: task.projectTitle ? `[[${task.projectTitle}]]` : null,
  }
}
