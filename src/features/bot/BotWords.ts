import type { App } from 'obsidian'
import type { ChatDraft } from '@/features/ai-task/chat/ChatConversation'
import type { ChatAttachment } from '@/features/ai-task/chat/ChatTranscript'
import type { BotWordBefore, BotWordsBefore } from './botWordsBefore'
import { isBotWord, notGiven, ownerAmong, withoutOwner, type BotWord, type BotWordChat, type BotWordOwner, type BotWordState, type KnownBot } from './botWord'

export const BOT_WORDS_STORAGE_KEY = 'taskchute-plus.bot-words.v1'
/** In letters. What does not fit is not saved, and nothing is let go of for it. */
export const BOT_WORDS_LIMIT = 500_000

type Picture = Extract<ChatAttachment, { kind: 'image' }>
/** `otherwise`: what it is in memory when this device does not take `now`. Undefined is gone. */
interface Change { now?: BotWord; otherwise?: BotWord; takes?: readonly BotWord[] }
/**
 * What this device did not take. `base`: the `rev` it was made from, 0 when it is new. `takes`: the words that are in this
 * one now, with theirs. They go when this one is saved and not without it, or a text would be there twice or not at all.
 */
interface Unsaved { base: number; now?: BotWord; takes: ReadonlyMap<string, number> }
/** What is in memory only. */
export interface BotWordsMemory {
  /** This start of Obsidian. */
  readonly start: string
  entered: number
  readonly here: Set<string>
  readonly pictures: Map<string, readonly Picture[]>
  unsaved: Map<string, Unsaved>
}
interface Saved { raw: readonly unknown[]; words: ReadonlyMap<string, BotWord> }

/**
 * The words written to the Bots that their AI does not have yet, on this device: one entry for each message, which has
 * one state and one chat. Reading, changing, writing and reading back happen without a break, so the panes take turns.
 */
export class BotWords {
  /** `memory`: the plugin can be loaded again while an AI goes on with what it was given. Both of them have the same then. */
  constructor(
    private readonly storage: Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>,
    private readonly memory: BotWordsMemory = { start: window.crypto.randomUUID(), entered: 0, here: new Set(), pictures: new Map(), unsaved: new Map() },
  ) {}

  /** An input on screen or a run that can have words, until it leaves. Nobody of an earlier start is here. */
  enter(): string {
    const by = `${this.memory.start}/${(this.memory.entered += 1)}`
    this.memory.here.add(by)
    return by
  }

  leave(by: string): void {
    this.memory.here.delete(by)
  }

  /** In the order they were written. */
  all(): BotWord[] {
    const words = new Map(this.read()?.words)
    for (const [id, now] of this.wanted(this.memory.unsaved, words)) {
      if (now) words.set(id, now)
      else words.delete(id)
    }
    return [...words.values()].map((word) => withoutOwner(word, (by) => this.memory.here.has(by))).filter(({ id, from, state }) => from || state.kind !== 'done' || words.get(id)?.state.kind === 'done').sort((a, b) => a.order - b.order)
  }

  find(id: string): BotWord | undefined {
    return this.all().find((word) => word.id === id)
  }

  get isSaved(): boolean {
    return this.memory.unsaved.size === 0
  }

  /** Tries again what this device did not take. */
  save(): boolean {
    return this.isSaved || this.change(new Map())
  }

  draftOf({ id, text, notes = [], images }: BotWord): ChatDraft {
    const pictures = this.memory.pictures.get(id) ?? []
    return { text, attachments: [...notes, ...pictures], ...(images !== undefined && pictures.length !== images ? { hadImages: true } : {}) }
  }

  /** Its pictures are not here any more, and the person did not choose to send it without them. */
  lacksPictures({ id, images, withoutImages }: BotWord): boolean {
    return images !== undefined && !withoutImages && (this.memory.pictures.get(id)?.length ?? 0) !== images
  }

