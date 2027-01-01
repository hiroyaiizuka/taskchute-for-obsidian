import { chatAgentName } from '@/features/ai-task/chat/chatWording'
import { AI_EXEC_MODE_VARIANTS } from '@/features/ai-task/config/AiTaskArgsCodec'
import { getCurrentLocale, t } from '@/i18n'
import { parseTime } from '@/utils/date'
import type { JobSchedule } from '../botSchedule'
import { jobNameOf } from '../botJobs'
import type { BotJob, BotJobPermission, BotRun } from '../botTypes'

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
export function stateText(schedule: Pick<JobSchedule, 'on' | 'days' | 'times'>): string {
  return schedule.on ? scheduleText(schedule) : `${scheduleText(schedule)} · ${t('bot.schedule.off', 'Off')}`
}

/** A job's row: when it runs, or why it does not. */
export function jobText(schedule: Pick<BotJob, 'on' | 'days' | 'times' | 'problem'>): string {
  if (schedule.problem === 'times') return t('bot.schedule.unreadable', 'Its days or times cannot be read')
  if (schedule.problem === 'sameId') return t('bot.schedule.sameId', 'There is another note with the same ID')
  if (schedule.problem === 'host') return t('bot.schedule.unknownHost', 'Choose Claude Code or Codex')
  return stateText(schedule)
}

/** What came of a run, for its row. */
export function runText(run: BotRun, now: Date): string {
  return [runHead(run, now), ...runResult(run)].join(' · ')
}

/** "Today 16:00 Patrol". */
export function runHead(run: BotRun, now: Date): string {
  return `${dayAndClock(new Date(run.startedAt), now)} ${run.name ?? jobNameOf(run.kind)}`
}

/** Of a job that does the work: with what, and how far it may go by itself. */
export function taskText({ aiHost }: Pick<BotJob, 'aiHost'>, permission: BotJobPermission): string {
  const mode = AI_EXEC_MODE_VARIANTS[aiHost ?? 'claude'].find(({ id }) => id === permission)
  return [
    t('bot.schedule.run', 'Run and do the work'),
    ...(aiHost ? [chatAgentName(aiHost)] : []),
    ...(mode ? [t(`taskChuteView.${mode.labelKey}`, mode.labelFallback)] : []),
  ].join(' · ')
}

/** What a job that does the work is at. */
export function taskStateText(status: 'running' | 'waiting'): string {
  return status === 'waiting' ? t('bot.task.waiting', 'Needs permission') : t('bot.task.running', 'Running')
}

/** What came of a run that did the work. */
export function taskResult(run: BotRun): string {
  if (run.status === 'done') return run.text || t('bot.task.done', 'Finished')
  return runResult(run).join(' · ')
}

function runResult(run: BotRun): string[] {
  switch (run.status) {
    case 'running':
      return [t('bot.run.running', 'At work')]
    case 'failed':
      return [run.text || t('bot.run.failed', 'Stopped halfway')]
    case 'skipped':
      if (run.skipped === 'busy') return [t('bot.run.busy', 'Did not start because the previous run was still active')]
      if (run.skipped === 'limit') return [t('bot.run.limit', 'Today’s runs were used up')]
      if (run.skipped === 'quota') return [t('bot.run.quota', 'Did not run, nothing was left of the AI’s plan')]
      if (run.aiTask) return [t('bot.run.late', 'Did not start because it was more than an hour late')]
      return [t('bot.run.closed', 'Did not run, Obsidian was closed')]
    case 'done':
      return [
        ...(run.cards > 0 ? [t('bot.run.cards', 'waiting for you {count}', { count: run.cards })] : []),
        ...(run.suggestions > 0 ? [t('bot.run.suggestions', 'suggestions {count}', { count: run.suggestions })] : []),
        ...(run.kind === 'answer' && run.text ? [run.text] : []),
      ]
  }
}
