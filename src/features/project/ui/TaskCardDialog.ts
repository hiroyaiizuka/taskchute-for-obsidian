import { Component, MarkdownRenderer, Modal, Notice, Platform, TFile, setIcon, type App } from 'obsidian'
import { t } from '@/i18n'
import type { DayComment } from '@/types'
import { createCommentItem, createCommentTextarea } from '@/features/comments/ui/commentDom'
import { showUndoNotice } from '@/ui/components/undoNotice'
import { canMoveTo } from '../board/moveTaskCard'
import type { TaskRunComments } from '../board/TaskRunComments'
import { TASK_COLUMNS, type TaskCard, type TaskColumn } from '../board/taskBoardModel'
import { cardTime, columnLabel } from './taskCardText'

export interface TaskCardDialogHost {
  app: App
  /** The card as the board has it now; undefined once it has left the board. */
  getCard: () => TaskCard | undefined
  /** The same as dropping the card on that column. */
  move: (card: TaskCard, to: TaskColumn) => Promise<void>
  openNote: (path: string) => void
  /** The comments of the card's run; null when it has none to show. */
  commentsOf: (card: TaskCard) => TaskRunComments | null
  /** Opens the completion dialog of a finished task. */
  editCompletion: (card: TaskCard) => void
}

/** A task's card opened (LEV-424): its state, its note, and the comments of its run. */
export class TaskCardDialog extends Modal {
  private readonly rendered = new Component()
  private statusEl: HTMLSelectElement | null = null
  private timeEl: HTMLElement | null = null
  private bodyEl: HTMLElement | null = null
  private listEl: HTMLElement | null = null
  private composerEl: HTMLElement | null = null
  private completionEl: HTMLElement | null = null
  private bodyShown: string | null = null
  private draft = ''
  private updates = 0

  constructor(private readonly host: TaskCardDialogHost) {
    super(host.app)
  }

  onOpen(): void {
    const card = this.host.getCard()
    if (!card) {
      this.close()
      return
    }
    this.rendered.load()
    this.contentEl.empty()
    this.modalEl.addClass('taskchute-modal', 'task-card-dialog')
    this.setTitle([card.task.name, card.isRoutine ? '🔁' : '', card.task.isAi ? '🤖' : ''].filter(Boolean).join(' '))

    const head = this.contentEl.createDiv({ cls: 'task-card-dialog__head' })
    const label = t('projectScreen.dialog.status', 'Status')
    this.statusEl = head.createEl('select', { cls: 'dropdown task-card-dialog__status', attr: { 'aria-label': label } })
    for (const column of TASK_COLUMNS) {
      const option = this.statusEl.createEl('option', { value: column, text: columnLabel(column) })
      if (!canMoveTo(card, column)) {
        option.disabled = true
        option.text = t('projectScreen.dialog.routineStays', '{status} (not for a routine)', { status: columnLabel(column) })
      }
    }
    this.statusEl.addEventListener('change', () => void this.changeStatus())
    this.timeEl = head.createSpan({ cls: 'task-card-dialog__time' })
    const open = head.createEl('button', { cls: 'task-card-dialog__open', attr: { type: 'button' } })
    setIcon(open.createSpan({ cls: 'task-card-dialog__open-icon' }), 'file-text')
    open.createSpan({ text: t('projectScreen.openNote', 'Open note') })
    open.addEventListener('click', () => {
      const path = this.host.getCard()?.task.path
      this.close()
      if (path) this.host.openNote(path)
    })

    this.bodyEl = this.contentEl.createDiv({ cls: 'task-card-dialog__body markdown-rendered' })
    this.bodyEl.addEventListener('click', (event) => {
      const target = event.target as Node | null
      const link = target?.instanceOf(HTMLElement) ? target.closest<HTMLElement>('a.internal-link') : null
      const path = this.host.getCard()?.task.path
      const href = link?.dataset.href ?? link?.getAttribute('href')
      if (!href || !path) return
      event.preventDefault()
      this.close()
      void this.app.workspace.openLinkText(href, path, 'tab')
    })
    this.listEl = this.contentEl.createDiv({ cls: 'task-card-dialog__comments' })
    this.completionEl = this.contentEl.createDiv({ cls: 'task-card-dialog__completion' })
    this.composerEl = this.contentEl.createDiv({ cls: 'task-card-dialog__composer' })
    void this.update()
  }

  onClose(): void {
    this.updates += 1
    this.rendered.unload()
    this.contentEl.empty()
  }

  /** Draws the card as the board has it now. */
  async update(): Promise<void> {
    const update = ++this.updates
    const card = this.host.getCard()
    if (!card || !this.statusEl) {
      this.close()
      return
    }
    this.statusEl.value = card.column
    this.timeEl?.setText(cardTime(card, new Date()))
    const comments = this.host.commentsOf(card)
    const [body, written] = await Promise.all([this.readBody(card.task.path), comments?.list() ?? []])
    if (update !== this.updates) return
    await this.renderBody(card.task.path, body)
    if (update !== this.updates) return
    this.renderComments(written, comments)
    this.renderCompletion(card)
    this.renderComposer(card, comments)
  }

