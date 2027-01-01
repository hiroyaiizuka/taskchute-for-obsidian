/**
 * Shows past conversations without starting their agent: from the agent's own
 * file, or from memory when the agent showed it before and the file is still
 * the same. The agent is only started for one that is neither.
 */

import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { t } from '@/i18n'
import type { AgentSessionHistory } from '../sessions/AgentSessionHistory'
import type { AgentSessionSummary } from '../sessions/AgentSessionTypes'
import { GAP, NEXT_MESSAGE } from '../sessions/conversationRecords'
import type { ChatConversation, ChatConversationDeps } from './ChatConversation'
import { threadKey } from './ChatThreadStore'
import { ChatTranscript, type ChatItem } from './ChatTranscript'

export type PastSession = Pick<AgentSessionSummary, 'host' | 'id' | 'path' | 'cwd'>

/** What was found of a past conversation; `items` is null when only its agent can tell. */
export interface PastRecord {
  session: PastSession
  version: string
  items: readonly ChatItem[] | null
  /** Something of it could not be read; `items` says where. */
  isPartial?: true
  /** What its agent said of it before the file changed, when `items` is null. */
  before?: readonly ChatItem[]
}

/** What is shown of `updates`, with a line where something could not be read. */
function itemsOf(updates: readonly SessionUpdate[]): readonly ChatItem[] {
  const transcript = new ChatTranscript()
  const text = t('aiChat.pastGap', 'Part of this conversation could not be shown. Nothing was deleted from it.')
  for (const update of updates) {
    if (update === NEXT_MESSAGE) transcript.endText()
    else if (update !== GAP) transcript.apply(update)
    else if (transcript.items[transcript.items.length - 1]?.kind !== 'notice') transcript.add({ kind: 'notice', tone: 'error', text })
  }
  transcript.failOpenTools()
  return transcript.items
}

/** Conversations kept in memory: only those of which the file cannot be read. */
const KEPT = 20

export class PastChats {
  private readonly kept = new Map<string, { version: string; items: readonly ChatItem[] }>()
  /** What the items on screen were read from; nothing until its agent has said them, null when that is not known. */
  private readonly sources = new WeakMap<ChatConversation, PastRecord | null>()

  constructor(private readonly history: () => Pick<AgentSessionHistory, 'recordOf' | 'recordVersion'> | undefined) {}

  /** Null when it is not known where its file is, or the file is gone. */
  async read(session: PastSession): Promise<PastRecord | null> {
    const record = await this.history()?.recordOf(session).catch(() => null)
    if (!record) return null
    const { version, updates } = record
    const isPartial = updates?.includes(GAP)
    if (updates && !isPartial) return { session, version, items: itemsOf(updates) }
    const kept = this.kept.get(threadKey(session.host, session.id))
    if (kept?.version === version) return { session, version, items: kept.items }
    if (updates) return { session, version, items: itemsOf(updates), isPartial: true }
    return { session, version, items: null, ...(kept && { before: kept.items }) }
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
