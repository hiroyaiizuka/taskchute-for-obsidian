import { Notice, type App } from 'obsidian'
import { joinDrafts, type ChatDraft } from '@/features/ai-task/chat/ChatConversation'
import { putOnDisk } from '@/features/ai-task/services/AiRunSessionStateStore'
import type { AiTaskHost } from '@/features/ai-task/types'
import { t } from '@/i18n'
import { BotWords } from './BotWords'
import type { BotWord, BotWordChat } from './botWord'

const SAVE_AFTER_MS = 400
const ON_DISK_AFTER_MS = 2_000
const TRY_AGAIN_AFTER_MS = [2_000, 10_000, 60_000]

interface Typed { chat: BotWordChat; draft: ChatDraft; timer: number }

/** An input does not know that it lacks pictures. */
const isSame = (saved: ChatDraft, now: ChatDraft): boolean => saved.text === now.text && (!now.hadImages || !!saved.hadImages) &&
  saved.attachments.length === now.attachments.length && saved.attachments.every((each, i) => each === now.attachments[i])

/**
 * What is half written to one Bot, in all its panes. Each input has one entry in BotWords, and keeps it when the chat in
 * it becomes another one. What nobody writes on belongs to its chat, and goes into the next input that shows it.
 */
export class BotDrafts {
  /** Typed in an input and not saved yet. */
  private readonly typed = new Map<string, Typed>()
  private isTold = false
  private tries = 0
  private retry?: number
  private disk?: number
  private isOver = false
  /** The person knows that these lack pictures. */
  private readonly toldOfPictures = new Set<string>()

  constructor(private readonly words: BotWords, private readonly bot: NonNullable<BotWord['bot']>) {}

  // --- of an input on screen ---

  enter(): string {
    return this.words.enter()
  }

  /** What is in the input now. It is saved when nothing is typed for a moment, and at once when the input is empty. */
  type(by: string, chat: BotWordChat, draft: ChatDraft): void {
    window.clearTimeout(this.typed.get(by)?.timer)
    this.typed.set(by, { chat: this.at(chat), draft, timer: window.setTimeout(() => this.save(by), SAVE_AFTER_MS) })
    if (this.isOver || (!draft.text.trim() && !draft.attachments.length)) this.save(by)
  }

  /** The input is gone. What was in it waits in its chat. */
  leave(by: string): void {
    this.save(by)
    this.words.leave(by)
  }

  /** The input shows this chat now. Returns what belongs in it: what it brought along, then what waits in the chat. */
  show(by: string, shown: BotWordChat): ChatDraft | undefined {
    this.save(by)
    const chat = this.at(shown)
    const own = this.writtenIn(by)
    const isMoved = !!own && own.chat.id !== chat.id
    if (isMoved) this.words.moveInput(by, chat)
    const isLeft = this.left(chat.id).length > 0
    if (isLeft) this.words.adopt(chat.id, by)
    if (isMoved || isLeft) this.settle()
    const word = this.writtenIn(by)
    if (!word) return undefined
    const draft = this.words.draftOf(word)
    if (!draft.hadImages) return draft
    const isTold = this.toldOfPictures.has(word.id)
    this.toldOfPictures.add(word.id)
    return isTold ? { ...draft, hadImages: undefined } : draft
  }

  /** Writes what was typed and is not saved yet. */
  flush(): void {
    for (const by of [...this.typed.keys()]) this.save(by)
  }

  // --- of a chat, while nobody writes on it ---

  has(chatId: string): boolean {
    return this.left(chatId).length > 0
  }

  get(chatId: string): ChatDraft | undefined {
    return joinDrafts(this.left(chatId).map((word) => this.words.draftOf(word)))
  }

  /** Of all its chats. */
  values(): ChatDraft[] {
    return this.left().map((word) => this.words.draftOf(word))
  }

  hostOf(chatId: string): AiTaskHost | undefined {
    return this.left(chatId)[0]?.chat.host
  }

  /** In place of what waits there. */
  set(chatId: string, draft: ChatDraft, host: AiTaskHost): void {
    this.words.gather(this.left(chatId), this.at({ id: chatId, host: this.hostOf(chatId) ?? host }), draft, this.bot)
    this.settle()
  }

  delete(chatId: string): void {
    const left = this.left(chatId)
    if (!left.length) return
    this.words.gather(left, left[0].chat)
    this.settle()
  }

  /** The chat has another number, also where it is being written in. `ofHost`: only what was written to that AI. */
  move(from: string, to: Parameters<BotWords['move']>[1], ofHost?: AiTaskHost): void {
    this.flush()
    if (!this.drafts().some(({ chat }) => chat.id === this.idOf(from))) return
    this.words.move(this.idOf(from), { ...to, id: this.idOf(to.id) }, ofHost)
    this.settle()
  }

