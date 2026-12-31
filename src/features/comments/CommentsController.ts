import { Notice, type App } from 'obsidian'
import { t, type ScopedTranslator } from '@/i18n'
import { UnconfirmedDayWrite } from '@/services/DayStatePersistenceService'
import { isAmbiguousFolderError } from '@/services/folderNames'
import { ChangedElsewhereError, noticeChangedElsewhere } from '@/utils/changedElsewhere'
import type { DayComment, TaskInstance } from '@/types'
import { confirmDeleteComment } from './ui/confirmDeleteComment'
import { formatDate } from '@/utils/date'
import { CommentModal } from './ui/CommentModal'
import { DayCommentsButton, createCommentsWindow, pointAtCommentButton } from './ui/DayCommentsWindow'
import { RunningTaskSuggestModal } from './ui/RunningTaskSuggestModal'
import { createCommentEditor, createCommentItem, createCommentTextarea, createExecutionCommentItem, findFocusTarget, FOCUS_ATTR } from './ui/commentDom'

/** The day's input (its drafts are kept per date); any other key is an instance id. */
const DAY = 'day'
/** A task's panel on a narrow view shows this many, then a button for the rest. */
const TASK_PREVIEW = 3

/** An input whose text waits while the log folder is chosen: a day's, a run's, or a comment's rewrite. */
interface WaitingInput {
  draftKey: string
  comment?: DayComment
}

export type RunningCommentChange =
  | { type: 'add'; dateKey: string; comment: DayComment }
  | { type: 'update'; dateKey: string; previous: DayComment; comment: DayComment }
  | { type: 'delete'; dateKey: string; comment: DayComment }

export interface CommentStore {
  getComments(options: { instanceId?: string; dateKey?: string }): DayComment[]
  /** Null when nothing was added: no log folder is chosen. */
  addCommentTo(dateKey: string, input: { text: string; instanceId?: string }): Promise<DayComment | null>
  isFolderHeld?(): boolean
  requireFolder?(): Promise<void>
  /** Rewrites a comment's text; blank text deletes it. */
  updateComment(id: string, text: string, dateKey?: string): DayComment | null
  deleteComment(id: string, dateKey?: string): DayComment | null
  restoreComment(id: string, dateKey?: string): DayComment | null
  /** Resolves once the save of a changed comment has ended: false when it was refused. */
  wasKept?(comment: DayComment): Promise<boolean>
}

type SaveEdit = (previous: DayComment, text: string) => Promise<DayComment | null>

interface CommentEdit {
  dateKey: string
  comment: DayComment
  save?: SaveEdit
  saving: boolean
}

export interface CommentsControllerHost {
  app: App
  tv: ScopedTranslator<'taskChuteView'>
  store: CommentStore
  /** The day the view shows; comments are kept on it. */
  getDateKey: () => string
  isViewingToday: () => boolean
  /** The view's root, for focus; a phone's drawer covers it. */
  getRoot: () => HTMLElement | null
  /** The day the view shows, as its header writes it ("10/16 Fri"). */
  getDayLabel: () => string
  /** Rebuilds the task list (and with it the day's window and a task's popover or panel). */
  rerender: () => void
  getInstanceTitle: (instanceId: string) => string
  /** Running human task for the "leave a comment" command, if any. */
  getCommandTargetInstanceId: () => string | null
  /** Every running human task, the one started last first (LEV-415). */
  getRunningInstanceIds: () => string[]
  /** Resolves once the list is not being read again. */
  settled?: () => Promise<void>
  /** Whether the list is drawn from the notes alone: a running task looks idle until its timer is read. */
  isBeforeTimers?: () => boolean
  /**
   * Whether the view is narrow (a phone, or a narrow pane): a running task's
   * comments then open in a panel under its row, and are added in a modal.
   */
  isNarrow: () => boolean
  /** A phone: the day's comments open as a drawer over the whole view. */
  isPhone: () => boolean
  /** The setting for the day's button; off by default. Running tasks take comments either way. */
  isDayCommentsEnabled: () => boolean
  /** The setting that lists a task's comments (while running and after completion) under its row (LEV-412, LEV-463); off by default. */
  isRowCommentsEnabled: () => boolean
  /** Notifies when a running task's comment is added, edited, or deleted (LEV-462). */
  onRunningCommentChanged?: (change: RunningCommentChange, instance?: TaskInstance) => Promise<void> | void
  getCommentInstance?: (instanceId: string) => TaskInstance | undefined
  /** Opens the completion comment modal for a finished task (LEV-463). */
  editCompletionComment?: (inst: TaskInstance) => void
  registerCleanup: (cleanup: () => void) => void
  beginCommentEdit?: (dateKey: string) => SaveEdit
}

/** Comments are kept for running human tasks; an AI task's run has its own log. */
export function canCommentWhileRunning(inst: TaskInstance): boolean {
  return inst.state === 'running' && Boolean(inst.instanceId) && inst.task?.frontmatter?.['ai_task'] !== true
}

/**
 * Comments written while working (#181, proposal E): the day's comments
 * behind a button at the bottom right of the task list (LEV-346), opening a
 * window there (a drawer on a phone), and a running task's comments in a
 * popover under its row's 💬, laid out like that window: oldest first like
 * a chat, piling up toward the input fixed at the bottom. On a narrow view a
 * task's comments open in a panel under its row instead, newest first, and
 * are added in a modal. Unsent text is kept per input until it is sent.
 */
