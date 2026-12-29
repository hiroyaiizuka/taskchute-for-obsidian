import type { ChatConversation, ChatPhase } from './ChatConversation'
import type { ChatThread } from './ChatThreadStore'
import type { ChatItem } from './ChatTranscript'
import { productKey, productsOf, titleOf, type ChatProduct } from './chatProducts'
import type { SharedChatStatus, SharedChatStore } from './SharedChatStore'

const OPENING: ReadonlySet<ChatPhase['kind']> = new Set(['opening', 'setup', 'signIn'])

/** Writes what every device is to know of one chat: that it is there, when it was last talked in, and what it wrote. */
export class ChatRecorder {
  /** The tool calls that were looked at, or are of before. */
  private readonly seen = new Set<string>()
  private unnamed?: { id: string; startedAt: number }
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

  private save({ written, ...status }: { written: readonly ChatProduct[]; status?: SharedChatStatus }): void {
    const thread = this.thread()
    if (thread?.project === undefined && thread?.bot === undefined) return
    const now = Date.now()
    const { id, host, name, project, task, bot, startedAt } = thread
    const about = bot === undefined ? { project, ...(task === undefined ? {} : { task }) } : { bot }
    const files = written.flatMap((product) => (product.kind === 'file' ? [{ path: product.path, at: now }] : []))
    let createdBlank = false
    this.store
      .change(id, (known) => {
        // Of a Bot's chats only what they made is asked for.
        if (bot !== undefined && !known && written.length === 0) return null
        const artifacts = written.flatMap((product) => {
          if (product.kind !== 'artifact') return []
          const { url } = product
          return [{ url, title: titleOf(product, known?.artifacts?.find((each) => each.url === url)?.title), at: now }]
        })
        createdBlank = !known && !name
        const fill = known && !known.name && name && this.unnamed?.id === id &&
          known.id === id && known.startedAt === this.unnamed.startedAt && known.host === host &&
          known.project === project && known.bot === bot && known.task === task
        return {
          ...(known ?? { id, host, name, startedAt: startedAt ?? now, ...about }),
          ...(fill ? { name } : {}),
          ...status,
          updatedAt: now,
          outputs: [...without(known?.outputs, files, ({ path }) => path), ...files],
          ...(known?.artifacts || artifacts.length > 0 ? { artifacts: [...without(known?.artifacts, artifacts, ({ url }) => url), ...artifacts] } : {}),
        }
      })
      .then(() => {
        if (createdBlank) this.unnamed = { id, startedAt: startedAt ?? now }
        else if (name) this.unnamed = undefined
      })
      .catch((error: unknown) => console.error('[AiTask] Could not keep a chat in the vault', error))
  }

  /** What the tool calls that were done since made. */
  private written(): ChatProduct[] {
    const made = new Map<string, ChatProduct>()
    for (const item of this.conversation.items) {
      if (!isDone(item) || this.seen.has(item.callId)) continue
      this.seen.add(item.callId)
      for (const product of productsOf(item, this.vaultPath)) {
        const key = productKey(product)
        const before = made.get(key)
        made.set(key, product.kind === 'artifact' && before?.kind === 'artifact' ? { ...product, title: product.title || before.title } : product)
      }
    }
    return [...made.values()]
  }

  private skip(): void {
    for (const item of this.conversation.items) if (isDone(item)) this.seen.add(item.callId)
  }
}

function isDone(item: ChatItem): item is Extract<ChatItem, { kind: 'tool' }> {
  return item.kind === 'tool' && item.status === 'completed'
}

/** Those that were not made again. */
function without<T>(known: readonly T[] = [], again: readonly T[], keyOf: (made: T) => string): T[] {
  const keys = new Set(again.map(keyOf))
  return known.filter((made) => !keys.has(keyOf(made)))
}
