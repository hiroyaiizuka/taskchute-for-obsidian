/**
 * Shows past conversations without starting their agent: from the agent's own
 * file, or from memory when the agent showed it before and the file is still
 * the same. The agent is only started for one that is neither.
 */

import type { AgentSessionHistory, RecordedConversation } from '../sessions/AgentSessionHistory'
import type { AgentSessionSummary, LastMode } from '../sessions/AgentSessionTypes'
import { GAP } from '../sessions/conversationRecords'
import type { ChatConversation, ChatConversationDeps } from './ChatConversation'
import type { ChosenModes } from './ChosenModes'
import type { ChatChoice, NextMode } from './chatLaunchSettings'
import { modeNamed, modeWithoutRecord } from './chatWording'
import { threadKey } from './ChatThreadStore'
import { pastItems, type ChatItem } from './ChatTranscript'

export type PastSession = Pick<AgentSessionSummary, 'host' | 'id' | 'path' | 'cwd'>

/** What was found of a past conversation; `items` is null when only its agent can tell. */
export interface PastRecord {
  session: PastSession
  version: string
  items: readonly ChatItem[] | null
  /** What is certain of its file; nothing when it could not be read, or is not known. */
  file?: 'there' | 'gone'
  /** Something of it could not be read; `items` says where. */
  isPartial?: true
  /** What its agent said of it before the file changed, when `items` is null. */
  before?: readonly ChatItem[]
  /** The permission it goes on in, when that is known. */
  mode?: NextMode
}

/** Conversations kept in memory: only those of which the file cannot be read. */
const KEPT = 20

export class PastChats {
  private readonly kept = new Map<string, { version: string; items: readonly ChatItem[] }>()
  /** What the items on screen were read from; nothing until its agent has said them, null when that is not known. */
  private readonly sources = new WeakMap<ChatConversation, PastRecord | null>()

  constructor(
    private readonly history: () => Pick<AgentSessionHistory, 'recordOf' | 'recordVersion' | 'modeOf'> | undefined,
    private readonly isOfBot: (session: Pick<PastSession, 'host' | 'id'>) => boolean = () => false,
    private readonly chosen?: ChosenModes,
  ) {}

  /** Null when nothing is known of its file. */
  async read(session: PastSession): Promise<PastRecord | null> {
    const record = await this.history()?.recordOf(session).catch(() => undefined)
    if (!record) {
      if (record === null) this.chosen?.forget(session.host, session.id)
      return record === null ? { session, version: '', items: null, file: 'gone' } : null
    }
    return { ...this.itemsOf(session, record), mode: this.nextMode(session, record.version, record.last ?? (record.isThere ? undefined : {})) }
  }

  /** The permission alone, for a chat that is on screen without its record. One that has none has no `path`. `unless`: where nothing is known there. */
  async modeOf(session: Pick<PastSession, 'host' | 'id'> | PastSession, unless?: ChatChoice): Promise<NextMode> {
    if (!('path' in session)) return this.nextMode(session, '', undefined, unless)
    const history = this.history()
    const version = await history?.recordVersion(session).catch(() => null)
    return this.nextMode(session, version ?? '', version ? await history?.modeOf(session).catch(() => ({})) : {}, unless)
  }

  modeWithoutRecord(session: Pick<PastSession, 'host' | 'id'>): NextMode {
    return modeWithoutRecord(session.host, this.isOfBot(session))
  }

  private nextMode(session: Pick<PastSession, 'host' | 'id'> | PastSession, version: string, last: LastMode | undefined, first: ChatChoice = this.modeWithoutRecord(session)): NextMode {
    const { host, id } = session
    const modeAfter = (said: LastMode | undefined) =>
      modeNamed(host, this.chosen ? this.chosen.modeAfter(host, id, said, first.value) : said?.mode)
    const mode = modeAfter(last) ?? first
    const chosenSince = this.chosen?.recheckOf(host, id)
    const recheck = async () => {
      const history = this.history()
      if (!('path' in session) || (await history?.recordVersion(session)) === version) return chosenSince?.()
      return modeAfter(await history?.modeOf(session).catch(() => ({})))
    }
    return { ...mode, recheck }
  }

  private itemsOf(session: PastSession, record: RecordedConversation): PastRecord {
    const { version, updates } = record
    const file = record.isThere && { file: 'there' as const }
    const isPartial = updates?.includes(GAP)
    if (updates && !isPartial) return { session, version, items: pastItems(updates), ...file }
    const kept = this.kept.get(threadKey(session.host, session.id))
    if (kept?.version === version) return { session, version, items: kept.items, ...file }
    if (updates) return { session, version, items: pastItems(updates), isPartial: true, ...file }
    return { session, version, items: null, ...file, ...(kept && { before: kept.items }) }
  }

  /** Puts it on screen, or has its agent say it. */
  open(conversation: ChatConversation, found: PastRecord | null): void {
    if (found?.items) {
      this.sources.set(conversation, found)
      conversation.showItems(found.items)
      return
    }
    conversation.start()
    this.keepOnceShown(conversation, found)
  }

  /** Adds what its file says to a chat that Obsidian was closed on; what is on screen stays when that cannot be read. */
  async addTo(conversation: ChatConversation, session: PastSession, isCurrent: () => boolean): Promise<void> {
    const before = this.sources.get(conversation)
    if (before && (await this.history()?.recordVersion(session).catch(() => null)) === before.version) return
    const found = await this.read(session)
    if (!found?.items?.length || !isCurrent()) return
    this.sources.set(conversation, found)
    conversation.showRecord(found.items)
  }

  /** Whether `found` is no other than what `conversation` shows, or is about to. */
  isShown(conversation: ChatConversation, found: PastRecord | null): boolean {
    const source = this.sources.get(conversation)
    return !source || !found || source.version === found.version
  }

  /** For whoever goes on with the conversation: whether it is still what `conversation` shows. */
  recheckOf(conversation: ChatConversation): ChatConversationDeps['recheckShown'] {
    const source = this.sources.get(conversation)
    // What is not all of it is said again by the agent, as what is not known.
    if (source === undefined || source?.isPartial) return () => Promise.resolve(null)
    if (source === null) return undefined
    return async () => {
      const version = await this.history()?.recordVersion(source.session).catch(() => null)
      if (version === source.version) return undefined
      const now = await this.read(source.session)
      return now?.isPartial ? null : (now?.items ?? null)
    }
  }

  private keepOnceShown(conversation: ChatConversation, found: PastRecord | null): void {
    const stop = conversation.onChange(() => {
      const { kind } = conversation.phase
      if (kind === 'ended') stop()
      if (kind !== 'idle') return
      stop()
      // By the version from before the agent read it: one that changed meanwhile is read again.
      this.sources.set(conversation, found)
      if (!found) return
      const key = threadKey(found.session.host, found.session.id)
      this.kept.delete(key)
      this.kept.set(key, { version: found.version, items: conversation.items })
      for (const oldest of [...this.kept.keys()].slice(0, -KEPT)) this.kept.delete(oldest)
    })
  }
}
