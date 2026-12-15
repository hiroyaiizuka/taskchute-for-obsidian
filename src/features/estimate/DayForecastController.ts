import { Notice, TFile, type App } from 'obsidian'
import type { ScopedTranslator } from '@/i18n'
import type { TaskInstance } from '@/types'
import { computeDayForecast, desiredEndFor } from './dayForecast'
import { ESTIMATE_FIELD, readEstimateMinutes } from './estimateMinutes'
import { renderDayForecastBar } from './ui/DayForecastBar'
import { openEstimateEditor } from './ui/EstimateEditor'

export interface DayForecastHost {
  app: App
  tv: ScopedTranslator<'taskChuteView'>
  getCurrentDate: () => Date
  getDesiredEndTimes: () => string[] | undefined
  renderTaskList: () => void
  registerInterval: (id: number) => number
}

/**
 * LEV-500 for the day view: the estimate box on each row, and the forecast
 * line above the list. Recomputes on every list render (a task finished, the
 * order changed, an estimate typed) and once a minute, so the end time moves
 * with the clock while a task runs.
 */
export class DayForecastController {
  private bar: HTMLElement | null = null
  private ordered: TaskInstance[] = []

  constructor(private readonly host: DayForecastHost) {}

  mount(listArea: HTMLElement, before: HTMLElement): void {
    if (!this.bar) this.host.registerInterval(window.setInterval(() => this.redraw(), 60_000))
    this.bar = listArea.createDiv({ cls: 'tc-forecast is-hidden', attr: { 'data-testid': 'tc-forecast' } })
    listArea.insertBefore(this.bar, before)
  }

  /** Called by the list renderer with the rows in the day's order. */
  update(ordered: TaskInstance[]): void {
    this.ordered = ordered
    this.redraw()
  }

  private redraw(): void {
    if (!this.bar) return
    const now = new Date()
    const viewing = this.host.getCurrentDate()
    const isToday = viewing.toDateString() === now.toDateString()
    const hasEstimate = this.ordered.some((inst) => readEstimateMinutes(inst) !== null)
    const forecast = isToday && hasEstimate
      ? computeDayForecast({
          instances: this.ordered,
          now,
          desiredEnd: desiredEndFor(now, this.host.getDesiredEndTimes()),
        })
      : null
    renderDayForecastBar(this.bar, forecast, this.host.tv)
  }

  edit(inst: TaskInstance, anchor: HTMLElement): void {
    openEstimateEditor({
      anchor,
      initial: readEstimateMinutes(inst),
      placeholder: this.host.tv('estimate.placeholder', '45 / 1h30'),
      ariaLabel: this.host.tv('estimate.tooltip', 'Estimate (minutes)'),
      onSave: (minutes) => this.save(inst, minutes),
    })
  }

  private async save(inst: TaskInstance, minutes: number): Promise<void> {
    const file = inst.task.file instanceof TFile
      ? inst.task.file
      : this.host.app.vault.getAbstractFileByPath(inst.task.path ?? '')
    if (!(file instanceof TFile)) return
    try {
      await this.host.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
        if (minutes > 0) fm[ESTIMATE_FIELD] = minutes
        else delete fm[ESTIMATE_FIELD]
      })
      // The loaded copy is what the list reads until the next reload.
      const fm = (inst.task.frontmatter ??= {})
      if (minutes > 0) fm[ESTIMATE_FIELD] = minutes
      else delete fm[ESTIMATE_FIELD]
      this.host.renderTaskList()
    } catch (error) {
      console.error('[TaskChute] estimate save failed', error)
      new Notice(this.host.tv('estimate.saveFailed', 'Could not save the estimate'))
    }
  }
}
