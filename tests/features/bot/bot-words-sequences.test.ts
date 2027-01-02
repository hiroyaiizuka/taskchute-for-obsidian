import * as store from '@/features/bot/BotWords'
import { Life } from './botWords/life'

/** More of them: BOT_WORDS_STEPS (one more is about 24 times as many), BOT_WORDS_ORDERS and BOT_WORDS_SEED. */
const LENGTH = Number(process.env['BOT_WORDS_STEPS'] ?? 2)
const ORDERS = Number(process.env['BOT_WORDS_ORDERS'] ?? 500)
const SEED = Number(process.env['BOT_WORDS_SEED'] ?? 1)
const room: { BOT_WORDS_LIMIT: number } = store
const STEPS = Object.keys(new Life().steps)
const BEGINNINGS: readonly (readonly string[])[] = [
  [],
  ['type', 'send', 'type', 'send', 'type'],
  ['type with a picture', 'send', 'type', 'restart'],
  ['type', 'type in the second pane', 'prepare', 'hand'],
  ['type', 'prepare', 'type', 'the device is full'],
  ['type', 'send', 'type', 'send', 'the pane closes', 'the device cannot be read back'],
]

/** The last one has room for about three messages. */
describe.each([['enough room', store.BOT_WORDS_LIMIT], ['little room', 800]])('on a device with %s', (_what, limit) => {
  let handed = 0
  const live = (steps: readonly string[]): void => {
    const life = new Life()
    life.go(steps)
    handed += life.handed
  }
  beforeEach(() => {
    handed = 0
    jest.replaceProperty(room, 'BOT_WORDS_LIMIT', limit)
  })
  afterEach(() => {
    jest.restoreAllMocks()
  })

  test.each(BEGINNINGS.map((beginning) => [beginning.join(', ') || 'nothing', beginning] as const))('every order of the next steps after: %s', (_name, beginning) => {
    let count = 0
    const from = (steps: readonly string[], left: number): void => {
      if (left) return STEPS.forEach((step) => from([...steps, step], left - 1))
      live(steps)
      count += 1
    }
    from(beginning, LENGTH)
    expect(count).toBe(STEPS.length ** LENGTH)
  })

  test('long orders', () => {
    let seed = SEED
    const next = (): string => STEPS[(seed = (seed * 48271) % 2147483647) % STEPS.length]
    for (let i = 0; i < ORDERS; i += 1) live(Array.from({ length: 40 }, next))
    expect(handed).toBeGreaterThan(ORDERS / 20)
  })
})