export class CommentsController {
  private readonly drafts = new Map<string, string>()
  /** Inputs whose comment is being saved: a second Enter before the redraw must not add it twice. */
  private readonly sending = new Set<string>()
  private openInstanceId: string | null = null
  private readonly showAll = new Set<string>()
  /** Bumped to cancel a refocus still waiting for the next frame. */
  private focusToken = 0
  /** The popover's list scroll, kept across the re-renders that rebuild it. */
  private panelScroll = 0
  /** The next draw of the popover scrolls to its newest comment. */
  private panelToEnd = false
  /** The next draw of the popover is its opening one, which animates. */
  private panelEnter = false
  private dayArea: HTMLElement | null = null
  private dayButton: DayCommentsButton | null = null
  private dayWindow: HTMLElement | null = null
  private dayOpen = false
  /** The next draw of the day's window scrolls to its newest comment. */
  private dayToEnd = false
  /** The comment being rewritten in place, wherever its list is drawn (LEV-413). */
  private editing: CommentEdit | null = null
  /** The log folder is being chosen: nothing is added or changed meanwhile. */
  private choosingFolder = false
  private folderNotice: Notice | null = null
  /** The task whose comments stay open while the list is read again for a chosen folder. */
  private keptOpenId: string | null = null

  constructor(private readonly host: CommentsControllerHost) {}

  /** Puts the day's button (and, while open, its window) over `area`, the task list's frame. */
  mountDay(area: HTMLElement): void {
    this.dayArea = area
    this.dayButton = new DayCommentsButton(area, () => (this.dayOpen ? this.closeDay() : this.openDay()))
    this.watchWidth()
    this.renderDay()
  }

  /**
   * Crossing the narrow width swaps a task's popover for the panel and modal
   * (and back): draw again. Drafts are kept.
   */
  private watchWidth(): void {
    const root = this.host.getRoot()
    if (!root || typeof ResizeObserver === 'undefined') return
    let narrow = this.host.isNarrow()
    const observer = new ResizeObserver(() => {
      const next = this.host.isNarrow()
      if (next === narrow) return
      narrow = next
      this.host.rerender()
    })
    observer.observe(root)
    this.host.registerCleanup(() => observer.disconnect())
  }

  // --- the day's button and window -----------------------------------------------

  renderDay(): void {
    const area = this.dayArea
    const button = this.dayButton
    if (!area || !button) return
    const enabled = this.host.isDayCommentsEnabled()
    // Turned off in settings: no button, and the window closes. Drafts stay for when it is back on.
    if (!enabled) this.dayOpen = false
    const phone = this.host.isPhone()
    // A phone's drawer covers the button, so it never turns into a close button there.
    const showClose = this.dayOpen && !phone
    area.classList.toggle('has-day-comments-button', enabled)
    this.host.getRoot()?.classList.toggle('has-day-comments-drawer', this.dayOpen && phone)
    button.update({
      visible: enabled,
      open: showClose,
      label: showClose ? this.host.tv('comments.closeDay', 'Close the comments') : this.dayTitle(),
    })

    const previousScroll = this.dayWindow?.querySelector('.taskchute-day-comments-window__body')?.scrollTop ?? 0
    this.dayWindow?.remove()
    this.dayWindow = null
    if (!this.dayOpen) return

    // Only an open window needs them: the button no longer carries a count.
    const comments = this.commentsWithDraft(this.host.store.getComments({ dateKey: this.host.getDateKey() }))
    const parts = createCommentsWindow(phone ? this.host.getRoot() ?? area : area, {
      kind: phone ? 'drawer' : 'window',
      title: this.dayTitle(),
      count: comments.length > 0 ? this.host.tv('comments.count', '{count} comments', { count: comments.length }) : '',
      label: this.host.tv('comments.regionLabel', 'Comments for the day'),
      closeLabel: this.host.tv('comments.closeDay', 'Close the comments'),
      onClose: () => this.closeDay(),
    })
    this.dayWindow = parts.el
    if (comments.length === 0) {
      parts.body.createEl('p', {
        cls: 'taskchute-comment-empty',
        text: this.host.tv('comments.dayEmpty', 'No comments for this day yet'),
      })
    } else {
      // Oldest first, like a chat: the newest sits just above the input.
      parts.body.appendChild(this.list([...comments].reverse()))
    }
    // Comments are written only for today; a past or future day is for reading back (LEV-346).
    if (this.host.isViewingToday()) {
      parts.composer.appendChild(this.dayComposer(phone))
    } else {
      parts.composer.createEl('p', {
        cls: 'taskchute-day-comments-window__only-today',
        text: this.host.tv('comments.onlyToday', 'Comments can be added only for today.'),
      })
      // Written here before the date changed and not added: to read and copy.
      const kept = this.drafts.get(this.dayDraftKey())
      if (kept?.trim()) {
        parts.composer.createEl('textarea', { cls: 'taskchute-comment-input', attr: { rows: '3', readonly: 'true', 'aria-label': this.dayTitle() } }).value = kept
      }
    }
    parts.body.scrollTop = this.dayToEnd ? parts.body.scrollHeight : previousScroll
    this.dayToEnd = false
  }

