/**
 * LEV-502: the manager bot's automations — when each runs, what it is told,
 * and the JSON it must answer with. Everything here is plain functions, so
 * the schedule and the checks are tested without Obsidian.
 */

export type AutomationId = 'patrol' | 'weekly' | 'tidy'

export interface AutomationDef {
  id: AutomationId
  labelKey: string
  label: string
  /** The next time it is due, strictly after `after`. */
  nextRun(after: Date): Date
  /** Whether it is due now, given when it last ran. */
  isDue(now: Date, lastRun: Date | null): boolean
  /** Whether it may tell the person (night and early morning are quiet). */
  notifies: boolean
}

function at(day: Date, hour: number, minute: number): Date {
  const d = new Date(day)
  d.setHours(hour, minute, 0, 0)
  return d
}

function dailyAt(hour: number, minute: number): Pick<AutomationDef, 'nextRun' | 'isDue'> {
  return {
    nextRun: (after) => {
      const today = at(after, hour, minute)
      if (today > after) return today
      const tomorrow = new Date(today)
      tomorrow.setDate(tomorrow.getDate() + 1)
      return tomorrow
    },
    isDue: (now, lastRun) => {
      const slot = at(now, hour, minute)
      return now >= slot && (lastRun === null || lastRun < slot)
    },
  }
}

/** Monday 9:00. */
function weeklyAt(weekday: number, hour: number, minute: number): Pick<AutomationDef, 'nextRun' | 'isDue'> {
  const slotOnOrBefore = (now: Date) => {
    const d = at(now, hour, minute)
    const back = (d.getDay() - weekday + 7) % 7
    d.setDate(d.getDate() - back)
    if (d > now) d.setDate(d.getDate() - 7)
    return d
  }
  return {
    nextRun: (after) => {
      const d = slotOnOrBefore(after)
      d.setDate(d.getDate() + 7)
      return d
    },
    isDue: (now, lastRun) => {
      const slot = slotOnOrBefore(now)
      return lastRun === null ? now.getTime() - slot.getTime() < 6 * 3600_000 : lastRun < slot
    },
  }
}

export const AUTOMATIONS: readonly AutomationDef[] = [
  { id: 'patrol', labelKey: 'bot.automation.patrol', label: 'Morning patrol', notifies: true, ...dailyAt(8, 30) },
  { id: 'weekly', labelKey: 'bot.automation.weekly', label: 'Weekly strategy meeting', notifies: true, ...weeklyAt(1, 9, 0) },
  { id: 'tidy', labelKey: 'bot.automation.tidy', label: 'Nightly memory tidy', notifies: false, ...dailyAt(23, 0) },
]

/** Brakes: no notices before 8:30 or from 22:00. */
export function isQuietHour(now: Date): boolean {
  const minutes = now.getHours() * 60 + now.getMinutes()
  return minutes < 8 * 60 + 30 || minutes >= 22 * 60
}

// ---- What the bot answers with ----

export interface BotCard {
  title: string
  body: string
  choices: string[]
  dedupeKey: string
}

export interface BotSuggestion {
  title: string
  reason: string
  project?: string
}

export interface PatrolAnswer {
  summary: string
  cards: BotCard[]
  suggestions: BotSuggestion[]
}

const CARD_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', maxLength: 120 },
    body: { type: 'string', maxLength: 400 },
    choices: { type: 'array', minItems: 2, maxItems: 3, items: { type: 'string', maxLength: 20 } },
    dedupeKey: { type: 'string', maxLength: 120 },
  },
  required: ['title', 'body', 'choices', 'dedupeKey'],
}

export const PATROL_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', maxLength: 200 },
    cards: { type: 'array', maxItems: 3, items: CARD_SCHEMA },
    suggestions: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', maxLength: 80 },
          reason: { type: 'string', maxLength: 200 },
          project: { type: 'string', maxLength: 120 },
        },
        required: ['title', 'reason'],
      },
    },
  },
  required: ['summary', 'cards', 'suggestions'],
}

export const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string', maxLength: 300 },
    cards: { type: 'array', maxItems: 2, items: CARD_SCHEMA },
  },
  required: ['reply'],
}

export const TIDY_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', maxLength: 200 },
    lines: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 200 } },
  },
  required: ['summary', 'lines'],
}

function line(value: unknown, max: number, what: string): string {
  if (typeof value !== 'string') throw new Error(`${what} is not text`)
  const text = value.replace(/\s+/gu, ' ').trim()
  if (!text) throw new Error(`${what} is empty`)
  if (text.length > max) throw new Error(`${what} is too long`)
  return text
}

function cards(value: unknown, max: number): BotCard[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > max) throw new Error('Bad cards')
  return value.map((raw: unknown) => {
    const c = raw as Record<string, unknown>
    const choices = c?.['choices']
    if (!Array.isArray(choices) || choices.length < 2 || choices.length > 3) throw new Error('A card needs 2–3 choices')
    return {
      title: line(c['title'], 120, 'A card title'),
      body: typeof c['body'] === 'string' ? c['body'].trim().slice(0, 400) : '',
      choices: choices.map((choice) => line(choice, 20, 'A choice')),
      dedupeKey: line(c['dedupeKey'], 120, 'A dedupe key'),
    }
  })
}

/** Checks the patrol's answer before anything is written; anything off is refused. */
export function validatePatrol(value: unknown): PatrolAnswer {
  const v = value as Record<string, unknown> | null
  if (!v || typeof v !== 'object') throw new Error('Not an object')
  const suggestions = v['suggestions']
  if (!Array.isArray(suggestions) || suggestions.length > 3) throw new Error('Bad suggestions')
  return {
    summary: line(v['summary'], 200, 'The summary'),
    cards: cards(v['cards'], 3),
    suggestions: suggestions.map((raw: unknown) => {
      const s = raw as Record<string, unknown>
      return {
        title: line(s?.['title'], 80, 'A suggestion'),
        reason: typeof s?.['reason'] === 'string' ? s['reason'].trim().slice(0, 200) : '',
        ...(typeof s?.['project'] === 'string' && s['project'].trim() ? { project: s['project'].trim() } : {}),
      }
    }),
  }
}

export function validateReply(value: unknown): { reply: string; cards: BotCard[] } {
  const v = value as Record<string, unknown> | null
  return { reply: line(v?.['reply'], 300, 'The reply'), cards: cards(v?.['cards'], 2) }
}

export function validateTidy(value: unknown): { summary: string; lines: string[] } {
  const v = value as Record<string, unknown> | null
  const lines = v?.['lines']
  if (!Array.isArray(lines) || lines.length > 20) throw new Error('Bad lines')
  return {
    summary: line(v?.['summary'], 200, 'The summary'),
    lines: lines.map((l) => line(l, 200, 'A line')).filter((l) => !/^#|^---/u.test(l)),
  }
}
