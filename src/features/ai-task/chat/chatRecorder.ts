import type { ChatConversation, ChatPhase } from './ChatConversation'
import type { ChatThread } from './ChatThreadStore'
import type { ChatItem } from './ChatTranscript'
import type { ChatOutput, SharedChatStatus, SharedChatStore } from './SharedChatStore'

const OPENING: ReadonlySet<ChatPhase['kind']> = new Set(['opening', 'setup', 'signIn'])

/** Writes what every device is to know of one chat: that it is there, when it was last talked in, and what it wrote. */
export class ChatRecorder {
  /** The tool calls that were looked at, or are of before. */
  private readonly seen = new Set<string>()
  private phase: ChatPhase['kind'] = 'opening'

  constructor(
    private readonly store: SharedChatStore,
    private readonly conversation: ChatConversation,
    /** The chat as this device knows it; undefined until something was said. */
    private readonly thread: () => ChatThread | undefined,
    /** The vault path of a file the agent names; null for one outside the vault. */
    private readonly vaultPath: (path: string) => string | null,
  ) {
    this.skip()
  }

  /** The conversation changed. */
  look(): void {
    const { kind } = this.conversation.phase
    const before = this.phase
    this.phase = kind
    // An agent tells the whole history again when it opens a chat, also after a sign-in.
    if (OPENING.has(kind) || OPENING.has(before)) this.skip()
    const written = this.written()
    if (kind === before) {
      if (written.length > 0) this.save({ written })
    } else if (kind === 'working') this.save({ written, status: undefined })
    else if (before === 'working') this.save({ written, status: this.outcome() })
  }

  /** How the reply that is over ended. */
  private outcome(): SharedChatStatus | undefined {
    const { items, phase } = this.conversation
    const last = items[items.length - 1]
    switch (phase.kind) {
      case 'interrupted':
        return 'failed'
      case 'ended':
        return 'stopped'
      case 'idle':
        if (last?.kind !== 'notice') return 'succeeded'
        return last.tone === 'error' ? 'failed' : 'stopped'
      default:
        // It asks for something first, and goes on then.
        return undefined
    }
  }

  private save({ written, ...status }: { written: readonly string[]; status?: SharedChatStatus }): void {
    const thread = this.thread()
    // A Bot's chats are kept with the Bot.
    if (thread?.project === undefined || thread.bot !== undefined) return
    const now = Date.now()
    const { id, host, name, project, task, startedAt } = thread
    this.store
      .change(id, (known) => ({
        ...(known ?? { id, host, name, startedAt: startedAt ?? now, project, ...(task === undefined ? {} : { task }) }),
        ...status,
        updatedAt: now,
        outputs: withWritten(known?.outputs ?? [], written, now),
      }))
      .catch((error: unknown) => console.error('[AiTask] Could not keep a chat in the vault', error))
  }

  /** The files of the tool calls that were done since. */
  private written(): string[] {
    const paths = new Set<string>()
    for (const item of this.conversation.items) {
      if (!isDone(item) || this.seen.has(item.callId)) continue
      this.seen.add(item.callId)
      for (const part of item.content) {
        const path = part.type === 'diff' ? this.vaultPath(part.path) : null
        if (path !== null) paths.add(path)
      }
    }
    return [...paths]
  }

  private skip(): void {
    for (const item of this.conversation.items) if (isDone(item)) this.seen.add(item.callId)
  }
}

function isDone(item: ChatItem): item is Extract<ChatItem, { kind: 'tool' }> {
  return item.kind === 'tool' && item.status === 'completed'
}

function withWritten(outputs: readonly ChatOutput[], written: readonly string[], at: number): ChatOutput[] {
  return [...outputs.filter(({ path }) => !written.includes(path)), ...written.map((path) => ({ path, at }))]
}
