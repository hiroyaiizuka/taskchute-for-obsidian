import { BotWords } from '@/features/bot/BotWords'
import { isBotWord, placeOf, type BotWord } from '@/features/bot/botWord'
import { Device } from './device'

const CHATS = [{ id: 'chat-1', host: 'claude' }, { id: 'chat-2', host: 'codex' }] as const
const PICTURE = { kind: 'image', name: 'a.png', mimeType: 'image/png', data: 'PICTURE' } as const
const STRANGE = { id: 'strange', state: 'of a later release' }

/** What is known of a text without asking BotWords. */
interface Text {
  chat: string
  /** How often the AI was given it, and how often that was allowed. */
  given: number
  allowed: number
  /** The person allowed it, and this device may have that although it could not be read back. */
  mayBeAllowed: boolean
  isOver: boolean
  /** It was on this device at least once. */
  wasSaved: boolean
  hasPicture: boolean
  isPictureLost: boolean
  isWithoutPicture: boolean
}

/** Two panes, two chats and one run over one BotWords. After each step every text has to be where it belongs. */
export class Life {
  readonly device = new Device()
  handed = 0
  private words = new BotWords(this.device)
  private panes = [0, 1].map(() => ({ by: this.words.enter(), chat: 0 }))
  private run = this.words.enter()
  private readonly texts = new Map<string, Text>()

  constructor() {
    this.device.put(STRANGE)
  }

  readonly steps: Record<string, () => void> = {
    type: () => this.type(0),
    'type with a picture': () => this.type(0, true),
    'type in the second pane': () => this.type(1),
    'the second pane has another chat': () => {
      this.words.leave(this.panes[1].by)
      this.panes[1] = { by: this.words.enter(), chat: 1 }
      this.type(1)
    },
    send: () => this.on(['draft'], (word) => this.words.send(word.id, this.run)),
    prepare: () => this.on(['draft', 'waiting'], (word) => this.prepare(word)),
    'prepare the last': () => this.on(['draft', 'waiting'], (word) => this.prepare(word), -1),
    hand: () => this.on(['preparing'], (word) => this.hand(word)),
    received: () => this.on(['handed', 'unconfirmed'], (word) => {
      this.words.received(word.id)
      this.end(word)
    }),
    refused: () => this.on(['preparing', 'handed'], (word) => {
      this.words.notTaken(word.id)
      if (word.state.kind === 'handed') this.allow(word)
    }),
    unsure: () => this.on(['handed'], (word) => this.words.unsure(word.id)),
    resend: () => this.on(['unconfirmed'], (word) => {
      if (this.words.prepare(word.id, this.run, true)) this.allow(word)
      else for (const each of this.textsOf(word)) each.mayBeAllowed = true
    }),
    edit: () => {
      const pane = this.panes[0]
      const word = this.words.all().find(({ chat, state }) => state.kind === 'waiting' && chat.id === CHATS[pane.chat].id)
      if (word) this.chooseAgain(this.words.edit(word.id, pane.by))
    },
    adopt: () => {
      const pane = this.panes[0]
      const was = this.writtenIn(pane.by)?.text
      const id = this.words.adopt(CHATS[pane.chat].id, pane.by)
      if (id && this.words.find(id)?.text !== was) this.chooseAgain(id)
    },
    'go without pictures': () => {
      const word = this.words.all().find((each) => this.textsOf(each).some(isLacking))
      if (!word) return
      this.words.goWithoutPictures(word.id)
      for (const each of this.textsOf(word)) each.isWithoutPicture = true
    },
    '■': () => {
      this.words.hold(CHATS[0].id)
      this.expectHeld(CHATS[0].id)
    },
    remove: () => this.on(['draft', 'waiting', 'unconfirmed'], (word) => {
      this.words.remove(word.id)
      this.end(word)
    }),
    'the pane closes': () => {
      this.words.leave(this.panes[0].by)
      this.panes[0] = { ...this.panes[0], by: this.words.enter() }
    },
    'the run ends': () => {
      this.words.leave(this.run)
      this.run = this.words.enter()
    },
    'another AI': () => {
      const pane = this.panes[0]
      pane.chat = 1 - pane.chat
      for (const each of this.textsOf(this.writtenIn(pane.by))) each.chat = CHATS[pane.chat].id
      this.words.moveInput(pane.by, CHATS[pane.chat])
    },
    'the device is full': () => { this.device.fail = 'write' },
    'the device cannot be read back': () => { this.device.fail = 'read back' },
    'the device is well': () => {
      this.device.fail = 'no'
      this.words.save()
    },
    restart: () => this.restart(),
  }

