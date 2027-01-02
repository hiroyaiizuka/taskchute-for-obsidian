import type { App } from 'obsidian'
import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import { OpenChatTabs } from '@/features/ai-task/chat/openChatTabs'
import { AI_RUN_SESSION_STATE_STORAGE_KEY, AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { AI_TASK_HOSTS, type AiRunRecord, type Row } from '@/features/ai-task/types'
import { ownerAmong, type BotWord, type BotWordChat, type BotWordOwner, type KnownBot } from './botWord'

/** A message where a release before this one left it. */
export type BotWordBefore = Omit<BotWord, 'rev' | 'writer' | 'order' | 'from'> & { from: NonNullable<BotWord['from']> }
export interface BotWordsBefore {
  /** In the order they were written, as far as that is known. */
  words: readonly BotWordBefore[]
  /** Whether that place still has it, also under another run. */
  has: (from: NonNullable<BotWord['from']>) => boolean
}

/** Two texts that were given back by one run are two messages. */
function numberOf(runId: string, text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0
  return `${runId}/undelivered/${hash.toString(16)}`
}

/** The same messages in the form of a copy, for when the run cannot be where they are left. */
export const rowsLeftIn = ({ id, waiting = [], undelivered }: AiRunRecord): Row[] => [
  ...(undelivered ? [{
    id: numberOf(id, undelivered.text), attempt: 1, text: undelivered.text, notes: undelivered.attachments.flatMap((each) => (each.kind === 'note' ? [each] : [])),
    hasImage: !!undelivered.hadImages, evidence: 'notDelivered' as const, intent: 'stopped' as const,
  }] : []),
  ...waiting.map(({ shown: _, ...row }) => row),
]

/**
 * The messages to the Bots that a release before BotWords left with its runs. It only reads, and nothing is guessed: a
 * message whose chat is not known by its number to be one with a Bot is not among them, and stays where it is. Which
 * Bot that is may not be known yet. Undefined when the runs cannot be read.
 */
export function readBotWordsBefore(storage: Pick<App, 'loadLocalStorage'>, bots: readonly KnownBot[]): BotWordsBefore | undefined {
  const reader = { loadLocalStorage: (key: string): unknown => storage.loadLocalStorage(key), saveLocalStorage: () => undefined }
  const store = new AiRunSessionStateStore(reader)
  const runs = store.load()
  const saved = reader.loadLocalStorage(AI_RUN_SESSION_STATE_STORAGE_KEY) as { version?: unknown; runs?: unknown } | null | undefined
  if (saved && (saved.version !== 1 || !Array.isArray(saved.runs))) return undefined

  const threads = new ChatThreadStore(reader)
  const open = bots.map((bot) => ({ bot, ids: new Set(new OpenChatTabs(reader, bot.id).ids.filter(Boolean)) }))
  const isOlder = (startedAt: number | undefined, { createdAt }: KnownBot): boolean => startedAt !== undefined && startedAt < Date.parse(createdAt)

  function chatOf(host: string, sessionId: string | undefined, runIds: readonly string[], startedAt?: number): { chat: BotWordChat; bot: BotWordOwner } | undefined {
    const known = AI_TASK_HOSTS.find((each) => each === host)
    const thread = threads.find(host, sessionId)
    if (!known || (thread && (thread.role === 'coordinator' || !thread.bot))) return undefined
    const id = thread?.id ?? runIds.find((runId) => open.some(({ ids }) => ids.has(runId)))
    if (!id) return undefined
    const chat = { id, host: known, ...(sessionId ? { sessionId } : {}) }
    const owner = thread?.bot === undefined ? undefined : { room: thread.bot, at: thread.startedAt }
    const isOf = owner && ownerAmong(owner, bots)
    const owners = open.filter(({ bot, ids }) => (isOf && 'id' in isOf && isOf.id === bot.id) ||
      ([thread?.id, ...runIds].some((each) => each !== undefined && ids.has(each)) && !isOlder(thread?.startedAt ?? startedAt, bot)))
    if (owners.length === 1) return { chat, bot: { id: owners[0].bot.id, createdAt: owners[0].bot.createdAt } }
    return owner && { chat, bot: owners.length ? { room: owner.room } : owner }
  }

  const words = new Map<string, BotWordBefore>()
  const places = new Set<string>()
  function add(kind: 'waiting' | 'copies', runId: string, rows: readonly Row[], of: ReturnType<typeof chatOf>): void {
    for (const { id, attempt, text, notes, hasImage, evidence, intent, unconfirmed } of rows) {
      places.add(id)
      if (!of || (!text && !notes?.length && !hasImage)) continue
      // A run that took over from another one has the same message again.
      const isUnsure = evidence === 'unknown' || intent === 'unverified' || !!unconfirmed || words.get(id)?.state.kind === 'unconfirmed'
      words.set(id, { id, chat: of.chat, bot: of.bot, text, ...(notes?.length ? { notes } : {}), ...(hasImage ? { images: 'unknown' } : {}),
        attempt, state: { kind: isUnsure ? 'unconfirmed' : 'waiting' }, from: { kind, runId, rowId: id } })
    }
  }

  for (const { runId, copy: { owner, rows } } of store.copies) {
    add('copies', runId, rows, chatOf(owner.host, owner.sessionId, [runId, owner.runId]))
  }
  for (const { record } of [...runs].sort((a, b) => a.record.startedAt - b.record.startedAt)) {
    const { id: runId, host, sessionId, startedAt, undelivered, waiting = [] } = record
    const of = record.mode === 'chat' && record.origin?.role !== 'coordinator' ? chatOf(host, sessionId, [runId], startedAt) : undefined
    if (undelivered) {
      const id = numberOf(runId, undelivered.text)
      const notes = undelivered.attachments.flatMap((each) => (each.kind === 'note' ? [each] : []))
      places.add(id)
      if (of) words.set(id, { id, chat: of.chat, bot: of.bot, text: undelivered.text, ...(notes.length ? { notes } : {}), ...(undelivered.hadImages ? { images: 'unknown' } : {}),
        attempt: 0, state: { kind: 'waiting' }, from: { kind: 'undelivered', runId, rowId: id } })
    }
    add('waiting', runId, waiting, of)
  }
  return { words: [...words.values()], has: ({ runId, rowId }) => places.has(rowId ?? runId) }
}
