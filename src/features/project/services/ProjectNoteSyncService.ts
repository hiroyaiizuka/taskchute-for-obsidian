import { App, TFile } from 'obsidian'
import type { DayComment, PathManagerLike, TaskInstance } from '@/types'
import { t } from '@/i18n'
import {
  addRunningLogEntry,
  ensureLogSection as ensureLogSectionInMarkdown,
  findLogSection,
  formatExecutionCommentLines,
  formatRunningCommentLines,
  removeRunningLogEntry,
  splitLogSection,
  updateRunningLogEntry,
  upsertLogEntry as upsertLogEntryInMarkdown,
} from './projectNoteLogMarkdown'

export type RunningCommentSyncChange =
  | { type: 'add'; dateKey?: string; comment: Pick<DayComment, 'at' | 'text'> }
  | {
      type: 'update'
      dateKey?: string
      previous: Pick<DayComment, 'at' | 'text'>
      comment: Pick<DayComment, 'at' | 'text'>
    }
  | { type: 'delete'; dateKey?: string; comment: Pick<DayComment, 'at' | 'text'> }

/**
 * Syncs task comments (both running and post-execution) to related project notes' log section.
 */
export class ProjectNoteSyncService {
  private static readonly writeQueues = new Map<string, Promise<unknown>>()

  private app: App
  private pathManager: PathManagerLike

  constructor(app: App, pathManager: PathManagerLike) {
    this.app = app
    this.pathManager = pathManager
  }

  // プロジェクトノートパスを取得
  getProjectNotePath(inst: TaskInstance): string | null {
    if (!inst?.task?.projectPath && !inst?.task?.projectTitle) return null

    if (inst.task.projectPath) {
      return inst.task.projectPath
    }

    const projectFolderPath = this.pathManager.getProjectFolderPath()
    if (!projectFolderPath) return null
    const projectPath = `${projectFolderPath}/${inst.task.projectTitle}.md`
    const file = this.app.vault.getAbstractFileByPath(projectPath)
    return file ? projectPath : null
  }

  // ログセクションを検出または作成
  ensureLogSection(content: string): { exists: boolean; position: number; content: string } {
    const logHeading = t('taskChuteView.project.logHeading', '## Log')
    return ensureLogSectionInMarkdown(content, logHeading)
  }

  formatDateString(date: Date): string {
    const y = date.getFullYear()
    const m = (date.getMonth() + 1).toString().padStart(2, '0')
    const d = date.getDate().toString().padStart(2, '0')
    return `${y}-${m}-${d}`
  }

  private resolveDateString(inst: TaskInstance, fallbackDateKey?: string): string {
    if (inst.startTime) {
      const parsed = new Date(inst.startTime)
      if (!Number.isNaN(parsed.getTime())) {
        return this.formatDateString(parsed)
      }
    }
    if (fallbackDateKey && /^\d{4}-\d{2}-\d{2}$/.test(fallbackDateKey)) {
      return fallbackDateKey
    }
    return this.formatDateString(new Date())
  }

  private resolveTaskDisplayTitle(inst: TaskInstance): string {
    const candidates = [inst.task.displayTitle, inst.executedTitle, inst.task.name]
    for (const candidate of candidates) {
      if (typeof candidate === 'string') {
        const trimmed = candidate.trim()
        if (trimmed.length > 0) {
          return trimmed
        }
      }
    }
    return 'Untitled task'
  }

  private joinLogSection(before: string, body: string, after: string): string {
    const needsNewline = body.length > 0 && !before.endsWith('\n') && !body.startsWith('\n')
    return `${before}${needsNewline ? '\n' : ''}${body}${after}`
  }