  private dayTitle(): string {
    return this.host.isViewingToday()
      ? this.host.tv('comments.dayTitle', "Today's comments")
      : this.host.tv('comments.otherDayTitle', 'Comments for {date}', { date: this.host.getDayLabel() })
  }

  private dayDraftKey(): string {
    return `${DAY}:${this.host.getDateKey()}`
  }

  private dayComposer(phone: boolean): HTMLElement {
    return this.windowInput({
      draftKey: this.dayDraftKey(),
      focusKey: this.composeKey(DAY),
      placeholder: this.host.tv('comments.dayPlaceholder', 'Add a comment for today…'),
      submitOnEnter: !phone,
      onSubmit: (text) => void this.submitDay(text),
      onEscape: () => this.closeDay(),
    })
  }

  /**
   * A comments window's input, under its list: always open. Enter adds,
   * Shift+Enter is a new line, Esc closes the window (a phone has no Shift,
   * so there Enter is a new line and the button adds).
   */
  private windowInput(options: {
    draftKey: string
    focusKey: string
    placeholder: string
    submitOnEnter: boolean
    onSubmit: (text: string) => void
    onEscape: () => void
  }): HTMLElement {
    const wrapper = createDiv({ cls: 'taskchute-day-comments-window__input' })
    const box = wrapper.createDiv({ cls: 'taskchute-comment-composer' })
    const textarea = createCommentTextarea(box, {
      cls: 'taskchute-comment-input',
      focusKey: options.focusKey,
      value: this.drafts.get(options.draftKey) ?? '',
      placeholder: options.placeholder,
      submitOnEnter: options.submitOnEnter,
      onInput: (value) => this.drafts.set(options.draftKey, value),
      onSubmit: options.onSubmit,
      onEscape: options.onEscape,
    })
    const add = box.createEl('button', { cls: 'mod-cta taskchute-comment-composer__add', text: this.host.tv('comments.add', 'Add') })
    add.addEventListener('click', () => options.onSubmit(textarea.value))
    // No key hint under the input: it showed every time the window opened,
    // which is noise for something written many times a day (LEV-367).
    return wrapper
  }

  private openDay(): void {
    this.dayOpen = true
    this.dayToEnd = true
    // A phone's keyboard would cover half the drawer; it comes up on a tap in the input.
    if (this.host.isPhone()) {
      this.host.rerender()
      return
    }
    this.focusAfterRender(this.composeKey(DAY))
  }

  private closeDay(): void {
    if (!this.dayOpen) return
    this.dayOpen = false
    this.focusToken += 1
    this.host.rerender()
    this.dayButton?.el.focus()
  }

  private async submitDay(text: string): Promise<void> {
    const draftKey = this.dayDraftKey()
    if (!text.trim() || this.sending.has(draftKey) || this.needsFolder('add', { draftKey })) return
    // Clear the draft first: adding re-renders.
    this.drafts.delete(draftKey)
    // Kept on the day it is sent, not the day on screen: written past midnight,
    // that is the new day (LEV-346).
    const sentOn = new Date()
    const dateKey = formatDate(sentOn)
    this.sending.add(draftKey)
    let added: DayComment | null
    try {
      added = await this.host.store.addCommentTo(dateKey, { text })
    } finally {
      this.sending.delete(draftKey)
    }
    if (!added) {
      this.putBack(draftKey, text)
      return
    }
    if (dateKey !== this.host.getDateKey() && (await this.host.store.wasKept?.(added) ?? true)) {
      new Notice(
        this.host.tv('comments.savedOnNewDay', 'The date has changed, so the comment was saved for {date}.', {
          date: `${sentOn.getMonth() + 1}/${sentOn.getDate()}`,
        }),
      )
    }
    this.dayToEnd = true
    this.focusAfterRender(this.composeKey(DAY), 'afterSubmit')
  }

  // --- the log folder -------------------------------------------------------------

  /**
   * With no log folder chosen, asks for one and returns true: the comment is
   * added or changed only when the person does it again after that.
   */
  private needsFolder(action: 'add' | 'change', waiting?: WaitingInput): boolean {
    if (this.choosingFolder) return true
    this.folderNotice?.hide()
    if (!this.host.store.isFolderHeld?.()) return false
    void this.chooseFolder(action, waiting)
    return true
  }

  private async chooseFolder(action: 'add' | 'change', waiting?: WaitingInput): Promise<void> {
    this.choosingFolder = true
    const day = this.host.getDayLabel()
    this.keptOpenId = this.openInstanceId
    let failure: unknown = null
    try {
      await this.host.store.requireFolder?.()
    } catch (error) {
      // Closed without choosing, but it may have been chosen elsewhere meanwhile.
      if (this.host.store.isFolderHeld?.()) failure = error
      if (!isAmbiguousFolderError(error)) console.error('[CommentsController] Failed to save the log folder', error)
    } finally {
      this.choosingFolder = false
    }
    const notice = new Notice(this.folderMessage(action, failure), 15_000)
    this.folderNotice = notice
    await this.showKept(waiting, day, notice)
  }

