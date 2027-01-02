import type { ChatAttachment } from '@/features/ai-task/chat/ChatTranscript'
import { AI_TASK_HOSTS, type AiTaskHost } from '@/features/ai-task/types'

type Note = Extract<ChatAttachment, { kind: 'note' }>

/** `by` is who has it now: an input on screen, or the run that sends it. See BotWords.enter. */
export type BotWordState =
  | { kind: 'draft'; by?: string }
  /** It goes out in its turn only while `by` is there, otherwise when the person says so. */
  | { kind: 'waiting'; by?: string }
  /** `back`: where it is again when it could not be handed over. */
  | { kind: 'preparing'; by: string; back: { kind: 'draft'; by: string } | { kind: 'waiting' } | { kind: 'unconfirmed' } }
  /** The AI was given it. `isAnswered`: it is at work on it, so it has it. Otherwise nothing says yet that it arrived. */
  | { kind: 'handed'; by: string; isAnswered?: true }
  | { kind: 'unconfirmed' }
  /** Over, while the place it was taken from still has it. */
  | { kind: 'done' }

export interface BotWordChat {
  /** The number of its tab. */
  id: string
  host: AiTaskHost
  sessionId?: string
}

/**
 * Whose chat it was written in. Where only the folder of the Bot is known, `at` is when the chat began: another Bot can
 * have the same folder later. Without a Bot that both fit to, it is nobody's, and goes into no input by itself.
 */
export type BotWordOwner = { id: string; createdAt: string } | { room: string; at?: number }
export interface KnownBot { id: string; createdAt: string; /** Its folder. */ room: string }

/** The only one of these that the chat can have been with. */
export function ownerAmong({ room, at }: Extract<BotWordOwner, { room: string }>, bots: readonly KnownBot[]): BotWordOwner | undefined {
  const [found, ...others] = bots.filter((bot) => bot.room === room && typeof at === 'number' && at >= Date.parse(bot.createdAt))
  return found && !others.length ? { id: found.id, createdAt: found.createdAt } : undefined
}

/** One message to a Bot, from the first letter until its AI has it. */
export interface BotWord {
  id: string
  rev: number
  /** The start of Obsidian that wrote it last. */
  writer: string
  order: number
  chat: BotWordChat
  bot: BotWordOwner
  text: string
  /** A schedule asked it. */
  isTask?: true
  notes?: readonly Note[]
  /** How many pictures it had. They are in memory only. A release before this one kept only that there were some. */
  images?: number | 'unknown'
  /** The person chose to send it without them. */
  withoutImages?: true
  /** How often it was handed over. */
  attempt: number
  state: BotWordState
  /** Where a release before this one had it. */
  from?: { kind: 'waiting' | 'undelivered' | 'copies'; runId: string; rowId?: string }
}

/** The one place on screen that shows it. */
export type BotWordPlace = { at: 'input'; by: string } | { at: 'queue' } | { at: 'chat' } | { at: 'unsent' } | { at: 'nowhere' }

const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''
const isCount = (value: unknown, least: number): boolean => Number.isSafeInteger(value) && (value as number) >= least
const isMaybe = (value: unknown, isIt: (value: unknown) => boolean): boolean => value === undefined || isIt(value)
type Loose<T> = { [key in keyof T]?: unknown }
const fieldsOf = <T>(value: unknown): Loose<T> => (value && typeof value === 'object' ? value : {})

function isState(value: unknown): boolean {
  const { kind, by, back, isAnswered } = fieldsOf<{ kind: 1; by: 1; back: 1; isAnswered: 1 }>(value)
  if (kind === 'draft' || kind === 'waiting') return isMaybe(by, isText)
  if (kind === 'handed') return isText(by) && isMaybe(isAnswered, (is) => is === true)
  if (kind !== 'preparing') return kind === 'unconfirmed' || kind === 'done'
  const was = fieldsOf<{ kind: 1; by: 1 }>(back)
  return isText(by) && (was.kind === 'waiting' || was.kind === 'unconfirmed' || (was.kind === 'draft' && isText(was.by)))
}

function isOwner(value: unknown): boolean {
  const { id, createdAt, room } = fieldsOf<{ id: 1; createdAt: 1; room: 1 }>(value)
  return id === undefined ? typeof room === 'string' : isText(id) && typeof createdAt === 'string'
}

/** What it has beside these is of a later release, and stays with it. */
export function isBotWord(value: unknown): value is BotWord {
  const word = fieldsOf<BotWord>(value)
  const chat = fieldsOf<BotWordChat>(word.chat)
  return isText(word.id) && isCount(word.rev, 1) && isText(word.writer) && typeof word.order === 'number' && typeof word.text === 'string' && isCount(word.attempt, 0) &&
    isText(chat.id) && AI_TASK_HOSTS.some((host) => host === chat.host) && isMaybe(chat.sessionId, isText) &&
    isOwner(word.bot) &&
    isMaybe(word.notes, (notes) => Array.isArray(notes) && notes.every((note) => {
      const { kind, path, name } = fieldsOf<Note>(note)
      return kind === 'note' && isText(path) && typeof name === 'string'
    })) &&
    isMaybe(word.images, (images) => images === 'unknown' || isCount(images, 1)) && isMaybe(word.withoutImages, (is) => is === true) && isMaybe(word.isTask, (is) => is === true) &&
    isMaybe(word.from, (from) => {
      const { kind, runId, rowId } = fieldsOf<NonNullable<BotWord['from']>>(from)
      return (kind === 'waiting' || kind === 'undelivered' || kind === 'copies') && isText(runId) && isMaybe(rowId, isText)
    }) &&
    isState(word.state)
}

/** It did not get to the AI this time. An earlier time it may have. */
export const notGiven = ({ back }: Extract<BotWordState, { kind: 'preparing' }>): BotWordState => ({ kind: back.kind === 'unconfirmed' ? 'unconfirmed' : 'waiting' })

/** Who had it may be gone: its pane closed, its run ended, or Obsidian did. Nothing goes out by itself after that. */
export function withoutOwner(word: BotWord, isHere: (by: string) => boolean): BotWord {
  const { state } = word
  if (!('by' in state) || state.by === undefined || isHere(state.by)) return word
  if (state.kind === 'preparing') return { ...word, state: notGiven(state) }
  const left: Record<'draft' | 'waiting' | 'handed', BotWordState> = { draft: { kind: 'draft' }, waiting: { kind: 'waiting' }, handed: { kind: 'isAnswered' in state && state.isAnswered ? 'done' : 'unconfirmed' } }
  return { ...word, state: left[state.kind] }
}

/** `isOpen`: whether the chat has a tab. */
export function placeOf({ chat, state }: BotWord, isOpen: (chatId: string) => boolean): BotWordPlace {
  if (state.kind === 'done') return { at: 'nowhere' }
  if (state.kind === 'handed') return { at: 'chat' }
  if (state.kind === 'draft' && state.by !== undefined) return { at: 'input', by: state.by }
  return { at: isOpen(chat.id) ? 'queue' : 'unsent' }
}
