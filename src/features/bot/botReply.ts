import { plain, readJsonObject, textOf } from '@/utils/aiAnswer'
import { formatDate } from '@/utils/date'
import { MAX_CARDS, MAX_MEMORY, MAX_OPTION, MAX_REPORT, MAX_SUGGESTIONS } from './botPrompt'
import type { DigestTarget } from './botDigest'
import type { NewBotItem, NewBotSuggestion } from './BotStore'
import { targetOf, type BotItem, type BotSuggestion } from './botTypes'

/** The same is not asked again for so long after it was answered or dismissed. */
const COOLDOWN_MS = 7 * 86_400_000
const MAX_TEXT = 200

export interface LookAroundResult {
  cards: Omit<NewBotItem, 'bot'>[]
  suggestions: NewBotSuggestion[]
  /** What it wrote, when it was asked for a text. */
  report: string
}

/**
 * What is new and in order of an answer to the look-around; null when the
 * answer is not one. One entry that is wrong does not take the others along.
 */
export function readLookAround(
  answer: string,
  known: { job: string; targets: ReadonlyMap<string, DigestTarget>; items: readonly BotItem[]; suggestions: readonly BotSuggestion[]; now: Date },
): LookAroundResult | null {
  const value = readJsonObject(answer)
  const report = typeof value?.['report'] === 'string' ? value['report'].trim() : ''
  if (!value || (!Array.isArray(value['cards']) && !Array.isArray(value['suggestions']) && report === '')) return null
  const taken = new Set(known.items.filter((item) => isStillClosed(item, known.now)).map(targetOf))
  const cards: LookAroundResult['cards'] = []
  for (const entry of listOf(value['cards'])) {
    const card = readCard(entry, known.job, known.targets)
    // One question about a thing at a time, whichever job asks it.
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
  return { cards, suggestions, report: report.slice(0, MAX_REPORT) }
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

function readCard(entry: Record<string, unknown>, job: string, targets: ReadonlyMap<string, DigestTarget>): Omit<NewBotItem, 'bot'> | null {
  const { target, options } = entry
  const question = textOf(entry['question'], MAX_TEXT)
  if (!question || !Array.isArray(options)) return null
  // About none of the notes, it is known by its words.
  const isAboutNone = target === undefined || target === null || target === ''
  const about = isAboutNone ? plain(question) : typeof target === 'string' ? targets.get(target)?.key : undefined
  const answers = [...new Set(options.flatMap((option) => shortOf(option, MAX_OPTION) ?? []))].slice(0, 3)
  if (about === undefined || answers.length < 2) return null
  // The target is what follows the first colon.
  return { dedupeKey: `${job.replaceAll(':', '-')}:${about}`, question, options: answers, reason: textOf(entry['reason'], MAX_TEXT) ?? '' }
}

function isDay(date: string): boolean {
  const [year, month, day] = date.split('-').map(Number)
  return /^\d{4}-\d{2}-\d{2}$/u.test(date) && formatDate(new Date(year, month - 1, day)) === date
}

function listOf(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null) : []
}

/** One line of text, cut where it is longer than `max`. */
function shortOf(value: unknown, max: number): string | null {
  const line = textOf(value, Infinity)
  return line && line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
}
