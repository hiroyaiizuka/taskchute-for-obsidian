import { ChangedElsewhereError, mergeEdit, noticeChangedElsewhere } from '@/utils/changedElsewhere'
import { App, Modal, Notice, Scope, Setting, TFile } from 'obsidian'
import { t, type ScopedKey, type ScopedTranslator } from '@/i18n'
import { createModalFooter } from '../components/modalFooter'
import { ProjectNoteSyncService } from '@/features/project/services/ProjectNoteSyncService'
import { projectLogFields, refreshTaskProject } from '@/features/project/taskProject'
import type { DayComment, TaskInstance, PathManagerLike } from '@/types'
import { createCommentEditor, createCommentItem } from '@/features/comments/ui/commentDom'
import type { TaskLogEntry } from '@/types/ExecutionLog'
import { parseTaskLogSnapshot } from '@/utils/executionLogUtils'

export interface TaskCompletionControllerHost {
  tv: ScopedTranslator<'taskChuteView'>
  renderTaskList: () => void
  getInstanceDisplayTitle: (inst: TaskInstance) => string
  calculateCrossDayDuration: (start?: Date, stop?: Date) => number
  getCurrentDate: () => Date
  app: Pick<App, 'vault' | 'fileManager' | 'metadataCache'>
  plugin: {
    pathManager: Pick<PathManagerLike, 'getLogDataPath' | 'ensureFolderExists' | 'getProjectFolderPath' | 'getTaskFolderPath' | 'getReviewDataPath' | 'getLogYearPath' | 'ensureYearFolder' | 'validatePath'>
  }
  appendCommentDelta?: (dateKey: string, entry: TaskLogEntry) => Promise<void>
  loggedEntry: (instanceId: string, startTime: Date) => Promise<TaskLogEntry | null>
  /** Comments written while the task ran (#181), listed under the ratings. */
  getRunningComments?: (inst: TaskInstance) => DayComment[]
  /** Deletes one of them, asking first; `redraw` redraws the list once it is gone. */
  deleteRunningComment?: (inst: TaskInstance, comment: DayComment, redraw: () => void) => void
  /** Blank text asks to delete. Return false to leave the editor open with its draft. */
  updateRunningComment?: (inst: TaskInstance, comment: DayComment, text: string, redraw: (changedId?: string) => void) => boolean | void
}

/**
 * The completion dialog. It opens empty and fills itself once the existing
 * comment has loaded, so the modal binds to the window that was focused when
 * the user clicked rather than whichever one has focus when the read settles.
 */
class TaskCompletionModal extends Modal {
  /** Run once when the dialog closes, however it closes. */
  readonly onCloseOnce: Array<() => void> = []

  onClose(): void {
    for (const cleanup of this.onCloseOnce.splice(0)) cleanup()
    this.contentEl.empty()
  }
}

/**
 * Instances whose comment this window saved, when, and what each save replaced: their fields are newer than a
 * log that does not have that save. Any other instance holds what was
 * read at load, which another pane or device may have changed since.
 */
const savedHere = new WeakMap<TaskInstance, { at: string; replaced: CompletionValue[] }>()

interface CompletionValue {
  comment: string
  energy: number
  focus: number
}

export default class TaskCompletionController {
  constructor(private readonly host: TaskCompletionControllerHost) {}

