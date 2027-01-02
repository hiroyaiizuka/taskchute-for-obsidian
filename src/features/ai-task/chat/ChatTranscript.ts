/**
 * What is shown of a conversation, in order. Built from what the agent sends
 * over ACP, or from the events kept of a run that is over.
 */

import type {
  ContentBlock,
  PermissionOption,
  PlanEntry,
  SessionUpdate,
  ToolCall,
  ToolCallContent,
  ToolCallUpdate,
  ToolKind,
} from '@agentclientprotocol/sdk'
import { t } from '@/i18n'
import { GAP, NEXT_MESSAGE } from '../sessions/conversationRecords'
import type { AiStreamEvent } from '../types'
import { withoutUnseen } from './unseen'

/** Something sent along with a message. */
export type ChatAttachment =
  /** A note, another file or a folder; `path` is in the vault. */
  | { kind: 'note'; path: string; name: string; folder?: true }
  /** `data` is base64. */
  | { kind: 'image'; name: string; mimeType: string; data: string }

export type ChatToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed'

export type ChatItem =
  | {
      kind: 'user'
      id: number
      text: string
      attachments: readonly ChatAttachment[]
      /** Sent while the agent worked: what it was at goes on. Only known of what was read from its file. */
      isMeanwhile?: true
    }
  | { kind: 'reply'; id: number; text: string }
  | { kind: 'image'; id: number; mimeType: string; data: string }
  | { kind: 'thought'; id: number; text: string }
  | {
      kind: 'tool'
      id: number
      callId: string
      /** What the agent calls the tool, where it says so. */
      name?: string
      title: string
      toolKind: ToolKind
      status: ChatToolStatus
      content: readonly ToolCallContent[]
      input?: unknown
    }
  | { kind: 'plan'; id: number; entries: readonly PlanEntry[] }
  | {
      kind: 'permission'
      id: number
      title: string
      content: readonly ToolCallContent[]
      options: readonly PermissionOption[]
      /** The chosen option's id; null when the question went away without an answer. */
      answer?: string | null
    }
  | { kind: 'notice'; id: number; tone: 'info' | 'error'; text: string }

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never
export type NewChatItem = WithoutId<ChatItem>

// Only the live view knows why an unfinished tool closed. Never serialize that inference.
const stopped = new WeakSet<ChatItem>()
export const wasStopped = (item: ChatItem): boolean => stopped.has(item)

// A background update can arrive without another user message. Only the live view
// knows where the previous answer finished.
const finalReplies = new WeakSet<ChatItem>()
export const wasFinalReply = (item: ChatItem): boolean => finalReplies.has(item)
const idleReplies = new WeakSet<ChatItem>()
export const wasIdleReply = (item: ChatItem): boolean => idleReplies.has(item)
const pastReplies = new WeakSet<ChatItem>()
export const wasPastReply = (item: ChatItem): boolean => pastReplies.has(item)

export class ChatTranscript {
  private list: ChatItem[] = []
  private nextId = 1
  /** Text that arrives next is added to this item rather than to a new one. */
  private open: number | null = null
  private planId: number | null = null
  private replaying = false
  private isMeanwhile = false

  constructor(shown: readonly ChatItem[] = []) {
    // A question of the process before can no longer be answered.
    this.list = shown.map((item) => (item.kind === 'permission' && item.answer === undefined ? { ...item, answer: null } : item))
    this.nextId = Math.max(0, ...shown.map((item) => item.id)) + 1
  }

  /** A new array after each change; an item that did not change stays the same object. */
  get items(): readonly ChatItem[] {
    return this.list
  }

