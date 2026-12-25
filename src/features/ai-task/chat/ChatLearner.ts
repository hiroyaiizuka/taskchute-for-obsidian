import type { ChatConversation, ChatPhase } from './ChatConversation'
import type { ChatThread } from './ChatThreadStore'
import type { ChatItem } from './ChatTranscript'

const OPENING: ReadonlySet<ChatPhase['kind']> = new Set(['opening', 'setup', 'signIn', 'interrupted'])
/** The longest one message, and all of them, get. The end of each is kept: a task's request comes after what it is given. */
const MAX_MESSAGE = 3000
const MAX_TALK = 16_000

/** Hands on what was said in a project's chat once it is over: its task was completed, or it was closed. */
export class ChatLearner {
  /** How many of the user's messages were there when the chat was opened in this run; undefined until it is. */
  private before: number | undefined

  constructor(
    private readonly conversation: ChatConversation,
    private readonly thread: () => ChatThread | undefined,
    /** False when it could not be done now. */
    private readonly learn: (thread: ChatThread, talk: string) => Promise<boolean>,
    private readonly onLearned: (thread: ChatThread, count: number) => void,
  ) {
    if (conversation.sessionId === undefined) this.before = 0
  }

  private phase: ChatPhase['kind'] = 'opening'

  /** The conversation changed. */
  look(): void {
    const { items, phase } = this.conversation
    const before = this.phase
    this.phase = phase.kind
    if (this.before === undefined && !OPENING.has(phase.kind)) {
      // A message that is waiting for the chat to open is new.
      const last = items.reduce((found, { kind }, index) => (kind === 'user' ? found : index), -1)
      this.before = countOfUser(items.slice(0, last + 1))
    }
    // Stopped in the middle of a reply, or the agent failed: nothing is taken from it.
    if (phase.kind !== 'ended' || before !== 'idle' || items[items.length - 1]?.kind === 'notice') return
    const thread = this.thread()
    if (thread?.project === undefined || thread.bot !== undefined) return
    const opened = this.before ?? 0
    // An agent may tell less of the history than there was.
    const from = Math.min(thread.learned ?? opened, opened)
    let count = 0
    const said = items.flatMap((item) => {
      if (item.kind === 'user') count += 1
      return count > from && (item.kind === 'user' || item.kind === 'reply') ? [item] : []
    })
    if (!said.some(({ kind }) => kind === 'reply')) return
    const talk = said.map(({ kind, text }) => `${kind === 'user' ? 'User' : 'AI'}: ${endOf(text.trim(), MAX_MESSAGE)}`).join('\n\n')
    void this.learn(thread, endOf(talk, MAX_TALK)).then((isDone) => {
      if (isDone) this.onLearned(thread, count)
    })
  }
}

function countOfUser(items: readonly ChatItem[]): number {
  return items.filter(({ kind }) => kind === 'user').length
}

function endOf(text: string, max: number): string {
  return text.length > max ? `…${text.slice(-max)}` : text
}