  async showTaskCompletionModal(inst: TaskInstance): Promise<void> {
    const modal = new TaskCompletionModal(this.host.app as unknown as App)
    modal.modalEl.addClass('taskchute-modal', 'taskchute-modal--no-close', 'taskchute-comment-modal')
    modal.open()

    const existingComment = await this.getCurrentRecord(inst)
    const shown = this.completionOf(existingComment)
    const displayTitle = this.host.getInstanceDisplayTitle(inst)
    const { contentEl } = modal

    modal.setTitle(
      existingComment
        ? this.host.tv('comment.editTitle', `✏️ Edit comment for "${displayTitle}"`, {
            title: displayTitle,
          })
        : this.host.tv('comment.completedTitle', `🎉 Great job! "${displayTitle}" completed`, {
            title: displayTitle,
          }),
    )

    if (inst.state === 'done' && typeof inst.actualTime === 'number') {
      const duration = this.formatDuration(inst.actualTime)
      const timeSetting = new Setting(contentEl).setName(
        this.host.tv('comment.duration', `Duration: ${duration}`, { duration }),
      )
      if (inst.startTime && inst.stopTime) {
        const startStr = this.toTimeString(inst.startTime)
        const stopStr = this.toTimeString(inst.stopTime)
        timeSetting.setDesc(
          this.host.tv('comment.timeRange', `Start: ${startStr} End: ${stopStr}`, {
            start: startStr,
            end: stopStr,
          }),
        )
      }
    }

    new Setting(contentEl)
      .setName(this.host.tv('comment.question', 'How was this task?'))
      .setHeading()

    const focusRating = this.createRatingGroup(contentEl, {
      labelKey: 'comment.focusLabel',
      fallback: 'Focus:',
      initial: shown.focus,
    })

    const energyRating = this.createRatingGroup(contentEl, {
      labelKey: 'comment.energyLabel',
      fallback: 'Energy:',
      initial: shown.energy,
    })

    this.renderRunningComments(contentEl, inst, (cancel) => this.holdEscape(modal, cancel))

    let commentInput!: HTMLTextAreaElement
    new Setting(contentEl)
      .setName(this.host.tv('comment.fieldLabel', 'Notes / learnings / improvements:'))
      .setClass('taskchute-comment-setting')
      .addTextArea((textArea) => {
        textArea.setPlaceholder(
          this.host.tv(
            'comment.placeholder',
            'Share any thoughts, learnings, or improvements for next time...',
          ),
        )
        textArea.setValue(existingComment?.executionComment ?? '')
        commentInput = textArea.inputEl
      })

    createModalFooter(contentEl, [
      { text: t('common.cancel', 'Cancel'), role: 'cancel', onClick: () => modal.close() },
      {
        text: this.host.tv('buttons.save', 'Save'),
        role: 'primary',
        onClick: () => {
          void (async () => {
            try {
              await this.saveTaskComment(inst, {
                comment: commentInput.value,
                energy: parseInt(energyRating.getAttribute('data-rating') || '0', 10),
                focus: parseInt(focusRating.getAttribute('data-rating') || '0', 10),
              }, shown)
            } catch (error) {
              if (!(error instanceof ChangedElsewhereError)) throw error
              noticeChangedElsewhere()
              return
            }
            modal.close()
            this.host.renderTaskList()
          })()
        },
      },
    ])

    commentInput.focus()
  }

  async hasCommentData(inst: TaskInstance): Promise<boolean> {
    try {
      const existing = await this.getExistingTaskComment(inst)
      if (!existing) return false
      const comment = (existing.executionComment || '').toString().trim()
      return Boolean(comment.length || (existing.focusLevel ?? 0) > 0 || (existing.energyLevel ?? 0) > 0)
    } catch {
      return false
    }
  }

  /** A star picker living in the control slot of a standard setting row. */
  private createRatingGroup(
    container: HTMLElement,
    options: { labelKey: ScopedKey<'taskChuteView'>; fallback: string; initial: number },
  ): HTMLElement {
    const setting = new Setting(container).setName(
      this.host.tv(options.labelKey, options.fallback),
    )
    const ratingEl = setting.controlEl.createDiv({
      cls: 'star-rating',
      attr: { 'data-rating': options.initial.toString() },
    })
    for (let i = 1; i <= 5; i += 1) {
      const star = ratingEl.createSpan( {
        cls: `star ${i <= options.initial ? 'taskchute-star-filled' : 'taskchute-star-empty'}`,
        text: '⭐',
      })
      star.addEventListener('click', () => this.setRating(ratingEl, i))
      star.addEventListener('mouseenter', () => this.highlightRating(ratingEl, i))
      star.addEventListener('mouseleave', () => this.resetRatingHighlight(ratingEl))
    }
    this.updateRatingDisplay(ratingEl, options.initial)
    return ratingEl
  }

  private setRating(ratingEl: HTMLElement, value: number): void {
    ratingEl.setAttribute('data-rating', value.toString())
    this.updateRatingDisplay(ratingEl, value)
  }

  private highlightRating(ratingEl: HTMLElement, value: number): void {
    this.updateRatingDisplay(ratingEl, value)
  }