  /** Once the list is read, says where a text is whose input is not in it. */
  private async showKept(waiting: WaitingInput | undefined, day: string, notice?: Notice): Promise<void> {
    await this.host.settled?.()
    if (this.choosingFolder) return
    this.keptOpenId = null
    if (!waiting || !this.drafts.get(waiting.draftKey)?.trim() || this.hasInput(waiting)) return
    notice?.hide()
    if (waiting.comment || !waiting.draftKey.startsWith(`${DAY}:`)) {
      this.offerText(this.drafts.get(waiting.draftKey) ?? '', waiting.comment?.at)
      if (waiting.comment && waiting.comment.id === this.editing?.comment.id) this.cancelEdit()
      return
    }
    this.folderNotice = new Notice(
      this.host.tv('comments.keptOnDay', 'The date has changed, and the comment has not been added yet. Your text is still in the comments for {date}. To add it today, copy it from there.', { date: day }),
      15_000,
    )
  }

  /** Whether the list just read still has the place the text was written in. */
  private hasInput({ draftKey, comment }: WaitingInput): boolean {
    if (draftKey.startsWith(`${DAY}:`)) return draftKey === this.dayDraftKey() && this.host.isViewingToday()
    if (!comment) return this.host.getRunningInstanceIds().includes(draftKey)
    const { id, instanceId } = comment
    return this.host.store.getComments({ instanceId, dateKey: this.host.getDateKey() }).some((shown) => shown.id === id)
  }

  /** The text of an input that is no longer on screen, to copy. It is not posted anywhere. */
  private offerText(text: string, at = Date.now(), title?: string): void {
    new CommentModal(this.host.app, {
      title: title ?? this.host.tv('comments.keptText', 'This text is not saved, and the place it was written in is no longer in the list. Copy it if you need it.'),
      at,
      value: text,
      submitText: this.host.tv('comments.copy', 'Copy'),
      cancelText: this.host.tv('comments.close', 'Close'),
      onSubmit: (text) => {
        void window.navigator.clipboard.writeText(text).then(
          () => new Notice(this.host.tv('comments.copied', 'Copied')),
          (error) => console.warn('[CommentsController] Failed to copy a comment', error),
        )
        return false
      },
    }).open()
  }

  private folderMessage(action: 'add' | 'change', failure: unknown): string {
    if (action === 'change') {
      return failure
        ? this.host.tv('comments.changeUndecidedFolder', 'The comment was not changed because the log folder is not decided. Choose the log data folder in the settings of this plugin, then save or delete the comment again.')
        : this.host.tv('comments.changeFolderChosen', 'The log folder is set. The comment has not been changed yet. Save or delete it again.')
    }
    if (!failure) {
      return this.host.tv('comments.folderChosen', 'The log folder is set. The comment has not been added yet. Check your text in the input and add it again.')
    }
    return isAmbiguousFolderError(failure)
      ? this.host.tv('comments.undecidedFolder', 'The comment was not saved because the log folder is not decided. Your text is still in the input. Choose the log data folder in the settings of this plugin, then add the comment again. If the settings do not list it, copy your text and restart Obsidian.')
      : this.host.tv('comments.notSaved', 'The comment was not saved. Your text is still in the input. Please add the comment again.')
  }

  /** Comments in no file because the log folder changed: back to their inputs, or offered to copy when those are gone. */
  takeBack(dateKey: string, unsaved: Array<{ comment: DayComment; rewritten: boolean }>): void {
    for (const { comment, rewritten } of [...unsaved].reverse()) {
      const draftKey = comment.instanceId ?? `${DAY}:${dateKey}`
      if (rewritten) this.offerText(comment.text, comment.at)
      else if (!this.putBack(draftKey, comment.text)) void this.showKept({ draftKey }, dateKey)
    }
  }

  /** The folder's choice was undone while a comment was being added: back to its input, before what was typed since. */
  private putBack(draftKey: string, text: string): boolean {
    const typed = this.drafts.get(draftKey)
    this.drafts.set(draftKey, !typed ? text : typed.startsWith(text) ? typed : `${text}\n${typed}`)
    this.host.rerender()
    return this.needsFolder('add', { draftKey })
  }

  // --- a running task's panel -------------------------------------------------

  /** What the row's 💬 shows for a running task, or null to keep the usual button. */
  commentButton(inst: TaskInstance): { count: number; open: boolean } | null {
    if (!canCommentWhileRunning(inst)) return null
    const count = this.host.store.getComments({ instanceId: inst.instanceId, dateKey: this.host.getDateKey() }).length
    return { count, open: this.openInstanceId === inst.instanceId }
  }

  /** The row's 💬: opens its comments, or closes them when they are open. One task's at a time. */
  togglePanel(inst: TaskInstance): void {
    if (!canCommentWhileRunning(inst)) return
    if (this.openInstanceId === inst.instanceId) {
      this.closePanel()
      return
    }
    this.openPanel(inst.instanceId)
  }

  private openPanel(key: string): void {
    this.openInstanceId = key
    if (this.host.isNarrow()) {
      this.host.rerender()
      return
    }
    this.panelEnter = true
    this.panelToEnd = true
    this.focusAfterRender(this.composeKey(key))
  }

