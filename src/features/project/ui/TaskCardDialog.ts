import { Component, MarkdownRenderer, Modal, Notice, Platform, TFile, setIcon, type App } from 'obsidian'
import { t } from '@/i18n'
import { UnconfirmedDayWrite } from '@/services/DayStatePersistenceService'
import type { DayComment } from '@/types'
import { createCommentItem, createCommentTextarea } from '@/features/comments/ui/commentDom'
import { showUndoNotice } from '@/ui/components/undoNotice'
import { canMoveTo } from '../board/moveTaskCard'
import type { TaskRunComments } from '../board/TaskRunComments'
import type { TaskChat } from './taskChats'
import { TASK_COLUMNS, lastRun, type TaskCard, type TaskColumn } from '../board/taskBoardModel'
import { columnLabel, dayWithWeekday, runRecord, tickElapsed } from './taskCardText'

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
  /** The AI chats of the task, last talked in first. */
  chatsOf: (card: TaskCard) => readonly TaskChat[]
  openChat: (id: string) => void
}

/** A task's card opened (LEV-424): its state, its note, and the comments of its run. */
export class TaskCardDialog extends Modal {
  private readonly rendered = new Component()
  private statusEl: HTMLSelectElement | null = null
  private bodyEl: HTMLElement | null = null
  private recordEl: HTMLElement | null = null
  /** The comments written while it ran, with their input; hidden when there is neither. */
  private commentsEl: HTMLElement | null = null
  private countEl: HTMLElement | null = null
  private listEl: HTMLElement | null = null
  private composerEl: HTMLElement | null = null
  private completionEl: HTMLElement | null = null
  private chatsEl: HTMLElement | null = null
  private bodyShown: string | null = null
  private draft = ''
  private updates = 0
  private readonly pendingPosts = new Map<string, DayComment>()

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

    const head = this.contentEl.createDiv({ cls: 'task-card-dialog__section task-card-dialog__head' })
    const label = t('projectScreen.dialog.status', 'Status')
    head.createSpan({ cls: 'task-card-dialog__label', text: label })
    this.statusEl = head.createEl('select', { cls: 'dropdown', attr: { 'aria-label': label } })
    for (const column of TASK_COLUMNS) {
      const option = this.statusEl.createEl('option', { value: column, text: columnLabel(column) })
      if (!canMoveTo(card, column)) {
        option.disabled = true
        option.text = t('projectScreen.dialog.routineStays', '{status} (not for a routine)', { status: columnLabel(column) })
      }
    }
    this.statusEl.addEventListener('change', () => void this.changeStatus())

    const note = this.contentEl.createDiv({ cls: 'task-card-dialog__section' })
    note.createDiv({ cls: 'task-card-dialog__heading', text: t('projectScreen.dialog.body', 'Note') })
    this.bodyEl = note.createDiv({ cls: 'task-card-dialog__body markdown-rendered' })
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
    const open = note.createEl('button', {
      cls: 'task-card-dialog__open',
      text: t('projectScreen.openNote', 'Open note'),
      attr: { type: 'button' },
    })
    open.addEventListener('click', () => {
      const path = this.host.getCard()?.task.path
      this.close()
      if (path) this.host.openNote(path)
    })

    this.recordEl = this.contentEl.createDiv({ cls: 'task-card-dialog__section task-card-dialog__record' })
    this.completionEl = this.contentEl.createDiv({ cls: 'task-card-dialog__section task-card-dialog__completion' })
    this.commentsEl = this.contentEl.createDiv({ cls: 'task-card-dialog__section' })
    const heading = this.commentsEl.createDiv({ cls: 'task-card-dialog__heading' })
    heading.createSpan({ text: t('projectScreen.dialog.comments', 'Comments while working') })
    this.countEl = heading.createSpan({ cls: 'task-card-dialog__count' })
    this.listEl = this.commentsEl.createDiv({ cls: 'task-card-dialog__comments' })
    this.composerEl = this.commentsEl.createDiv({ cls: 'task-card-dialog__composer' })
    this.chatsEl = this.contentEl.createDiv({ cls: 'task-card-dialog__section task-card-dialog__chats' })
    this.rendered.registerInterval(window.setInterval(() => this.recordEl && tickElapsed(this.recordEl), 1000))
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
    this.renderRecord(card)
    const comments = this.host.commentsOf(card)
    const [body, written] = await Promise.all([this.readBody(card.task.path), comments?.list() ?? []])
    if (update !== this.updates) return
    await this.renderBody(card.task.path, body)
    if (update !== this.updates) return
    this.renderCompletion(card)
    this.renderComments(card, written, comments)
    this.renderComposer(card, comments)
    this.renderChats(card)
    this.commentsEl?.toggle(written.length > 0 || (this.composerEl?.childElementCount ?? 0) > 0)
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