  private runSerialized<T>(projectPath: string, task: () => Promise<T>): Promise<T> {
    const previous = ProjectNoteSyncService.writeQueues.get(projectPath) ?? Promise.resolve()
    const next = previous.then(task)
    const cleanup = next
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        if (ProjectNoteSyncService.writeQueues.get(projectPath) === cleanup) {
          ProjectNoteSyncService.writeQueues.delete(projectPath)
        }
      })
    ProjectNoteSyncService.writeQueues.set(projectPath, cleanup)
    return next
  }

  private getProjectFileOrThrow(projectPath: string): TFile {
    const file = this.app.vault.getAbstractFileByPath(projectPath)
    if (!file || !(file instanceof TFile)) {
      throw new Error(
        t(
          'taskChuteView.project.noteNotFound',
          'Project note not found: {path}',
          { path: projectPath },
        ),
      )
    }
    return file
  }

  private upsertLogEntry(
    logBody: string,
    dateString: string,
    taskTitle: string,
    commentLines: string[],
  ): string {
    return upsertLogEntryInMarkdown(logBody, dateString, taskTitle, commentLines)
  }

  // プロジェクトノートを更新（実行後コメント）
  async updateProjectNote(
    projectPath: string,
    inst: TaskInstance,
    completionData: { executionComment: string; dateKey?: string },
  ): Promise<boolean> {
    return this.runSerialized(projectPath, async () => {
      const commentLines = formatExecutionCommentLines(completionData.executionComment)
      if (commentLines.length === 0) return false

      const file = this.getProjectFileOrThrow(projectPath)

      let content = await this.app.vault.read(file)
      const sectionResult = this.ensureLogSection(content)
      content = sectionResult.content

      const dateString = this.resolveDateString(inst, completionData.dateKey)
      const taskTitle = this.resolveTaskDisplayTitle(inst)

      const { before, body, after } = splitLogSection(content, sectionResult.position)
      const updatedBody = upsertLogEntryInMarkdown(body, dateString, taskTitle, commentLines, {
        hasAfter: after.length > 0,
      })
      const updatedContent = this.joinLogSection(before, updatedBody, after)

      await this.app.vault.modify(file, updatedContent)
      return true
    })
  }

  // 実行中コメントをプロジェクトノートのログへ同期（追加・編集・削除）
  async syncRunningComment(
    projectPath: string,
    inst: TaskInstance,
    change: RunningCommentSyncChange,
  ): Promise<boolean> {
    return this.runSerialized(projectPath, async () => {
      const dateString = this.resolveDateString(inst, change.dateKey)
      const taskTitle = this.resolveTaskDisplayTitle(inst)

      if (change.type === 'delete') {
        return this.applyRunningCommentDelete(
          projectPath,
          dateString,
          taskTitle,
          formatRunningCommentLines(change.comment.at, change.comment.text),
        )
      }

      if (change.type === 'add') {
        const commentLines = formatRunningCommentLines(change.comment.at, change.comment.text)
        if (commentLines.length === 0) return false

        const file = this.getProjectFileOrThrow(projectPath)
        const raw = await this.app.vault.read(file)
        const sectionResult = this.ensureLogSection(raw)
        const { before, body, after } = splitLogSection(sectionResult.content, sectionResult.position)
        const result = addRunningLogEntry(body, dateString, taskTitle, commentLines, {
          hasAfter: after.length > 0,
        })
        if (!result.changed) return false

        const updatedContent = this.joinLogSection(before, result.body, after)
        await this.app.vault.modify(file, updatedContent)
        return true
      }

      const previousLines = formatRunningCommentLines(change.previous.at, change.previous.text)
      const nextLines = formatRunningCommentLines(change.comment.at, change.comment.text)
      if (nextLines.length === 0) {
        return this.applyRunningCommentDelete(projectPath, dateString, taskTitle, previousLines)
      }

      const file = this.getProjectFileOrThrow(projectPath)
      const raw = await this.app.vault.read(file)
      const sectionResult = this.ensureLogSection(raw)
      const { before, body, after } = splitLogSection(sectionResult.content, sectionResult.position)
      const result = updateRunningLogEntry(body, dateString, taskTitle, previousLines, nextLines, {
        hasAfter: after.length > 0,
      })
      if (!result.changed) return false

      const updatedContent = this.joinLogSection(before, result.body, after)
      await this.app.vault.modify(file, updatedContent)
      return true
    })
  }

  private async applyRunningCommentDelete(
    projectPath: string,
    dateString: string,
    taskTitle: string,
    targetLines: string[],
  ): Promise<boolean> {
    if (targetLines.length === 0) return false
    const file = this.app.vault.getAbstractFileByPath(projectPath)
    if (!file || !(file instanceof TFile)) {
      return false
    }

    const raw = await this.app.vault.read(file)
    const section = findLogSection(raw)
    if (!section.exists) {
      return false
    }

    const { before, body, after } = splitLogSection(raw, section.position)
    const result = removeRunningLogEntry(body, dateString, taskTitle, targetLines, {
      hasAfter: after.length > 0,
    })
    if (!result.changed) return false

    const updatedContent = this.joinLogSection(before, result.body, after)
    await this.app.vault.modify(file, updatedContent)
    return true
  }
}