  private closePanel(): void {
    const key = this.openInstanceId
    if (key === null) return
    this.openInstanceId = null
    // Cancels the refocus of an add still waiting for its frame.
    this.focusToken += 1
    this.host.rerender()
    // Back to the row's 💬, as the day's window goes back to its button.
    const rows = this.host.getRoot()?.querySelectorAll<HTMLElement>('.task-item[data-instance-id]') ?? []
    const row = Array.from(rows).find((el) => el.getAttribute('data-instance-id') === key)
    row?.querySelector<HTMLElement>('.comment-button')?.focus()
  }

  /**
   * What goes right after a row: while a running task's comments are open,
   * the popover or a narrow view's panel; otherwise, with the setting on, the
   * task's comments under its row (LEV-412, LEV-463).
   */
  renderPanel(inst: TaskInstance): HTMLElement | null {
    if (this.openInstanceId !== null && this.openInstanceId === inst.instanceId) {
      if (canCommentWhileRunning(inst) || (inst.state === 'idle' && this.host.isBeforeTimers?.())) {
        const key = inst.instanceId
        const comments = this.host.store.getComments({ instanceId: key, dateKey: this.host.getDateKey() })
        return this.host.isNarrow() ? this.narrowPanel(key, comments) : this.popover(key, comments)
      }
      // Stopped while open: it stays closed, rather than coming back by
      // itself if the task is reset and run again. While the list is read again
      // for a chosen folder, the row only looks stopped for a moment.
      if (this.keptOpenId !== inst.instanceId) this.openInstanceId = null
    }
    return this.rowComments(inst)
  }

  /**
   * A task's comments under its row, for reading the day back (LEV-412, LEV-463):
   * comments from while it ran oldest first with their times, followed by its
   * post-execution comment with a ✓ marker. Only with the setting on, and only
   * when there is at least one comment to show.
   */
  private rowComments(inst: TaskInstance): HTMLElement | null {
    if (!this.host.isRowCommentsEnabled() || !inst.instanceId) return null
    const stored = this.host.store.getComments({ instanceId: inst.instanceId, dateKey: this.host.getDateKey() })
    const running = this.commentsWithDraft(stored, inst.instanceId)
    const executionComment = inst.state === 'done' ? (inst.comment ?? '').trim() : ''
    if (running.length === 0 && !executionComment) return null
    const box = createDiv({ cls: 'taskchute-row-comments' })
    box.setAttribute('data-instance-id', inst.instanceId)
    const wrapper = this.list([...running].reverse(), { cls: 'taskchute-row-comments__list' })
    if (executionComment) {
      const ul = wrapper.querySelector<HTMLUListElement>('ul.taskchute-comment-list')
      if (ul) {
        createExecutionCommentItem(ul, executionComment, {
          markerLabel: this.host.tv('comments.afterCompletion', 'After completion'),
          editLabel: this.host.tv('comments.editLabel', 'Edit this comment'),
          onEdit: this.host.editCompletionComment ? () => this.host.editCompletionComment?.(inst) : undefined,
        })
      }
    }
    box.appendChild(wrapper)
    return box
  }

  /**
   * Under the row's 💬, laid out like the day's window. It hangs from an
   * anchor of no height placed after the row, so opening it moves no row,
   * and it scrolls with the list. It closes from ×, Esc or the 💬.
   */
  private popover(key: string, stored: DayComment[]): HTMLElement {
    const comments = this.commentsWithDraft(stored, key)
    const anchor = createDiv({ cls: 'taskchute-task-comments-anchor' })
    const parts = createCommentsWindow(anchor, {
      kind: 'popover',
      title: this.host.getInstanceTitle(key),
      count: comments.length > 0 ? this.host.tv('comments.count', '{count} comments', { count: comments.length }) : '',
      label: this.host.tv('comments.buttonTitle', 'Comments'),
      closeLabel: this.host.tv('comments.closeDay', 'Close the comments'),
      onClose: () => this.closePanel(),
    })
    // Only the opening draw animates: adding or deleting draws it again.
    if (this.panelEnter) parts.el.classList.add('is-entering')
    this.panelEnter = false
    if (comments.length === 0) {
      parts.body.createEl('p', { cls: 'taskchute-comment-empty', text: this.host.tv('comments.empty', 'No comments yet') })
    } else {
      // Oldest first, like a chat: each new one goes under the last.
      parts.body.appendChild(this.list([...comments].reverse()))
    }
    parts.composer.appendChild(
      this.windowInput({
        draftKey: key,
        focusKey: this.composeKey(key),
        placeholder: this.host.tv('comments.taskPlaceholder', 'Add a comment while working…'),
        submitOnEnter: true,
        onSubmit: (text) => void this.submit(key, text),
        onEscape: () => this.closePanel(),
      }),
    )
    parts.body.addEventListener('scroll', () => {
      this.panelScroll = parts.body.scrollTop
    })
    const toEnd = this.panelToEnd
    // The anchor joins the list after this returns; measure once it is in.
    // The scroll to the end is spent only by a popover still on screen, so a
    // second draw before this frame scrolls there too.
    window.requestAnimationFrame(() => {
      if (!anchor.isConnected) return
      pointAtCommentButton(anchor, parts.el)
      parts.body.scrollTop = toEnd ? parts.body.scrollHeight : this.panelScroll
      if (toEnd) this.panelToEnd = false
    })
    return anchor
  }

