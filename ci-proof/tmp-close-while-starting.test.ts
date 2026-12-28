/**
 * B. The window is closed before the AI has the first message, and opened again
 * (LEV-763), with what AiTaskManager really saves and restores. Temporary, on
 * ci/lev-763-waiting-texts only; it runs on the version with the change and on
 * the one before it, with the same expectations unless a line says otherwise.
 * Whether a real AI knows a conversation in which nothing was said is not seen
 * here: both answers are made up.
 */
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import { AgentProcess } from '../chatTabs/chatTabsWorld'
import { Chat, HAS_STOP, note, stall, type Step } from './waitingTexts'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('../chatTabs/fakeObsidian')>('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('../chatTabs/fakeShells')>('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('../chatTabs/fakeShells')>('../chatTabs/fakeShells').FakeFitAddon }))

type Resume = (this: AgentProcess, id: string) => Promise<{ replayed: boolean }>

let chat: Chat
let heal: () => void
/** The conversations an AI was asked to open again, by id. */
let asked: string[]
let isRefused: boolean

beforeEach(() => {
  jest.useFakeTimers()
  chat = new Chat()
  asked = []
  isRefused = false
  const resume = Object.getOwnPropertyDescriptor(AgentProcess.prototype, 'resumeSession')?.value as Resume
  jest.spyOn(AgentProcess.prototype, 'resumeSession').mockImplementation(async function (this: AgentProcess, id: string) {
    asked.push(id)
    if (isRefused) throw new AcpRequestError(-32602, 'No such conversation')
    return resume.call(this, id)
  })
})

afterEach(() => {
  chat.end()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const SETTINGS: Step = 'after the id, while the model is set'

/** "before" waits, and with Stop also "after"; "half" is only written. */
async function leave(how: 'typed' | 'started with it', step: Step, withStop: boolean): Promise<void> {
  heal = stall(step)
  await chat.start(how)
  await chat.say('before')
  if (withStop) {
    await chat.stop()
    await chat.say('after')
  }
  chat.write('half')
  await chat.world.pass(500)
  const { got, waits, box } = chat.see('before closing')
  expect({ got, box }).toEqual({ got: [], box: 'half' })
  expect(waits.map((each) => each.split(': ')[1])).toEqual([...(how === 'typed' ? ['first'] : []), 'before', ...(withStop ? ['after'] : [])])
  expect(chat.runs.map(({ sessionId }) => sessionId !== undefined)).toEqual([step === SETTINGS])
}

/** Closed as it is runs on both versions; Stop before it needs the change. */
const AS_IT_IS: [string, boolean] = ['as it is', false]
const AFTER_STOP: [string, boolean] = ['after Stop and one more message', true]
const WAYS = HAS_STOP ? [AS_IT_IS, AFTER_STOP] : [AS_IT_IS]

test('whether there is Stop while the AI starts', async () => {
  heal = stall(SETTINGS)
  await chat.start('started with it')
  note('the button', { button: chat.button, hasStop: HAS_STOP })
  expect(chat.button).toBe(HAS_STOP ? 'Stop' : 'Send')
})

describe.each(WAYS)('closed %s', (_way, withStop) => {
  test('it has its id, and the AI takes the conversation: Continue sends that word, and not the first message', async () => {
    await leave('started with it', SETTINGS, withStop)
    expect(await chat.reopen()).toBe(true)
    expect(chat.see('opened again')).toEqual({ got: [], said: ['first'], waits: [], box: '', card: true })
    expect(chat.runs.map(({ status, sessionId }) => [status, sessionId])).toEqual([['interrupted', 'new-1']])

    heal()
    await chat.does('card:go on')
    await chat.reply(4)
    const seen = chat.see('Continue, and all replies')
    note('asked to open again', asked)
    expect(asked).toEqual(['new-1'])
    expect(seen).toEqual({ got: ['Continue'], said: ['Continue'], waits: [], box: '', card: false })
  })

  test('it has its id, and the AI refuses the conversation: nothing is sent, also when Continue is pressed again', async () => {
    await leave('started with it', SETTINGS, withStop)
    expect(await chat.reopen()).toBe(true)
    heal()
    isRefused = true
    await chat.does('card:go on')
    const seen = chat.see('Continue')
    await chat.does('card:go on')
    const again = chat.see('Continue again')
    note('asked to open again', asked)
    expect(seen).toEqual({ got: [], said: [], waits: ['Send later: Continue'], box: '', card: true })
    expect(again).toEqual(seen)
    expect(asked).toEqual(['new-1', 'new-1'])
  })

  test('no task and no id yet, started with its first message: Continue sends nothing', async () => {
    await leave('started with it', 'before the id', withStop)
    expect(await chat.reopen()).toBe(true)
    expect(chat.see('opened again')).toEqual({ got: [], said: ['first'], waits: [], box: '', card: true })
    heal()
    await chat.does('card:go on')
    // The version before puts the word in the box.
    expect(chat.see('Continue')).toEqual({ got: [], said: ['first'], waits: [], box: HAS_STOP ? '' : 'Continue', card: true })
    expect(chat.runs.map(({ status }) => status)).toEqual(['interrupted'])
  })

  test('no task and no id yet, its first message typed while the AI started: nothing of it is there', async () => {
    await leave('typed', 'before the id', withStop)
    const isThere = await chat.reopen()
    const seen = chat.see(`opened again, in the list: ${isThere}`)
    expect(seen).toEqual({ got: [], said: [], waits: [], box: '', card: false })
  })
})

test('to compare, the AI has the first message and works when the window is closed', async () => {
  await chat.start('started with it')
  await chat.say('before')
  chat.write('half')
  await chat.world.pass(500)
  expect(chat.see('before closing')).toMatchObject({ got: ['first'], waits: ['Send later: before'], box: 'half' })
  expect(await chat.reopen()).toBe(true)
  expect(chat.see('opened again')).toEqual({ got: ['first'], said: ['first'], waits: [], box: '', card: true })
  await chat.does('card:go on')
  await chat.reply(4)
  const all = ['first', 'Continue']
  expect(chat.see('Continue, and all replies')).toEqual({ got: all, said: all, waits: [], box: '', card: false })
})
