import type { ChatConversation, ChatDraft } from './ChatConversation'
import type { ChatThread } from './ChatThreadStore'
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

export class ChatLearner {
  constructor(
    private readonly conversation: ChatConversation,
    private readonly thread: () => ChatThread | undefined,
    private readonly learn: (thread: ChatThread, talk: string) => Promise<boolean>,
    private readonly onLearned: (thread: ChatThread, count: number) => void,
  ) {}

  private readonly turns = new ChatOutputTurns()
  private readonly receipts: Receipt[] = []
  private readonly said: string[] = []
  private idle = false

  look(): void {
    const { items, phase } = this.conversation
    const idle = this.idle
    this.idle = phase.kind === 'idle'
    this.turns.look(this.conversation, ({ text }) => {
      const start = items.length
      return receipt => {
        this.receipts.push(receipt)
        this.said.push('User: ' + text.trim().slice(-3000))
        for (const item of this.conversation.items.slice(start)) {
          if (item.kind === 'reply') this.said.push('AI: ' + item.text.trim().slice(-3000))
        }
      }
    })
    if (phase.kind !== 'ended' || !idle || items[items.length - 1]?.kind === 'notice' ||
        !this.said.some(s => s.startsWith('AI: '))) return
    const thread = this.thread()
    // Only live, individually confirmed turns count. Replayed history never enters said.
    if (!thread?.project || thread.bot) return
    const before = thread.learned ?? 0
    const finish = learningClaims.get(this.conversation)?.(thread, this.receipts)
    if (!finish) return
    void this.learn(thread, this.said.join('\n\n').slice(-16000)).then(done => {
      if (done && this.thread() === thread && (thread.learned ?? 0) === before && finish()) {
        this.onLearned(thread, before + this.receipts.length)
      }
    }).catch(() => { /* the pending claim blocks retries */ })
  }
}