  /** What is in an input now: one word, until it is sent. Returns its number. */
  write(by: string, chat: BotWordChat, draft: ChatDraft, bot: BotWordOwner, isTask = false): string | undefined {
    const was = this.writtenIn(by)
    const notes = draft.attachments.flatMap((each) => (each.kind === 'note' ? [each] : []))
    const pictures = draft.attachments.flatMap((each) => (each.kind === 'image' ? [each] : []))
    if (!draft.text.trim() && !draft.attachments.length) {
      if (was) this.drop([was])
      return undefined
    }
    const word = was ?? this.blank(chat, { kind: 'draft', by }, bot)
    // A picture that was lost is still missed until as many are there again.
    const lost = was && (this.memory.pictures.get(was.id)?.length ?? 0) !== was.images ? was.images : undefined
    const isLost = lost !== undefined && (lost === 'unknown' ? !pictures.length : pictures.length < lost)
    this.memory.pictures.set(word.id, pictures)
    this.keep([{ ...word, chat: word.chat.id === chat.id ? chat : word.chat, text: draft.text, isTask: isTask || undefined, notes: notes.length ? notes : undefined, images: isLost ? lost : draft.hadImages ? 'unknown' : pictures.length || undefined, withoutImages: undefined }])
    return word.id
  }

  /** What nobody writes on in a chat comes into an input of it, behind what is there, and the same only once. Returns the number of all of it. */
  adopt(chatId: string, by: string, isWanted: (word: BotWord) => boolean = () => true): string | undefined {
    return this.join(this.all().filter((word) => word.chat.id === chatId && word.state.kind === 'draft' && word.state.by === undefined && isWanted(word)), by, { isOnce: true })
  }

  /** All of `from` is one draft in `chat` now, which nobody writes on yet, and says `draft`. Without a text they are gone. */
  gather(from: readonly BotWord[], chat: BotWordChat, draft: ChatDraft | undefined, bot: BotWordOwner): void {
    if (!draft || (!draft.text.trim() && !draft.attachments.length)) {
      if (from.length) this.drop(from)
      return
    }
    const [first = this.blank(chat, { kind: 'draft' }, bot), ...rest] = from
    const notes = draft.attachments.flatMap((each) => (each.kind === 'note' ? [each] : []))
    const pictures = draft.attachments.flatMap((each) => (each.kind === 'image' ? [each] : []))
    this.asOne({ ...first, chat, state: { kind: 'draft' }, text: draft.text, notes: notes.length ? notes : undefined,
      images: draft.hadImages ? 'unknown' : pictures.length || undefined, withoutImages: undefined }, rest, pictures)
  }

  /** A message that waits goes back into an input. */
  edit(id: string, by: string): string | undefined {
    const word = this.find(id)
    return word?.state.kind === 'waiting' ? this.join([word], by, { isBefore: true }) : undefined
  }

  private writtenIn(by: string): BotWord | undefined {
    return this.all().find(({ state }) => state.kind === 'draft' && state.by === by)
  }

  private join(added: readonly BotWord[], by: string, { isOnce = false, isBefore = false } = {}): string | undefined {
    const there = this.writtenIn(by)
    const [first, ...rest] = there ? [there, ...added] : added
    const all = !there ? added : isBefore ? [...added, there] : [there, ...added]
    const sayOf = ({ id, text, notes, images }: BotWord): string => JSON.stringify([text, notes, images, this.memory.pictures.get(id)])
    const words = isOnce ? all.filter((word, at) => all.findIndex((other) => sayOf(other) === sayOf(word)) === at) : all
    if (!first || !added.length) return first?.id
    const notes = words.flatMap((word) => word.notes ?? [])
    const images = words.reduce<number | 'unknown'>((sum, { images: of = 0 }) => (sum === 'unknown' || of === 'unknown' ? 'unknown' : sum + of), 0)
    const pictures = words.flatMap(({ id }) => this.memory.pictures.get(id) ?? [])
    return this.asOne({ ...first, state: { kind: 'draft', by }, text: words.map(({ text }) => text).filter(Boolean).join('\n'),
      notes: notes.length ? notes : undefined, images: images || undefined, withoutImages: undefined }, rest, pictures)
  }

  /** In one write: the others go when this one is saved. */
  private asOne(all: BotWord, takes: readonly BotWord[], pictures: readonly Picture[]): string {
    this.change(new Map([[all.id, { now: all, otherwise: all, takes }]]))
    for (const { id } of takes) this.memory.pictures.delete(id)
    this.memory.pictures.set(all.id, pictures)
    return all.id
  }

  /** From an input to those that wait. `by`: the run that sends them in their turn. When false, it is still in the input. */
  send(id: string, by?: string): boolean {
    const word = this.find(id)
    return word?.state.kind === 'draft' && !this.lacksPictures(word) && this.turn(word, { kind: 'waiting', by })
  }

  /** The person goes on without the pictures that are not here. */
  goWithoutPictures(id: string): boolean {
    const word = this.find(id)
    return !!word && this.lacksPictures(word) && this.keep([{ ...word, withoutImages: true }])
  }

