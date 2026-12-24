import type { ScopedTranslator } from '@/i18n'
import type { DayForecast } from '../dayForecast'
import { formatClock, formatEstimate } from '../estimateMinutes'

/**
 * LEV-500: the line at the top of today's list: when the day ends, the time
 * left, and how far past the desired end time the estimates run. Without a
 * forecast the list looks exactly as it did before.
 */
export function renderDayForecastBar(
  container: HTMLElement,
  forecast: DayForecast | null,
  tv: ScopedTranslator<'taskChuteView'>,
  now: Date = new Date(),
): void {
  container.empty()
  container.classList.toggle('is-hidden', forecast === null)
  if (!forecast) return

  const end = container.createSpan({ cls: 'tc-forecast__end', text: tv('estimate.endAt', 'Ends at') })
  end.createEl('b', { text: endClock(forecast.endAt, now, tv), attr: { 'data-testid': 'tc-forecast-end' } })

  container.createSpan({
    text: tv('estimate.remaining', '{time} left', { time: formatEstimate(forecast.remainingMinutes) }),
  })

  if (forecast.unestimatedCount > 0) {
    container.createSpan({
      text: tv('estimate.unestimated', '{count} without estimate', { count: String(forecast.unestimatedCount) }),
    })
  }

  // Broken on purpose, to see the Obsidian E2E check fail. Not to be merged.
  if (forecast.overflowMinutes < 0) {
    container.createSpan({
      cls: 'tc-forecast__overflow',
      text: tv('estimate.overflow', '{time} over', { time: formatEstimate(forecast.overflowMinutes) }),
      attr: { 'data-testid': 'tc-forecast-overflow' },
    })
  }
}

function endClock(endAt: Date, now: Date, tv: ScopedTranslator<'taskChuteView'>): string {
  const time = formatClock(endAt)
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((midnight(endAt) - midnight(now)) / 86_400_000)
  if (days <= 0) return time
  if (days === 1) return tv('estimate.nextDay', '{time} (next day)', { time })
  return tv('estimate.daysLater', '{time} (+{days} days)', { time, days: String(days) })
}