  /** A narrow view: a panel under the row, newest first, with a tap target that adds in a modal. */
  private narrowPanel(key: string, stored: DayComment[]): HTMLElement {
    const comments = this.commentsWithDraft(stored, key)
    const panel = createDiv({ cls: 'taskchute-task-comments' })
    panel.appendChild(this.tapComposer(key, this.host.tv('comments.taskPlaceholder', 'Add a comment while working…')))
    if (comments.length === 0) {
      panel.createEl('p', { cls: 'taskchute-comment-empty', text: this.host.tv('comments.empty', 'No comments yet') })
    } else {
      panel.appendChild(this.list(comments, { key, limit: TASK_PREVIEW }))
    }
    return panel
  }

  /** A finished task's comments from while it ran, for the completion modal (read-only). */
  commentsFor(instanceId: string, dateKey?: string): DayComment[] {
    return this.host.store.getComments({ instanceId, dateKey: dateKey ?? this.host.getDateKey() })
  }

  /** The "leave a comment" command: the running task's input, or else the day's window. */
  leaveComment(): void {
    const instanceId = this.host.getCommandTargetInstanceId()
    if (instanceId) {
      this.openPanel(instanceId)
      if (this.host.isNarrow()) this.openAddModal(instanceId)
      return
    }
    if (!this.host.isDayCommentsEnabled()) {
      new Notice(
        this.host.tv(
          'comments.noTarget',
          'Start a task to comment on it, or turn on comments for the day in settings.',
        ),
      )
      return
    }
    this.openDay()
  }

  /**
   * The "leave a comment on the running task" command (LEV-415): with one
   * running task its comment opens at once, with several they are listed to
   * pick from, with none a notice says so. Always in a modal, so it works
   * over a note as well as over the task list.
   */
  leaveRunningComment(): void {
    const running = this.host.getRunningInstanceIds()
    if (running.length === 0) {
      new Notice(this.host.tv('comments.noRunningTask', 'No task is running.'))
      return
    }
    if (running.length === 1) {
      this.openAddModal(running[0])
      return
    }
    new RunningTaskSuggestModal(
      this.host.app,
      running.map((instanceId) => ({ instanceId, title: this.host.getInstanceTitle(instanceId) })),
      this.host.tv('comments.pickRunningTask', 'Which running task is this comment for?'),
      (choice) => this.openAddModal(choice.instanceId),
    ).open()
  }

  // --- a task's input ---------------------------------------------------------

  private composeKey(key: string): string {
    return `compose:${key}`
  }

  private async submit(key: string, text: string): Promise<void> {
    if (!text.trim() || this.sending.has(key) || this.needsFolder('add', { draftKey: key })) return
    const dateKey = this.host.getDateKey()
    // Clear the draft first: adding re-renders.
    this.drafts.delete(key)
    this.sending.add(key)
    let added: DayComment | null
    try {
      added = await this.host.store.addCommentTo(dateKey, { text, instanceId: key })
    } finally {
      this.sending.delete(key)
    }
    if (!added) {
      this.putBack(key, text)
      return
    }
    this.panelToEnd = true
    this.focusAfterRender(this.composeKey(key))
    this.notifyOnceKept(added, { type: 'add', dateKey, comment: added })
  }

  // --- phones: a tap target and a modal ----------------------------------------

  private tapComposer(key: string, placeholder: string): HTMLElement {
    const draft = this.drafts.get(key)
    const box = createDiv({ cls: 'taskchute-comment-composer is-tap' })
    const field = box.createEl('button', {
      cls: `taskchute-comment-input taskchute-comment-tap${draft ? ' has-draft' : ''}`,
      text: draft || placeholder,
    })
    field.addEventListener('click', () => this.openAddModal(key))
    const add = box.createEl('button', { cls: 'mod-cta taskchute-comment-composer__add', text: this.host.tv('comments.add', 'Add') })
    add.addEventListener('click', () => this.openAddModal(key))
    return box
  }

  /** Adding to a running task on a narrow view. */
  private openAddModal(key: string): void {
    new CommentModal(this.host.app, {
      title: this.host.tv('comments.addTaskTitle', 'Add a comment to "{title}"', { title: this.host.getInstanceTitle(key) }),
      at: Date.now(),
      value: this.drafts.get(key) ?? '',
      submitText: this.host.tv('comments.add', 'Add'),
      cancelText: this.host.tv('comments.cancel', 'Cancel'),
      onDraft: (text) => this.drafts.set(key, text),
      submitOnEnter: !this.host.isPhone(),
      onSubmit: (text) => {
        if (!text.trim() || this.needsFolder('add')) return false
        void this.submit(key, text).then(() => this.host.rerender())
        return true
      },
    }).open()
  }

  // --- the list and deleting -----------------------------------------------------

