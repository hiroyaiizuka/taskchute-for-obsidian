import type { ScopedTranslator } from '@/i18n'
import type { DayForecast } from '../dayForecast'
import { formatClock, formatEstimate } from '../estimateMinutes'

/**
 * LEV-500: the line above today's list — when the day ends, the desired end
 * time, and how far past it the estimates run. Shown only for today, and only
 * once at least one task has an estimate (a list without estimates looks
 * exactly as it did before).
 */
export function renderDayForecastBar(
  container: HTMLElement,
  forecast: DayForecast | null,
  tv: ScopedTranslator<'taskChuteView'>,
): void {
  container.empty()
  container.toggleClass('is-hidden', forecast === null)
  if (!forecast) return

  const end = container.createDiv({ cls: 'tc-forecast__item tc-forecast__end' })
  end.createSpan({ text: tv('estimate.endAt', 'Ends at') })
  end.createEl('b', { text: formatClock(forecast.endAt), attr: { 'data-testid': 'tc-forecast-end' } })

  if (forecast.desiredEnd) {
    container.createSpan({
      cls: 'tc-forecast__item tc-forecast__desired',
      text: tv('estimate.desiredEnd', 'Wanted {time}', { time: formatClock(forecast.desiredEnd) }),
    })
  }

  container.createSpan({
    cls: 'tc-forecast__item tc-forecast__remaining',
    text: tv('estimate.remaining', '{time} left', { time: formatEstimate(forecast.remainingMinutes) }),
  })

  if (forecast.unestimatedCount > 0) {
    container.createSpan({
      cls: 'tc-forecast__item tc-forecast__unestimated',
      text: tv('estimate.unestimated', '{count} without estimate', { count: String(forecast.unestimatedCount) }),
    })
  }

  container.toggleClass('is-overflowing', forecast.overflowMinutes > 0)
  if (forecast.overflowMinutes > 0) {
    container.createSpan({
      cls: 'tc-forecast__item tc-forecast__overflow',
      text: tv('estimate.overflow', '{time} over', { time: formatEstimate(forecast.overflowMinutes) }),
      attr: { 'data-testid': 'tc-forecast-overflow' },
    })
  }
}
