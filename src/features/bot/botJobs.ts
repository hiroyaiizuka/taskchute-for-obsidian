import { isSafeAiModelId } from '@/features/ai-task/config/AiTaskAdvancedOptions'
import { AI_EXEC_MODE_IDS } from '@/features/ai-task/config/AiTaskArgsCodec'
import { t } from '@/i18n'
import { readNoteParts, textField, writeNoteParts, type NoteParts } from './botNote'
import { DEFAULT_BOT_SCHEDULE, readJobSchedule, type OriginalJob } from './botSchedule'
import {
  BOT_JOB_HOSTS,
  type BotJob,
  type BotJobEffort,
  type BotJobHost,
  type BotJobKind,
  type BotJobPermission,
} from './botTypes'

export const JOB_SCHEMA_VERSION = 1
/** 0 = Sunday, as JavaScript counts. */
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
const ORIGINAL_JOBS: readonly OriginalJob[] = ['patrol', 'meeting', 'memory']
const AI_TIME_PREFIX = 'ai '
const AI_EFFORTS: readonly BotJobEffort[] = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const AI_FIELD_KEYS = ['aiHost', 'aiModel', 'aiEffort', 'aiPermission'] as const

/** What the user gives a job: its name is the name of its note. */
export type JobInput = Pick<BotJob, 'name' | 'prompt' | 'on' | 'days' | 'times'> & {
  kind?: BotJobKind
  aiHost?: BotJobHost | null
  aiModel?: string | null
  aiEffort?: BotJobEffort | 'automatic' | '' | null
  aiPermission?: BotJobPermission
}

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
  const parsedKind = readKindField(fields['kind'])
  const kind = parsedKind ?? 'look'
  const rawTimes = listOf(fields['times']).map(kind === 'ai-task' ? aiTimeOf : timeOf)
  const schedule =
    parsedKind === null
      ? null
      : readJobSchedule({ on: fields['enabled'] === true, days: readDays(fields['days']), times: rawTimes })
  const base = {
    id: textField(fields, 'id') ?? '',
    name: path.slice(path.lastIndexOf('/') + 1, -'.md'.length),
    prompt: body,
    ...(schedule ?? { on: false, days: [], times: [] }),
    path,
    createdAt: textField(fields, 'createdAt') ?? '',
  }
  if (kind !== 'ai-task') {
    return {
      ...base,
      kind,
      problem: schedule ? null : 'times',
    }
  }
  const aiHost = readJobHost(fields['aiHost'])
  const aiModel = readJobModel(fields['aiModel'])
  const aiEffort = aiModel ? readJobEffort(fields['aiEffort']) : null
  const aiPermission = readJobPermission(fields['aiPermission'])
  return {
    ...base,
    kind: 'ai-task',
    aiHost,
    aiModel,
    aiEffort,
    aiPermission,
    problem: !schedule ? 'times' : !aiHost ? 'host' : null,
  }
}

export function newJobNote(id: string, job: JobInput, createdAt: string): string {
  const kind = job.kind ?? 'look'
  return writeNoteParts({
    fields: {
      schemaVersion: JOB_SCHEMA_VERSION,
      id,
      ...(kind === 'memory' ? { kind: 'memory' } : kind === 'ai-task' ? { kind: 'ai-task' } : {}),
      createdAt,
      ...scheduleFields(job, kind),
      ...(kind === 'ai-task' ? aiFields(job) : {}),
    },
    body: job.prompt,
  })
}

/** The note with another schedule or prompt; what else it says stays. Null when its properties cannot be read. */
export function changeJobNote(text: string, change: Partial<Omit<JobInput, 'name'>>): string | null {
  return changeParts(text, ({ fields, body }) => {
    const currentKind = readKindField(fields['kind']) ?? 'look'
    const nextKind = change.kind ?? currentKind
    const nextFields: Record<string, unknown> = { ...fields, ...scheduleFields(change, nextKind) }
    if (nextKind === 'ai-task') {
      nextFields['kind'] = 'ai-task'
      if (change.times === undefined && nextFields['times'] !== undefined) {
        nextFields['times'] = listOf(nextFields['times']).map((entry) =>
          typeof entry === 'string' ? toAiTime(entry) : entry,
        )
      }
      applyAiFieldChanges(nextFields, change)
    } else {
      if (nextKind === 'memory') nextFields['kind'] = 'memory'
      else if (change.kind === 'look' || currentKind === 'ai-task') delete nextFields['kind']
      if (change.times === undefined && (change.kind !== undefined || currentKind === 'ai-task') && nextFields['times'] !== undefined) {
        nextFields['times'] = listOf(nextFields['times']).map(aiTimeOf)
      }
      for (const key of AI_FIELD_KEYS) delete nextFields[key]
    }
    return { fields: nextFields, body: change.prompt ?? body }
  })
}

