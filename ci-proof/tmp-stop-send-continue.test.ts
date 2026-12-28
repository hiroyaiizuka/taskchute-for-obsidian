/**
 * A. Stop while the AI starts, then a message, then "Continue" (LEV-763): who
 * sent what, when each goes to the AI, and what stays. Temporary, on
 * ci/lev-763-waiting-texts only. "before" was sent before Stop, "after" after
 * it, and "half" is only written.
 */
import { Chat, stall, type Step } from './waitingTexts'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('../chatTabs/fakeObsidian')>('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('../chatTabs/fakeShells')>('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('../chatTabs/fakeShells')>('../chatTabs/fakeShells').FakeFitAddon }))

let chat: Chat
let heal: () => void

beforeEach(() => {
  jest.useFakeTimers()
  chat = new Chat()
})

afterEach(() => {
  chat.end()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const KINDS: [string, 'typed' | 'started with it', Step][] = [
  ['a new chat, its first message typed while the AI starts, no id yet', 'typed', 'before the id'],
  ['a chat started with its first message, which has its id', 'started with it', 'after the id, while the model is set'],
]

describe.each(KINDS)('%s', (_kind, how, step) => {
  /** Where the first message is before the AI has it: one that was typed waits as well. */
  const said = how === 'typed' ? [] : ['first']
  const first = how === 'typed' ? ['Send later: first'] : []

  beforeEach(async () => {
    heal = stall(step)
    await chat.start(how)
    await chat.say('before')
    expect(chat.see('before Stop')).toEqual({ got: [], said, waits: [...first, 'Send later: before'], box: '', card: false })
    await chat.stop()
    expect(chat.see('Stop')).toEqual({ got: [], said, waits: [...first, 'Not sent: before'], box: '', card: true })
  })

  test('Stop, a message is sent, another is half written, Continue, replies, Send now', async () => {
    await chat.say('after')
    chat.write('half')
    await chat.world.pass(500)
    const waits = [...first, 'Not sent: before', 'Send later: after']
    expect(chat.see('sent after Stop, and half written')).toEqual({ got: [], said, waits, box: 'half', card: true })

    heal()
    await chat.does('card:go on')
    const working = { got: ['first'], said: ['first'], waits: ['Not sent: before', 'Send later: after'], box: 'half', card: false }
    expect(chat.see('Continue, before the first reply')).toEqual(working)

    await chat.reply()
    const answered = { got: ['first', 'after'], said: ['first', 'after'], waits: ['Not sent: before'], box: 'half', card: false }
    expect(chat.see('the first reply')).toEqual(answered)
    await chat.reply(3)
    expect(chat.see('all replies')).toEqual(answered)

    await chat.sendNow()
    await chat.reply(3)
    const all = ['first', 'after', 'before']
    expect(chat.see('Send now, and all replies')).toEqual({ got: all, said: all, waits: [], box: 'half', card: false })
  })

  test('Stop, a message is only written, Continue, replies', async () => {
    chat.write('half')
    heal()
    await chat.does('card:go on')
    await chat.reply(4)
    expect(chat.see('all replies')).toEqual({ got: ['first'], said: ['first'], waits: ['Not sent: before'], box: 'half', card: false })
  })

  test('Stop, two messages are sent, Continue: one after each reply', async () => {
    await chat.say('after 1')
    await chat.say('after 2')
    heal()
    await chat.does('card:go on')
    expect(chat.see('Continue, before the first reply').got).toEqual(['first'])
    await chat.reply()
    expect(chat.see('the first reply')).toMatchObject({ got: ['first', 'after 1'], waits: ['Not sent: before', 'Send later: after 2'] })
    await chat.reply()
    expect(chat.see('the second reply')).toMatchObject({ got: ['first', 'after 1', 'after 2'], waits: ['Not sent: before'] })
    await chat.reply(2)
    expect(chat.see('all replies')).toMatchObject({ got: ['first', 'after 1', 'after 2'], waits: ['Not sent: before'] })
  })

  test('Stop, a message is sent, Continue, Stop again while it still starts: the message waited before that Stop, and stays', async () => {
    await chat.say('after')
    await chat.does('card:go on')
    await chat.stop()
    expect(chat.see('Stop again')).toMatchObject({ got: [], waits: [...first, 'Not sent: before', 'Not sent: after'] })
    heal()
    await chat.does('card:go on')
    await chat.reply(4)
    const waits = ['Not sent: before', 'Not sent: after']
    expect(chat.see('all replies')).toEqual({ got: ['first'], said: ['first'], waits, box: '', card: false })
  })
})