  /**
   * Time and text, in the order given, each with a button that rewrites it
   * in place (LEV-413) and one that deletes it. `limit` shows that many,
   * then a toggle for the rest; `cls` is added to the list.
   */
  private list(comments: DayComment[], options: { key?: string; limit?: number; cls?: string } = {}): HTMLElement {
    const wrapper = createDiv({ cls: 'taskchute-comment-entries' })
    const all = !options.limit || (options.key !== undefined && this.showAll.has(options.key))
    const shown = all ? comments : comments.slice(0, options.limit)
    const ul = wrapper.createEl('ul', { cls: options.cls ? `taskchute-comment-list ${options.cls}` : 'taskchute-comment-list' })
    const edit = this.editing
    for (const comment of shown) {
      if (edit && edit.dateKey === this.host.getDateKey() && comment.id === edit.comment.id && comment.instanceId === edit.comment.instanceId) {
        this.editor(ul, comment)
        continue
      }
      createCommentItem(ul, comment, {
        editLabel: this.host.tv('comments.editLabel', 'Edit this comment'),
        onEdit: () => this.startEdit(comment),
        deleteLabel: this.host.tv('comments.deleteLabel', 'Delete this comment'),
        onDelete: () => void this.confirmDelete(comment),
      })
    }
    const hidden = comments.length - shown.length
    if (options.limit && options.key !== undefined && (hidden > 0 || all) && comments.length > options.limit) {
      const key = options.key
      const toggle = wrapper.createEl('button', {
        cls: 'taskchute-comment-toggle',
        text: all
          ? this.host.tv('comments.showLess', 'Show less')
          : this.host.tv('comments.showMore', 'Show more ({count})', { count: hidden }),
      })
      toggle.addEventListener('click', () => {
        if (all) this.showAll.delete(key)
        else this.showAll.add(key)
        this.host.rerender()
      })
    }
    return wrapper
  }

  // --- rewriting (LEV-413) -------------------------------------------------------

  private editKey(id: string): string {
    return `edit:${id}`
  }

  /** The comment's text in an input in its place, with its time kept. */
  private editor(list: HTMLElement, comment: DayComment): void {
    const key = this.editKey(comment.id)
    createCommentEditor(list, comment, {
      focusKey: this.composeKey(key),
      value: this.drafts.get(key) ?? comment.text,
      // A phone has no Shift: Enter is a new line there, and Save saves.
      submitOnEnter: !this.host.isPhone(),
      saveText: this.host.tv('comments.save', 'Save'),
      cancelText: this.host.tv('comments.cancel', 'Cancel'),
      onInput: (value) => this.drafts.set(key, value),
      onSave: (text) => this.saveEdit(comment, text),
      onCancel: () => this.cancelEdit(),
    })
  }

  private commentsWithDraft(comments: DayComment[], instanceId?: string): DayComment[] {
    const edit = this.editing
    if (!edit || edit.dateKey !== this.host.getDateKey() || edit.comment.instanceId !== instanceId) return comments
    if (comments.some(comment => comment.id === edit.comment.id)) return comments
    return [edit.comment, ...comments]
  }

  private startEdit(comment: DayComment): void {
    if (this.editing) this.drafts.delete(this.editKey(this.editing.comment.id))
    const dateKey = this.host.getDateKey()
    this.editing = { dateKey, comment, save: this.host.beginCommentEdit?.(dateKey), saving: false }
    this.drafts.set(this.editKey(comment.id), comment.text)
    this.focusAfterRender(this.composeKey(this.editKey(comment.id)))
  }

  private saveEdit(comment: DayComment, text: string): void {
    const edit = this.editing
    if (!edit || edit.saving || edit.comment.id !== comment.id || edit.dateKey !== this.host.getDateKey()) return
    if (this.needsFolder('change', { draftKey: this.editKey(comment.id), comment })) return
    const { dateKey, comment: previous } = edit
    const current = this.host.store.getComments({ dateKey, instanceId: previous.instanceId }).find(c => c.id === previous.id)
    if (!current || current.updatedAt !== previous.updatedAt || current.text !== previous.text) {
      noticeChangedElsewhere()
      return
    }
    if (!text.trim()) {
      this.cancelEdit()
      void this.confirmDelete(previous)
      return
    }
    if (previous.text === text.trim()) {
      this.cancelEdit()
      return
    }
    if (edit.save) {
      void this.commitEdit(edit, edit.save, text)
      return
    }
    const updated = this.host.store.updateComment(previous.id, text, dateKey)
    if (!updated) return
    this.cancelEdit()
    if (previous.instanceId) {
      this.notifyOnceKept(updated, { type: 'update', dateKey, previous, comment: updated })
    }
  }

  private async commitEdit(edit: CommentEdit, save: SaveEdit, text: string): Promise<void> {
    const { dateKey, comment: previous } = edit
    // A reload can replace the task list while the state file is being written.
    const instance = previous.instanceId ? this.host.getCommentInstance?.(previous.instanceId) : undefined
    edit.saving = true
    let updated: DayComment | null
    try {
      updated = await save(previous, text)
    } catch (error) {
      if (error instanceof ChangedElsewhereError) noticeChangedElsewhere()
      else if (error instanceof UnconfirmedDayWrite && !error.observed) {
        new Notice(this.host.tv('comments.unknownSave', 'Could not confirm the save. Check the comment before trying again.'))
      } else if (!isAmbiguousFolderError(error)) new Notice(t('bot.saveFailed', 'Could not save it.'))
      this.recoverEdit(edit, text)
      return
    } finally {
      edit.saving = false
    }
    if (!updated) {
      new Notice(t('bot.saveFailed', 'Could not save it.'))
      this.recoverEdit(edit, text)
      return
    }
    edit.comment = updated
    if (previous.instanceId) {
      this.notifyRunningCommentChanged({ type: 'update', dateKey, previous, comment: updated }, instance)
    }
    if (this.editing === edit && this.drafts.get(this.editKey(previous.id)) === text) this.cancelEdit()
  }

