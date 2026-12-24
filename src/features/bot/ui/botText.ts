import { getCurrentLocale, t } from '@/i18n'
import { parseTime } from '@/utils/date'
import { nextTime, type JobSchedule } from '../botSchedule'
import type { BotRun, BotRunKind } from '../botTypes'

export function jobName(job: BotRunKind): string {
  switch (job) {
    case 'patrol':
      return t('bot.job.patrol', 'Patrol')
    case 'meeting':
      return t('bot.job.meeting', 'Weekly planning')
    case 'memory':
      return t('bot.job.memory', 'Nightly memory tidy-up')
    case 'answer':
      return t('bot.job.answer', 'Your answer')
  }
}

/** "Weekdays 8, 12, 16, 20:00", "Monday 9:00", "Every day 23:00". */
export function scheduleText({ days, times }: Pick<JobSchedule, 'days' | 'times'>): string {
  const read = times.flatMap((time) => parseTime(time) ?? [])
  const onTheHour = read.length > 1 && read.every(({ minutes }) => minutes === 0)
  const hours = onTheHour
    ? t('bot.schedule.hours', '{hours}:00', { hours: read.map(({ hours: hour }) => hour).join(t('bot.schedule.separator', ', ')) })
    : read.map(clock).join(t('bot.schedule.separator', ', '))
  return `${daysText(days, read.length === 1 ? read[0].hours : null)} ${hours}`
}

function daysText(days: readonly number[], onlyHour: number | null): string {
  const key = days.join('')
  if (key === '0123456') {
    if (onlyHour !== null && onlyHour < 11) return t('bot.schedule.everyMorning', 'Every morning')
    if (onlyHour !== null && onlyHour >= 18) return t('bot.schedule.everyNight', 'Every night')
    return t('bot.schedule.everyDay', 'Every day')
  }
  if (key === '12345') return t('bot.schedule.weekdays', 'Weekdays')
  if (key === '06') return t('bot.schedule.weekends', 'Weekends')
  // 2023-01-01 was a Sunday. The week starts on Monday here.
  const weekday = new Intl.DateTimeFormat(getCurrentLocale(), { weekday: days.length === 1 ? 'long' : 'short' })
  const named = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((day) => weekday.format(new Date(2023, 0, 1 + day)))
  // "月曜" rather than "月曜日".
  return named.join(t('bot.schedule.separator', ', ')).replace(/曜日/g, '曜')
}

function clock({ hours, minutes }: { hours: number; minutes: number }): string {
  return `${hours}:${String(minutes).padStart(2, '0')}`
}

/** "today 16:00", "tomorrow 9:00", "12/21 9:00". */
export function dayAndClock(at: Date, now: Date): string {
  const days = Math.round((startOfDay(at) - startOfDay(now)) / 86_400_000)
  const time = clock({ hours: at.getHours(), minutes: at.getMinutes() })
  const day =
    days === 0
      ? t('bot.day.today', 'Today')
      : days === 1
        ? t('bot.day.tomorrow', 'Tomorrow')
        : days === -1
          ? t('bot.day.yesterday', 'Yesterday')
          : `${at.getMonth() + 1}/${at.getDate()}`
  return `${day} ${time}`
}

function startOfDay(at: Date): number {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()
}

/** When a job runs, or that it is off. */
export function stateText(schedule: JobSchedule): string {
  return schedule.on ? scheduleText(schedule) : `${scheduleText(schedule)} · ${t('bot.schedule.off', 'Off')}`
}

/** A job's row: when it runs, and when next. */
export function jobText(schedule: JobSchedule, now: Date): string {
  const next = schedule.on ? nextTime(schedule, now) : null
  const state = next ? t('bot.schedule.next', 'next {time}', { time: dayAndClock(next, now) }) : t('bot.schedule.off', 'Off')
  return `${scheduleText(schedule)} · ${state}`
}

/** What came of a run, for its row. */
export function runText(run: BotRun, now: Date): string {
  const head = `${dayAndClock(new Date(run.startedAt), now)} ${jobName(run.kind)}`
  return [head, ...runResult(run)].join(' · ')
}

function runResult(run: BotRun): string[] {
  switch (run.status) {
    case 'running':
      return [t('bot.run.running', 'At work')]
    case 'failed':
      return [run.text || t('bot.run.failed', 'Stopped halfway')]
    case 'skipped':
      if (run.skipped === 'limit') return [t('bot.run.limit', 'Today’s runs were used up')]
      if (run.skipped === 'quota') return [t('bot.run.quota', 'Did not run, nothing was left of the AI’s plan')]
      return [t('bot.run.closed', 'Did not run, Obsidian was closed')]
    case 'done':
      return [
        ...(run.kind === 'patrol' ? [t('bot.run.checked', '7 things checked')] : []),
        ...(run.cards > 0 ? [t('bot.run.cards', 'waiting for you {count}', { count: run.cards })] : []),
        ...(run.suggestions > 0 ? [t('bot.run.suggestions', 'suggestions {count}', { count: run.suggestions })] : []),
        ...(run.kind === 'answer' && run.text ? [run.text] : []),
      ]
  }
}
