import { Notice, TFile, type App } from 'obsidian'
import { t } from '@/i18n'
import { lateIds, startedNote } from './observedRename'
import { extractTaskIdFromFrontmatter } from './TaskIdManager'
import { readTaskFrontmatter } from '@/utils/taskFrontmatter'
import type { TaskInstance } from '@/types'

type RowNote = { file?: TFile | null; taskId?: string }

type NoteApp = { vault: { getAbstractFileByPath(path: string): unknown } }

export class TaskNoteChanged extends Error {}

export function notifyNoteChanged(error: unknown) {
  if (!(error instanceof TaskNoteChanged)) return false
  new Notice(t('taskChuteView.notices.taskNoteChanged'))
  return true
}

/** Check the actual fields at the write, even if the index still describes the old task. */
export function requireTaskNote(
  app: NoteApp, task: RowNote, fields: Record<string, unknown> | undefined, row?: TaskInstance, target = task.file,
) {
  const { file, taskId } = task
  const original = row?.state === 'done' ? startedNote(app, row.date, row.instanceId) : undefined
  if (file !== target || !(file instanceof TFile) || app.vault.getAbstractFileByPath(file.path) !== file ||
      (original !== undefined && original !== file) || !fields ||
      extractTaskIdFromFrontmatter(fields) !== (taskId ?? lateIds.get(file))) {
    throw new TaskNoteChanged()
  }
  return file
}

export async function readRowNote(app: Pick<App, 'vault' | 'metadataCache'>, file: TFile) {
  const { path, stat } = file
  const mtime = stat?.mtime
  const fields = await readTaskFrontmatter(app, file)
  if (file.path !== path || file.stat?.mtime !== mtime) throw new TaskNoteChanged()
  return fields
}