export function giveJobId(text: string, id: string, createdAt: string): string | null {
  return changeParts(text, ({ fields, body }) => ({ fields: { ...fields, id, createdAt: textField(fields, 'createdAt') ?? createdAt }, body }))
}

/** Normalizes optional AI fields on a partial JobInput before merging concurrent edits. */
export function normalizeJobChange(change: Partial<JobInput>): Partial<JobInput> {
  const next: Partial<JobInput> = { ...change }
  if (next.kind === 'look' || next.kind === 'memory') {
    delete next.aiHost
    delete next.aiModel
    delete next.aiEffort
    delete next.aiPermission
    return next
  }
  if ('aiModel' in next) {
    next.aiModel = readJobModel(next.aiModel)
  }
  if ('aiEffort' in next) {
    next.aiEffort = next.aiModel === null ? null : readJobEffort(next.aiEffort)
  }
  return next
}

function changeParts(text: string, change: (parts: NoteParts) => NoteParts): string | null {
  const parts = readNoteParts(text) ?? (text.startsWith('---') ? null : { fields: {}, body: text })
  return parts && writeNoteParts(change(parts))
}

function scheduleFields({ on, days, times }: Partial<JobInput>, kind: BotJobKind): Record<string, unknown> {
  return {
    ...(on === undefined ? {} : { enabled: on }),
    ...(days === undefined ? {} : { days: days.map((day) => DAY_NAMES[day]) }),
    ...(times === undefined ? {} : { times: kind === 'ai-task' ? times.map(toAiTime) : [...times] }),
  }
}

function aiFields(job: Partial<JobInput>): Record<string, unknown> {
  const host = readJobHost(job.aiHost)
  const model = readJobModel(job.aiModel)
  const effort = model ? readJobEffort(job.aiEffort) : null
  const permission = readJobPermission(job.aiPermission)
  return {
    ...(host ? { aiHost: host } : job.aiHost !== undefined ? { aiHost: job.aiHost } : {}),
    ...(model ? { aiModel: model } : {}),
    ...(effort ? { aiEffort: effort } : {}),
    aiPermission: permission,
  }
}

function applyAiFieldChanges(fields: Record<string, unknown>, change: Partial<Omit<JobInput, 'name'>>): void {
  if ('aiHost' in change) {
    const host = readJobHost(change.aiHost)
    if (host) fields['aiHost'] = host
    else delete fields['aiHost']
  }
  if ('aiModel' in change) {
    const model = readJobModel(change.aiModel)
    if (model) fields['aiModel'] = model
    else {
      delete fields['aiModel']
      delete fields['aiEffort']
    }
  }
  if ('aiEffort' in change) {
    const currentModel = readJobModel(fields['aiModel'])
    const effort = currentModel ? readJobEffort(change.aiEffort) : null
    if (effort) fields['aiEffort'] = effort
    else delete fields['aiEffort']
  }
  if (change.aiPermission !== undefined) {
    fields['aiPermission'] = readJobPermission(change.aiPermission)
  } else if (fields['aiPermission'] === undefined) {
    fields['aiPermission'] = 'manual'
  }
}

function readKindField(value: unknown): BotJobKind | null {
  if (value === undefined || value === null || value === '' || value === 'look') return 'look'
  if (value === 'memory') return 'memory'
  if (value === 'ai-task') return 'ai-task'
  return null
}

export function readJobHost(value: unknown): BotJobHost | null {
  return BOT_JOB_HOSTS.find((host) => host === value) ?? null
}

function readJobModel(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed !== '' && isSafeAiModelId(trimmed) ? trimmed : null
}

function readJobEffort(value: unknown): BotJobEffort | null {
  return AI_EFFORTS.find((effort) => effort === value) ?? null
}

export function readJobPermission(value: unknown): BotJobPermission {
  return AI_EXEC_MODE_IDS.find((mode) => mode === value) ?? 'manual'
}

function toAiTime(time: string): string {
  const clean = stripAiPrefix(time.trim())
  return `${AI_TIME_PREFIX}${clean}`
}

function stripAiPrefix(time: string): string {
  return time.replace(/^ai\s+/iu, '')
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

function aiTimeOf(value: unknown): unknown {
  return typeof value === 'string' ? stripAiPrefix(value.trim()) : value
}

/** The first three first, then by when they were made. A copy comes after the one it was made from. */
export function inJobOrder<T extends BotJob & { createdAt: string }>(jobs: readonly T[]): T[] {
  const rank = ({ id }: T): number => {
    const at = ORIGINAL_JOBS.findIndex((original) => original === id)
    return at < 0 ? ORIGINAL_JOBS.length : at
  }
  return [...jobs].sort((a, b) => rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt) || a.name.localeCompare(b.name))
}