  /** `by` sends it in its turn. Without it, it waits for the person to say so. */
  give(id: string, by?: string): boolean {
    const word = this.find(id)
    return word?.state.kind === 'waiting' && (word.state.by === by || this.keep([{ ...word, state: { kind: 'waiting', by } }]))
  }

  /**
   * The only way to an AI. Of two that ask for one message, one gets it, and nobody gets one whose pictures were lost.
   * `isAgain`: the person was told that it may arrive twice.
   */
  prepare(id: string, by: string, isAgain = false): boolean {
    const word = this.find(id)
    // Its agent went away before it was given it.
    if (word?.state.kind === 'preparing') return word.state.by === by
    if (!word || (word.state.kind !== 'draft' && word.state.kind !== 'waiting' && !(isAgain && word.state.kind === 'unconfirmed'))) return false
    if (this.lacksPictures(word)) {
      if (word.state.kind === 'waiting') this.keep([{ ...word, state: { kind: 'waiting' } }])
      return false
    }
    const { state } = word
    const back = state.kind === 'draft' && state.by !== undefined ? { kind: state.kind, by: state.by } : { kind: state.kind === 'unconfirmed' ? state.kind : 'waiting' as const }
    if (this.turn(word, { kind: 'preparing', by, back })) return true
    this.hold(word.chat.id)
    return false
  }

  /** Called right before the AI is given it, and only when true. This device has to know first, or it would offer it again. */
  hand(id: string, by: string): boolean {
    const word = this.find(id)
    if (word?.state.kind !== 'preparing' || word.state.by !== by) return false
    const { back } = word.state
    const isTaken = back.kind === 'draft' && !!this.writtenIn(back.by)
    const now: BotWord = { ...word, attempt: word.attempt + 1, state: { kind: 'handed', by } }
    if (this.change(new Map([[id, { now, otherwise: { ...word, state: isTaken ? { kind: 'waiting' } : back } }]]))) return true
    this.hold(word.chat.id)
    return false
  }

  /** Its AI says that it has it. */
  received(id: string): boolean {
    const word = this.find(id)
    return (word?.state.kind === 'handed' || word?.state.kind === 'unconfirmed') && this.drop([word])
  }

  /** Its AI is at work on it, or what looked like that was not. It is kept until the turn is over: nobody may be signed in after all. */
  answered(id: string, isAnswered: boolean): void {
    const word = this.find(id)
    if (word?.state.kind === 'handed' && !!word.state.isAnswered !== isAnswered) this.keep([{ ...word, state: { kind: 'handed', by: word.state.by, ...(isAnswered ? { isAnswered } : {}) } }])
  }

  /** Lets go of those that arrived before Obsidian was gone. */
  tidy(): void {
    const over = [...this.read()?.words.values() ?? []].filter(({ state }) => state.kind === 'handed' && state.isAnswered && !this.memory.here.has(state.by))
    if (over.length) this.drop(over)
  }

  /** It was not given to the AI after all, or the AI did not take it. */
  notTaken(id: string): boolean {
    const word = this.find(id)
    if (word?.state.kind === 'preparing') return this.keep([{ ...word, state: notGiven(word.state) }])
    return word?.state.kind === 'handed' && this.keep([{ ...word, state: { kind: 'waiting' } }])
  }

  /** Nothing will say any more whether it arrived. */
  unsure(id: string): boolean {
    const word = this.find(id)
    return word?.state.kind === 'handed' && this.keep([{ ...word, state: { kind: 'unconfirmed' } }])
  }

  /** What waits in the chat goes out only when the person says so. */
  hold(chatId: string): boolean {
    return this.keep(this.all().flatMap((word) =>
      word.chat.id === chatId && word.state.kind === 'waiting' && word.state.by !== undefined ? [{ ...word, state: { kind: 'waiting' } }] : []))
  }

  /** The chat has another number, and with `host` another AI. `ofHost`: only for what was written to that AI. */
  move(from: string, { host, ...to }: Pick<BotWordChat, 'id' | 'sessionId'> & { host?: BotWordChat['host'] }, ofHost?: BotWordChat['host']): boolean {
    return this.keep(this.all().flatMap((word) => (word.chat.id === from && (!ofHost || word.chat.host === ofHost) ? [{ ...word, chat: { ...to, host: host ?? word.chat.host } }] : [])))
  }

