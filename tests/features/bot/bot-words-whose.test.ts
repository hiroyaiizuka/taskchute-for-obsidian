/** Which Bot a message is of, when it was written before the notes of the Bots were read, and what becomes of that Bot later. */
import type { App } from 'obsidian'
import { botChatWords } from '@/features/bot/botChatWords'
import { botDrafts, botWords, knowBots, stopBotDrafts } from '@/features/bot/BotDrafts'
import { BOT_WORDS_STORAGE_KEY } from '@/features/bot/BotWords'
import type { BotWord, KnownBot } from '@/features/bot/botWord'
import { nobodysWords } from './botWords/nobodys'

const ROOM = 'Bots/Coach'
const at = (day: number): number => Date.parse(`2026-01-${String(day).padStart(2, '0')}T00:00:00.000Z`)
const bot = (id: string, day: number, room = ROOM): KnownBot => ({ id, room, createdAt: new Date(at(day)).toISOString() })
const COACH = bot('bot-1', 5)
const NEXT = { id: 'next', host: 'claude' } as const
const clone = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null))

/** One start of Obsidian after the other, on one device. */
let device: Map<string, unknown>
let isFull = false
let app: App | undefined
function start(): App {
  if (app) stopBotDrafts(app)
  app = {
    loadLocalStorage: (key: string) => clone(device.get(key)),
    saveLocalStorage: (key: string, value: unknown) => {
      if (isFull) throw new Error('No room')
      device.set(key, clone(value))
    },
  } as unknown as App
  return app
}
beforeEach(() => {
  jest.useFakeTimers()
  device = new Map()
  isFull = false
  start()
})
afterEach(() => {
  stopBotDrafts(app!)
  app = undefined
  jest.useRealTimers()
})

/** Written on the right, in a chat that began then. */
function write(day: number | undefined): void {
  botChatWords(app!, () => ({ id: 'chat', host: 'claude' }), () => ({ room: ROOM, at: day === undefined ? undefined : at(day) })).take({ text: 'Words', attachments: [] }, false)
}
/** The person presses + at this Bot, where no other chat is open. */
function takenBy(each: KnownBot): string[] {
  const drafts = botDrafts(app!, each)
  drafts.takeClosed(NEXT, () => true)
  return drafts.waiting(NEXT.id).map(({ draft }) => draft.text)
}
const kept = (): BotWord[] => (device.get(BOT_WORDS_STORAGE_KEY) as { words: BotWord[] } | null)?.words ?? []
const nobodys = (...bots: KnownBot[]): number => nobodysWords((key) => device.get(key), bots).length

test('it is written before the notes were read: it is of its Bot once they are, and then wherever that Bot goes', () => {
  write(6)
  expect(kept()).toEqual([expect.objectContaining({ bot: { room: ROOM, at: at(6) } })])
  expect(takenBy(COACH)).toEqual([])
  knowBots(start(), [bot('bot-2', 1, 'Bots/Other'), COACH])
  expect(kept()).toEqual([expect.objectContaining({ bot: { id: 'bot-1', createdAt: COACH.createdAt } })])
  const renamed = { ...COACH, room: 'Bots/New name' }
  knowBots(start(), [renamed, bot('bot-3', 1)])
  expect(takenBy(bot('bot-3', 1))).toEqual([])
  expect(takenBy(renamed)).toEqual(['Words'])
})

test.each<[string, number | undefined, KnownBot[]]>([
  ['no Bot has the folder', 6, [bot('bot-2', 1, 'Bots/Other')]],
  ['the Bot in the folder was made after that', 4, [COACH]],
  ['two Bots fit', 6, [COACH, bot('bot-2', 5)]],
  ['nobody knows when the chat began', undefined, [COACH]],
  ['the time of the chat is broken', Number.NaN, [COACH]],
  ['the time of the Bot is broken', 6, [{ ...COACH, createdAt: '' }]],
])('%s: it is nobody\'s, no Bot takes it, and it stays', (_, day, bots) => {
  write(day)
  for (let again = 0; again < 2; again += 1) {
    knowBots(start(), bots)
    for (const each of bots) {
      expect(takenBy(each)).toEqual([])
      const drafts = botDrafts(app!, each)
      expect(drafts.show(drafts.enter(), { id: 'chat', host: 'claude' })).toBeUndefined()
    }
    expect(botWords(app!).all().map(({ text }) => text)).toEqual(['Words'])
    expect(nobodys(...bots)).toBe(1)
  }
})

