import type { ChatConversation, ChatDraft } from './ChatConversation'
import type { ChatThread, FinishedTurn } from './ChatThreadStore'
import type { ChatItem } from './ChatTranscript'
import type { Receipt } from '../services/AiRunSessionStateStore'

type Delivery = ChatConversation['deliveries'][number] & { id?: string }
export function identified(chat: ChatConversation): readonly (Delivery & { id: string })[] | undefined {
  const rows: readonly Delivery[] = chat.deliveries
  if (new Set(rows.map(r => r.id)).size !== rows.length ||
      !rows.every((r): r is Delivery & { id: string } => !!r.id?.trim() && Number.isSafeInteger(r.attempt) && r.attempt > 0)) return
  return rows
}

export function bound(chat: ChatConversation, draft: ChatDraft) {
  const view: Delivery | undefined = chat['entry'](draft)?.view
  return view && identified(chat)?.find(r => r.id === view.id && r.attempt === view.attempt)
}

export class ChatOutputTurns {
  private attempt?: { turn: object; session: string; draft: ChatDraft; receipt: Receipt; commit: (r: Receipt) => void }

  look(chat: ChatConversation, begin: (draft: ChatDraft) => (r: Receipt) => void): void {
    const turn = chat['turn']
    const { sessionId, phase } = chat
    if (this.attempt?.turn !== turn) {
      this.attempt = undefined
      const draft = chat['unsent']
      if (phase.kind !== 'working' || !draft || !sessionId || chat['given']) return
      const row = bound(chat, draft)
      if (!row) return
      const { id, attempt } = row
      this.attempt = { turn, session: sessionId, draft, receipt: { id, attempt }, commit: begin(draft) }
    }
    const current = this.attempt
    if (current.session !== sessionId || turn.injected.length || chat['handing'].size) {
      this.attempt = undefined
      return
    }
    if (phase.kind === 'working') return
    this.attempt = undefined
    const row = bound(chat, current.draft)
    if (row?.handed && row.evidence === 'received' && row.id === current.receipt.id &&
        row.attempt === current.receipt.attempt) current.commit(current.receipt)
  }
}

type Claim = (thread: ChatThread, receipts: Receipt[]) => (() => boolean) | undefined
export const learningClaims = new WeakMap<ChatConversation, Claim>()

/** The end of each is kept: a task's request comes after what it is given. */
const MAX_MESSAGE = 3000
const MAX_TALK = 16_000

interface Turn { said: { kind: 'user' | 'reply'; text: string }[]; mark: FinishedTurn }

/** Each message of the user, with the replies up to the next one. */
function turnsOf(items: readonly ChatItem[]): Turn[] {
  const turns: Turn['said'][] = []
  for (const item of items) {
    if (item.kind === 'user') turns.push([{ kind: 'user', text: item.text.trim() }])
    else if (item.kind === 'reply') turns[turns.length - 1]?.push({ kind: 'reply', text: item.text.trim() })
  }
  return turns.map((said, index) => ({ said, mark: [index + 1, hashOf(said)] }))
}

/** An agent may cut the same reply into other pieces when it tells the history. */
function hashOf([user, ...replies]: Turn['said']): string {
  const text = `${user.text}\0${replies.map((reply) => reply.text).join('')}`.replace(/\s+/gu, '')
  let hash = 5381
  for (let i = 0; i < text.length; i += 1) hash = (hash * 33 + text.charCodeAt(i)) | 0
  return (hash >>> 0).toString(36)
}

/** The turn that is just over, when its AI answered it to the end. */
export function finishedTurn(chat: ChatConversation): FinishedTurn[] {
  const given = chat['given']
  if (!given || chat['turn'].failed || bound(chat, given)?.evidence !== 'received') return []
  // Messages that were put in while it answered are part of it.
  const turns = turnsOf(chat.items).slice(-1 - chat['turn'].injected.length)
  // The line of one that was sent later than it was shown is not the last: its reply is under another one.
  return turns[0]?.said[0].text === given.text.trim() ? turns.map(({ mark }) => mark) : []
}

/** Hands on what was said in a project's chat once it is over: its task was completed, or it was closed. */
export class ChatLearner {
  /** What is being learned from now, by any chat. */
  private static readonly taken = new WeakSet<FinishedTurn>()
  private isOver = false

  constructor(
    private readonly conversation: ChatConversation,
    private readonly thread: () => ChatThread | undefined,
    /** False when it could not be done now. */
    private readonly learn: (thread: ChatThread, talk: string) => Promise<boolean>,
    private readonly onLearned: (thread: ChatThread, count: number) => void,
  ) {}

  /** The conversation changed. */
  look(): void {
    if (this.conversation.phase.kind !== 'ended' || this.isOver) return
    this.isOver = true
    const thread = this.thread()
    if (!thread?.project || thread.bot) return
    const turns = turnsOf(this.conversation.items)
    // An agent may tell less of the history than there was. What cannot be told apart is left out.
    const found = (thread.finished ?? []).filter((mark) => !ChatLearner.taken.has(mark)).flatMap((mark) => {
      const same = turns.filter((turn) => turn.mark[1] === mark[1])
      const turn = same.find((one) => one.mark[0] === mark[0]) ?? (same.length === 1 ? same[0] : undefined)
      return turn ? [{ mark, turn }] : []
    })
    const said = turns.filter((turn) => found.some((one) => one.turn === turn))
    if (!said.some((turn) => turn.said.length > 1)) return
    const talk = said.flatMap((turn) => turn.said)
      .map(({ kind, text }) => `${kind === 'user' ? 'User' : 'AI'}: ${text.slice(-MAX_MESSAGE)}`).join('\n\n').slice(-MAX_TALK)
    // Only to keep what was received from being sent again: it does not decide what is learned.
    const receipts = (identified(this.conversation) ?? []).filter((row) => row.handed && row.evidence === 'received')
    const finish = learningClaims.get(this.conversation)?.(thread, receipts.map(({ id, attempt }) => ({ id, attempt })))
    const marks = found.map(({ mark }) => mark)
    marks.forEach((mark) => ChatLearner.taken.add(mark))
    void this.learn(thread, talk).catch(() => false).then((isDone) => {
      const kept = this.thread()
      if (isDone && kept) {
        kept.finished = kept.finished?.filter((mark) => !marks.includes(mark))
        this.onLearned(kept, (kept.learned ?? 0) + said.length)
        finish?.()
      } else marks.forEach((mark) => ChatLearner.taken.delete(mark))
    })
  }
}
