import type { BotSchedule } from './botSchedule'

/** Which projects a Bot looks after: these notes, or every open one. */
export type BotProjects = 'all' | readonly string[]

/** A Bot (LEV-502): a room of notes under `TaskChute/AI/Bots`, with its settings in `bot.json`. */
export interface Bot {
  /** Stays the same when the Bot is renamed. */
  id: string
  /** The name of its folder. */
  name: string
  /** Vault path of its folder. */
  room: string
  createdAt: string
  projects: BotProjects
  schedule: BotSchedule
  archived: boolean
}

/** needs_you → in_progress (answered) → done (the Bot took it), or canceled. */
export type BotItemStatus = 'needs_you' | 'in_progress' | 'done' | 'canceled'

/** A question of a Bot: a note in `TaskChute/AI/Items`, shared by every Bot. */
export interface BotItem {
  itemId: string
  status: BotItemStatus
  createdAt: string
  /** The Bot's id. */
  bot: string
  /** `<rule>:<task id or note path>`: the same is not asked twice. */
  dedupeKey: string
  question: string
  options: readonly string[]
  answer: string | null
  answeredAt: string | null
  answeredVia: 'ui' | 'cli' | null
  /** Why it is asked; the note's text. */
  reason: string
  /** When its note was last written. */
  changedAt: number
}

export type BotSuggestionStatus = 'open' | 'accepted' | 'dismissed'

/** A task a Bot would do next: a note in its room's `suggestions`. */
export interface BotSuggestion {
  suggestionId: string
  status: BotSuggestionStatus
  createdAt: string
  title: string
  /** The note of the project it is for. */
  project: string | null
  reason: string
}

export const BOT_JOBS = ['patrol', 'meeting', 'memory'] as const
export type BotJob = (typeof BOT_JOBS)[number]

export type BotRunStatus = 'running' | 'done' | 'failed' | 'skipped'

/** What a run was started by: its schedule, or an answer of the user. */
export type BotRunKind = BotJob | 'answer'

/** One time a Bot worked: a note in its room's `runs`. */
export interface BotRun {
  runId: string
  kind: BotRunKind
  status: BotRunStatus
  startedAt: string
  endedAt: string | null
  /** Questions and suggestions it left. */
  cards: number
  suggestions: number
  /** Why it was skipped: Obsidian was closed, the runs of the day or the AI's plan were used up. */
  skipped: 'closed' | 'limit' | 'quota' | null
  /** What it said, or why it failed. */
  text: string
}

/** What a rule or an answer is about: the part of the key after the rule. */
export function targetOf(item: Pick<BotItem, 'dedupeKey'>): string {
  return item.dedupeKey.slice(item.dedupeKey.indexOf(':') + 1)
}
