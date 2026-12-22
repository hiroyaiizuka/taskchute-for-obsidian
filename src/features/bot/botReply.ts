import { formatDate } from '@/utils/date'
import { BOT_RULES, MAX_CARDS, MAX_MEMORY, MAX_OPTION, MAX_SUGGESTIONS, type BotRule } from './botPrompt'
import type { DigestTarget } from './botDigest'
import type { NewBotItem, NewBotSuggestion } from './BotStore'
import { targetOf, type BotItem, type BotSuggestion } from './botTypes'

/** The same is not asked again for so long after it was answered or dismissed. */
const COOLDOWN_MS = 7 * 86_400_000
const MAX_TEXT = 200

/** The one JSON object of an answer, with or without a fence and words around it; null when there is none. */
export function readJsonObject(answer: string): Record<string, unknown> | null {
  const fenced = [...answer.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gu)].map((match) => match[1])
  const bare = answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)
  for (const text of [...fenced.reverse(), bare]) {
    try {
      const value: unknown = JSON.parse(text)
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>
    } catch {
      // The next one may be it.
    }
  }
  return null
}

export interface LookAroundResult {
  cards: Omit<NewBotItem, 'bot'>[]
  suggestions: NewBotSuggestion[]
}

/**
 * What is new and in order of an answer to the look-around; null when the
 * answer is not one. One entry that is wrong does not take the others along.
 */
export function readLookAround(
  answer: string,
  known: { targets: ReadonlyMap<string, DigestTarget>; items: readonly BotItem[]; suggestions: readonly BotSuggestion[]; now: Date },
): LookAroundResult | null {
  const value = readJsonObject(answer)
  if (!value || (!Array.isArray(value['cards']) && !Array.isArray(value['suggestions']))) return null
  const taken = new Set(known.items.filter((item) => isStillClosed(item, known.now)).map(targetOf))
  const cards: LookAroundResult['cards'] = []
  for (const entry of listOf(value['cards'])) {
    const card = readCard(entry, known.targets)
    // One question about a thing at a time, whatever the rule.
    if (!card || taken.has(targetOf(card)) || cards.length === MAX_CARDS) continue
    taken.add(targetOf(card))
    cards.push(card)
  }
  const titles = new Set(known.suggestions.map(({ title }) => plain(title)))
  const suggestions: NewBotSuggestion[] = []
  for (const entry of listOf(value['suggestions'])) {
    const title = textOf(entry['title'], MAX_TEXT)
    if (!title || titles.has(plain(title)) || suggestions.length === MAX_SUGGESTIONS) continue
    titles.add(plain(title))
    const project = typeof entry['project'] === 'string' ? known.targets.get(entry['project']) : undefined
    suggestions.push({ title, project: project?.project ?? null, reason: textOf(entry['reason'], MAX_TEXT) ?? '' })
  }
  return { cards, suggestions }
}

export interface TakenAnswer {
  /** Its place in the list the Bot was given. */
  index: number
  reply: string
  /** The day its task goes to. */
  date: string | null
}

/** What the Bot says to the answers it was given; null when it is not that. */
export function readTakenAnswers(answer: string, count: number, today: string): TakenAnswer[] | null {
  const entries = readJsonObject(answer)?.['answers']
  if (!Array.isArray(entries)) return null
  const taken = new Map<number, TakenAnswer>()
  for (const entry of listOf(entries)) {
    const index = typeof entry['item'] === 'string' ? Number(/^A(\d+)$/u.exec(entry['item'])?.[1] ?? 0) - 1 : -1
    const reply = shortOf(entry['reply'], MAX_TEXT)
    if (index < 0 || index >= count || !reply || taken.has(index)) continue
    const { date } = entry
    taken.set(index, { index, reply, date: typeof date === 'string' && isDay(date) && date >= today ? date : null })
  }
  return taken.size > 0 ? [...taken.values()] : null
}

/** The new memory; null when there is none, or it is too long to be one. */
export function readMemory(answer: string): string | null {
  const memory = readJsonObject(answer)?.['memory']
  return typeof memory === 'string' && memory.trim() !== '' && memory.length <= MAX_MEMORY * 2 ? `${memory.trim()}\n` : null
}

/** Whether a question keeps the same from being asked: it is open, or was closed not long ago. */
function isStillClosed(item: BotItem, now: Date): boolean {
  if (item.status === 'needs_you' || item.status === 'in_progress') return true
  const closed = item.answeredAt ? Date.parse(item.answeredAt) : item.changedAt
  return now.getTime() - closed < COOLDOWN_MS
}

function readCard(entry: Record<string, unknown>, targets: ReadonlyMap<string, DigestTarget>): Omit<NewBotItem, 'bot'> | null {
  const { rule, target, options } = entry
  const found = typeof target === 'string' ? targets.get(target) : undefined
  const question = textOf(entry['question'], MAX_TEXT)
  if (typeof rule !== 'string' || !isRule(rule) || !found || !question || !Array.isArray(options)) return null
  const answers = [...new Set(options.flatMap((option) => shortOf(option, MAX_OPTION) ?? []))].slice(0, 3)
  if (answers.length < 2) return null
  return { dedupeKey: `${rule}:${found.key}`, question, options: answers, reason: textOf(entry['reason'], MAX_TEXT) ?? '' }
}

function isDay(date: string): boolean {
  const [year, month, day] = date.split('-').map(Number)
  return /^\d{4}-\d{2}-\d{2}$/u.test(date) && formatDate(new Date(year, month - 1, day)) === date
}

function isRule(rule: string): rule is BotRule {
  return Object.prototype.hasOwnProperty.call(BOT_RULES, rule)
}

function listOf(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null) : []
}

/** One line of text no longer than `max`; null when there is none, or it is longer than a line is. */
function textOf(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const line = value.replace(/\s+/g, ' ').trim()
  return line !== '' && line.length <= max ? line : null
}

/** One line of text, cut where it is longer than `max`. */
function shortOf(value: unknown, max: number): string | null {
  const line = textOf(value, Infinity)
  return line && line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
}

function plain(title: string): string {
  return title.normalize('NFKC').toLowerCase().replace(/[\s「」『』"'。、.,!！?？]/g, '')
}