test('the clock went back, and the Bot was made again in the same folder: the new one does not get what was written to the old one', () => {
  knowBots(app!, [COACH])
  write(6)
  // By its folder and its time it would fit.
  const again = bot('bot-9', 2)
  knowBots(start(), [again])
  expect(takenBy(again)).toEqual([])
  expect(nobodys(again)).toBe(1)
  // The same number as well, as when its note came back from a copy.
  const copied = { ...again, id: COACH.id }
  knowBots(start(), [copied])
  expect(takenBy(copied)).toEqual([])
  expect(nobodys(copied)).toBe(1)
})

test('the clock went back after the Bot was made: what is written then is kept, and nobody takes it', () => {
  knowBots(app!, [COACH])
  write(3)
  expect(takenBy(COACH)).toEqual([])
  expect(botWords(app!).all()).toHaveLength(1)
})

describe('Obsidian is gone in the middle of a new name', () => {
  const renamed = { ...COACH, room: 'Bots/New name' }
  const other = bot('bot-9', 7)

  test.each([true, false])('the Bot was known when it was written (%s): it is not lost, and not with the Bot that has the old name now', (isKnown) => {
    if (isKnown) knowBots(app!, [COACH])
    write(6)
    knowBots(start(), [renamed, other])
    expect(takenBy(other)).toEqual([])
    expect(takenBy(renamed)).toEqual(isKnown ? ['Words'] : [])
    expect(botWords(app!).all()).toHaveLength(1)
    expect(nobodys(renamed, other)).toBe(isKnown ? 0 : 1)
  })

  test('there is no room to write down whose it is: it is as it was, and is written down the next time', () => {
    write(6)
    start()
    isFull = true
    knowBots(app!, [COACH])
    expect(kept()).toEqual([expect.objectContaining({ text: 'Words', bot: { room: ROOM, at: at(6) } })])
    // On screen it is its Bot's already.
    expect(botWords(app!).all()).toEqual([expect.objectContaining({ bot: { id: 'bot-1', createdAt: COACH.createdAt } })])
    isFull = false
    knowBots(start(), [COACH])
    expect(takenBy(COACH)).toEqual(['Words'])
  })

  test('there is no room, and the Bot has another name after that: it is kept, and no other Bot has it', () => {
    write(6)
    start()
    isFull = true
    knowBots(app!, [COACH])
    knowBots(app!, [renamed])
    isFull = false
    knowBots(start(), [renamed, other])
    expect(takenBy(other)).toEqual([])
    expect(kept().map(({ text }) => text)).toEqual(['Words'])
  })
})

test('only the person takes what is nobody\'s into an input, and it is of that Bot from then on', () => {
  write(undefined)
  knowBots(app!, [COACH])
  const drafts = botDrafts(app!, COACH)
  botWords(app!).hold('chat')
  const [{ id }] = botWords(app!).all()
  expect(drafts.owns(id)).toBe(false)
  const input = drafts.enter()
  expect(drafts.edit(id, input)?.text).toBe('Words')
  expect(drafts.owns(id)).toBe(true)
  drafts.leave(input)
  expect(drafts.get('chat')?.text).toBe('Words')
})

test('what is half written in one chat by two owners: a Bot takes only its own into the input', () => {
  knowBots(app!, [COACH])
  const words = botWords(app!)
  for (const [text, owner] of [['Of nobody', { room: ROOM }], ['Of the Bot', { id: COACH.id, createdAt: COACH.createdAt }]] as const) {
    const input = words.enter()
    words.write(input, { id: 'chat', host: 'claude' }, { text, attachments: [] }, owner)
    words.leave(input)
  }
  const drafts = botDrafts(app!, COACH)
  expect(drafts.show(drafts.enter(), { id: 'chat', host: 'claude' })?.text).toBe('Of the Bot')
  expect(words.all().map(({ text }) => text)).toEqual(['Of nobody', 'Of the Bot'])
  drafts.flush()
  device.set('taskchute-plus.ai-chat-threads', { threads: [{ id: 'chat' }] })
  expect([nobodys(COACH), nobodys()]).toEqual([1, 2])
})