  private async changeStatus(): Promise<void> {
    const card = this.host.getCard()
    const to = TASK_COLUMNS.find((column) => column === this.statusEl?.value)
    if (!card || !to) return
    await this.host.move(card, to)
    // Refused or cancelled, it goes back to what the card is.
    if (this.statusEl?.isConnected) await this.update()
  }

  private async readBody(path: string): Promise<string> {
    const file = this.app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) return ''
    const content = await this.app.vault.cachedRead(file)
    return content.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, '').trim()
  }

  private async renderBody(path: string, body: string): Promise<void> {
    if (!this.bodyEl || body === this.bodyShown) return
    this.bodyShown = body
    this.bodyEl.empty()
    if (body) await MarkdownRenderer.render(this.app, body, this.bodyEl, path, this.rendered)
  }

  private renderComments(written: readonly DayComment[], comments: TaskRunComments | null): void {
    const box = this.listEl
    if (!box) return
    box.empty()
    if (!comments || written.length === 0) return
    const list = box.createEl('ul', { cls: 'taskchute-comment-list' })
    for (const comment of written) {
      createCommentItem(list, comment, {
        deleteLabel: t('taskChuteView.comments.deleteLabel', 'Delete this comment'),
        onDelete: () => {
          void this.run(comments.remove(comment), () => {
            showUndoNotice(t('projectScreen.dialog.commentDeleted', 'Deleted the comment.'), () => {
              void this.run(comments.restore(comment))
            })
          })
        },
      })
    }
  }

  /** What was written once it was done, or a button to write it. */
  private renderCompletion(card: TaskCard): void {
    const box = this.completionEl
    if (!box) return
    box.empty()
    if (card.column !== 'done' || !card.run) return
    if (!card.run.comment) {
      const write = box.createEl('button', {
        cls: 'task-card-dialog__write',
        text: t('projectScreen.dialog.writeComment', 'Write a comment'),
        attr: { type: 'button' },
      })
      write.addEventListener('click', () => this.host.editCompletion(card))
      return
    }
    box.createSpan({ cls: 'task-card-dialog__completion-text', text: `✓ ${card.run.comment}` })
    const label = t('taskChuteView.comments.editLabel', 'Edit this comment')
    const edit = box.createEl('button', {
      cls: 'clickable-icon',
      attr: { type: 'button', 'aria-label': label, title: label },
    })
    setIcon(edit, 'pencil')
    edit.addEventListener('click', () => this.host.editCompletion(card))
  }

  /** The input, only while the task runs: a finished one is read back. */
  private renderComposer(card: TaskCard, comments: TaskRunComments | null): void {
    const box = this.composerEl
    if (!box) return
    const writable = card.column === 'running' && comments !== null && !card.task.isAi
    // Left as it is while it is there: a redraw must not take what is being typed.
    if (writable === box.childElementCount > 0) return
    box.empty()
    if (!writable) return
    const row = box.createDiv({ cls: 'taskchute-comment-composer' })
    const submit = async (text: string) => {
      const current = this.host.getCard()
      const target = current ? this.host.commentsOf(current) : null
      if (!text.trim() || !target) return
      input.value = ''
      this.draft = ''
      try {
        await target.add(text)
      } catch (error) {
        this.reportFailed(error)
        // Unless something else was typed meanwhile.
        if (!input.value) input.value = this.draft = text
        return
      }
      await this.updateIfOpen()
    }
    const input = createCommentTextarea(row, {
      cls: 'taskchute-comment-input',
      focusKey: 'task-card-dialog',
      value: this.draft,
      // A phone has no Shift: Enter is a new line there.
      submitOnEnter: !Platform.isPhone,
      placeholder: t('taskChuteView.comments.taskPlaceholder', 'Add a comment while working…'),
      onInput: (value) => {
        this.draft = value
      },
      onSubmit: (text) => void submit(text),
    })
    const add = row.createEl('button', {
      cls: 'mod-cta taskchute-comment-composer__add',
      text: t('taskChuteView.comments.add', 'Add'),
      attr: { type: 'button' },
    })
    add.addEventListener('click', () => void submit(input.value))
  }

  /** Shows what a change of the comments left, or says that it failed. */
  private async run(change: Promise<void>, saved?: () => void): Promise<void> {
    try {
      await change
      saved?.()
    } catch (error) {
      this.reportFailed(error)
    }
    await this.updateIfOpen()
  }

  private reportFailed(error: unknown): void {
    console.error('[ProjectScreen] Could not save a comment', error)
    new Notice(t('projectScreen.dialog.commentFailed', 'Could not save the comment.'))
  }

  private async updateIfOpen(): Promise<void> {
    if (this.statusEl?.isConnected) await this.update()
  }
}