  /** The input is one of another chat now: what is written in it goes along, and what it was sending does not come back to it. */
  moveInput(by: string, to: BotWordChat): boolean {
    return this.keep(this.all().flatMap((word): BotWord[] => {
      const { state } = word
      if (state.kind === 'draft' && state.by === by) return [{ ...word, chat: to }]
      return state.kind === 'preparing' && state.back.kind === 'draft' && state.back.by === by ? [{ ...word, state: { ...state, back: { kind: 'waiting' } } }] : []
    }))
  }

  /** The person does not want it any more. Not while its AI is given it. */
  remove(id: string): boolean {
    const word = this.find(id)
    return !!word && word.state.kind !== 'preparing' && word.state.kind !== 'handed' && this.drop([word])
  }

  /** This release itself let go of the places that had them: that they are gone does not tell that the words were sent from there. */
  letGoOfPlaces(has: BotWordsBefore['has']): boolean {
    return this.keep(this.all().flatMap((word) => (word.from && word.state.kind !== 'done' && !has(word.from) ? [{ ...word, from: undefined }] : [])))
  }

  /** On this device, and not only in memory. */
  isKept(id: string): boolean {
    return !!this.read()?.words.has(id)
  }

  /** These are the Bots that there are: what was written while that was not known is of one of them from now on, whatever it is called later. */
  settle(bots: readonly KnownBot[]): boolean {
    return this.keep(this.all().flatMap((word) => {
      const bot = 'id' in word.bot ? undefined : ownerAmong(word.bot, bots)
      return bot ? [{ ...word, bot }] : []
    }))
  }

  /** The person took it into an input of this Bot. */
  claim(id: string, bot: BotWordOwner): void {
    const word = this.find(id)
    if (word && JSON.stringify(word.bot) !== JSON.stringify(bot)) this.keep([{ ...word, bot }])
  }

  /** The place it was taken from does not have it any more. */
  finish(id: string): boolean {
    const word = this.find(id)
    return word?.state.kind === 'done' && this.change(new Map([[id, {}]]))
  }

  /**
   * Takes what a release before this one left, each message once, and leaves it there as well. The person may have gone
   * back to that release in between: what it does not have any more may have been sent there, and is never offered as
   * unsent. It also gives several messages back as one text, which then stands for them.
   */
  takeOver({ words, has }: BotWordsBefore): boolean {
    const saved = this.read()
    if (!saved) return false
    const known = new Map(this.all().map((word) => [word.id, word]))
    const taken = new Map<string, BotWordBefore>()
    for (const word of words) {
      if (!known.has(word.id) && !saved.raw.some((each) => (each as { id?: unknown } | null)?.id === word.id)) taken.set(word.id, word)
    }
    const changes = new Map<string, Change>()
    const keep = (now?: BotWord): Change => ({ now, otherwise: now })
    for (const word of known.values()) {
      const { from, state, chat, text } = word
      if (!from) continue
      const isOver = state.kind === 'done'
      const all = text ? words.find((each) => each.from.kind === 'undelivered' && each.id !== word.id &&
        (each.from.runId === from.runId || each.chat.id === chat.id) && `\n${each.text}\n`.includes(`\n${text}\n`)) : undefined
      const fresh = all && taken.get(all.id)
      if (fresh && (isOver || state.kind === 'unconfirmed')) taken.set(fresh.id, { ...fresh, state: { kind: 'unconfirmed' } })
      if (has(from)) continue
      changes.set(word.id, isOver || all ? keep() : keep({ ...word, from: undefined, state: { kind: 'unconfirmed' } }))
    }
    const order = this.lastOrder()
    for (const word of taken.values()) changes.set(word.id, keep({ ...word, rev: 1, writer: this.memory.start, order: order + changes.size + 1 }))
    return !changes.size || this.change(changes)
  }

  private lastOrder(): number {
    // Also behind those that are gone here while this device still has them.
    return Math.max(0, ...[...this.all(), ...(this.read()?.words.values() ?? [])].map((word) => word.order))
  }

  private blank(chat: BotWordChat, state: BotWordState, bot: BotWordOwner): BotWord {
    return { id: window.crypto.randomUUID(), rev: 1, writer: this.memory.start, order: this.lastOrder() + 1, chat, bot, text: '', attempt: 0, state }
  }

  /** It is so on screen, whether this device takes it or not. */
  private keep(words: readonly BotWord[]): boolean {
    return !words.length || this.change(new Map(words.map((now) => [now.id, { now, otherwise: now }])))
  }