  private resetRatingHighlight(ratingEl: HTMLElement): void {
    const current = parseInt(ratingEl.getAttribute('data-rating') || '0', 10)
    this.updateRatingDisplay(ratingEl, current)
  }

  private updateRatingDisplay(ratingEl: HTMLElement, value: number): void {
    ratingEl.querySelectorAll('.star').forEach((star, index) => {
      const element = star as HTMLElement
      if (index < value) {
        element.classList.add('taskchute-star-filled')
        element.classList.remove('taskchute-star-empty')
      } else {
        element.classList.add('taskchute-star-empty')
        element.classList.remove('taskchute-star-filled')
      }
    })
  }

  private convertToFiveScale(value: number): number {
    if (!Number.isFinite(value)) return 0
    if (value <= 0) return 0
    if (value > 5) {
      return Math.min(5, Math.ceil(value / 2))
    }
    return value
  }

  private async getExistingTaskComment(inst: TaskInstance): Promise<TaskLogEntry | null> {
    if (!inst.instanceId) {
      return null
    }
    const fromInstance = this.getCommentFromInstance(inst)
    if (fromInstance && savedHere.has(inst)) {
      return fromInstance
    }
    try {
      const { logFilePath, dateKey } = this.getLogPaths(inst.startTime)
      const file = this.host.app.vault.getAbstractFileByPath(logFilePath)
      if (!file || !(file instanceof TFile)) {
        return fromInstance
      }
      const raw = await this.host.app.vault.read(file)
      const snapshot = parseTaskLogSnapshot(raw)
      const entries = snapshot.taskExecutions[dateKey] ?? []
      return entries.find((entry) => entry.instanceId === inst.instanceId) ?? fromInstance
    } catch {
      return fromInstance
    }
  }

  /** For the dialog, not for every row: folds the log first. Only a comment save writes `timestamp`. */
  private async getCurrentRecord(inst: TaskInstance): Promise<TaskLogEntry | null> {
    if (!inst.instanceId) return null
    const logged = await this.host.loggedEntry(inst.instanceId, inst.startTime ?? this.host.getCurrentDate()).catch(() => null)
    const saved = savedHere.get(inst)
    if (logged && (logged.timestamp as string ?? '') >= (saved?.at ?? '')) return logged
    const onHand = await this.getExistingTaskComment(inst)
    if (!logged || !saved) return logged ? { ...logged, ...onHand } : onHand

    // The log is behind the save made here. What it has that was not replaced here was written elsewhere.
    const inLog = this.completionOf(logged)
    const changedElsewhere = (key: keyof CompletionValue) => !saved.replaced.some((value) => value[key] === inLog[key])
    return {
      ...logged,
      ...onHand,
      ...(changedElsewhere('comment') && { executionComment: logged.executionComment }),
      ...(changedElsewhere('focus') && { focusLevel: logged.focusLevel }),
      ...(changedElsewhere('energy') && { energyLevel: logged.energyLevel }),
    }
  }

  /** What the dialog shows of a record. */
  private completionOf(entry: TaskLogEntry | null): CompletionValue {
    return {
      comment: (entry?.executionComment ?? '').toString().trim(),
      energy: this.convertToFiveScale(entry?.energyLevel ?? 0),
      focus: this.convertToFiveScale(entry?.focusLevel ?? 0),
    }
  }

