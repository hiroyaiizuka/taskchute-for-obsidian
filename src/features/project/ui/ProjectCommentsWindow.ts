import { type App, Notice, Platform, TFile } from 'obsidian'
import { t } from '@/i18n'
import type { DayComment, TaskChutePluginLike } from '@/types'
import { formatDate, formatTime } from '@/utils/date'
import { DayCommentsButton, createCommentsWindow } from '@/features/comments/ui/DayCommentsWindow'
import { createCommentItem, createCommentTextarea } from '@/features/comments/ui/commentDom'
import { showUndoNotice } from '@/ui/components/undoNotice'
import { TaskRunComments } from '../board/TaskRunComments'
import type { TaskCard } from '../board/taskBoardModel'
import { ProjectNoteSyncService } from '../services/ProjectNoteSyncService'
import { readProjectComments } from '../services/projectNoteComments'
import { dayName, dayWithWeekday } from './taskCardText'

type Tab = 'project' | 'today'

export interface ProjectCommentsHost {
  /** The view's own frame, which does not scroll. */
  root: HTMLElement
  plugin: TaskChutePluginLike
  getProject(): TFile | null
  getCards(): readonly TaskCard[]
  openCard(path: string): void
  /** The open lists read in what was written here. */
  reloadLists(): Promise<void>
}

/** One line of the window's list. */
interface Entry {
  comment: DayComment
  /** The task a comment was written on when it was done. */
  task?: { path: string; name: string }
  /** False when it was not there any more. */
  remove?: () => Promise<boolean | void>
  restore?: () => Promise<void>
}

/**
 * The round button at the bottom right of a project's screen, and the window
 * it opens: the project's comments with those its tasks were done with, or
 * today's own, as today's list has them.
 */
export class ProjectCommentsWindow {
  // A project in the command center has no workspace leaf of its own.
  private static readonly windows = new Set<ProjectCommentsWindow>()

  static settingsChanged(app: App): void {
    for (const panel of this.windows) {
      if (panel.host.plugin.app === app) void panel.update(true)
    }
  }

  private readonly button: DayCommentsButton
  private el: HTMLElement | null = null
  private listEl: HTMLElement | null = null
  private isOpen = false
  private tab: Tab = 'project'
  private readonly drafts = new Map<string, string>()
  private updates = 0

  constructor(private readonly host: ProjectCommentsHost) {
    this.button = new DayCommentsButton(host.root, () => (this.isOpen ? this.close() : this.open()))
    this.updateButton()
    ProjectCommentsWindow.windows.add(this)
  }

  destroy(): void {
    ProjectCommentsWindow.windows.delete(this)
    this.updates += 1
    this.el?.remove()
    this.button.el.remove()
  }

  /** Reads the list again; what is being typed stays. */
  async update(settingsChanged = false): Promise<void> {
    if (this.isOpen && !this.enabled()) this.close()
    else this.updateButton()
    if (settingsChanged || (this.tab === 'today' && !this.hasDay())) {
      if (!this.hasDay()) this.tab = 'project'
      if (this.isOpen) this.draw()
      return
    }
    await this.renderList(false)
  }

  private enabled(): boolean {
    return this.host.plugin.settings.projectCommentsEnabled === true && this.host.getProject() !== null
  }

  private updateButton(): void {
    this.button.update({
      visible: this.enabled(),
      open: this.isOpen && !Platform.isPhone,
      label: this.isOpen ? this.closeLabel() : t('taskChuteView.comments.buttonTitle', 'Comments'),
    })
  }

  private closeLabel(): string {
    return t('taskChuteView.comments.closeDay', 'Close the comments')
  }

  /** Comments of the day are a setting, off at first. */
  private hasDay(): boolean {
    return this.host.plugin.settings.dayCommentsEnabled === true
  }

  private open(): void {
    if (!this.enabled()) return
    this.isOpen = true
    this.updateButton()
    this.draw()
  }

  private close(): void {
    this.isOpen = false
    this.updates += 1
    this.el?.remove()
    this.el = this.listEl = null
    this.updateButton()
    if (!this.button.el.hidden) this.button.el.focus()
  }

  private draw(): void {
    this.el?.remove()
    const label = t('taskChuteView.comments.buttonTitle', 'Comments')
    const select = (id: string) => {
      this.tab = id === 'today' ? 'today' : 'project'
      this.draw()
    }
    const project = { id: 'project', label: t('projectScreen.comments.project', 'Project') }
    const parts = createCommentsWindow(this.host.root, {
      kind: Platform.isPhone ? 'drawer' : 'window',
      title: this.hasDay() ? label : t('projectScreen.comments.title', 'Project comments'),
      switcher: this.hasDay()
        ? { options: [project, { id: 'today', label: t('projectScreen.today', 'Today') }], selected: this.tab, onSelect: select }
        : undefined,
      count: '',
      label,
      closeLabel: this.closeLabel(),
      onClose: () => this.close(),
    })
    this.el = parts.el
    this.listEl = parts.body
    this.drawInput(parts.composer)
    void this.renderList(true)
  }

