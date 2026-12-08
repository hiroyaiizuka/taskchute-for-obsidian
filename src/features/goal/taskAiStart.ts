import type { TFile } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { AiTaskEditService } from '@/features/ai-task/services/AiTaskEditService'
import { readAiTaskConfig } from '@/features/ai-task/services/AiTaskFrontmatterReader'
import { TaskIdManager, extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { waitForIndexed } from './GoalLinks'
import { defaultAiLaunch } from './defaultAiLaunch'

export interface TaskAiStartTarget {
  taskId: string
  /** Whether the note was written (a taskId added, or made an AI task). */
  changed: boolean
}

/**
 * Readies a task note for the goal tree's "AI ▾": gives it a taskId when it
 * has none and, when it is a human task, makes it an AI task on the default
 * AI, in the default execution mode (defaultAiLaunch), with the Prompt section it already holds (its name when it holds none).
 * Resolves once the metadata cache has the change, so the start that follows
 * reads the note as an AI task.
 */
export async function prepareTaskForAiStart(
  plugin: TaskChutePluginLike,
  file: TFile,
  taskName: string,
  editService: Pick<AiTaskEditService, 'loadForTypeChange' | 'save'> = new AiTaskEditService(plugin.app),
): Promise<TaskAiStartTarget | null> {
  const { app } = plugin
  const frontmatter = () => app.metadataCache.getFileCache(file)?.frontmatter ?? {}
  let changed = false

  let taskId = extractTaskIdFromFrontmatter(frontmatter()) ?? null
  if (!taskId) {
    const indexed = waitForIndexed(app, file.path)
    taskId = await new TaskIdManager(plugin).ensureTaskIdForFile(file)
    await indexed
    changed = true
  }
  if (!taskId) return null

  const current = frontmatter()
  if (readAiTaskConfig(current)) return { taskId, changed }

  const target = await editService.loadForTypeChange(file, current, taskName)
  const indexed = waitForIndexed(app, file.path)
  await editService.save(file, target.scheduledTime, {
    ...defaultAiLaunch(plugin.settings),
    prompt: target.prompt.trim().length > 0 ? target.prompt : taskName,
    recipePath: undefined,
  })
  await indexed
  return { taskId, changed: true }
}
