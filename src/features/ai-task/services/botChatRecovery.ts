import type { ChatConversation } from '../chat/ChatConversation'
import type { BotOwner } from '../chat/ChatThreadStore'
import type { AiRunRecord, KeptCopy, Owner, Waiting } from '../types'
import type { AiTaskManagerDeps } from './AiTaskManager'
import { copyKey } from './AiRunSessionStateStore'

export type BotIdentity = BotOwner & { room: string }
export type BotCopy = KeptCopy['copy']
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// A restored queue knows only the notes. Each submitted row can have an image attached again.
const submittedPicture = new WeakMap<ChatConversation, Set<string>>()
export function rememberBotPicture(chat: ChatConversation, id: string): void {
  const ids = submittedPicture.get(chat) ?? new Set<string>()
  ids.add(id)
  submittedPicture.set(chat, ids)
}

export function botWaiting(chat: ChatConversation): Waiting[] {
  const rows = chat.waiting.map((d): Waiting => {
    const notes = d.attachments.flatMap(n => n.kind === 'note' ? [n] : [])
    return { id: d.id, attempt: d.attempt, text: d.text, evidence: d.isUnknown ? 'unknown' : 'notDelivered',
      intent: 'stopped', ...(notes.length ? { notes } : {}),
      ...(d.hadImages || d.attachments.some(n => n.kind === 'image') ? { hasImage: true } : {}) }
  })
  // A transcript line is not evidence that the AI received the message.
  const handed = chat.deliveries.flatMap((d): Waiting[] => d.handed && d.evidence === 'unknown' &&
    !rows.some(row => row.id === d.id) && !chat.isTaskPrompt(d.message)
    ? [{ id: d.id, attempt: d.attempt, text: d.text, evidence: 'unknown', intent: 'stopped', ...(d.images || submittedPicture.get(chat)?.has(d.id) ? { hasImage: true } : {}) }] : [])
  return [...handed, ...rows]
}

/** A path may have changed owners. Only a verified Bot may read or retire a copy. */
export class BotArchive {
  constructor(private deps: AiTaskManagerDeps, private folder?: string) {}

  owns(bot: BotIdentity, copy: BotCopy): boolean {
    const { owner } = copy
    if (owner.surface !== 'bot' || !owner.bot || owner.taskId || owner.taskPath ||
        ('place' in copy && copy.place && copy.place.folder !== this.folder)) return false
    if ('unissued' in copy && copy.unissued) return copy.botId === bot.id && (copy.botCreatedAt ?? '') === bot.createdAt
    const thread = this.deps.chatThreads?.find(owner.host, owner.sessionId)
    return thread?.id === owner.runId && !!thread.bot && thread.botOwner?.id === bot.id && thread.botOwner.createdAt === bot.createdAt
  }

  /** The board may never have opened while this Bot was running. */
  bindStopped(bot: BotIdentity, copy: BotCopy, startedAt?: number): BotCopy | undefined {
    const { owner } = copy
    const threads = this.deps.chatThreads
    const thread = threads?.find(owner.host, owner.sessionId)
    if (thread && threads?.botBindingPending(thread)) return
    if (this.owns(bot, copy)) return copy
    if (owner.bot !== bot.room || owner.surface !== 'bot' || owner.taskId || owner.taskPath) return
    const at = startedAt === undefined ? thread?.startedAt : startedAt
    if (at === undefined || !Number.isFinite(at) || at < Date.parse(bot.createdAt)) return
    if ('unissued' in copy && copy.unissued) {
      if (copy.botId !== undefined || copy.botCreatedAt !== undefined || owner.sessionId) return
      return { ...copy, botId: bot.id, botCreatedAt: bot.createdAt || undefined }
    }
    if (thread?.id === owner.runId && thread.bot === bot.room && threads?.bindBot(thread, { id: bot.id, createdAt: bot.createdAt }) &&
        !threads.botBindingPending(thread)) return copy
  }

  identify(bot: BotIdentity, record: AiRunRecord): boolean {
    const thread = this.deps.chatThreads?.find(record.host, record.sessionId)
    const origin = thread ?? record.origin
    if (!origin?.bot) return false
    const live = record.origin?.botOwner
    if (live && (live.id !== bot.id || live.createdAt !== bot.createdAt)) return false
    const pair = thread?.botOwner ?? live
    if (pair ? pair.id !== bot.id || pair.createdAt !== bot.createdAt :
        origin.bot !== bot.room || record.startedAt < Date.parse(bot.createdAt)) return false
    const owner = { id: bot.id, createdAt: bot.createdAt }
    if (thread && !thread.botOwner) this.deps.chatThreads?.bindBot(thread, owner)
    record.origin = { ...record.origin, bot: bot.room, botOwner: owner }
    return true
  }