  /**
   * With `shown` (what the dialog opened with), what changed in the record since stays;
   * throws ChangedElsewhereError, with nothing saved, when it was edited too.
   */
  private async saveTaskComment(inst: TaskInstance, entered: CompletionValue, shown?: CompletionValue): Promise<void> {
    const { dateKey } = this.getLogPaths(inst.startTime)
    const previousEntry = await this.getCurrentRecord(inst)
    const trimmed = { ...entered, comment: entered.comment.trim() }
    const data = shown ? mergeEdit(shown, trimmed, this.completionOf(previousEntry)) : trimmed
    const verified = await refreshTaskProject(this.host, inst.task)

    const startTime = this.toTimeString(inst.startTime)
    const stopTime = this.toTimeString(inst.stopTime)
    const durationSec = inst.startTime && inst.stopTime
      ? Math.floor(this.host.calculateCrossDayDuration(inst.startTime, inst.stopTime) / 1000)
      : 0
    const nowIso = new Date().toISOString()
    // Times changed elsewhere stay. Written again, as a device may rebuild the row from this record alone.
    const kept = previousEntry?.startTime && previousEntry.stopTime &&
      (previousEntry.startTime !== startTime || previousEntry.stopTime !== stopTime) ? previousEntry : null

    const payload: TaskLogEntry = {
      instanceId: inst.instanceId,
      taskId: inst.task?.taskId,
      taskPath: inst.task?.path || '',
      taskName: inst.task?.name || '',
      executionComment: data.comment,
      focusLevel: data.focus,
      energyLevel: data.energy,
      startTime,
      stopTime,
      duration: durationSec,
      ...(kept && { startTime: kept.startTime, stopTime: kept.stopTime, duration: kept.duration, durationSec: kept.durationSec }),
      isCompleted: inst.state === 'done' || !!kept,
      ...(verified ? projectLogFields(inst.task) : {}),
      timestamp: nowIso,
    }

    if (previousEntry) {
      payload.lastCommentUpdate = nowIso
    }

    if (
      verified && inst.task.projectPath &&
      this.hasCommentChanged(previousEntry, payload)
    ) {
      await this.syncCommentToProject(
        inst,
        payload.executionComment ?? '',
        previousEntry?.executionComment,
        dateKey,
      )
    }

    if (this.host.appendCommentDelta) {
      try {
        await this.host.appendCommentDelta(dateKey, payload)
      } catch (error) {
        console.warn('[TaskCompletionController] Failed to append comment delta', error)
      }
    }

    inst.comment = payload.executionComment ?? ''
    inst.focusLevel = payload.focusLevel
    inst.energyLevel = payload.energyLevel
    savedHere.set(inst, {
      at: nowIso,
      replaced: [...(savedHere.get(inst)?.replaced ?? []), this.completionOf(previousEntry)],
    })

    new Notice(this.host.tv('comment.saved', 'Comment saved'))
  }

  private hasCommentChanged(
    oldEntry: TaskLogEntry | null,
    newEntry: TaskLogEntry,
  ): boolean {
    const oldComment = (oldEntry?.executionComment ?? '').toString().trim()
    const newComment = (newEntry.executionComment ?? '').toString().trim()
    return oldComment !== newComment
  }

