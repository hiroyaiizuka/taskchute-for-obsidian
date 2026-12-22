import type { ChatConversation, ChatPhase } from './ChatConversation'
import type { ChatThread } from './ChatThreadStore'

const OPENING: ReadonlySet<ChatPhase['kind']> = new Set(['opening', 'setup', 'signIn'])
/** The longest one message, and all of them, get. The end of each is kept: a task's request comes after what it is given. */
const MAX_MESSAGE = 3000
const MAX_TALK = 16_000

/** Hands on what was said in a project's chat once it is over: its task was completed, or it was closed. */
export class ChatLearner {
  /** The last item that was there before this run. */
  private from = 0
  private phase: ChatPhase['kind'] = 'opening'
  private readonly isNew: boolean

  constructor(
    private readonly conversation: ChatConversation,
    private readonly thread: () => ChatThread | undefined,
    private readonly learn: (thread: ChatThread, talk: string) => void,
  ) {
    this.isNew = conversation.sessionId === undefined
  }

  /** The conversation changed. */
  look(): void {
    const { items, phase } = this.conversation
    const before = this.phase
    this.phase = phase.kind
    if (OPENING.has(before) && !this.isNew) {
      // What was said in an earlier run was handed on then. A message that is waiting is of this one.
      this.from = Math.max(this.from, ...items.filter(({ kind }) => kind !== 'user').map(({ id }) => id))
    }
    // Stopped in the middle of a reply, or the agent failed: nothing is taken from it.
    if (phase.kind !== 'ended' || before !== 'idle' || items[items.length - 1]?.kind === 'notice') return
    const thread = this.thread()
    if (thread?.project === undefined || thread.bot !== undefined) return
    const said = items.flatMap((item) => (item.id > this.from && (item.kind === 'user' || item.kind === 'reply') ? [item] : []))
    if (!said.some(({ kind }) => kind === 'reply')) return
    const talk = said.map(({ kind, text }) => `${kind === 'user' ? 'User' : 'AI'}: ${endOf(text.trim(), MAX_MESSAGE)}`).join('\n\n')
    this.learn(thread, endOf(talk, MAX_TALK))
  }
}

function endOf(text: string, max: number): string {
  return text.length > max ? `…${text.slice(-max)}` : text
}
