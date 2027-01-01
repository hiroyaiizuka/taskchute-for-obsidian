import { ChangedElsewhereError, noticeChangedElsewhere } from '@/utils/changedElsewhere'
import { Modal, Notice, type App } from 'obsidian'
import { getCurrentLocale, t } from '@/i18n'
import { iconButton } from '@/features/ai-task/ui/chat/chatDom'
import { createModalFooter } from '@/ui/components/modalFooter'
import { safeNoteName } from '@/utils/safeNoteName'
import type { JobInput } from '../botJobs'
import { MAX_TIMES, readJobSchedule } from '../botSchedule'
import type { BotJob } from '../botTypes'

export interface BotJobModalOptions {
  /** Undefined for a new one. */
  job?: BotJob
  /** Resolves to false when the name is taken. */
  save(input: Omit<JobInput, 'on'>): Promise<boolean>
  openNote: (path: string) => void
}

/** The week starts on Monday here. */
const WEEK = [1, 2, 3, 4, 5, 6, 0]

/** What a Bot does by itself, and when. */
export class BotJobModal extends Modal {
  private readonly days: Set<number>
  private times: string[]
  private timesEl!: HTMLElement
  private errorEl!: HTMLElement

  constructor(
    app: App,
    private readonly options: BotJobModalOptions,
  ) {
    super(app)
    const { job } = options
    this.days = new Set(job?.days ?? [1, 2, 3, 4, 5])
    this.times = [...(job?.times ?? [])]
    if (this.times.length === 0) this.times = ['09:00']
  }

  onOpen(): void {
    const { job } = this.options
    this.modalEl.addClass('taskchute-modal', 'bot-job-modal')
    this.setTitle(job ? t('bot.schedule.edit', 'Edit the schedule') : t('bot.schedule.add', 'Add a schedule'))
    if (job?.path) {
      const { path } = job
      iconButton(this.titleEl, 'file-text', t('bot.memo.open', 'Open the note'), () => {
        this.close()
        this.options.openNote(path)
      })
    }
    const form = this.contentEl.createEl('form', { cls: 'task-form' })
    const name = this.field(form, t('bot.create.name', 'Name')).createEl('input', { cls: 'form-input', attr: { type: 'text' } })
    name.value = job?.name ?? ''
    const prompt = this.field(form, t('bot.schedule.what', 'What to do')).createEl('textarea', { cls: 'form-input', attr: { rows: '7' } })
    prompt.value = job?.prompt ?? ''
    this.drawDays(this.group(form, t('bot.schedule.days', 'Days')))
    this.timesEl = this.group(form, t('bot.schedule.times', 'Times')).createDiv({ cls: 'bot-job-modal__times' })
    this.drawTimes()
    this.errorEl = form.createEl('p', { cls: 'bot-job-modal__error', attr: { role: 'alert' } })
    const { buttons } = createModalFooter(form, [
      { text: t('common.cancel', 'Cancel'), role: 'cancel', onClick: () => this.close() },
      { text: t('taskChuteView.buttons.save', 'Save'), role: 'primary', type: 'submit' },
    ])
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      const input = this.read(name, prompt)
      if (!input) return
      buttons[1].disabled = true
      this.options.save(input).then(
        (isSaved) => {
          if (isSaved) this.close()
          else this.wrong(t('bot.schedule.nameTaken', 'There is a schedule with this name already.'), name)
        },
        (error: unknown) => {
          if (error instanceof ChangedElsewhereError) return noticeChangedElsewhere()
          console.error('[Bot] Could not save the schedule', error)
          new Notice(t('bot.saveFailed', 'Could not save it.'))
        },
      ).finally(() => (buttons[1].disabled = false))
    })
    if (!job) name.focus()
  }

  onClose(): void {
    this.contentEl.empty()
  }

  private read(name: HTMLInputElement, prompt: HTMLTextAreaElement): Omit<JobInput, 'on'> | null {
    this.errorEl.empty()
    // The name of a note as it is stays, also where it could not be given here.
    const typed = name.value.trim() === this.options.job?.name ? name.value.trim() : safeNoteName(name.value)
    if (!typed) return this.wrong(t('bot.schedule.needsName', 'Enter a name.'), name)
    if (prompt.value.trim() === '') return this.wrong(t('bot.schedule.needsWhat', 'Enter what to do.'), prompt)
    const schedule = readJobSchedule({ on: true, days: [...this.days], times: this.times })
    if (!schedule) return this.wrong(t('bot.schedule.needsTimes', 'Choose the days and enter the times.'))
    return { name: typed, prompt: prompt.value.trim(), days: schedule.days, times: schedule.times }
  }

  private wrong(text: string, el?: HTMLElement): null {
    this.errorEl.setText(text)
    el?.focus()
    return null
  }

  private field(form: HTMLElement, label: string): HTMLElement {
    const group = form.createEl('label', { cls: 'form-group' })
    group.createSpan({ cls: 'form-label', text: label })
    return group
  }

  private group(form: HTMLElement, label: string): HTMLElement {
    const group = form.createDiv({ cls: 'form-group', attr: { role: 'group', 'aria-label': label } })
    group.createSpan({ cls: 'form-label', text: label })
    return group
  }

  private drawDays(parent: HTMLElement): void {
    const row = parent.createDiv({ cls: 'bot-job-modal__days' })
    const nameOf = (weekday: 'short' | 'long', day: number): string =>
      // 2023-01-01 was a Sunday.
      new Intl.DateTimeFormat(getCurrentLocale(), { weekday }).format(new Date(2023, 0, 1 + day))
    for (const day of WEEK) {
      const button = row.createEl('button', { text: nameOf('short', day), attr: { type: 'button', 'aria-label': nameOf('long', day) } })
      const draw = (): void => {
        button.toggleClass('is-on', this.days.has(day))
        button.setAttr('aria-pressed', String(this.days.has(day)))
      }
      draw()
      button.addEventListener('click', () => {
        if (!this.days.delete(day)) this.days.add(day)
        draw()
      })
    }
  }

  private drawTimes(): void {
    this.timesEl.empty()
    this.times.forEach((time, index) => {
      const box = this.timesEl.createDiv({ cls: 'bot-job-modal__time' })
      const input = box.createEl('input', { cls: 'form-input', attr: { type: 'time', 'aria-label': t('bot.schedule.times', 'Times') } })
      input.value = time
      input.addEventListener('input', () => (this.times[index] = input.value))
      if (this.times.length === 1) return
      iconButton(box, 'x', t('bot.schedule.removeTime', 'Remove this time'), () => {
        this.times.splice(index, 1)
        this.drawTimes()
      })
    })
    if (this.times.length >= MAX_TIMES) return
    iconButton(this.timesEl, 'plus', t('bot.schedule.addTime', 'Add a time'), () => {
      this.times.push('')
      this.drawTimes()
      const inputs = this.timesEl.querySelectorAll('input')
      inputs[inputs.length - 1]?.focus()
    })
  }
}
