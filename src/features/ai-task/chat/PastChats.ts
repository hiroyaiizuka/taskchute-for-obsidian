/**
 * Shows past conversations without starting their agent: from the agent's own
 * file, or from memory when the agent showed it before and the file is still
 * the same. The agent is only started for one that is neither.
 */

import type { AgentSessionHistory } from '../sessions/AgentSessionHistory'
import type { AgentSessionSummary } from '../sessions/AgentSessionTypes'
import type { ChatConversation, ChatConversationDeps } from './ChatConversation'
import { threadKey } from './ChatThreadStore'
import { pastItems, type ChatItem } from './ChatTranscript'

type PastSession = Pick<AgentSessionSummary, 'host' | 'id' | 'path' | 'cwd'>

/** Conversations kept in memory: only those of which the file cannot be read. */
const KEPT = 20

export class PastChats {
  private readonly kept = new Map<string, { version: string; items: readonly ChatItem[] }>()
  /** What the items on screen were read from. */
  private readonly sources = new WeakMap<ChatConversation, { session: PastSession; version: string }>()

  constructor(private readonly history: Pick<AgentSessionHistory, 'recordOf' | 'recordVersion'>) {}

  /** Resolves when it is on screen, or its agent is starting. */
  async open(conversation: ChatConversation, session: PastSession): Promise<void> {
    const found = await this.read(session)
    // Another one was opened meanwhile.
    if (conversation.phase.kind === 'ended') return
    if (found?.items) {
      this.sources.set(conversation, { session, version: found.version })
      conversation.showItems(found.items)
      return
    }
    conversation.start()
    if (found) this.keepOnceShown(conversation, session, found.version)
  }

  /** For whoever goes on with the conversation: whether it is still what `conversation` shows. */
  recheckOf(conversation: ChatConversation): ChatConversationDeps['recheckShown'] {
    const source = this.sources.get(conversation)
    return source && (async () => {
      const version = await this.history.recordVersion(source.session).catch(() => null)
      return version === source.version ? undefined : ((await this.read(source.session))?.items ?? null)
    })
  }

  /** `items` is null when only the agent can tell. */
  private async read(session: PastSession): Promise<{ version: string; items: readonly ChatItem[] | null } | null> {
    const record = await this.history.recordOf(session).catch(() => null)
    if (!record) return null
    const { version, updates } = record
    if (updates) return { version, items: pastItems(updates) }
    const kept = this.kept.get(threadKey(session.host, session.id))
    return { version, items: kept?.version === version ? kept.items : null }
  }

  private keepOnceShown(conversation: ChatConversation, session: PastSession, version: string): void {
    const stop = conversation.onChange(() => {
      const { kind } = conversation.phase
      if (kind === 'ended') stop()
      if (kind !== 'idle') return
      stop()
      // By the version from before the agent read it: one that changed meanwhile is read again.
      this.sources.set(conversation, { session, version })
      const key = threadKey(session.host, session.id)
      this.kept.delete(key)
      this.kept.set(key, { version, items: conversation.items })
      for (const oldest of [...this.kept.keys()].slice(0, -KEPT)) this.kept.delete(oldest)
    })
  }
}