  make(record: AiRunRecord, waiting: readonly Waiting[], draft?: string, stopped = false): BotCopy | undefined {
    const { id, host, sessionId, cwd, origin } = record
    const thread = this.deps.chatThreads?.find(host, sessionId)
    const bot = thread?.bot ?? origin?.bot
    const identity = thread?.botOwner ?? origin?.botOwner
    if (!bot || (!waiting.length && !draft)) return
    const rows = waiting.map(({ shown: _, ...row }) => row)
    const runId = thread?.id ?? (stopped ? window.crypto.randomUUID() : id)
    const owner: Owner = { surface: 'bot', host, bot, runId, tabId: runId }
    if (sessionId && thread) {
      const folder = this.folder
      return { owner: { ...owner, sessionId }, revision: 1, rows, draft, ...(folder && cwd ? { place: { folder, cwd } } : {}) }
    }
    if (!identity && !stopped) return
    const previous = this.deps.sessionState?.readBeforeFirst?.()?.find(e => e.owner.runId === runId)
    return { owner: { ...owner, tabId: previous?.owner.tabId ?? window.crypto.randomUUID() },
      botId: identity?.id, botCreatedAt: identity?.createdAt || undefined, unissued: true, revision: 1,
      rows: rows.map(r => ({ ...r, hasImage: !!r.hasImage })), draft, cwd: cwd || undefined }
  }

  list(bot: BotIdentity): BotCopy[] {
    const store = this.deps.sessionState
    const entries = [...store?.readClosed?.() ?? [], ...store?.readBeforeFirst?.() ?? []]
    return entries.flatMap(e => 'owner' in e && this.owns(bot, e) ? [e] : [])
  }

  /** The app may have ended with the new run written and the unnumbered copy still present. */
  alreadyKept(bot: BotIdentity, copy: BotCopy): boolean {
    return this.list(bot).some(e => e.owner.host === copy.owner.host && !e.owner.sessionId &&
      (!copy.draft || e.draft === copy.draft) && copy.rows.every(row => e.rows.some(r =>
        row.id === r.id && row.attempt === r.attempt && row.text === r.text && row.evidence === r.evidence &&
        !!row.hasImage === !!r.hasImage && equal(row.notes, r.notes))))
  }

  /** Replaying after the destination write succeeds without inserting the same row again. */
  save(bot: BotIdentity, copy: BotCopy): boolean {
    const store = this.deps.sessionState
    if (!store || !this.owns(bot, copy)) return false
    const key = copyKey(copy.owner)
    const read = () => this.list(bot).find(e => copyKey(e.owner) === key)
    const previous = read()
    if (equal(previous, copy)) return true
    let next = copy
    if ('unissued' in copy) {
      if (store.saveBeforeFirst?.(copy) !== 'saved') return false
    } else {
      const entry = store.readClosed?.()?.find(e => copyKey('owner' in e ? e.owner : e) === key)
      if (entry && 'owner' in entry && !previous) return false
      if (previous && (!equal(previous.owner, copy.owner) ||
          previous.rows.some(r => copy.rows.some(row => row.id === r.id && !equal(row, r))))) return false
      const rows = [...previous?.rows ?? [], ...copy.rows.filter(r => !previous?.rows.some(old => old.id === r.id))]
      const draft = [...new Set([previous?.draft, copy.draft])].filter(Boolean).join('\n') || undefined
      next = { ...copy, rows, draft, revision: (entry?.revision ?? 0) + 1 }
      if (previous && equal({ ...next, revision: previous.revision }, previous)) return true
      if (store.writeClosed?.(next) !== 'saved') return false
    }
    return equal(read(), next)
  }

  remove(bot: BotIdentity, copy: BotCopy): boolean {
    if (!this.list(bot).some(e => equal(e, copy))) return false
    const store = this.deps.sessionState
    const { runId, sessionId } = copy.owner
    return 'unissued' in copy ? store?.changeBeforeFirst?.(copy) === true :
      store?.writeClosed?.({ runId, sessionId, revision: copy.revision + 1 }) === 'saved'
  }
}