  markFinalReply(): void {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const item = this.list[i]
      if (item.kind === 'user') break
      if (item.kind === 'reply' && item.text.trim()) {
        finalReplies.add(item)
        break
      }
    }
  }

  /** An empty one whose items are none of those of this one. */
  startOver(): ChatTranscript {
    const next = new ChatTranscript()
    next.nextId = this.nextId
    next.replaying = true
    return next
  }

  replace(items: readonly ChatItem[]): void {
    for (const item of items) {
      if (item.kind === 'reply' && !finalReplies.has(item) && !idleReplies.has(item)) pastReplies.add(item)
    }
    this.list = [...items]
    this.nextId = Math.max(this.nextId, ...items.map((item) => item.id + 1))
    this.open = null
    this.planId = null
    this.replaying = false
  }

  add(item: NewChatItem): number {
    const id = this.nextId++
    this.list = [...this.list, { ...item, id }]
    this.open = null
    return id
  }

  remove(id: number | undefined): void {
    // Whoever looks whether the list is still the same one would take a copy for a change.
    if (id === undefined) return
    this.list = this.list.filter((item) => item.id !== id)
  }

  /** Text that arrives after this starts a new item. */
  endText(): void {
    this.open = null
    this.replaying = false
  }

  /** Before and after a message that was sent while the agent worked: it is an item of its own. */
  turnMeanwhile(): void {
    this.open = null
    this.isMeanwhile = !this.isMeanwhile
  }

  /** The next plan is a new one instead of the last one's next state. */
  endPlan(): void {
    this.planId = null
  }

  answerPermission(id: number, answer: string | null): void {
    this.change(id, (item) => (item.kind === 'permission' ? { ...item, answer } : item))
  }

  /** Tool calls the agent will not report on any more. */
  failOpenTools(interrupted = false): void {
    this.replaying = false
    this.list = this.list.map((item) => {
      if (item.kind !== 'tool' || (item.status !== 'pending' && item.status !== 'in_progress')) return item
      const closed: ChatItem = { ...item, status: 'failed' }
      if (interrupted) stopped.add(closed)
      return closed
    })
  }

  /** The text of the last reply, when nothing came after it. */
  lastReply(): string | undefined {
    const last = this.list[this.list.length - 1]
    return last?.kind === 'reply' ? last.text : undefined
  }

  /** Removes the last reply, when nothing came after it. */
  takeLastReply(): void {
    if (this.lastReply() === undefined) return
    this.list = this.list.slice(0, -1)
    this.open = null
  }

  /** False when the update shows nothing. */
  apply(update: SessionUpdate, idle = false): boolean {
    switch (update.sessionUpdate) {
      case 'user_message_chunk':
        return this.appendUser(update.content)
      case 'agent_message_chunk':
        return this.appendReply(update.content, idle)
      case 'agent_thought_chunk':
        return update.content.type === 'text' && this.appendText('thought', update.content.text)
      case 'tool_call':
      case 'tool_call_update':
        this.setTool(update)
        return true
      case 'plan':
        return this.setPlan(update.entries)
      default:
        return false
    }
  }

  private appendUser(content: ContentBlock): boolean {
    if (content.type === 'text') {
      if (!this.appendText('user', content.text)) return false
      const open = this.openItem()
      if (open?.kind !== 'user') return true
      const text = withoutUnseen(open.text)
      if (text !== open.text) this.change(open.id, () => ({ ...open, text }))
      return true
    }
    const uri =
      content.type === 'resource_link' ? content.uri : content.type === 'resource' ? content.resource.uri : undefined
    if (uri === undefined) return false
    const path = decodedPath(uri)
    const attachment: ChatAttachment = { kind: 'note', path, name: path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/u, '') }
    const open = this.openItem()
    if (open?.kind === 'user') {
      this.change(open.id, () => ({ ...open, attachments: [...open.attachments, attachment] }))
    } else {
      this.open = this.add({ kind: 'user', text: '', attachments: [attachment] })
    }
    return true
  }

  private appendReply(content: ContentBlock, idle = false): boolean {
    if (content.type === 'text') return this.appendText('reply', content.text, idle)
    if (content.type === 'resource_link') return this.appendText('reply', `[${content.title ?? content.name}](${content.uri})`, idle)
    if (content.type !== 'image') return false
    this.add({ kind: 'image', mimeType: content.mimeType, data: content.data })
    return true
  }

  private appendText(kind: 'user' | 'reply' | 'thought', text: string, idle = false): boolean {
    if (text.length === 0) return false
    const open = this.openItem()
    if (open?.kind === kind) {
      this.change(open.id, () => {
        const next = { ...open, text: open.text + text }
        if (finalReplies.has(open)) finalReplies.add(next)
        if (idle || idleReplies.has(open)) idleReplies.add(next)
        if (this.replaying || pastReplies.has(open)) pastReplies.add(next)
        return next
      })
      return true
    }
    const id = this.add(kind === 'user' ? { kind, text, attachments: [], ...(this.isMeanwhile && { isMeanwhile: true }) } : { kind, text })
    const added = this.list[this.list.length - 1]
    if (idle) idleReplies.add(added)
    if (this.replaying && kind === 'reply') pastReplies.add(added)
    this.open = id
    return true
  }

  private setTool(update: ToolCall | ToolCallUpdate): void {
    const name = toolNameOf(update)
    const known = this.list.find((item) => item.kind === 'tool' && item.callId === update.toolCallId)
    if (known?.kind !== 'tool') {
      this.add({
        kind: 'tool',
        callId: update.toolCallId,
        title: update.title ?? '',
        toolKind: update.kind ?? 'other',
        status: update.status ?? 'pending',
        content: update.content ?? [],
        ...(name === undefined ? {} : { name }),
        ...(update.rawInput === undefined ? {} : { input: update.rawInput }),
      })
      return
    }
    this.change(known.id, () => ({
      ...known,
      title: update.title ?? known.title,
      toolKind: update.kind ?? known.toolKind,
      status: update.status ?? known.status,
      content: update.content ?? known.content,
      ...(name === undefined ? {} : { name }),
      ...(update.rawInput === undefined ? {} : { input: update.rawInput }),
    }))
  }

  private setPlan(entries: readonly PlanEntry[]): boolean {
    const known = this.list.find((item) => item.id === this.planId)
    if (known?.kind === 'plan') {
      this.change(known.id, () => ({ ...known, entries }))
      return true
    }
    if (entries.length === 0) return false
    this.planId = this.add({ kind: 'plan', entries })
    return true
  }

  private openItem(): ChatItem | undefined {
    return this.open === null ? undefined : this.list.find((item) => item.id === this.open)
  }

  private change(id: number, next: (item: ChatItem) => ChatItem): void {
    this.list = this.list.map((item) => (item.id === id ? next(item) : item))
  }
}

