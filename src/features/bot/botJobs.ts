import { t } from '@/i18n'
import { readNoteParts, textField, writeNoteParts, type NoteParts } from './botNote'
import { DEFAULT_BOT_SCHEDULE, readJobSchedule, type OriginalJob } from './botSchedule'
import type { BotJob } from './botTypes'

export const JOB_SCHEMA_VERSION = 1
/** 0 = Sunday, as JavaScript counts. */
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
const ORIGINAL_JOBS: readonly OriginalJob[] = ['patrol', 'meeting', 'memory']

/** What the user gives a job: its name is the name of its note. */
export type JobInput = Pick<BotJob, 'name' | 'prompt' | 'on' | 'days' | 'times'>

/** The three a Bot was made with, or their schedules as `bot.json` had them before each was a note. */
export function originalJobs(given: unknown = {}): BotJob[] {
  const schedules = typeof given === 'object' && given !== null ? (given as Record<string, unknown>) : {}
  return ORIGINAL_JOBS.map((id) => ({
    id,
    name: jobNameOf(id),
    prompt: promptOf(id),
    kind: id === 'memory' ? 'memory' : 'look',
    ...(readJobSchedule(schedules[id]) ?? DEFAULT_BOT_SCHEDULE[id]),
    path: null,
    problem: null,
  }))
}

/** What a new Bot is made with: the weekly planning is there for the asking, and the memory is tidied from the first night. */
export function newBotJobs(): BotJob[] {
  return originalJobs()
    .filter(({ id }) => id !== 'meeting')
    .map((job) => ({ ...job, on: true }))
}

/** As the user reads it: of a job by its id, for the runs of before they had names. */
export function jobNameOf(id: string): string {
  switch (id) {
    case 'patrol':
      return t('bot.job.patrol', 'Patrol')
    case 'meeting':
      return t('bot.job.meeting', 'Weekly planning')
    case 'memory':
      return t('bot.job.memory', 'Nightly memory tidy-up')
    case 'answer':
      return t('bot.job.answer', 'Your answer')
    default:
      return id
  }
}

function promptOf(id: OriginalJob): string {
  switch (id) {
    case 'patrol':
      return t(
        'bot.work.patrol',
        [
          'Look over the state of the goals and projects, and ask about what has to be decided:',
          '- a planned or started task that nothing has happened to for three days or more',
          '- a goal without a purpose or a success line, or a project whose purpose cannot be told',
          '- a task that has been running far longer than such a task takes',
          '- a project or a task whose note does not match what was done, such as a status that is behind',
          '- finished work the user has to look at or decide about',
          '- something in your memory that no longer fits what you see',
          '- a goal or a project where what is done does not lead to the success line, or that is about to miss its due date',
        ].join('\n'),
      )
    case 'meeting':
      return t('bot.work.meeting', 'Prepare this week with the user. Ask about what has to be decided for the week: what comes first, what waits, what is dropped.')
    case 'memory':
      return t(
        'bot.work.memory',
        'Tidy up your memory: put in what the answers say about how the user decides and what was agreed, drop what is over or wrong, and keep the rest.',
      )
  }
}

/** A job as its note says; one that cannot be run says why. */
export function readJobNote(text: string, path: string): BotJob & { createdAt: string } {
  // Written by hand, it may have no properties at all.
  const parts = readNoteParts(text) ?? { fields: {}, body: text.startsWith('---') ? '' : text.trim() }
  const { fields, body } = parts
  const schedule = readJobSchedule({ on: fields['enabled'] === true, days: readDays(fields['days']), times: listOf(fields['times']).map(timeOf) })
  return {
    id: textField(fields, 'id') ?? '',
    name: path.slice(path.lastIndexOf('/') + 1, -'.md'.length),
    prompt: body,
    kind: fields['kind'] === 'memory' ? 'memory' : 'look',
    ...(schedule ?? { on: false, days: [], times: [] }),
    path,
    problem: schedule ? null : 'times',
    createdAt: textField(fields, 'createdAt') ?? '',
  }
}

export function newJobNote(id: string, job: JobInput & { kind?: BotJob['kind'] }, createdAt: string): string {
  return writeNoteParts({
    fields: {
      schemaVersion: JOB_SCHEMA_VERSION,
      id,
      ...(job.kind === 'memory' ? { kind: 'memory' } : {}),
      createdAt,
      ...scheduleFields(job),
    },
    body: job.prompt,
  })
}

/** The note with another schedule or prompt; what else it says stays. Null when its properties cannot be read. */
export function changeJobNote(text: string, change: Partial<Omit<JobInput, 'name'>>): string | null {
  return changeParts(text, ({ fields, body }) => ({ fields: { ...fields, ...scheduleFields(change) }, body: change.prompt ?? body }))
}

export function giveJobId(text: string, id: string, createdAt: string): string | null {
  return changeParts(text, ({ fields, body }) => ({ fields: { ...fields, id, createdAt: textField(fields, 'createdAt') ?? createdAt }, body }))
}

function changeParts(text: string, change: (parts: NoteParts) => NoteParts): string | null {
  const parts = readNoteParts(text) ?? (text.startsWith('---') ? null : { fields: {}, body: text })
  return parts && writeNoteParts(change(parts))
}

function scheduleFields({ on, days, times }: Partial<JobInput>): Record<string, unknown> {
  return {
    ...(on === undefined ? {} : { enabled: on }),
    ...(days === undefined ? {} : { days: days.map((day) => DAY_NAMES[day]) }),
    ...(times === undefined ? {} : { times: [...times] }),
  }
}

/** "mon", "Monday"; what is not a day is kept as such, so that the job is not run on the others alone. */
function readDays(value: unknown): unknown[] {
  return listOf(value).map((day) => {
    const index = typeof day === 'string' ? DAY_NAMES.findIndex((name) => day.trim().toLowerCase().startsWith(name)) : -1
    return index < 0 ? day : index
  })
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]
}

function timeOf(value: unknown): unknown {
  return typeof value === 'string' ? value.trim() : value
}

/** The first three first, then by when they were made. A copy comes after the one it was made from. */
export function inJobOrder<T extends BotJob & { createdAt: string }>(jobs: readonly T[]): T[] {
  const rank = ({ id }: T): number => {
    const at = ORIGINAL_JOBS.findIndex((original) => original === id)
    return at < 0 ? ORIGINAL_JOBS.length : at
  }
  return [...jobs].sort((a, b) => rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt) || a.name.localeCompare(b.name))
}
