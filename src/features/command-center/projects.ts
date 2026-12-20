import { TFile } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import type { AiRunRecord } from '@/features/ai-task/types'
import { isProjectInstructionsFrontmatter } from '@/features/project/instructions/ProjectInstructionsConfig'
import { projectName } from '@/features/project/projectName'
import { taskProjectFields } from '@/features/project/taskProject'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { listFilesInFolder } from '@/utils/vaultFiles'

export function isLive(run: AiRunRecord): boolean {
  return run.host !== 'shell' && !run.viewClosed && run.cliEndedAt === undefined
    && (run.status === 'starting' || run.status === 'running' || run.status === 'stopping')
}

interface Group {
  name: string
  path: string
  runs: AiRunRecord[]
}

export function projectGroups(plugin: TaskChutePluginLike, runs: AiRunRecord[]) {
  const { app, pathManager, settings } = plugin
  const projects = new Map<string, Group>()
  const unlinked: AiRunRecord[] = []
  const folder = pathManager.getProjectFolderPath()
  for (const file of folder ? listFilesInFolder(app, folder, { markdownOnly: true }) : []) {
    const fields = app.metadataCache.getFileCache(file)?.frontmatter
    if (isProjectInstructionsFrontmatter(fields)) continue
    const name = projectName(file.basename, fields, settings.projectTitlePrefix ?? '')
    projects.set(file.path, { name, path: file.path, runs: [] })
  }
  for (const run of runs.filter(isLive)) {
    const task = app.vault.getAbstractFileByPath(run.taskPath)
    const fields = task instanceof TFile ? app.metadataCache.getFileCache(task)?.frontmatter : undefined
    const matches = fields && (!run.taskId || run.taskId === extractTaskIdFromFrontmatter(fields))
    const path = matches ? taskProjectFields({ app, plugin }, run.taskPath, fields).projectPath : undefined
    const project = path ? projects.get(path) : undefined
    if (project) project.runs.push(run)
    else unlinked.push(run)
  }
  const groups = [...projects.values()].sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path))
  return { groups, unlinked }
}
