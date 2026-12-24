import type { ChatConversation, ChatPhase } from './ChatConversation'
import { replyBlocksOf } from './replyBlocks'

const OPENING: ReadonlySet<ChatPhase['kind']> = new Set(['opening', 'setup', 'signIn'])

/** Hands on what a Bot wrote for its notes in a chat, once each: not what the history says. */
export class BotNoteFollower {
  private readonly seen = new Set<string>()
  private phase: ChatPhase['kind'] = 'opening'

  constructor(
    private readonly conversation: ChatConversation,
    private readonly write: (blockId: string, code: string) => void,
  ) {
    this.fresh()
  }

  /** The conversation changed. */
  look(): void {
    const { kind } = this.conversation.phase
    const before = this.phase
    this.phase = kind
    const fresh = this.fresh()
    // An agent tells the whole history again when it opens a chat, also after a sign-in.
    if (OPENING.has(kind) || OPENING.has(before)) return
    for (const { id, code } of fresh) this.write(id, code)
  }

  private fresh(): { id: string; code: string }[] {
    const { items, sessionId } = this.conversation
    // Looked at with every piece of a reply.
    if (!items.some((item) => item.kind === 'reply' && item.text.includes('taskchute-note'))) return []
    return replyBlocksOf(items).flatMap(({ block, id }) => {
      if (block.kind !== 'note' || this.seen.has(id)) return []
      this.seen.add(id)
      return [{ id: `${sessionId ?? ''}:${id}`, code: block.code }]
    })
  }
}
