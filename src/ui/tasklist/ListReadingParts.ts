import type { TaskInstance } from '@/types'
import type { DayListReading } from '@/features/core/services/DayListReading'
import type { ScopedTranslator } from '@/i18n'

type Translate = ScopedTranslator<'taskChuteView'>

/** The line that says the list is not all there yet. It takes the place of the forecast. */
export function renderReadingBar(
  container: HTMLElement,
  reading: DayListReading,
  stage: 'reading' | 'slow' | 'done',
  host: { tv: Translate; isToday: boolean; hasRows: boolean; retry: () => void },
): HTMLElement {
  const { tv } = host
  const count = String(reading.count)
  const bar = container.createDiv({
    cls: `tc-reading${stage === 'slow' ? ' is-slow' : ''}`,
    attr: { role: 'status', 'data-testid': 'tc-reading' },
  })
  if (stage === 'done') {
    bar.createSpan({ text: tv('reading.done', 'All tasks are here') })
    return bar
  }
  bar.createSpan({ cls: 'tc-reading__dot' })
  if (stage === 'slow' && reading.knowsTasks) {
    bar.createSpan({ cls: 'tc-reading__text', text: tv('reading.slow', '{count} not read yet', { count }) })
  } else if (host.hasRows) {
    bar.createSpan({ text: tv('reading.more', 'Reading {count} more', { count }) })
  } else {
    bar.createSpan({
      text: host.isToday ? tv('reading.today', "Reading today's list") : tv('reading.day', "Reading this day's list"),
    })
  }
  if (stage === 'slow') {
    const retry = bar.createEl('button', { cls: 'tc-reading__retry', text: tv('reading.retry', 'Read again') })
    retry.addEventListener('click', host.retry)
  }
  return bar
}

/** In place of the rows while nothing is known of the day yet. */
export function renderReadingEmpty(container: HTMLElement, tv: Translate): void {
  const empty = container.createDiv({ cls: 'tc-reading-empty' })
  empty.createDiv({ text: tv('reading.empty', 'Reading the tasks and the log of the day.') })
  empty.createDiv({ text: tv('reading.emptyNext', 'They show here as they are read.') })
}

/** A task whose note is not read yet: its name, holding the place its row will have. */
export function renderUnreadRow(
  rows: HTMLElement,
  inst: TaskInstance,
  slot: string,
  state: { tv: Translate; isSlow: boolean; runningSince?: Date },
): void {
  const { tv, isSlow, runningSince } = state
  const row = rows.createDiv({
    cls: `task-item is-unread${isSlow ? ' is-slow' : ''}`,
    attr: { 'aria-busy': 'true', 'data-unread-path': inst.task.path, 'data-slot': slot },
  })
  row.createDiv({ cls: 'drag-handle disabled' })
  row.createSpan({ cls: 'tc-unread-mark' })
  const main = row.createDiv({ cls: 'task-item__main' })
  const name = main.createSpan({ cls: 'task-name-container' })
  name.createSpan({ cls: 'task-name', text: inst.task.displayTitle || inst.task.name })
  const note = main.createSpan({ cls: 'tc-unread-note' })
  if (runningSince) {
    const time = [runningSince.getHours(), runningSince.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':')
    note.createSpan({ cls: 'tc-unread-note__timer', text: tv('reading.running', 'Running {time}→', { time }) })
  }
  note.createSpan({ text: isSlow ? tv('reading.rowSlow', 'Not read yet') : tv('reading.row', 'Reading') })
}