  /** All that is written in one chat, in every input, is one draft of another chat now. */
  gather(from: string, to: BotWordChat, draft: ChatDraft | undefined): void {
    for (const [by, { chat, timer }] of this.typed) {
      if (chat.id !== this.idOf(from)) continue
      window.clearTimeout(timer)
      this.typed.delete(by)
    }
    const written = this.drafts().filter(({ chat }) => chat.id === this.idOf(from))
    if (!written.length && !draft) return
    this.words.gather(written, this.at(to), draft, this.bot)
    this.settle()
  }

  /** The plugin goes away. A later one has its own. */
  stop(): void {
    this.flush()
    this.isOver = true
    window.clearTimeout(this.retry)
    window.clearTimeout(this.disk)
  }

  private idOf(chatId: string): string {
    // The chats that were given up before they had a number.
    return chatId || `returned:${this.bot.id}`
  }

  private at(chat: BotWordChat): BotWordChat {
    return { ...chat, id: this.idOf(chat.id) }
  }

  private drafts(): BotWord[] {
    return this.words.all().filter(({ state, bot }) =>
      state.kind === 'draft' && (!bot || (bot.id === this.bot.id && bot.createdAt === this.bot.createdAt)))
  }

  private left(chatId?: string): BotWord[] {
    return this.drafts().filter(({ chat, state }) => 'by' in state && state.by !== undefined ? false : chatId === undefined || chat.id === this.idOf(chatId))
  }

  private writtenIn(by: string): BotWord | undefined {
    return this.drafts().find(({ state }) => 'by' in state && state.by === by)
  }

  private save(by: string): void {
    const typed = this.typed.get(by)
    if (!typed) return
    window.clearTimeout(typed.timer)
    this.typed.delete(by)
    const was = this.writtenIn(by)
    if (was && isSame(this.words.draftOf(was), typed.draft)) return
    this.words.write(by, typed.chat, typed.draft, this.bot)
    this.settle()
  }

  /** What is not saved stays on screen or in memory. The person is told once, and it is tried again. */
  private settle(isRetry = false): void {
    window.clearTimeout(this.retry)
    if (this.words.isSaved) {
      this.isTold = false
      this.tries = 0
      window.clearTimeout(this.disk)
      if (!this.isOver) this.disk = window.setTimeout(putOnDisk, ON_DISK_AFTER_MS)
      return
    }
    if (!this.isTold) new Notice(t('aiChat.unsent.draftNotSaved', 'Draft not saved. Copy your text before leaving this pane.'))
    this.isTold = true
    this.tries = isRetry ? this.tries + 1 : 0
    const after = TRY_AGAIN_AFTER_MS[this.tries]
    if (after === undefined || this.isOver) return
    this.retry = window.setTimeout(() => {
      this.words.save()
      this.settle(true)
    }, after)
  }
}

interface OfApp { words: BotWords; bots: Map<string, BotDrafts>; flush: () => void }
const ofApps = new WeakMap<App, OfApp>()
const LEAVING = ['blur', 'beforeunload', 'pagehide'] as const

function ofApp(app: App): OfApp {
  const known = ofApps.get(app)
  if (known) return known
  const bots = new Map<string, BotDrafts>()
  const made: OfApp = { words: new BotWords(app), bots, flush: () => bots.forEach((drafts) => drafts.flush()) }
  ofApps.set(app, made)
  for (const event of LEAVING) window.addEventListener(event, made.flush)
  return made
}

/** One for all panes of a Bot. A Bot made again in the same folder is another one. */
export function botDrafts(app: App, { id, createdAt = '' }: { id: string; createdAt?: string }): BotDrafts {
  const { words, bots } = ofApp(app)
  const key = JSON.stringify([id, createdAt])
  const drafts = bots.get(key) ?? new BotDrafts(words, { id, createdAt })
  bots.set(key, drafts)
  return drafts
}

/** Of the chats that are with no Bot. Nothing is ever written in it. */
export function noDrafts(): BotDrafts {
  return new BotDrafts(new BotWords({ loadLocalStorage: () => null, saveLocalStorage: () => undefined }), { id: '', createdAt: '' })
}

/** To any Bot, in a chat that may be on no screen now. */
export function isHalfWritten(app: App, chatId: string): boolean {
  return ofApp(app).words.all().some(({ chat, state }) => state.kind === 'draft' && chat.id === chatId)
}

export function stopBotDrafts(app: App): void {
  const known = ofApps.get(app)
  if (!known) return
  known.bots.forEach((drafts) => drafts.stop())
  for (const event of LEAVING) window.removeEventListener(event, known.flush)
  ofApps.delete(app)
}
