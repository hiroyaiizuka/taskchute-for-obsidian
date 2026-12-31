import { notifyNoteChanged, requireTaskNote, TaskNoteChanged } from '@/services/taskNoteIdentity'
import { Notice, Platform, TFile, type App } from 'obsidian'
import type { ScopedTranslator } from '@/i18n'
import type { TaskInstance } from '@/types'
import type { AiTaskBoardView } from '@/features/ai-task/types'
import { matchesAiTaskBoardView } from '@/features/ai-task/services/BoardViewFilter'
import { isTaskFile } from '@/features/core/services/TaskLoaderService'
import { computeDayForecast, desiredEndFor, type DayForecast } from './dayForecast'
import { ESTIMATE_FIELD, readEstimateMinutes } from './estimateMinutes'
import { renderDayForecastBar } from './ui/DayForecastBar'
import { openEstimateEditor } from './ui/EstimateEditor'

export interface DayForecastHost {
  app: App
  tv: ScopedTranslator<'taskChuteView'>
  getCurrentDate: () => Date
  getBoardView: () => AiTaskBoardView
  getDesiredEndTimes: () => string[] | undefined
  /** What the task of the row took on average before; null when it was never measured. */
  getPastMinutes: (inst: TaskInstance) => Promise<number | null>
  renderTaskList: () => void
  registerDisposer: (cleanup: () => void) => void
}

/**
 * LEV-500 for the day view: the estimate box on each row, and the forecast
 * line at the top of the list. Recomputes on every list render (a task
 * finished, the order changed, an estimate typed) and once a minute, so the
 * end time moves with the clock while a task runs.
 */
export class DayForecastController {
  private bar: HTMLElement | null = null
  private clock: number | null = null
  private tasks: TaskInstance[] = []
  private closeEditor: (() => void) | null = null

  constructor(private readonly host: DayForecastHost) {}

  /** Called by the list renderer with a fresh line and the rows in the day's order. */
  render(bar: HTMLElement, ordered: TaskInstance[]): void {
    this.startClock()
    this.bar = bar
    // AI tasks run beside the person's own, so they do not move the day's end.
    this.tasks = ordered.filter((inst) => matchesAiTaskBoardView(inst, 'human'))
    this.redraw()
  }

  private startClock(): void {
    if (this.clock !== null) return
    this.clock = window.setInterval(() => this.redraw(), 60_000)
    this.host.registerDisposer(() => {
      if (this.clock !== null) window.clearInterval(this.clock)
      this.clock = null
      this.closeEditor?.()
      this.closeEditor = null
    })
  }

  private redraw(): void {
    if (!this.bar) return
    renderDayForecastBar(this.bar, this.forecast(new Date()), this.host.tv)
  }

  /** Null when there is nothing to tell: another day, the AI board, or no estimate ahead. */
  private forecast(now: Date): DayForecast | null {
    if (this.host.getBoardView() === 'ai') return null
    const day = this.host.getCurrentDate()
    const desiredEnd = desiredEndFor(day, this.host.getDesiredEndTimes())
    // A day wanted to end at 25:00 goes on past midnight.
    const isLateNight = desiredEnd !== null && day < now && now < desiredEnd
    if (day.toDateString() !== now.toDateString() && !isLateNight) return null
    const forecast = computeDayForecast({
      instances: this.tasks,
      now,
      day,
      desiredEnd,
    })
    return forecast.estimatedCount > 0 ? forecast : null
  }

  edit(inst: TaskInstance, anchor: HTMLElement): void {
    this.closeEditor?.()
    this.closeEditor = openEstimateEditor({
      anchor,
      initial: readEstimateMinutes(inst),
      // A phone's number keyboard has no `h` or `:`, so it takes minutes only.
      minutesOnly: Platform.isMobile,
      tv: this.host.tv,
      pastMinutes: () => this.host.getPastMinutes(inst),
      onSave: (minutes, released) => this.save(inst, minutes, released),
    })
  }

  private async save(inst: TaskInstance, minutes: number, released: Promise<void>): Promise<void> {
    const file = inst.task.file instanceof TFile
      ? inst.task.file
      : this.host.app.vault.getAbstractFileByPath(inst.task.path ?? '')
    try {
      if (!(file instanceof TFile)) throw new TaskNoteChanged()
      const content = minutes > 0 ? '' : await this.host.app.vault.cachedRead(file)
      await this.host.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
        requireTaskNote(this.host.app, inst.task, fm, inst, file)
        if (minutes > 0) fm[ESTIMATE_FIELD] = minutes
        else {
          delete fm[ESTIMATE_FIELD]
          // An old note may be known as a task by its estimate alone.
          if (!isTaskFile(content, fm)) fm.tags = withTaskTag(fm.tags)
        }
      })
      // The loaded copies are what the list reads until the next reload. The
      // estimate is the note's, so every row of the note shows it.
      for (const other of new Set([inst, ...this.tasks])) {
        if (other.task.path !== inst.task.path) continue
        const { [ESTIMATE_FIELD]: _previous, ...rest } = other.task.frontmatter ?? {}
        other.task.frontmatter = minutes > 0 ? { ...rest, [ESTIMATE_FIELD]: minutes } : rest
      }
      await released
      this.host.renderTaskList()
    } catch (error) {
      if (notifyNoteChanged(error)) return
      console.error('[TaskChute] estimate save failed', error)
      new Notice(this.host.tv('estimate.saveFailed', 'Could not save the estimate'))
    }
  }
}

function withTaskTag(tags: unknown): unknown[] {
  if (Array.isArray(tags)) return [...(tags as unknown[]), 'task']
  return typeof tags === 'string' && tags.trim() ? [tags, 'task'] : ['task']
}
