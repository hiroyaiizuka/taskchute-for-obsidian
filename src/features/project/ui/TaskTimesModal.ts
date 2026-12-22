import { Modal, type App } from 'obsidian'
import { t } from '@/i18n'
import { createModalFooter } from '@/ui/components/modalFooter'

export interface TaskTimes {
  /** `HH:mm`, both today. */
  start: string
  stop: string
}

export type TaskTimesError = 'missing' | 'order' | 'future'

/** What is wrong with the times of a task done today, or null. `now` is `HH:mm`. */
export function checkTaskTimes({ start, stop }: TaskTimes, now: string): TaskTimesError | null {
  if (!start || !stop) return 'missing'
  if (stop > now) return 'future'
  if (start >= stop) return 'order'
  return null
}

/** Asks when a task that was not timed was done (LEV-424). Resolves null when it is cancelled. */
export function askTaskTimes(app: App, taskName: string, now: () => string): Promise<TaskTimes | null> {
  return new Promise((resolve) => new TaskTimesModal(app, taskName, now, resolve).open())
}

class TaskTimesModal extends Modal {
  private answer: TaskTimes | null = null

  constructor(
    app: App,
    private readonly taskName: string,
    private readonly now: () => string,
    private readonly resolve: (times: TaskTimes | null) => void,
  ) {
    super(app)
  }

  onOpen(): void {
    this.contentEl.empty()
    this.modalEl.addClass('taskchute-modal', 'task-times-modal')
    this.setTitle(t('projectScreen.times.title', 'Start and end'))
    this.contentEl.createEl('p', {
      text: t('projectScreen.times.notTimed', '"{name}" was not timed. To mark it as done, enter when you did it.', {
        name: this.taskName,
      }),
    })
    const form = this.contentEl.createEl('form', { cls: 'task-form' })
    const fields = form.createDiv({ cls: 'task-times-modal__fields' })
    const field = (label: string, value: string): HTMLInputElement => {
      const group = fields.createEl('label', { cls: 'form-group task-times-modal__field' })
      group.createSpan({ cls: 'form-label', text: label })
      return group.createEl('input', { cls: 'form-input', type: 'time', value })
    }
    const start = field(t('projectScreen.times.start', 'Start'), '')
    const stop = field(t('projectScreen.times.stop', 'End'), this.now())
    const error = form.createEl('p', { cls: 'task-times-modal__error', attr: { role: 'alert' } })
    createModalFooter(form, [
      { text: t('common.cancel', 'Cancel'), role: 'cancel', onClick: () => this.close() },
      { text: t('projectScreen.times.submit', 'Mark as done'), role: 'primary', type: 'submit' },
    ])
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      const times = { start: start.value, stop: stop.value }
      const wrong = checkTaskTimes(times, this.now())
      if (wrong) {
        error.setText(errorText(wrong))
        ;(wrong === 'future' || (wrong === 'missing' && start.value) ? stop : start).focus()
        return
      }
      this.answer = times
      this.close()
    })
    start.focus()
  }

  onClose(): void {
    this.contentEl.empty()
    this.resolve(this.answer)
  }
}

function errorText(error: TaskTimesError): string {
  switch (error) {
    case 'missing':
      return t('projectScreen.times.missing', 'Enter both times.')
    case 'order':
      return t('projectScreen.times.order', 'The end must be after the start.')
    case 'future':
      return t('projectScreen.times.future', 'The end is still ahead.')
  }
}
