import type { TFile } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { AiTaskEditService } from '@/features/ai-task/services/AiTaskEditService'
import { readAiTaskConfig } from '@/features/ai-task/services/AiTaskFrontmatterReader'
import { extractTaskIdFromFrontmatter, generateTaskId, TASK_ID_FRONTMATTER_KEY } from '@/services/TaskIdManager'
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
 * reads the note as an AI task. `written` is told of each write here before
 * Obsidian indexes it, so `available` can hold the note to that revision.
 */
export async function prepareTaskForAiStart(
  plugin: TaskChutePluginLike,
  file: TFile,
  taskName: string,
  editService: Pick<AiTaskEditService, 'loadForTypeChange' | 'save'> = new AiTaskEditService(plugin.app),
  available: () => boolean = () => true,
  written?: () => void,
): Promise<TaskAiStartTarget | null> {
  const { app } = plugin
  const path = file.path
  const currentFile = () => file.path === path && app.vault.getAbstractFileByPath(path) === file && available()
  if (!currentFile()) return null
  const frontmatter = () => app.metadataCache.getFileCache(file)?.frontmatter ?? {}
  let changed = false

  let taskId = extractTaskIdFromFrontmatter(frontmatter()) ?? null
  if (!taskId) {
    const id = generateTaskId()
    let indexing: Promise<void> | undefined
    await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      if (!currentFile() || extractTaskIdFromFrontmatter(fm)) return
      indexing = waitForIndexed(app, path)
      fm[TASK_ID_FRONTMATTER_KEY] = id
    })
    if (!indexing) return null
    written?.()
    await indexing
    taskId = id
    changed = true
  }
  const currentTask = () => currentFile() && extractTaskIdFromFrontmatter(frontmatter()) === taskId
  if (!currentTask()) return null

  const current = frontmatter()
  if (readAiTaskConfig(current)) return { taskId, changed }

  const version = file.stat?.mtime
  const target = await editService.loadForTypeChange(file, current, taskName)
  if (!currentTask() || file.stat?.mtime !== version) return null
  let indexed: Promise<void> | undefined
  const saved = await editService.save(file, target.scheduledTime, {
    ...defaultAiLaunch(plugin.settings),
    prompt: target.prompt.trim().length > 0 ? target.prompt : taskName,
    recipePath: undefined,
  }, () => {
    if (!currentTask() || file.stat?.mtime !== version || readAiTaskConfig(frontmatter())) return false
    indexed = waitForIndexed(app, path)
    return true
  })
  if (!indexed || saved === undefined) return null
  // Adopt the note's revision only while it still holds our own write: a prompt
  // edited after the write must cancel the launch, not become its baseline.
  if (await app.vault.read(file) !== saved) return null
  written?.()
  await indexed
  return currentTask() ? { taskId, changed: true } : null
}
