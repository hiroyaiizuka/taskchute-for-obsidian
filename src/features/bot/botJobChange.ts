import type { JobInput } from './botJobs'
import { isSameSchedule, readJobSchedule } from './botSchedule'
import type { BotJob } from './botTypes'

const MAX_NAME = 80
const MAX_PROMPT = 4000
const MAX_NEW = 5
/** What lets a job work with tools. Only the user sets these, in the window of the schedule. */
const USER_ONLY = ['kind', 'aiHost', 'aiModel', 'aiEffort', 'aiPermission'] as const

/** What becomes of one job of a Bot: null before it is made, and after it is deleted. */
export interface JobChange {
  id: string | null
  before: JobInput | null
  after: JobInput | null
}

/**
 * What an AI offers to change, by the ids of the jobs; new ones are under
 * "new". Without those that would stay as they are. Null when any of it cannot
 * be read, is of a job there is not or one that works with tools, or would have
 * a job work with them.
 */
export function readJobChanges(value: unknown, jobs: readonly BotJob[]): JobChange[] | null {
  if (!isObject(value) || Object.keys(value).length === 0) return null
  const changes: JobChange[] = []
  for (const [id, given] of Object.entries(value)) {
    if (id === 'new') {
      const made = (Array.isArray(given) ? given : [given]).map(readNew)
      if (made.length > MAX_NEW) return null
      for (const after of made) {
        if (!after) return null
        changes.push({ id: null, before: null, after })
      }
      continue
    }
    const job = jobs.find((known) => known.id === id && known.problem !== 'sameId')
    if (!job || job.kind === 'ai-task' || !isObject(given) || isUserOnly(given)) return null
    const before = inputOf(job)
    if (given['delete'] === true) {
      changes.push({ id, before, after: null })
      continue
    }
    const schedule = readJobSchedule({ on: given['on'] ?? job.on, days: given['days'] ?? job.days, times: given['times'] ?? job.times })
    const prompt = given['task'] === undefined ? job.prompt : promptOf(given['task'])
    if (!schedule || prompt === null) return null
    if (!isSameSchedule(schedule, job) || prompt !== job.prompt) changes.push({ id, before, after: { name: job.name, prompt, ...schedule } })
  }
  return changes
}

/** Whether any of it is of a schedule that works with tools, which only the user changes. */
export function isOfTask(value: unknown, jobs: readonly BotJob[]): boolean {
  return isObject(value) && jobs.some(({ id, kind }) => kind === 'ai-task' && id in value)
}

function readNew(given: unknown): JobInput | null {
  if (!isObject(given) || isUserOnly(given)) return null
  const { name } = given
  const prompt = promptOf(given['task'])
  const schedule = readJobSchedule({ on: given['on'] ?? true, days: given['days'], times: given['times'] })
  if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_NAME || prompt === null || !schedule) return null
  return { name: name.trim(), prompt, ...schedule }
}

function isUserOnly(given: Record<string, unknown>): boolean {
  return USER_ONLY.some((key) => key in given)
}

function promptOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_PROMPT ? value.trim() : null
}

export function inputOf({ name, prompt, on, days, times }: JobInput): JobInput {
  return { name, prompt, on, days, times }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