/** What is shown of a conversation that is over, from everything the agent says of it, with a line where something could not be read. */
export function pastItems(updates: readonly SessionUpdate[]): readonly ChatItem[] {
  const transcript = new ChatTranscript().startOver()
  const text = t('aiChat.pastGap', 'Part of this conversation could not be shown. Nothing was deleted from it.')
  for (const update of updates) {
    if (update === NEXT_MESSAGE) transcript.turnMeanwhile()
    else if (update !== GAP) transcript.apply(update)
    else if (transcript.items[transcript.items.length - 1]?.kind !== 'notice') transcript.add({ kind: 'notice', tone: 'error', text })
  }
  transcript.failOpenTools()
  return transcript.items
}

/** Claude's adapter tells it beside the title, which is for people. */
function toolNameOf(update: ToolCall | ToolCallUpdate): string | undefined {
  const direct = (update as { name?: unknown }).name
  if (typeof direct === 'string' && direct) return direct
  const name = (update._meta?.['claudeCode'] as { toolName?: unknown } | undefined)?.toolName
  return typeof name === 'string' ? name : undefined
}

function decodedPath(uri: string): string {
  try {
    return decodeURIComponent(uri.replace(/^file:\/\//u, ''))
  } catch {
    return uri
  }
}

/** What a run left behind when its process is gone, for reading it again. */
export function addEvents(transcript: ChatTranscript, events: readonly AiStreamEvent[]): void {
  for (const event of events) {
    switch (event.kind) {
      case 'user-text':
        transcript.add({ kind: 'user', text: event.text, attachments: [] })
        break
      case 'assistant-text':
        transcript.add({ kind: 'reply', text: event.text })
        pastReplies.add(transcript.items[transcript.items.length - 1])
        break
      case 'tool-use':
        transcript.add({
          kind: 'tool',
          callId: '',
          title: event.toolName,
          toolKind: 'other',
          status: 'completed',
          content: [],
          ...(event.input === undefined ? {} : { input: event.input }),
        })
        break
      case 'stderr':
        transcript.add({ kind: 'notice', tone: 'error', text: event.text })
        break
      default:
        break
    }
  }
}