  private recoverEdit(edit: CommentEdit, text: string): void {
    if (this.editing === edit && this.drafts.get(this.editKey(edit.comment.id)) === text) return
    this.offerText(text, edit.comment.at, this.host.tv('comments.copyEdit', 'Copy your edit before closing this window.'))
  }

  private cancelEdit(): void {
    if (this.editing) this.drafts.delete(this.editKey(this.editing.comment.id))
    this.editing = null
    this.focusToken += 1
    this.host.rerender()
  }

  /**
   * The completion modal's list of a task's comments while it ran (LEV-347):
   * deleting there works like anywhere else, and `redraw` redraws that list.
   */
  deleteRunningComment(comment: DayComment, redraw: () => void): Promise<boolean> {
    return this.confirmDelete(comment, redraw)
  }

  /**
   * The completion modal's rewrite of one of them: blank text asks to delete
   * it, as anywhere else. False when it was not taken: no log folder is chosen,
   * or the comment changed since.
   */
  updateRunningComment(comment: DayComment, text: string, redraw: (changedId?: string) => void): boolean {
    if (this.needsFolder('change')) return false
    const dateKey = this.host.getDateKey()
    const current = this.host.store.getComments({ dateKey, instanceId: comment.instanceId }).find(c => c.id === comment.id)
    if (!current || current.at !== comment.at || current.updatedAt !== comment.updatedAt || current.text !== comment.text) {
      noticeChangedElsewhere()
      return false
    }
    if (!text.trim()) {
      void this.confirmDelete(comment, redraw)
      return true
    }
    if (text.trim() === comment.text) return true
    const updated = this.host.store.updateComment(comment.id, text, dateKey)
    if (!updated) {
      noticeChangedElsewhere()
      return false
    }
    this.host.rerender()
    redraw()
    if (comment.instanceId) {
      this.notifyOnceKept(updated, { type: 'update', dateKey, previous: comment, comment: updated }, redraw)
    }
    return true
  }

  /**
   * Asks before deleting, showing the comment, and deletes only on yes.
   * Resolves to whether it was deleted.
   */
  private async confirmDelete(comment: DayComment, redraw?: () => void): Promise<boolean> {
    const dateKey = this.host.getDateKey()
    const confirmed = await confirmDeleteComment(this.host.app, comment)
    if (!confirmed || this.needsFolder('change')) return false
    const current = this.host.store.getComments({ dateKey, instanceId: comment.instanceId }).find(c => c.id === comment.id)
    if (!current || current.at !== comment.at || current.updatedAt !== comment.updatedAt || current.text !== comment.text) {
      noticeChangedElsewhere()
      return false
    }
    const removed = this.host.store.deleteComment(comment.id, dateKey)
    this.host.rerender()
    redraw?.()
    if (removed && comment.instanceId) {
      this.notifyOnceKept(removed, { type: 'delete', dateKey, comment })
    }
    if (removed && this.host.store.wasKept && !await this.host.store.wasKept(removed)) {
      this.host.rerender()
      redraw?.()
      return false
    }
    return removed !== null
  }

  /**
   * Tells once the save has ended, and not at all when it was refused. The list
   * can be read again meanwhile, so the task is taken now.
   */
  private notifyOnceKept(saved: DayComment, change: RunningCommentChange, onFailure?: (id: string) => void): void {
    const instance = saved.instanceId ? this.host.getCommentInstance?.(saved.instanceId) : undefined
    if (!this.host.store.wasKept) {
      this.notifyRunningCommentChanged(change)
      return
    }
    void this.host.store.wasKept(saved).then((kept) => {
      if (kept) this.notifyRunningCommentChanged(change, instance)
      else onFailure?.(saved.id)
    })
  }

  private notifyRunningCommentChanged(change: RunningCommentChange, instance?: TaskInstance): void {
    const handler = this.host.onRunningCommentChanged
    if (!handler) return
    try {
      const result = instance ? handler(change, instance) : handler(change)
      if (result && typeof result.catch === 'function') {
        void result.catch((error) => {
          console.warn('[CommentsController] Failed to sync running comment', error)
        })
      }
    } catch (error) {
      console.warn('[CommentsController] Failed to sync running comment', error)
    }
  }

  // --- focus ---------------------------------------------------------------------

  private focusAfterRender(focusKey: string, reason: 'open' | 'afterSubmit' = 'open'): void {
    this.host.rerender()
    const token = ++this.focusToken
    window.requestAnimationFrame(() => {
      // Closing (Esc) in the meantime cancels the refocus.
      if (token !== this.focusToken) return
      const root = this.host.getRoot()
      const active = root?.ownerDocument.activeElement
      if (reason === 'afterSubmit' && active?.hasAttribute(FOCUS_ATTR) && !root?.contains(active)) return
      const target = root ? findFocusTarget(root, focusKey) : null
      if (!target) return
      target.focus()
      target.setSelectionRange(target.value.length, target.value.length)
    })
  }
}