  private renderRecord(card: TaskCard): void {
    const box = this.recordEl
    if (!box) return
    box.empty()
    const record = runRecord(card, new Date())
    if (record.length === 0) return
    box.createDiv({ cls: 'task-card-dialog__heading', text: t('projectScreen.dialog.record', 'Record') })
    const line = box.createDiv({ cls: 'task-card-dialog__facts' })
    for (const { label, text, since } of record) {
      const fact = line.createSpan()
      fact.createSpan({ cls: 'task-card-dialog__label', text: label })
      fact.createEl('strong', { text, attr: since ? { 'data-since': since } : {} })
    }
  }

  private renderComments(card: TaskCard, written: readonly DayComment[], comments: TaskRunComments | null): void {
    const box = this.listEl
    if (!box) return
    box.empty()
    if (!comments || !card.run || written.length === 0) {
      this.countEl?.setText('')
      return
    }
    const day = dayWithWeekday(card.run.date, new Date())
    this.countEl?.setText(t('projectScreen.dialog.commentsOf', '{day} · {count}', { day, count: written.length }))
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

  /** One pill for each chat, that opens it. */
  private renderChats(card: TaskCard): void {
    const box = this.chatsEl
    if (!box) return
    box.empty()
    const chats = this.host.chatsOf(card)
    if (chats.length === 0) return
    box.createDiv({ cls: 'task-card-dialog__heading', text: t('projectScreen.dialog.chats', 'AI') })
    const row = box.createDiv({ cls: 'task-card-dialog__pills' })
    for (const { id, name, state, text } of chats) {
      const pill = row.createEl('button', { cls: `task-card-dialog__pill is-${state}`, text, attr: { type: 'button', title: name } })
      pill.addEventListener('click', () => {
        this.close()
        this.host.openChat(id)
      })
    }
  }

  /** What was written once it was done, or a button to write it. */
  private renderCompletion(card: TaskCard): void {
    const box = this.completionEl
    if (!box) return
    box.empty()
    if (card.column !== 'done' || !card.run) return
    const run = lastRun(card)
    const ratings = [
      { label: t('projectScreen.dialog.focus', 'Focus'), stars: run?.focusLevel ?? 0 },
      { label: t('projectScreen.dialog.energy', 'Energy'), stars: run?.energyLevel ?? 0 },
    ].filter(({ stars }) => stars > 0)
    const heading = box.createDiv({ cls: 'task-card-dialog__heading' })
    heading.createSpan({ text: t('projectScreen.dialog.completion', 'Comment when done') })
    if (!card.run.comment && ratings.length === 0) {
      const write = box.createEl('button', {
        text: t('projectScreen.dialog.writeComment', 'Write a comment'),
        attr: { type: 'button' },
      })
      write.addEventListener('click', () => this.host.editCompletion(card))
      return
    }
    const label = t('taskChuteView.comments.editLabel', 'Edit this comment')
    const edit = heading.createEl('button', {
      cls: 'clickable-icon task-card-dialog__edit',
      attr: { type: 'button', 'aria-label': label, title: label },
    })
    setIcon(edit, 'pencil')
    edit.addEventListener('click', () => this.host.editCompletion(card))
    if (ratings.length > 0) {
      const line = box.createDiv({ cls: 'task-card-dialog__facts' })
      for (const { label: name, stars } of ratings) {
        const fact = line.createSpan()
        fact.createSpan({ cls: 'task-card-dialog__label', text: name })
        const row = fact.createSpan({ cls: 'task-card-dialog__stars', attr: { role: 'img', 'aria-label': `${stars}/5` } })
        for (let star = 1; star <= 5; star += 1) row.createSpan({ cls: star <= stars ? 'is-filled' : '', text: '★' })
      }
    }
    if (card.run.comment) box.createDiv({ cls: 'task-card-dialog__completion-text', text: card.run.comment })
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
        await target.add(text, this.pendingPosts)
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
    if (error instanceof UnconfirmedDayWrite && !error.observed) {
      new Notice(t('taskChuteView.comments.unknownSave', 'Could not confirm the save. Check the comment before trying again.'))
      return
    }
    console.error('[ProjectScreen] Could not save a comment', error)
    new Notice(t('projectScreen.dialog.commentFailed', 'Could not save the comment.'))
  }

  private async updateIfOpen(): Promise<void> {
    if (this.statusEl?.isConnected) await this.update()
  }
}