  go(steps: readonly string[]): void {
    for (const [at, step] of steps.entries()) {
      try {
        this.steps[step]()
        this.check()
      } catch (error) {
        throw new Error(`${steps.slice(0, at + 1).join(', ')}: ${(error as Error).message}`)
      }
    }
  }

  private on(kinds: readonly string[], step: (word: BotWord) => void, at = 0): void {
    const word = this.words.all().filter(({ state }) => kinds.includes(state.kind)).at(at)
    if (word) step(word)
  }

  private writtenIn(by: string): BotWord | undefined {
    return this.words.all().find(({ state }) => state.kind === 'draft' && state.by === by)
  }

  private textsOf(word: BotWord | undefined): Text[] {
    return linesOf(word).map((each) => this.texts.get(each)!)
  }

  private type(at: number, isWithPicture = false): void {
    const pane = this.panes[at]
    const here = this.writtenIn(pane.by)
    const was = here ? this.words.draftOf(here) : { text: '', attachments: [] }
    for (const each of this.textsOf(here)) each.isWithoutPicture = false
    // A picture that is added takes the place of one that was lost.
    const lost = isWithPicture ? this.textsOf(here).find(isLacking) : undefined
    if (lost) lost.isPictureLost = false
    const added = `t${this.texts.size + 1}!`
    this.texts.set(added, { chat: CHATS[pane.chat].id, given: 0, allowed: 1, mayBeAllowed: false, isOver: false, wasSaved: false,
      hasPicture: isWithPicture && !lost, isPictureLost: false, isWithoutPicture: false })
    this.words.write(pane.by, CHATS[pane.chat], {
      text: [was.text, added].filter(Boolean).join('\n'), attachments: [...was.attachments, ...(isWithPicture ? [PICTURE] : [])],
    }, { id: 'bot-1', createdAt: '2026-01-05' })
  }

  private prepare(word: BotWord): void {
    const isGiven = this.words.prepare(word.id, this.run)
    if (isGiven && this.textsOf(word).some(isLacking)) throw new Error('goes out without its pictures')
    if (!isGiven && word.state.kind === 'waiting') this.expectHeld(word.chat.id, word.id)
  }

  private hand(word: BotWord): void {
    if (!this.words.hand(word.id, this.run)) {
      if (this.words.find(word.id)?.state.kind !== 'preparing') this.expectHeld(word.chat.id)
      return
    }
    this.handed += 1
    for (const each of this.textsOf(word)) each.given += 1
    if (!this.device.words.some(({ id, state }) => id === word.id && state.kind === 'handed')) throw new Error('given before it was saved')
  }

  private end(word: BotWord): void {
    for (const each of this.textsOf(word)) each.isOver = true
  }

  private allow(word: BotWord): void {
    for (const each of this.textsOf(word)) each.allowed += 1
  }

  private chooseAgain(id: string | undefined): void {
    for (const each of this.textsOf(this.words.all().find((word) => word.id === id))) each.isWithoutPicture = false
  }

  private expectHeld(chatId: string, id?: string): void {
    const next = this.words.all().find((word) =>
      word.chat.id === chatId && (!id || word.id === id) && word.state.kind === 'waiting' && word.state.by !== undefined)
    if (next) throw new Error('still goes out by itself')
  }