  private async syncCommentToProject(
    inst: TaskInstance,
    executionComment: string,
    previousExecutionComment: string | undefined,
    dateKey?: string,
  ): Promise<void> {
    try {
      const syncManager = new ProjectNoteSyncService(
        this.host.app as unknown as App,
        this.host.plugin.pathManager,
      )
      const projectPath = syncManager.getProjectNotePath(inst)
      if (!projectPath) {
        return
      }
      await syncManager.updateProjectNote(projectPath, inst, {
        executionComment,
        previousExecutionComment,
        dateKey,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      new Notice(
        this.host.tv('project.noteSyncFailed', 'Failed to update project note: {message}', {
          message,
        }),
      )
    }
  }

  private getLogPaths(start?: Date): { logFilePath: string; logDataPath: string; dateKey: string } {
    // Use the same day as the stop delta, including timers crossing midnight.
    const current = start ?? this.host.getCurrentDate()
    const year = current.getFullYear()
    const month = String(current.getMonth() + 1).padStart(2, '0')
    const day = String(current.getDate()).padStart(2, '0')
    const monthKey = `${year}-${month}`
    const dateKey = `${monthKey}-${day}`
    const logDataPath = this.host.plugin.pathManager.getLogDataPath()
    return {
      logFilePath: `${logDataPath}/${monthKey}-tasks.json`,
      logDataPath,
      dateKey,
    }
  }

  /**
   * The comments written while the task ran, between the ratings and the
   * notes (LEV-347); nothing when there are none. Like every other list of
   * them, each is rewritten in place or deleted from its buttons.
   */
  private renderRunningComments(
    contentEl: HTMLElement,
    inst: TaskInstance,
    holdEscape: (cancel: () => void) => () => void,
  ): void {
    if ((this.host.getRunningComments?.(inst) ?? []).length === 0) return
    const recap = contentEl.createDiv({ cls: 'taskchute-comment-recap' })
    let editingId: string | null = null
    let releaseEscape: (() => void) | null = null
    recap.createDiv({
      cls: 'taskchute-comment-recap__title',
      text: this.host.tv('comments.recapTitle', 'Comments while working'),
    })
    const list = recap.createEl('ul', { cls: 'taskchute-comment-list' })
    const draw = (changedId?: string) => {
      if (changedId === editingId) return
      const comments = this.host.getRunningComments?.(inst) ?? []
      recap.toggleAttribute('hidden', comments.length === 0)
      let previous: Element | undefined
      if (changedId === undefined) {
        list.empty()
        releaseEscape?.()
        releaseEscape = null
      } else {
        previous = Array.from(list.children).find(row => row.getAttribute('data-comment-id') === changedId)
        if (!comments.some(comment => comment.id === changedId)) previous?.remove()
      }
      for (const comment of comments) {
        if (changedId !== undefined && comment.id !== changedId) continue
        if (comment.id === editingId) {
          const done = () => {
            editingId = null
            draw()
          }
          createCommentEditor(list, comment, {
            focusKey: `completion-edit:${comment.id}`,
            value: comment.text,
            submitOnEnter: true,
            saveText: this.host.tv('comments.save', 'Save'),
            cancelText: this.host.tv('comments.cancel', 'Cancel'),
            onInput: () => {},
            onSave: (text) => {
              if (this.host.updateRunningComment?.(inst, comment, text, draw) === false) return
              editingId = null
              draw()
            },
            onCancel: done,
          })
          // Esc drops the edit; the dialog stays open.
          releaseEscape = holdEscape(done)
          continue
        }
        const item = createCommentItem(list, comment, {
          editLabel: this.host.tv('comments.editLabel', 'Edit this comment'),
          onEdit: this.host.updateRunningComment
            ? () => {
                editingId = comment.id
                draw()
                const input = recap.querySelector<HTMLTextAreaElement>('li.is-editing textarea')
                input?.focus()
                input?.setSelectionRange(input.value.length, input.value.length)
              }
            : undefined,
          deleteLabel: this.host.tv('comments.deleteLabel', 'Delete this comment'),
          onDelete: () => this.host.deleteRunningComment?.(inst, comment, draw),
        })
        previous?.replaceWith(item)
      }
    }
    draw()
  }

  /**
   * While a comment is being rewritten, Esc cancels that rather than closing
   * the dialog: Obsidian takes Esc for the modal before the input sees it, so
   * a scope over the modal's own takes it first. Returns the release.
   */
  private holdEscape(modal: TaskCompletionModal, cancel: () => void): () => void {
    const keymap = (modal.app as App | undefined)?.keymap
    if (typeof Scope !== 'function' || !keymap) return () => {}
    const scope = new Scope(modal.scope)
    scope.register([], 'Escape', () => {
      cancel()
      return false
    })
    keymap.pushScope(scope)
    let released = false
    const release = () => {
      if (released) return
      released = true
      keymap.popScope(scope)
    }
    modal.onCloseOnce.push(release)
    return release
  }

  private toTimeString(date?: Date): string {
    if (!date) return ''
    const hours = String(date.getHours()).padStart(2, '0')
    const minutes = String(date.getMinutes()).padStart(2, '0')
    const seconds = String(date.getSeconds()).padStart(2, '0')
    return `${hours}:${minutes}:${seconds}`
  }

  private formatDuration(totalSeconds: number): string {
    if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) {
      return '00:00:00'
    }
    const total = Math.floor(totalSeconds)
    const hours = Math.floor(total / 3600)
    const minutes = Math.floor((total % 3600) / 60)
    const seconds = total % 60
    return [hours, minutes, seconds].map((value) => String(value).padStart(2, '0')).join(':')
  }

  private getCommentFromInstance(inst: TaskInstance): TaskLogEntry | null {
    const comment = (inst.comment ?? '').toString().trim()
    const focusLevel = typeof inst.focusLevel === 'number' ? inst.focusLevel : 0
    const energyLevel = typeof inst.energyLevel === 'number' ? inst.energyLevel : 0
    if (!comment && focusLevel <= 0 && energyLevel <= 0) {
      return null
    }
    return {
      instanceId: inst.instanceId,
      executionComment: comment,
      focusLevel,
      energyLevel,
    }
  }
}