  private drop(words: readonly BotWord[]): boolean {
    for (const { id } of words) this.memory.pictures.delete(id)
    return this.change(new Map(words.map((word) => [word.id, { now: goneOf(word), otherwise: goneOf(word) }])))
  }

  /** It is so only when this device has it. */
  private turn(word: BotWord, state: BotWordState): boolean {
    return this.change(new Map([[word.id, { now: { ...word, state }, otherwise: word }]]))
  }

  private read(): Saved | undefined {
    try {
      const value = this.storage.loadLocalStorage(BOT_WORDS_STORAGE_KEY) as { version?: unknown; words?: unknown } | null | undefined
      if (value === null || value === undefined) return { raw: [], words: new Map() }
      if (value.version !== 1 || !Array.isArray(value.words)) return undefined
      const words = new Map<string, BotWord>()
      for (const each of value.words as unknown[]) if (isBotWord(each) && !words.has(each.id)) words.set(each.id, each)
      return { raw: value.words, words }
    } catch {
      return undefined
    }
  }

  private change(changes: ReadonlyMap<string, Change>): boolean {
    const saved = this.read()
    const baseOf = (id: string): number => this.memory.unsaved.get(id)?.base ?? saved?.words.get(id)?.rev ?? 0
    const takenBy = (id: string): Iterable<[string, number]> => this.memory.unsaved.get(id)?.takes ?? []
    const mine = new Map([...changes].map(([id, { now, takes = [] }]): [string, Unsaved] =>
      [id, { base: baseOf(id), now, takes: new Map([...takenBy(id), ...takes.flatMap((each): [string, number][] => [[each.id, baseOf(each.id)], ...takenBy(each.id)])]) }]))
    const others = new Map([...this.memory.unsaved].filter(([id]) => !mine.has(id) && ![...mine.values()].some(({ takes }) => takes.has(id))))
    if (saved && this.put(saved, new Map([...others, ...mine]))) {
      this.memory.unsaved = new Map()
      return true
    }
    // One that this device has no room for does not keep the others from it.
    const isSaved = !!saved && others.size > 0 && mine.size > 0 && this.put(saved, mine)
    if (!isSaved) for (const [id, each] of mine) others.set(id, { ...each, now: changes.get(id)?.otherwise })
    this.memory.unsaved = others
    return isSaved
  }

  /** What becomes of each word. */
  private wanted(changes: ReadonlyMap<string, Unsaved>, words: ReadonlyMap<string, BotWord>): Map<string, BotWord | undefined> {
    const taken = [...changes.values()].flatMap(({ takes }) => [...takes.keys()])
    return new Map([...taken.map((id): [string, BotWord | undefined] => [id, goneOf(words.get(id))]), ...[...changes].map(([id, { now }]): [string, BotWord | undefined] => [id, now])])
  }

  /** True when this device has all of it. When false it may have it all the same, which `writer` tells the next time. */
  private put(saved: Saved, changes: ReadonlyMap<string, Unsaved>): boolean {
    const next = new Map<unknown, BotWord | undefined>()
    const added: BotWord[] = []
    const bases = new Map([...changes].flatMap(([id, { base, takes }]): [string, number][] => [...takes, [id, base]]))
    for (const [id, now] of this.wanted(changes, saved.words)) {
      const there = saved.words.get(id)
      const isSame = (there?.rev ?? 0) === bases.get(id) || there?.writer === this.memory.start
      // Another one changed it. What was being written is kept beside that, the rest is as they say.
      if (!isSame && now?.state.kind !== 'draft') continue
      const word = now && JSON.parse(JSON.stringify({ ...now, id: isSame || !there ? id : window.crypto.randomUUID(), rev: (there?.rev ?? 0) + 1, writer: this.memory.start })) as BotWord
      if (there && isSame) next.set(there, word)
      else if (word) added.push(word)
    }
    const words = [...saved.raw.flatMap((each) => (next.has(each) ? next.get(each) ?? [] : [each])), ...added]
    const text = JSON.stringify(words)
    if (text.length > BOT_WORDS_LIMIT && text.length >= JSON.stringify(saved.raw).length) return false
    try {
      this.storage.saveLocalStorage(BOT_WORDS_STORAGE_KEY, words.length ? { version: 1, words } : null)
      return JSON.stringify(this.read()?.raw) === text
    } catch {
      return false
    }
  }
}

const goneOf = (word?: BotWord): BotWord | undefined => (word?.from ? { ...word, state: { kind: 'done' } } : undefined)
