/**
 * What becomes of the messages that wait in a chat when its AI is stopped
 * (LEV-733): with Stop, which ends the reply, or with ■ of the task's row, which
 * ends the run. The real ChatView, AiTaskManager and ChatConversation; the
 * orders within one moment are in chat-conversation.test.ts.
 */
import type { ChatAttachment } from '@/features/ai-task/chat/ChatTranscript'
import { ACTIONS } from '../chatTabs/chatTabsActions'
import { World, type AgentProcess, type Pane } from '../chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('../chatTabs/fakeObsidian')>('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('../chatTabs/fakeShells')>('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('../chatTabs/fakeShells')>('../chatTabs/fakeShells').FakeFitAddon }))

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
const texts = (selector: string): string[] => Array.from(pane().el.querySelectorAll(selector), (el) => el.textContent ?? '')
const waiting = (): string[] => texts('.ai-chat__queued-text')
const labels = (): string[] => texts('.ai-chat__queued-label')
/** Every message any process of the agent got, and what waits on screen. */
const now = (): { sent: string[]; waiting: string[] } => ({ sent: world.processes.flatMap(({ sent }) => sent), waiting: waiting() })

async function does(name: keyof typeof ACTIONS): Promise<void> {
  if (!ACTIONS[name](world, pane())) throw new Error(`Nothing to press for "${name}"`)
  await world.pass(500)
}

async function say(text: string): Promise<void> {
  const { input } = pane()
  if (!input) throw new Error(`No box to write in, but ${pane().shown}`)
  input.value = text
  await does('send')
}

const buttonOf = (name: string): HTMLElement | undefined =>
  Array.from(pane().el.querySelectorAll<HTMLElement>('.ai-chat__queue button')).find((each) => each.textContent === name || each.getAttribute('aria-label') === name)

async function press(name: string): Promise<void> {
  const button = buttonOf(name)
  if (!button) throw new Error(`No "${name}" beside the waiting messages`)
  button.click()
  await world.pass(500)
}

/** The square in the chat, which ends the reply and not the chat. */
async function stopReply(): Promise<void> {
  pane().find('.ai-chat__send')?.click()
  await world.pass(500)
}

/** What ■ of the task's row ends with: the run is stopped. */
async function stopRun(): Promise<void> {
  const run = world.manager?.getRuns().find(({ status }) => status === 'running')
  if (!run) throw new Error('Nothing runs')
  world.manager?.stopRun(run.id)
  await world.pass(500)
}

/** A chat whose AI works on "one", with these waiting. */
async function working(...waits: string[]): Promise<void> {
  await world.pass(500)
  await does('new')
  await say('one')
  for (const text of waits) await say(text)
  expect(now()).toEqual({ sent: ['one'], waiting: waits })
  expect(labels()).toEqual(waits.map(() => 'Send later'))
}

describe('after Stop, a message that waited', () => {
  test('still waits once another one was sent and answered', async () => {
    await working('waits')
    await stopReply()
    await say('two')
    await does('reply')
    expect(now()).toEqual({ sent: ['one', 'two'], waiting: ['waits'] })
    await press('Send now')
    expect(now()).toEqual({ sent: ['one', 'two', 'waits'], waiting: [] })
  })

  test('stays, while one written during the next reply goes out after it', async () => {
    await working('waits')
    await stopReply()
    await say('two')
    await say('three')
    await does('reply')
    expect(now()).toEqual({ sent: ['one', 'two', 'three'], waiting: ['waits'] })
    await does('reply')
    expect(now()).toEqual({ sent: ['one', 'two', 'three'], waiting: ['waits'] })
  })

  test('says that it is not sent, unlike one that goes out later', async () => {
    await working('waits')
    await stopReply()
    expect(labels()).toEqual(['Not sent'])
    await say('two')
    await say('three')
    expect(labels()).toEqual(['Not sent', 'Send later'])
  })

  test('still waits after the AI ended by itself and "Continue" was pressed', async () => {
    await working('waits')
    await stopReply()
    await does('agent ends')
    await does('card:go on')
    expect(now()).toEqual({ sent: ['one'], waiting: ['waits'] })
  })

  test('goes out with "Send now", and those behind it after the replies', async () => {
    await working('waits 1', 'waits 2')
    await stopReply()
    await press('Send now')
    expect(now()).toEqual({ sent: ['one', 'waits 1'], waiting: ['waits 2'] })
    expect(labels()).toEqual(['Send later'])
    await does('reply')
    expect(now()).toEqual({ sent: ['one', 'waits 1', 'waits 2'], waiting: [] })
  })
})

describe('after ■, the messages that waited', () => {
  test('are in the chat it goes on in, and only the new one is sent', async () => {
    await working('waits 1', 'waits 2')
    await stopRun()
    await say('two')
    expect(now()).toEqual({ sent: ['one', 'two'], waiting: ['waits 1', 'waits 2'] })
    expect(labels()).toEqual(['Not sent', 'Not sent'])
    await does('reply')
    expect(now()).toEqual({ sent: ['one', 'two'], waiting: ['waits 1', 'waits 2'] })
    await press('Send now')
    await does('reply')
    expect(now()).toEqual({ sent: ['one', 'two', 'waits 1', 'waits 2'], waiting: [] })
  })

  test('keep their pictures', async () => {
    await working()
    const picture: ChatAttachment = { kind: 'image', name: 'sketch.png', mimeType: 'image/png', data: 'AAAA' }
    const [run] = world.manager?.getRuns() ?? []
    world.manager?.getConversation(run.id)?.send({ text: 'waits', attachments: [picture] })
    await stopRun()
    await say('two')
    await does('reply')
    await press('Send now')
    expect(agent().prompts[1]).toEqual([{ type: 'text', text: 'waits' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }])
  })

  test.each<[string, () => Promise<void>]>([
    ['another chat was looked at', async () => {
      await stopRun()
      await does('row:a')
      await does('tab:0')
    }],
    ['it was stopped while another chat was on screen', async () => {
      await does('row:a')
      await stopRun()
      await does('tab:0')
    }],
    ['its tab was closed, and it was opened from the list', async () => {
      await stopRun()
      await does('x:0')
      pane().find('[data-session^="new-"] .ai-chat__row-self')?.click()
      await world.pass(500)
    }],
  ])('are still there when %s', async (_what, act) => {
    await working('waits')
    await act()
    expect(now()).toEqual({ sent: ['one'], waiting: ['waits'] })
    // No run is there to send it in.
    expect(buttonOf('Send now')).toBeUndefined()
    await say('two')
    await does('reply')
    expect(now()).toEqual({ sent: ['one', 'two'], waiting: ['waits'] })
    await press('Remove')
    expect(waiting()).toEqual([])
  })

  describe('while the chat is being started again', () => {
    beforeEach(async () => {
      await working('waits 1', 'waits 2')
      await stopRun()
      world.holding = 'send'
      await say('two')
      world.holding = null
      expect(now()).toEqual({ sent: ['one'], waiting: ['waits 1', 'waits 2'] })
    })

    test('stay when it does not start, and the new one is back in the box', async () => {
      await does('disk:no')
      expect(now()).toEqual({ sent: ['one'], waiting: ['waits 1', 'waits 2'] })
      expect(pane().input?.value).toBe('two')
      await does('send')
      expect(now()).toEqual({ sent: ['one', 'two'], waiting: ['waits 1', 'waits 2'] })
    })

    test('stay, and the new one is back in the box, when its run was stopped before it could be written to', async () => {
      const { manager } = world
      if (!manager) throw new Error('No manager')
      const resume = manager.resumeAgentSession.bind(manager)
      const stopped = jest.spyOn(manager, 'resumeAgentSession').mockImplementation(async (options) => {
        const record = await resume(options)
        manager.stopRun(record.id)
        return record
      })
      await does('disk')
      expect(now()).toEqual({ sent: ['one'], waiting: ['waits 1', 'waits 2'] })
      expect(pane().input?.value).toBe('two')
      stopped.mockRestore()
      await does('send')
      expect(now()).toEqual({ sent: ['one', 'two'], waiting: ['waits 1', 'waits 2'] })
    })

    test('are not brought back when they were taken out meanwhile', async () => {
      await press('Remove')
      await press('Edit')
      expect(pane().input?.value).toBe('waits 2')
      await does('disk')
      expect(now()).toEqual({ sent: ['one', 'two'], waiting: [] })
      expect(pane().input?.value).toBe('waits 2')
    })

    test.each(['disk', 'disk:no'] as const)('are in their own chat when another one is on screen by then (%s)', async (answer) => {
      await does('row:a')
      await does(answer)
      expect(waiting()).toEqual([])
      await does('tab:0')
      expect(now()).toEqual({ sent: answer === 'disk' ? ['one', 'two'] : ['one'], waiting: ['waits 1', 'waits 2'] })
      expect(pane().input?.value).toBe(answer === 'disk' ? '' : 'two')
    })
  })

  test('are there with the new one when ■ is pressed again before the AI is up', async () => {
    await working('waits')
    await stopRun()
    const { input } = pane()
    if (!input) throw new Error('No box to write in')
    input.value = 'two'
    ACTIONS.send(world, pane())
    // As soon as it runs, before the agent has the conversation.
    for (let turn = 0; turn < 200 && !world.manager?.getRuns().some(({ status }) => status === 'running'); turn += 1) await Promise.resolve()
    await stopRun()
    expect(now().sent).toEqual(['one'])
    expect([...waiting(), pane().input?.value].filter(Boolean)).toEqual(['waits', 'two'])
  })
})