  private restart(): void {
    const { fail } = this.device
    const { isSaved } = this.words
    this.device.fail = 'no'
    this.words = new BotWords(this.device)
    this.panes = [0, 1].map(() => ({ by: this.words.enter(), chat: 0 }))
    this.run = this.words.enter()
    const there = this.words.all()
    for (const word of there) {
      const { state } = word
      if (('by' in state && state.by !== undefined) || state.kind === 'preparing' || state.kind === 'handed') throw new Error('goes on by itself after a restart')
      for (const each of this.textsOf(word)) {
        if (each.isOver && isSaved) throw new Error('is over, and came back')
        // What this device did not take is as it was before.
        if (!isSaved) Object.assign(each, { isOver: false, chat: word.chat.id, isWithoutPicture: word.withoutImages === true })
        if (state.kind === 'unconfirmed') each.allowed = each.given
        else if (each.mayBeAllowed && !isSaved) each.allowed += 1
        each.mayBeAllowed = false
        each.isPictureLost = each.hasPicture
      }
    }
    for (const [value, each] of this.texts) {
      if (there.some((word) => linesOf(word).includes(value))) continue
      if (!each.isOver && (isSaved || each.wasSaved)) throw new Error(`${value} is lost by a restart`)
      each.isOver = true
    }
    this.device.fail = fail
  }

  private check(): void {
    const all = this.words.all()
    for (const [value, { isOver, given, allowed, chat }] of this.texts) {
      const at = all.flatMap((word) => linesOf(word).flatMap((each) => (each === value ? [word] : [])))
      if (at.length !== (isOver ? 0 : 1)) throw new Error(`${value} is there ${at.length} times`)
      if (given > allowed) throw new Error(`${value} is given ${given} times`)
      if (isOver) continue
      const [word] = at
      // It goes again only when the person says so again.
      if (word.state.kind === 'unconfirmed') this.texts.get(value)!.allowed = given
      if (word.chat.id !== chat) throw new Error(`${value} is in another chat`)
      if (given > 0 && given === allowed && word.state.kind !== 'handed' && word.state.kind !== 'unconfirmed') throw new Error(`${value} looks as if it was not sent`)
      if (placeOf(word, () => false).at === 'nowhere') throw new Error(`${value} is not shown`)
    }
    for (const word of all) {
      if (this.words.lacksPictures(word) !== this.textsOf(word).some(isLacking)) throw new Error(`${word.text} says the wrong thing of its pictures`)
    }
    const inputs = all.flatMap((word) => { const place = placeOf(word, () => true); return place.at === 'input' ? [place.by] : [] })
    if (new Set(inputs).size !== inputs.length) throw new Error('two messages in one input')
    // One that is edited goes before what is written there, and has the place of that.
    let begun = 0
    for (const word of all) {
      const next = linesOf(word).map((each) => Number.parseInt(each.slice(1))).filter((each) => each >= begun)
      if (!next.length) throw new Error('not in the order they were written')
      begun = Math.min(...next)
    }
    const saved = this.device.words
    if (!saved.some((each) => JSON.stringify(each) === JSON.stringify(STRANGE))) throw new Error('the strange one is gone')
    const onDevice = saved.filter(isBotWord).flatMap(linesOf)
    if (new Set(onDevice).size !== onDevice.length) throw new Error('this device has one twice')
    for (const [value, each] of this.texts) each.wasSaved ||= onDevice.includes(value)
    if (this.words.isSaved && all.flatMap(linesOf).some((value) => !onDevice.includes(value))) throw new Error('said to be saved, and is not')
  }
}

const linesOf = (word: BotWord | undefined): string[] => (word?.text ?? '').split('\n').filter(Boolean)
const isLacking = ({ hasPicture, isPictureLost, isWithoutPicture }: Text): boolean => hasPicture && isPictureLost && !isWithoutPicture