  private drawInput(composer: HTMLElement): void {
    const tab = this.tab
    const project = this.host.getProject()
    if (!project) return
    const key = `${tab}:${project.path}`
    const row = composer.createDiv({ cls: 'taskchute-day-comments-window__input' }).createDiv({ cls: 'taskchute-comment-composer' })
    const submit = async (text: string) => {
      if (!text.trim()) return
      input.value = ''
      this.drafts.delete(key)
      try {
        await this.add(tab, project, text.trim())
      } catch (error) {
        this.reportFailed(error)
        // Unless something else was typed meanwhile.
        if (!input.value) {
          input.value = text
          this.drafts.set(key, text)
        }
        return
      }
      await this.renderList(true)
    }
    const input = createCommentTextarea(row, {
      cls: 'taskchute-comment-input',
      focusKey: 'project-comments',
      value: this.drafts.get(key) ?? '',
      // A phone has no Shift: Enter is a new line there.
      submitOnEnter: !Platform.isPhone,
      placeholder:
        tab === 'project'
          ? t('projectScreen.comments.placeholder', 'Add a comment on the project…')
          : t('taskChuteView.comments.dayPlaceholder', 'Add a comment for today…'),
      onInput: (value) => this.drafts.set(key, value),
      onSubmit: (text) => void submit(text),
    })
    const add = row.createEl('button', {
      cls: 'mod-cta taskchute-comment-composer__add',
      text: t('taskChuteView.comments.add', 'Add'),
      attr: { type: 'button' },
    })
    add.addEventListener('click', () => void submit(input.value))
    // A phone's keyboard would cover half the drawer; it comes up on a tap in the input.
    if (!Platform.isPhone) input.focus()
  }

  private async add(tab: Tab, project: TFile, text: string): Promise<void> {
    const now = new Date()
    if (tab === 'today') await this.dayComments(formatDate(now)).add(text)
    else await this.notes().changeProjectComment(project.path, 'add', { date: formatDate(now), time: formatTime(now), text })
  }

  private notes(): ProjectNoteSyncService {
    return new ProjectNoteSyncService(this.host.plugin.app, this.host.plugin.pathManager)
  }

  private dayComments(date: string): TaskRunComments {
    return new TaskRunComments(this.host.plugin, { date }, () => this.host.reloadLists())
  }

  private async read(): Promise<Entry[]> {
    if (this.tab === 'today') {
      const comments = this.dayComments(formatDate(new Date()))
      return (await comments.list()).map((comment) => ({
        comment,
        remove: () => comments.remove(comment),
        restore: () => comments.restore(comment),
      }))
    }
    const project = this.host.getProject()
    if (!project) return []
    const { path } = project
    const own = readProjectComments(await this.host.plugin.app.vault.cachedRead(project)).map((written, index): Entry => ({
      comment: asComment(`project-${index}`, written.date, written.time, written.text),
      remove: () => this.notes().changeProjectComment(path, 'delete', written),
      restore: async () => void (await this.notes().changeProjectComment(path, 'add', written)),
    }))
    const done = this.host.getCards().flatMap(({ task, runs }) =>
      runs.flatMap((run, index): Entry[] => {
        if (!run.comment) return []
        const comment = asComment(`${task.path}-${index}`, run.date, run.stop || run.start, run.comment)
        // Past midnight, it was done the day after it started.
        if (run.stop && run.stop < run.start) comment.at = nextDay(comment.at)
        return [{ comment, task }]
      }),
    )
    return [...own, ...done].sort((a, b) => a.comment.at - b.comment.at)
  }

  private async renderList(toEnd: boolean): Promise<void> {
    const list = this.listEl
    if (!list) return
    const update = ++this.updates
    let entries: Entry[]
    try {
      entries = await this.read()
    } catch (error) {
      console.error('[ProjectScreen] Could not read the comments', error)
      return
    }
    if (update !== this.updates) return
    const scrolled = list.scrollTop
    list.empty()
    if (entries.length === 0) {
      list.createEl('p', {
        cls: 'taskchute-comment-empty',
        text:
          this.tab === 'project'
            ? t('projectScreen.comments.empty', 'No comments on this project yet')
            : t('taskChuteView.comments.dayEmpty', 'No comments for this day yet'),
      })
      return
    }
    const now = new Date()
    let day = ''
    let items: HTMLElement | null = null
    for (const entry of entries) {
      const written = formatDate(new Date(entry.comment.at))
      if (!items || written !== day) {
        day = written
        if (this.tab === 'project') list.createDiv({ cls: 'project-screen__comments-day', text: dayHeading(day, now) })
        items = list.createEl('ul', { cls: 'taskchute-comment-list' })
      }
      this.renderEntry(items, entry)
    }
    list.scrollTop = toEnd ? list.scrollHeight : scrolled
  }

  private renderEntry(items: HTMLElement, { comment, task, remove, restore }: Entry): void {
    createCommentItem(items, comment, {
      about: task && {
        text: t('projectScreen.comments.whenDone', 'When "{task}" was done', { task: task.name }),
        onOpen: () => this.host.openCard(task.path),
      },
      deleteLabel: t('taskChuteView.comments.deleteLabel', 'Delete this comment'),
      onDelete:
        remove &&
        (() => {
          void this.run(remove, () => {
            showUndoNotice(t('projectScreen.dialog.commentDeleted', 'Deleted the comment.'), () => {
              if (restore) void this.run(restore)
            })
          })
        }),
    })
  }

  private async run(change: () => Promise<boolean | void>, saved?: () => void): Promise<void> {
    try {
      if ((await change()) !== false) saved?.()
    } catch (error) {
      this.reportFailed(error)
    }
    await this.renderList(false)
  }

  private reportFailed(error: unknown): void {
    console.error('[ProjectScreen] Could not save a comment', error)
    new Notice(t('projectScreen.dialog.commentFailed', 'Could not save the comment.'))
  }
}

function asComment(id: string, date: string, time: string, text: string): DayComment {
  const at = new Date(`${date}T${time || '00:00'}`).getTime()
  return { id, at, text, updatedAt: at }
}

function nextDay(at: number): number {
  const date = new Date(at)
  return date.setDate(date.getDate() + 1)
}

/** "Yesterday 12/17 (Thu)", or the day alone from the day before that. */
function dayHeading(day: string, now: Date): string {
  const name = dayName(day, now)
  const full = dayWithWeekday(day, now)
  return full.startsWith(name) ? full : `${name} ${full}`
}
