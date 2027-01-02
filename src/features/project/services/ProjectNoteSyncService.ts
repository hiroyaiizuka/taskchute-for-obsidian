import { App, TFile } from 'obsidian'
import type { DayComment, PathManagerLike, TaskInstance } from '@/types'
import { t } from '@/i18n'
import { refreshTaskProject } from '../taskProject'
import { addProjectComment, removeProjectComment, type ProjectComment } from './projectNoteComments'
import {
  addRunningLogEntry,
  ensureLogSection as ensureLogSectionInMarkdown,
  findLogSection,
  formatExecutionCommentLines,
  formatRunningCommentLines,
  removeRunningLogEntry,
  setExecutionCommentEntry,
  splitLogSection,
  updateRunningLogEntry,
  type LogMutationResult,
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

  private runSerialized<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = ProjectNoteSyncService.writeQueues.get(key) ?? Promise.resolve()
    const next = previous.then(task)
    const cleanup = next
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        if (ProjectNoteSyncService.writeQueues.get(key) === cleanup) {
          ProjectNoteSyncService.writeQueues.delete(key)
        }
      })
    ProjectNoteSyncService.writeQueues.set(key, cleanup)
    return next
  }

  private getProjectFileOrThrow(projectPath: string): TFile {
    const file = this.getProjectFile(projectPath)
    if (!file) {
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

  /**
   * Rewrites the note's log body with `mutate` (null: nothing to change).
   * The write goes through vault.process, so typing in the open note between
   * the read and the write is not overwritten. A missing log section is
   * created only when `createSection` is set.
   */
  private async mutateLog(
    file: TFile,
    createSection: boolean,
    mutate: (body: string, options: { hasAfter: boolean }) => LogMutationResult,
  ): Promise<boolean> {
    const apply = (content: string): string | null => {
      let source = content
      let position: number
      if (createSection) {
        const ensured = this.ensureLogSection(content)
        source = ensured.content
        position = ensured.position
      } else {
        const found = findLogSection(content)
        if (!found.exists) return null
        position = found.position
      }
      const { before, body, after } = splitLogSection(source, position)
      const result = mutate(body, { hasAfter: after.length > 0 })
      return result.changed ? this.joinLogSection(before, result.body, after) : null
    }

    // Nothing to change: leave the file alone, its time included.
    if (apply(await this.app.vault.read(file)) === null) return false
    let changed = false
    await this.app.vault.process(file, (content) => {
      const next = apply(content)
      if (next === null) return content
      changed = true
      return next
    })
    return changed
  }

  // プロジェクトノートを更新（実行後コメント。前のコメントがあればその場で置き換える）
  async updateProjectNote(
    projectPath: string,
    inst: TaskInstance,
    completionData: { executionComment: string; previousExecutionComment?: string; dateKey?: string },
  ): Promise<boolean> {
    return this.runSerialized(`project:${projectPath}`, async () => {
      const removing = formatExecutionCommentLines(completionData.executionComment).length === 0
      if (removing && !completionData.previousExecutionComment?.trim()) return false
      const file = removing ? this.getProjectFile(projectPath) : this.getProjectFileOrThrow(projectPath)
      if (!file) return false

      const dateString = this.resolveDateString(inst, completionData.dateKey)
      const taskTitle = this.resolveTaskDisplayTitle(inst)
      return this.mutateLog(file, !removing, (body, options) =>
        setExecutionCommentEntry(
          body,
          dateString,
          taskTitle,
          completionData.previousExecutionComment,
          completionData.executionComment,
          options,
        ),
      )
    })
  }

  /** Writes a comment on the project itself to its log, or takes one out; false when there was nothing to do. */
  changeProjectComment(projectPath: string, type: 'add' | 'delete', comment: ProjectComment): Promise<boolean> {
    const expected = this.getProjectFile(projectPath)
    return this.runSerialized(`project:${projectPath}`, () => {
      const file = this.getProjectFileOrThrow(projectPath)
      if (file !== expected) throw new Error('The project note changed while the comment was waiting')
      return this.mutateLog(file, type === 'add', (body, options) =>
        (type === 'add' ? addProjectComment : removeProjectComment)(body, comment, options),
      )
    })
  }

  /** Order changes before their asynchronous link reads, then serialize
   * writes to the resolved project across tasks as usual. */
  syncRunningTaskComment(inst: TaskInstance, change: RunningCommentSyncChange): Promise<boolean> {
    return this.runSerialized(`task:${inst.task.path}`, async () => {
      await refreshTaskProject({ app: this.app, plugin: { pathManager: this.pathManager } }, inst.task)
      if (!inst.task.projectPath) return false
      return this.syncRunningComment(inst.task.projectPath, inst, change)
    })
  }

  // 実行中コメントをプロジェクトノートのログへ同期（追加・編集・削除）
  async syncRunningComment(
    projectPath: string,
    inst: TaskInstance,
    change: RunningCommentSyncChange,
  ): Promise<boolean> {
    return this.runSerialized(`project:${projectPath}`, async () => {
      const dateString = this.resolveDateString(inst, change.dateKey)
      const taskTitle = this.resolveTaskDisplayTitle(inst)
      const lines = formatRunningCommentLines(change.comment.at, change.comment.text)
      const previousLines = change.type === 'update'
        ? formatRunningCommentLines(change.previous.at, change.previous.text)
        : []
      const deleting = change.type === 'delete' || (change.type === 'update' && lines.length === 0)
      const target = change.type === 'delete' ? lines : previousLines

      if (deleting) {
        if (target.length === 0) return false
        const file = this.getProjectFile(projectPath)
        if (!file) return false
        return this.mutateLog(file, false, (body, options) =>
          removeRunningLogEntry(body, dateString, taskTitle, target, options),
        )
      }

      if (lines.length === 0) return false
      const file = this.getProjectFileOrThrow(projectPath)
      return this.mutateLog(file, true, (body, options) =>
        change.type === 'add'
          ? addRunningLogEntry(body, dateString, taskTitle, lines, options)
          : updateRunningLogEntry(body, dateString, taskTitle, previousLines, lines, options),
      )
    })
  }

  private getProjectFile(projectPath: string): TFile | null {
    const file = this.app.vault.getAbstractFileByPath(projectPath)
    return file instanceof TFile ? file : null
  }
}
