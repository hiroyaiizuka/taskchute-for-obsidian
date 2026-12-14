import { Notice, type App, type TFile } from 'obsidian'
import { t } from '@/i18n'
import type { PathManagerLike } from '@/types'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { readTaskFrontmatter } from '@/utils/taskFrontmatter'
import { trashEffectText } from '@/features/goal/ui/trashWording'
import { applyProjectLink } from './projectLink'
import { taskProjectFields } from './taskProject'

/**
 * Deletes a project after asking, the same from the goal tree and the
 * project board: its note goes to the trash, and every task linked to it
 * stays but loses the link. Resolves true when the note was trashed.
 */
export async function confirmAndDeleteProject(
  app: App,
  pathManager: Pick<PathManagerLike, 'getTaskFolderPath' | 'getProjectFolderPath'>,
  file: TFile,
  name: string,
): Promise<boolean> {
  // Use the same destination as comment sync, including legacy literal names.
  const linked = (task: TFile, metadata?: Record<string, unknown>) =>
    taskProjectFields({ app, plugin: { pathManager } }, task.path, metadata).projectPath === file.path
  const tasks: TFile[] = []
  for (const task of listFilesInFolder(app, pathManager.getTaskFolderPath(), { markdownOnly: true })) {
    const metadata = app.metadataCache.getFileCache(task)?.frontmatter ?? await readTaskFrontmatter(app, task)
    if (linked(task, metadata)) tasks.push(task)
  }
  const lines = [
    trashEffectText(app, t('goals.deleteProject.trash', 'The project note goes to the trash (you can restore it from there).')),
  ]
  if (tasks.length > 0) {
    lines.push(t('goals.deleteProject.tasks', 'Its tasks stay, only the link is removed: {count}', { count: String(tasks.length) }))
  }
  const confirmed = await showConfirmModal(app, {
    title: t('goals.delete.title', 'Delete "{name}"?', { name }),
    message: lines.join('\n'),
    confirmText: t('goals.delete.confirm', 'Delete'),
    cancelText: t('common.cancel', 'Cancel'),
    destructive: true,
  })
  if (!confirmed) return false
  try {
    for (const taskFile of tasks) {
      await app.fileManager.processFrontMatter(taskFile, (frontmatter: Record<string, unknown>) => {
        if (linked(taskFile, frontmatter)) applyProjectLink(frontmatter, null)
      })
    }
    await app.fileManager.trashFile(file)
    new Notice(t('goals.deleteProject.done', 'Deleted the project "{name}".', { name }), 2000)
    return true
  } catch (error) {
    console.error('[Project] Could not delete', file.path, error)
    new Notice(t('goals.deleteProject.failed', 'Could not delete the project.'))
    return false
  }
}
