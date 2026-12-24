/**
 * Reproduction only (branch ci/lev-repro-428map, not for a release): what becomes
 * of a message that waits ("Send later") in a chat with an AI. The real ChatView,
 * AiTaskManager and ChatConversation; only the agent's process is made up.
 *
 * Tests named "control" are what already works. The others say what a person
 * would expect, so a red one is a reproduction.
 */
import { World, type AgentProcess, type Pane } from './chatTabs/chatTabsWorld'
import { fakeConversation } from './chat/fakeAcpClient'
import { ACTIONS } from './chatTabs/chatTabsActions'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatTabs/fakeObsidian')>('./chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeFitAddon }))

let world: World

beforeEach(() => {
  jest.useFakeTimers()
  world = new World()
  world.openPane()
})

afterEach(() => {
  while (world.panes.length > 0) world.closePane()
  world.manager?.dispose()
  jest.useRealTimers()
})

const pane = (): Pane => {
  if (!world.pane) throw new Error('No pane')
  return world.pane
}
const agent = (): AgentProcess => world.processes[world.processes.length - 1]
/** Every message any agent process got, in order. */
const sent = (): string[] => world.processes.flatMap((process) => process.sent)
const waiting = (): string[] => Array.from(pane().el.querySelectorAll('.ai-chat__queued-text'), (el) => el.textContent ?? '')

async function say(text: string): Promise<void> {
  const { input } = pane()
  if (!input) throw new Error(`No box to write in, but ${pane().shown}`)
  input.value = text
  input.dispatchEvent(new Event('input'))
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  await world.pass(500)
}

async function press(name: string): Promise<void> {
  const button = Array.from(pane().el.querySelectorAll<HTMLElement>('.ai-chat__queue button')).find((each) => each.textContent === name || each.getAttribute('aria-label') === name)
  if (!button) throw new Error(`No "${name}" beside the waiting messages`)
  button.click()
  await world.pass(500)
}

/** The square in the chat, which stops the reply and not the chat. */
async function stopReply(): Promise<void> {
  pane().find('.ai-chat__send')?.click()
  await world.pass(500)
}

/** What the ■ of the task's row ends with: the run is stopped. */
async function stopRun(): Promise<void> {
  const run = world.manager?.getRuns().find(({ status }) => status === 'running')
  if (!run) throw new Error('Nothing runs')
  world.manager?.stopRun(run.id)
  await world.pass(500)
}

async function reply(): Promise<void> {
  agent().reply()
  await world.pass(500)
}

/** A chat whose AI works on "one", with these waiting. */
async function working(...texts: string[]): Promise<void> {
  await world.pass(500)
  ACTIONS.new(world, pane())
  await world.pass(500)
  await say('one')
  for (const text of texts) await say(text)
  expect(sent()).toEqual(['one'])
  expect(waiting()).toEqual(texts)
}

describe('2. a message waits, and the run is stopped from its row (■)', () => {
  test('control: with nothing waiting, the next message goes out in the same conversation', async () => {
    await working()
    await stopRun()
    await say('two')
    expect(sent()).toEqual(['one', 'two'])
  })

  test('control: the waiting message is still on screen after ■', async () => {
    await working('waits')
    await stopRun()
    expect(waiting()).toEqual(['waits'])
    expect(sent()).toEqual(['one'])
  })

  test('the waiting message is still there after another one is sent', async () => {
    await working('waits')
    await stopRun()
    await say('two')
    await reply()
    // Either is fine for the person: it waits on screen, or it was sent.
    expect([...waiting(), ...sent()]).toContain('waits')
  })

  test('the same for three that wait', async () => {
    await working('waits 1', 'waits 2', 'waits 3')
    await stopRun()
    await say('two')
    await reply()
    expect([...waiting(), ...sent()]).toEqual(expect.arrayContaining(['waits 1', 'waits 2', 'waits 3']))
  })
})

describe('3. a message waits, and the reply is stopped in the chat (Stop)', () => {
  test('control: it does not go out by itself, however long one waits', async () => {
    await working('waits')
    await stopReply()
    await world.pass(60_000)
    expect(sent()).toEqual(['one'])
    expect(waiting()).toEqual(['waits'])
  })

  test('control: "Send now" sends it', async () => {
    await working('waits')
    await stopReply()
    await press('Send now')
    expect(sent()).toEqual(['one', 'waits'])
  })

  test('control: "Remove" takes it away for good', async () => {
    await working('waits')
    await stopReply()
    await press('Remove')
    await say('two')
    await reply()
    expect(sent()).toEqual(['one', 'two'])
  })

  test('it still waits after another message was sent and answered', async () => {
    await working('waits')
    await stopReply()
    await say('two')
    expect(sent()).toEqual(['one', 'two'])
    expect(waiting()).toEqual(['waits'])
    await reply()
    expect({ sent: sent(), waiting: waiting() }).toEqual({ sent: ['one', 'two'], waiting: ['waits'] })
  })

  test('of two that wait, "Send now" sends one and the other still waits', async () => {
    await working('waits 1', 'waits 2')
    await stopReply()
    await press('Send now')
    expect(sent()).toEqual(['one', 'waits 1'])
    await reply()
    expect({ sent: sent(), waiting: waiting() }).toEqual({ sent: ['one', 'waits 1'], waiting: ['waits 2'] })
  })

  test('it still waits after the AI ended by itself and "Continue" was pressed', async () => {
    await working('waits')
    await stopReply()
    agent().die()
    await world.pass(500)
    ACTIONS['card:go on'](world, pane())
    await world.pass(500)
    expect({ sent: sent(), waiting: waiting() }).toEqual({ sent: ['one'], waiting: ['waits'] })
  })
})

describe('3. orders within one moment', () => {
  const flush = async (): Promise<void> => {
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
  }
  const text = (value: string) => ({ text: value, attachments: [] })
  const prompts = ({ prompts: all }: { prompts: unknown[][] }): string[] => all.map(([block]) => (block as { text: string }).text)

  test('the reply was over when Stop was pressed, and the agent says so', async () => {
    const { chat, clients } = fakeConversation()
    chat.start(text('one'))
    await flush()
    chat.send(text('waits'))
    clients[0].cancelTurn = () => clients[0].finish('end_turn')
    chat.stopReply()
    await flush()
    expect(prompts(clients[0])).toEqual(['one'])
  })

  test('Send now, then Stop before the agent took it', async () => {
    const { chat, clients } = fakeConversation()
    chat.start(text('one'))
    await flush()
    chat.send(text('waits'))
    let answer!: (taken: boolean) => void
    clients[0].steering = () => new Promise((resolve) => (answer = resolve))
    const asked = chat.sendNow(chat.queue[0].id)
    await flush()
    chat.stopReply()
    await flush()
    answer(false)
    await asked
    await flush()
    expect(prompts(clients[0])).toEqual(['one'])
  })
})
