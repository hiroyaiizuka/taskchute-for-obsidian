import type { AiReasoningBudget } from '@/features/ai-task/config/AiTaskAdvancedOptions'
import type { AiExecModeId } from '@/features/ai-task/config/AiTaskArgsCodec'
import type { AiTaskHost } from '@/features/ai-task/types'
import type { JobSchedule } from './botSchedule'

export const BOT_JOB_HOSTS = ['claude', 'codex'] as const
export type BotJobHost = (typeof BOT_JOB_HOSTS)[number]
export type BotJobEffort = AiReasoningBudget | 'ultra'
export type BotJobPermission = AiExecModeId
export type BotJobKind = 'look' | 'memory' | 'ai-task'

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
  /** The AI it works and talks with; null for the default one. */
  host: AiTaskHost | null
  /** What it does by itself, and when. */
  jobs: readonly BotJob[]
  /** Before they were notes, `bot.json` had the schedules of the first three. */
  hasJobNotes: boolean
  archived: boolean
}

/** needs_you → in_progress (answered) → done (the Bot took it), or canceled. */
export type BotItemStatus = 'needs_you' | 'in_progress' | 'done' | 'canceled'

export type BotAnswerVia = 'ui' | 'cli'

/** One user answer on an item card and the Bot's reply paired to that specific answer. */
export interface BotItemExchange {
  id: string
  answer: string
  answeredAt: string
  answeredVia: BotAnswerVia | null
  /** Older completed notes have no recorded reply and must not be sent again. */
  pending: boolean
  reply: string | null
  repliedAt: string | null
  movedTo: string | null
}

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
  answeredVia: BotAnswerVia | null
  /** Exchanges recorded on this item note itself; never inferred from `runs/*.md`. */
  exchanges: readonly BotItemExchange[]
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

/** What a Bot does by itself at its times: a note in its room's `schedules`, whose text says what. */
export interface BotJob extends JobSchedule {
  /** Stays the same when its note is renamed. Empty until the computer the Bots work on gave it one. */
  id: string
  /** The name of its note. */
  name: string
  prompt: string
  /** The memory is written by the plugin; an AI task runs a tool chat; everything else ends in questions, suggestions and a text. */
  kind: BotJobKind
  aiHost?: BotJobHost | null
  aiModel?: string | null
  aiEffort?: BotJobEffort | null
  aiPermission?: BotJobPermission
  /** Null while it is only in `bot.json`. */
  path: string | null
  /** Why it is not run. */
  problem: 'times' | 'sameId' | 'host' | null
}

export type BotRunStatus = 'running' | 'done' | 'failed' | 'skipped'
export type BotRunSkipped = 'closed' | 'limit' | 'quota' | 'busy'

/** One time a Bot worked: a note in its room's `runs`. */
export interface BotRun {
  runId: string
  /** The id of the job, or `answer` when an answer of the user started it. */
  kind: string
  /** The name its job had then. */
  name: string | null
  status: BotRunStatus
  startedAt: string
  endedAt: string | null
  /** Questions and suggestions it left. */
  cards: number
  suggestions: number
  /** Why it was skipped: Obsidian was closed, the previous run was still active, or the runs of the day or the AI's plan were used up. */
  skipped: BotRunSkipped | null
  /** What it said, or why it failed. */
  text: string
  /** Set when the run belongs to an `ai-task` schedule. */
  aiTask?: boolean
  /** The conversation (`AiRunRecord.id` / `ChatThread.id`) started by this run, or still running when skipped as busy. */
  chatRunId?: string | null
}

/** What a rule or an answer is about: the part of the key after the rule. */
export function targetOf(item: Pick<BotItem, 'dedupeKey'>): string {
  return item.dedupeKey.slice(item.dedupeKey.indexOf(':') + 1)
}
