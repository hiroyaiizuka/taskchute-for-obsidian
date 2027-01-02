import { Notice, type App } from 'obsidian'
import { joinDrafts, type ChatDraft, type WaitingWord } from '@/features/ai-task/chat/ChatConversation'
import { putOnDisk } from '@/features/ai-task/services/AiRunSessionStateStore'
import type { AiTaskHost } from '@/features/ai-task/types'
import { t } from '@/i18n'
import { BotWords, type BotWordsMemory } from './BotWords'
import { ownerAmong, type BotWord, type BotWordChat, type BotWordOwner, type KnownBot } from './botWord'
import { readBotWordsBefore } from './botWordsBefore'

const SAVE_AFTER_MS = 400
const ON_DISK_AFTER_MS = 2_000
const TRY_AGAIN_AFTER_MS = [2_000, 10_000, 60_000]

interface Typed { chat: BotWordChat; draft: ChatDraft; timer: number }

/** Each of them once. */
export function combineBotDrafts(drafts: readonly (ChatDraft | undefined)[]): ChatDraft | undefined {
  const seen = new Set<string>()
  const unique = drafts.filter((draft): draft is ChatDraft => {
    if (!draft || !(draft.text.trim() || draft.attachments.length)) return false
    const key = JSON.stringify([draft.text, !!draft.hadImages, draft.attachments])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return joinDrafts(unique)
}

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

  constructor(private readonly words: BotWords, private readonly bot: Extract<BotWordOwner, { id: string }>) {}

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
    if (isLeft) this.words.adopt(chat.id, by, ({ bot }) => this.isMine(bot))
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

  // --- of what is sent ---

  /**
   * The message that is in the input, or in none, is on its way from now on. Undefined when it is not: this device does
   * not take it, or its pictures are gone.
   */
  send(by: string | undefined, chat: BotWordChat, draft: ChatDraft, sender: string): ChatDraft | undefined {
    const input = by ?? this.enter()
    window.clearTimeout(this.typed.get(input)?.timer)
    this.typed.delete(input)
    const id = this.words.write(input, this.at(chat), draft, this.bot)
    const isSent = id !== undefined && this.words.send(id, sender)
    if (by === undefined) this.leave(input)
    if (!isSent) {
      const word = id === undefined ? undefined : this.words.find(id)
      if (word && this.words.lacksPictures(word)) tellImagesLost()
      else tellNotSaved()
      this.isTold = true
    }
    this.settle()
    return isSent ? { ...draft, word: id } : undefined
  }

  /** One that waits is on its way. */
  sendWaiting(id: string, sender: string): boolean {
    const word = this.words.find(id)
    if (word && this.words.lacksPictures(word)) {
      tellImagesLost()
      return false
    }
    return this.words.give(id, sender)
  }

  /** It did not get away, and waits for the person. */
  stay(id: string): void {
    this.words.give(id)
  }

  /** One that waits is written on in the input. Returns all that is in it now. */
  edit(id: string, by: string): ChatDraft | undefined {
    this.save(by)
    this.words.claim(id, this.bot)
    const all = this.words.edit(id, by)
    this.settle()
    return all === undefined ? undefined : this.find(all)
  }

  find(id: string): ChatDraft | undefined {
    const word = this.words.find(id)
    return word && this.words.draftOf(word)
  }

  /** Of what nobody can tell whose it is, only the person says where it goes. */
  owns(id: string): boolean {
    const word = this.words.find(id)
    return !!word && this.isMine(word.bot)
  }

  /** The chat is known to be with this Bot: so is what was written in it before that could be told. */
  claim(chatId: string): void {
    for (const { id, chat, bot } of this.words.all()) if (chat.id === chatId && !('id' in bot)) this.words.claim(id, this.bot)
  }

  /** What waits for the person in the chat, in its order. */
  waiting(chatId: string): WaitingWord[] {
    return waitingIn(this.words, this.idOf(chatId))
  }

  /** Nothing leads to some chats any more, as to one that was closed before its AI knew of it. A new one with the same AI takes what they had. */
  takeClosed(to: BotWordChat, isClosed: (chat: BotWordChat) => boolean): void {
    const closed = this.own().filter(({ chat, state }) => chat.host === to.host && !('by' in state && state.by !== undefined) && state.kind !== 'done' &&
      chat.id !== to.id && isClosed(chat))
    for (const id of new Set(closed.map(({ chat }) => chat.id))) this.words.move(id, { id: to.id }, to.host)
    if (closed.length) this.settle()
  }

  // --- of a chat, while nobody writes on it ---

  /** Also when it waits to be sent. */
  has(chatId: string): boolean {
    return this.left(chatId).length > 0 || this.waiting(chatId).length > 0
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
    this.words.gather(left, left[0].chat, undefined, this.bot)
    this.settle()
  }

  /** The chat has another number, also where it is being written in. `ofHost`: only what was written to that AI. */
  move(from: string, to: Parameters<BotWords['move']>[1], ofHost?: AiTaskHost): void {
    this.flush()
    if (!this.own().some(({ chat }) => chat.id === this.idOf(from))) return
    this.words.move(this.idOf(from), { ...to, id: this.idOf(to.id) }, ofHost)
    this.settle()
  }

  /** All that is written in one chat, in every input, is one draft of another chat now. `withWaiting`: what waits there as well. */
  gather(from: string, to: BotWordChat, draft: ChatDraft | undefined, withWaiting = false): void {
    for (const [by, { chat, timer }] of this.typed) {
      if (chat.id !== this.idOf(from)) continue
      window.clearTimeout(timer)
      this.typed.delete(by)
    }
    const written = this.own().filter(({ chat, state }) => chat.id === this.idOf(from) && (state.kind === 'draft' || (withWaiting && state.kind === 'waiting')))
    if (!written.length && !draft) return
    this.words.gather(written, this.at(to), draft, this.bot)
    this.settle()
  }

  /** A chat never started, and is gone. All that the person wrote in it is half written in another one now. */
  bring(from: string, to: string, isWanted = true): void {
    const words = this.own().filter(({ chat, state }) => chat.id === from && (state.kind === 'draft' || state.kind === 'waiting'))
    if (!words.length) return
    const all = combineBotDrafts([...this.waiting(from).map(({ draft }) => draft), this.get(from)])
    this.gather(from, { id: to, host: words[0].chat.host }, isWanted ? all : undefined, true)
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

  private own(): BotWord[] {
    return this.words.all().filter(({ bot }) => this.isMine(bot))
  }

  private isMine(bot: BotWordOwner): boolean {
    return 'id' in bot && bot.id === this.bot.id && bot.createdAt === this.bot.createdAt
  }

  private drafts(): BotWord[] {
    return this.own().filter(({ state }) => state.kind === 'draft')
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

export const tellNotSaved = (): void => void new Notice(t('aiChat.unsent.notSaved', 'Not saved. Copy your text before leaving this pane.'))
export const tellImagesLost = (): void => void new Notice(t('aiChat.unsent.imagesLost', 'Images were not saved. Attach them again before sending.'))

function waitingIn(words: BotWords, chatId: string): WaitingWord[] {
  return words.all().flatMap((word) => {
    const { id, chat, state, attempt } = word
    const isUnknown = state.kind === 'unconfirmed'
    if (chat.id !== chatId || !(isUnknown || (state.kind === 'waiting' && state.by === undefined))) return []
    return [{ id, attempt: Math.max(1, attempt), isUnknown, isTask: !!word.isTask, draft: words.draftOf(word) }]
  })
}

interface OfApp { words: BotWords; bots: Map<string, BotDrafts>; known: readonly KnownBot[]; flush: () => void }
const ofApps = new WeakMap<App, OfApp>()
/** An update loads the plugin again, and the AIs go on. */
const MEMORY = Symbol.for('taskchute-plus.bot-words')
const LEAVING = ['blur', 'beforeunload', 'pagehide'] as const

function ofApp(app: App): OfApp {
  const known = ofApps.get(app)
  if (known) return known
  const bots = new Map<string, BotDrafts>()
  const kept = app as App & { [MEMORY]?: BotWordsMemory }
  const memory = (kept[MEMORY] ??= { start: window.crypto.randomUUID(), entered: 0, here: new Set(), pictures: new Map(), unsaved: new Map() })
  const made: OfApp = { words: new BotWords(app, memory), bots, known: [], flush: () => bots.forEach((drafts) => drafts.flush()) }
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

export const botWords = (app: App): BotWords => ofApp(app).words

/** `waiting` for whoever does not know the Bot. */
export function botWordsWaiting(app: App, chatId: string): WaitingWord[] {
  return waitingIn(ofApp(app).words, chatId)
}

/** What a release before this one left of the messages to the Bots, and whose each of them is, as far as that is known by now. */
export function takeWordsBefore(app: App): void {
  const { words, known } = ofApp(app)
  words.tidy()
  const before = readBotWordsBefore(app, known)
  if (before) words.takeOver(before)
  words.settle(known)
}

/** All the Bots of this vault, whenever they were read. */
export function knowBots(app: App, bots: readonly KnownBot[]): void {
  ofApp(app).known = bots.map(({ id, createdAt, room }) => ({ id, createdAt, room }))
  takeWordsBefore(app)
}

/** One that is on screen, also before all of them were read. */
export function knowBot(app: App, { id, createdAt = '', room }: { id: string; createdAt?: string; room: string }): void {
  knowBots(app, [...ofApp(app).known.filter((bot) => bot.id !== id && bot.room !== room), { id, createdAt, room }])
}

/** The Bot itself, when it is known by now which one it is. */
export function settledOwner(app: App, bot: BotWordOwner): BotWordOwner {
  return 'id' in bot ? bot : ownerAmong(bot, ofApp(app).known) ?? bot
}

/** The folder of the Bot that the words of this chat were written to, wherever it is now. */
export function roomOfWordsIn(app: App, chatId: string): string | undefined {
  const { words, known } = ofApp(app)
  const owner = words.all().find(({ chat, state }) => chat.id === chatId && state.kind !== 'done')?.bot
  return owner && 'id' in owner ? known.find(({ id, createdAt }) => id === owner.id && createdAt === owner.createdAt)?.room : undefined
}

/** To any Bot, in a chat that may be on no screen now: half written, or not with its AI yet. */
export function isHalfWritten(app: App, chatId: string): boolean {
  return ofApp(app).words.all().some(({ chat, state }) => state.kind !== 'done' && chat.id === chatId)
}

export function stopBotDrafts(app: App): void {
  const known = ofApps.get(app)
  if (!known) return
  known.bots.forEach((drafts) => drafts.stop())
  for (const event of LEAVING) window.removeEventListener(event, known.flush)
  ofApps.delete(app)
}
