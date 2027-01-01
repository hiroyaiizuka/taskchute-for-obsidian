/**
 * What becomes of the messages that wait in a chat when its AI is stopped
 * (LEV-733): with Stop, which ends the reply, or with ■ of the task's row, which
 * ends the run. The real ChatView, AiTaskManager and ChatConversation; the
 * orders within one moment are in chat-conversation.test.ts.
 */
import { Notice } from 'obsidian'
import type { ChatAttachment } from '@/features/ai-task/chat/ChatTranscript'
import { ACTIONS } from '../chatTabs/chatTabsActions'
import { AgentProcess, World, type Pane } from '../chatTabs/chatTabsWorld'
import { selectChatKindFor, visitChatRow } from '../chatTabs/selectChatKind'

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
  jest.restoreAllMocks()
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

/** The agents open no conversation until what this returns is called. */
function holdOpening(what: 'newSession' | 'resumeSession'): () => void {
  let open!: () => void
  const isOpen = new Promise<void>((resolve) => (open = resolve))
  const real = AgentProcess.prototype[what] as (this: AgentProcess, id: string) => Promise<unknown>
  async function held(this: AgentProcess, id: string): Promise<unknown> {
    await isOpen
    return real.call(this, id)
  }
  const spy = jest.spyOn(AgentProcess.prototype, what as 'newSession').mockImplementation(held as () => Promise<string>)
  return () => {
    spy.mockRestore()
    open()
  }
}

/** Answers everything that is asked, so that whatever goes out by itself has gone. */
async function finish(): Promise<void> {
  await world.pass(500)
  for (let turn = 0; turn < 4; turn += 1) {
    ACTIONS.reply(world)
    await world.pass(500)
  }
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
    expect(now()).toEqual({ sent: ['one', 'two'], waiting: ['one', 'waits'] })
    await press('Send now')
    expect(now()).toEqual({ sent: ['one', 'two', 'waits'], waiting: ['one'] })
  })

  test('stays, while one written during the next reply goes out after it', async () => {
    await working('waits')
    await stopReply()
    await say('two')
    await say('three')
    await does('reply')
    expect(now()).toEqual({ sent: ['one', 'two', 'three'], waiting: ['one', 'waits'] })
    await does('reply')
    expect(now()).toEqual({ sent: ['one', 'two', 'three'], waiting: ['one', 'waits'] })
  })

  test('says that it is not sent, unlike one that goes out later', async () => {
    await working('waits')
    await stopReply()
    expect(labels()).toEqual(['Delivery unconfirmed', 'Not sent'])
    await say('two')
    await say('three')
    expect(labels()).toEqual(['Delivery unconfirmed', 'Not sent', 'Send later'])
  })

  test('still waits after the AI ended by itself and "Continue" was pressed', async () => {
    await working('waits')
    await stopReply()
    await does('agent ends')
    await does('card:go on')
    expect(now()).toEqual({ sent: ['one'], waiting: ['one', 'waits'] })
  })

  test('goes out with "Send now", and those behind it wait for their own', async () => {
    await working('waits 1', 'waits 2')
    await stopReply()
    await press('Send now')
    expect(now()).toEqual({ sent: ['one', 'waits 1'], waiting: ['one', 'waits 2'] })
    expect(labels()).toEqual(['Delivery unconfirmed', 'Not sent'])
    await does('reply')
    expect(now()).toEqual({ sent: ['one', 'waits 1'], waiting: ['one', 'waits 2'] })
    await press('Send now')
    expect(now()).toEqual({ sent: ['one', 'waits 1', 'waits 2'], waiting: ['one'] })
  })
})

function expectInterruptedSessionMark(): void {
  const button = pane().find('[data-kind="sessions"]')!
  expect(button.closest('.is-hidden,[hidden]')).toBeNull()
  expect(button.getAttribute('aria-pressed')).toBe('false')
  expect(button.querySelector('.ai-chat__kind-mark')?.textContent).toBe('!')
  expect(button.getAttribute('aria-label')).toBe('Sessions · Interrupted: 1')
}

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
    expect(now()).toEqual({ sent: ['one', 'two', 'waits 1'], waiting: ['waits 2'] })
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

  /** The row of its copy stands for the chat in the list. */
  const fromList = () => {
    const rows = Array.from(pane().el.querySelectorAll<HTMLElement>('.ai-chat__row'))
    const copy = rows.find(row => /Delivery unconfirmed|Not sent/.test(row.textContent ?? ''))
    expect(visitChatRow(copy)).toBe(true)
    copy!.querySelector<HTMLElement>('.ai-chat__row-self')!.click()
  }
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

  test('are read in its copy when its tab was closed, and it was opened from the list', async () => {
    await working('waits')
    await stopRun()
    await does('x:0')
    expectInterruptedSessionMark()
    fromList()
    await world.pass(500)
    expect(now()).toEqual({ sent: ['one'], waiting: ['one', 'waits'] })
    expect(labels()).toEqual(['Delivery unconfirmed', 'Not sent'])
  })

  test.each<[string, () => Promise<void>]>([
    ['its tab', () => does('tab:0')],
    ['the list', async () => {
      fromList()
      await world.pass(500)
    }],
  ])('are still there when it was left before its AI had opened it, and is opened from %s', async (_where, open) => {
    const openAgain = holdOpening('newSession')
    await world.pass(500)
    await does('new')
    await say('one')
    await say('waits')
    await does('row:a')
    openAgain()
    await world.pass(500)
    await stopRun()
    await open()
    expect(now()).toEqual({ sent: ['one'], waiting: ['waits'] })
    expect(pane().tabs).toHaveLength(2)
    await say('two')
    await finish()
    expect(now()).toEqual({ sent: ['one', 'two'], waiting: ['waits'] })
  })

  // The row stands for the chat, and leads to its tab as the row of the chat did.
  describe.each<[string, () => Promise<void>]>([
    ['another chat was looked at', async () => {
      await stopRun()
      await does('row:a')
    }],
    ['it was stopped while another chat was on screen', async () => {
      await does('row:a')
      await stopRun()
    }],
    ['another chat was begun', async () => {
      await stopRun()
      await does('new')
    }],
  ])('%s, and its row is pressed while its tab is open', (_what, act) => {
    const pressRow = async () => {
      fromList()
      await world.pass(500)
    }

    test('they are read in that tab, and each goes out once when it is sent', async () => {
      await working('waits 1', 'waits 2')
      await act()
      await pressRow()
      expect(now()).toEqual({ sent: ['one'], waiting: ['waits 1', 'waits 2'] })
      expect(pane().tabs).toHaveLength(2)
      await say('two')
      await finish()
      expect(now()).toEqual({ sent: ['one', 'two'], waiting: ['waits 1', 'waits 2'] })
      await press('Send now')
      await finish()
      expect(now()).toEqual({ sent: ['one', 'two', 'waits 1'], waiting: ['waits 2'] })
      await press('Send now')
      await finish()
      expect(now()).toEqual({ sent: ['one', 'two', 'waits 1', 'waits 2'], waiting: [] })
    })

    test('what is in the box of that tab stays there, and is not joined with them', async () => {
      await working('waits')
      pane().input!.value = 'half'
      pane().input!.dispatchEvent(new Event('input', { bubbles: true }))
      await world.pass(500)
      await act()
      // The copy is read beside the chat, whose own row is shown as well.
      await pressRow()
      expect(now()).toEqual({ sent: ['one'], waiting: ['one', 'waits'] })
      expect(pane().input?.value ?? '').toBe('')
      const shown = pane().find('[data-session^="new-"] .ai-chat__row-self')
      expect(shown?.closest('.ai-chat__list .is-hidden')).toBeNull()
      shown!.click()
      await world.pass(500)
      expect(pane().input?.value).toBe('half')
      expect(now()).toEqual({ sent: ['one'], waiting: ['waits'] })
      await does('send')
      await finish()
      expect(now()).toEqual({ sent: ['one', 'half'], waiting: ['waits'] })
      await press('Send now')
      await finish()
      expect(now()).toEqual({ sent: ['one', 'half', 'waits'], waiting: [] })
    })
  })

  describe('while the chat is being started again', () => {
    let opened: () => void
    beforeEach(async () => {
      await working('waits 1', 'waits 2')
      await stopRun()
      opened = holdOpening('resumeSession')
      world.holding = 'send'
      await say('two')
      world.holding = null
      expect(now()).toEqual({ sent: ['one'], waiting: ['waits 1', 'waits 2'] })
    })

    const box = (): string => pane().input?.value ?? ''
    const MOMENTS: Record<string, () => Promise<void>> = {
      'before it has started': async () => undefined,
      'once it has started, before its AI has opened it': () => does('disk'),
      'once it could not be started': () => does('disk:no'),
    }
    const ACTS: Record<string, () => Promise<void>> = {
      'goes to another chat and comes back': async () => {
        await does('row:a')
        await does('tab:0')
      },
      'closes its tab and opens it from the list': async () => {
        await does('x:0')
        if (world.confirm) await does('yes')
        const row = pane().find('[data-run] .ai-chat__row-self, [data-session^="new-"] .ai-chat__row-self')
        expect(row).toBeDefined()
        selectChatKindFor(row)
        expect(row!.closest('.is-hidden,[hidden]')).toBeNull()
        row!.click()
        await world.pass(500)
      },
      'takes the first one into the box': () => press('Edit'),
      'removes the first one': () => press('Remove'),
      'sends one more': async () => {
        if (box() === '') await say('three')
        else await does('send')
      },
    }
    const both = ['waits 1', 'waits 2']
    test.each<[keyof typeof MOMENTS, keyof typeof ACTS, ReturnType<typeof now> & { box: string }]>([
      ['before it has started', 'goes to another chat and comes back', { sent: ['one', 'two'], waiting: both, box: '' }],
      ['before it has started', 'closes its tab and opens it from the list', { sent: ['one'], waiting: ['one', ...both], box: 'two' }],
      ['before it has started', 'takes the first one into the box', { sent: ['one', 'two'], waiting: ['waits 2'], box: 'waits 1' }],
      ['before it has started', 'removes the first one', { sent: ['one', 'two'], waiting: ['waits 2'], box: '' }],
      ['before it has started', 'sends one more', { sent: ['one', 'two'], waiting: both, box: 'three' }],
      ['once it has started, before its AI has opened it', 'goes to another chat and comes back', { sent: ['one', 'two'], waiting: both, box: '' }],
      ['once it has started, before its AI has opened it', 'takes the first one into the box', { sent: ['one', 'two'], waiting: ['waits 2'], box: 'waits 1' }],
      ['once it has started, before its AI has opened it', 'removes the first one', { sent: ['one', 'two'], waiting: ['waits 2'], box: '' }],
      ['once it has started, before its AI has opened it', 'sends one more', { sent: ['one', 'two', 'three'], waiting: both, box: '' }],
      ['once it could not be started', 'goes to another chat and comes back', { sent: ['one'], waiting: both, box: 'two' }],
      ['once it could not be started', 'closes its tab and opens it from the list', { sent: ['one'], waiting: ['one', ...both], box: 'two' }],
      ['once it could not be started', 'takes the first one into the box', { sent: ['one'], waiting: ['waits 2'], box: 'waits 1\ntwo' }],
      ['once it could not be started', 'removes the first one', { sent: ['one'], waiting: ['waits 2'], box: 'two' }],
      ['once it could not be started', 'sends one more', { sent: ['one', 'two'], waiting: both, box: '' }],
    ])('%s, the person %s: none is lost, doubled or sent by itself', async (moment, act, expected) => {
      await MOMENTS[moment]()
      await ACTS[act]()
      if (world.waits.length > 0) await does('disk')
      opened()
      await finish()
      expect({ ...now(), box: box() }).toEqual(expected)
      if (act === 'closes its tab and opens it from the list') {
        expect(labels()).toEqual(['Delivery unconfirmed', 'Not sent', 'Not sent'])
        expect(pane().el.textContent).not.toContain('Not saved')
      }
    })

    // × may end the AI that has started: then what it did not get can also be in the box.
    test('once it has started, before its AI has opened it, the person closes its tab and opens it from the list: each is there once', async () => {
      await does('disk')
      await ACTS['closes its tab and opens it from the list']()
      opened()
      await finish()
      const { sent } = now()
      // The one that was stopped before its reply came may have arrived: that is said beside it, and it is not sent again.
      const rows = waiting().map((text, i) => [labels()[i], text])
      expect(rows.filter(([label]) => label === 'Delivery unconfirmed')).toEqual([['Delivery unconfirmed', 'one']])
      const left = rows.filter(([label]) => label === 'Not sent').map(([, text]) => text)
      expect([...sent, ...left, ...box().split('\n').filter(Boolean)].sort()).toEqual(['one', 'two', ...both])
      expect(sent).toEqual(['one'])
      expect(left).toEqual([...both, 'two'])
    })

    test('the new one is sent when the chat was pressed just before it started, and came up after', async () => {
      await does('row:a')
      world.holding = 'tab:0'
      await does('tab:0')
      world.holding = null
      expect(world.waits.map(({ what }) => what)).toEqual(['task start', 'file'])
      await does('disk')
      await does('disk')
      opened()
      await finish()
      expect(now()).toEqual({ sent: ['one', 'two'], waiting: both })
      expect(texts('.ai-chat__user-text')).toContain('two')
    })

    test('none is lost when the person comes back while its run is there and the message is not in it yet', async () => {
      const { manager } = world
      if (!manager) throw new Error('No manager')
      const resume = manager.resumeAgentSession.bind(manager)
      let answer!: () => void
      jest.spyOn(manager, 'resumeAgentSession').mockImplementation(async (options) => {
        const record = await resume(options)
        await new Promise<void>((resolve) => (answer = resolve))
        return record
      })
      await does('row:a')
      await does('disk')
      await does('tab:0')
      expect(waiting()).toEqual(both)
      answer()
      opened()
      await finish()
      expect(now()).toEqual({ sent: ['one', 'two'], waiting: both })
      expect(texts('.ai-chat__user-text')).toContain('two')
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
      expect({ ...now(), box: box() }).toEqual({ sent: ['one'], waiting: both, box: 'two' })
      stopped.mockRestore()
      opened()
      await does('send')
      expect(now()).toEqual({ sent: ['one', 'two'], waiting: both })
    })

    test.each(['disk', 'disk:no'] as const)('are in their own chat when another one is on screen by then (%s)', async (answer) => {
      await does('row:a')
      await does(answer)
      opened()
      await world.pass(500)
      expect(waiting()).toEqual([])
      await does('tab:0')
      const isStarted = answer === 'disk'
      expect({ ...now(), box: box() }).toEqual({ sent: isStarted ? ['one', 'two'] : ['one'], waiting: both, box: isStarted ? '' : 'two' })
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

describe('while the AI does not finish starting (LEV-763)', () => {
  let opened: () => void
  beforeEach(async () => {
    opened = holdOpening('newSession')
    await world.pass(500)
    await does('new')
  })

  const button = (): string => pane().find('.ai-chat__send')?.getAttribute('aria-label') ?? ''
  const card = (): string => pane().find('.ai-chat__card')?.textContent ?? ''
  const hasBox = (): boolean => pane().input?.closest('.is-hidden') === null
  const notices = (): unknown[] => jest.mocked(Notice).mock.calls.map(([message]) => message)
  /** The chat is one of a task, as far as the pane sees. */
  const ofTask = (): void => {
    const run = world.manager?.getRuns().find(({ status }) => status === 'running')
    if (!run) throw new Error('Nothing runs')
    Object.assign(run, { taskPath: 'Tasks/Draft.md', taskName: 'Draft' })
  }

  /** Its task starts anew with "one", once what this returns is called. */
  const holdTask = (): { start: () => void; resumeTask: jest.SpyInstance } => {
    const { manager } = world
    if (!manager) throw new Error('No manager')
    let start!: () => void
    const isStarted = new Promise<void>((resolve) => (start = resolve))
    const resumeTask = jest.spyOn(pane().view['host'], 'resumeTask').mockImplementation(async () => {
      await isStarted
      return (await manager.startAgentSession({ host: 'claude', cwd: '/vault', name: 'Draft', prompt: 'one' })).id
    })
    return { start, resumeTask }
  }

  test('there is no Stop before something was sent', async () => {
    expect(button()).toBe('Send')
    await say('one')
    expect(button()).toBe('Stop')
  })

  test('Stop, then Continue: each message is sent once, when it is chosen', async () => {
    await say('one')
    await say('two')
    await stopReply()
    expect(card()).toContain('It stopped on the way')
    expect(card()).not.toContain('The connection was lost')
    expect(world.processes.filter(({ isAlive }) => isAlive)).toEqual([])

    opened()
    await does('card:go on')
    await finish()
    expect(now()).toEqual({ sent: [], waiting: ['one', 'two'] })
    await press('Send now')
    await finish()
    expect(now()).toEqual({ sent: ['one'], waiting: ['two'] })
    expect(labels()).toEqual(['Not sent'])
    expect(texts('.ai-chat__user-text')).toEqual(['one'])
    await press('Send now')
    expect(now()).toEqual({ sent: ['one', 'two'], waiting: [] })
  })

  test('its task is stopped: the chat keeps its box, what waits and what is half written, also over another chat', async () => {
    await say('one')
    await say('two')
    ofTask()
    await stopRun()
    expect(hasBox()).toBe(true)
    const { input } = pane()
    if (input) input.value = 'half'
    await does('row:a')
    expect(waiting()).toEqual([])
    await does('tab:0')
    expect({ ...now(), box: pane().input?.value, hasBox: hasBox() }).toEqual({ sent: [], waiting: ['one', 'two'], box: 'half', hasBox: true })
    await press('Edit')
    expect(waiting()).toEqual(['two'])
    expect(pane().input?.value).toBe('one\nhalf')
  })

  test.each([
    ['its note is gone, which nothing else says', false, ['The task could not be started again, so your message was not sent.']],
    ['the start was refused, which says why', true, []],
  ])('its task does not start again as %s: the message is in the box again', async (_why, isRefused, expected) => {
    await say('one')
    ofTask()
    await stopRun()
    jest.mocked(Notice).mockClear()
    if (isRefused) world.holding = 'send'
    await say('two')
    world.holding = null
    if (isRefused) await does('disk:no')
    expect(notices()).toEqual(expected)
    expect({ ...now(), box: pane().input?.value }).toEqual({ sent: [], waiting: ['one'], box: 'two' })
  })

  test('its task starts again as another conversation while another chat is on screen: the tab goes on with that one', async () => {
    expect(world.manager?.getRuns()).toHaveLength(0)
    expect(world.processes).toHaveLength(0)
    const input = pane().input!
    input.value = 'two'
    input.dispatchEvent(new Event('input'))
    await world.pass(500)
    expect(world.processes).toHaveLength(1)
    const original = agent()
    expect(original.session).toBeUndefined()
    opened()
    await world.pass(500)
    ofTask()
    const first = pane().shown
    expect(original.session).toBeDefined()
    expect(world.manager?.getConversation(first)?.sessionId).toBe(original.session?.id)
    expect(original.sent).toEqual([])
    await stopRun()
    const { start, resumeTask } = holdTask()
    expect(pane().input?.value).toBe('two')
    await does('send')
    expect(resumeTask).toHaveBeenCalledTimes(1)
    expect(resumeTask).toHaveBeenCalledWith(expect.objectContaining({ record: expect.objectContaining({ id: first }) as unknown }))
    await does('row:a')
    start()
    await finish()
    expect(pane().shown).toBe('claude:past-a')
    expect(original.sent).toEqual([])
    expect(agent().session).toBeDefined()
    expect(agent().session?.id).not.toBe(original.session?.id)
    expect(agent().sent).toEqual(['one', 'two'])
    expect(now().sent).toEqual(['one', 'two'])
    await stopRun()
    await does('tab:0')
    expect(pane().shown).toBe(first)
    expect(pane().tabs).toHaveLength(2)
    expect(texts('.ai-chat__user-text')).toEqual(['one', 'two'])
  })

  test('its task starts again while another chat is on screen, and is stopped again before its AI started: it is still one tab', async () => {
    await say('one')
    ofTask()
    const first = world.manager?.getRuns().find(({ status }) => status === 'running')?.id
    await stopRun()
    const { start, resumeTask } = holdTask()
    await say('two')
    await does('row:a')
    start()
    await world.pass(500)
    ofTask()
    await stopRun()
    await does('tab:0')
    expect(pane().tabs).toHaveLength(2)
    expect(texts('.ai-chat__user-text')).toEqual(['one'])
    expect({ ...now(), hasBox: hasBox() }).toEqual({ sent: [], waiting: ['one', 'two'], hasBox: true })
    // By which the timer that is left is found.
    expect(resumeTask).toHaveBeenCalledWith(expect.objectContaining({ sessionId: undefined, record: expect.objectContaining({ id: first }) as unknown }))
  })

  test('a chat of no task that ended has no box, so no message is taken into one', async () => {
    await say('one')
    await stopRun()
    expect(hasBox()).toBe(false)
    expect(waiting()).toEqual(['one'])
    expect(buttonOf('Edit')).toBeUndefined()
    expect(buttonOf('Remove')).toBeDefined()
  })
})

describe('going on with a past chat that can be read without its AI', () => {
  beforeEach(async () => {
    world.canRead = true
    world.sessions.get('past-a')!.at = Date.now() - 86_400_000
    await world.pass(500)
    await does('row:a')
    expect(world.processes.length).toBe(0)
  })

  test('two quick sends use one agent, and only a user action updates the time of use', async () => {
    const open = holdOpening('resumeSession')
    await say('first')
    await say('second')
    const run = world.manager?.getRuns()[0]
    const used = run?.usedAt
    expect(used).toBeDefined()
    open()
    await world.pass(500)
    await does('reply')
    expect(now()).toEqual({ sent: ['first', 'second'], waiting: [] })
    expect(world.processes.length).toBe(1)
    expect(agent().session?.id).toBe('past-a')
    expect(pane().input?.value).toBe('')
    expect(run?.usedAt).toBe(used)
    await stopReply()
    expect(run?.usedAt).toBeGreaterThan(used!)
  })

  test('after the run stops, the waiting message survives a switch and another reply until Send now', async () => {
    await say('first')
    await say('waits')
    await stopRun()
    await does('row:b')
    await does('tab:0')
    expect(world.processes.length).toBe(1)
    expect(now()).toEqual({ sent: ['first'], waiting: ['waits'] })
    expect(labels()).toEqual(['Not sent'])
    expect(pane().input?.value).toBe('')
    expect(texts('.ai-chat__user-text')).not.toContain('waits')
    await say('next')
    await does('reply')
    expect(now()).toEqual({ sent: ['first', 'next'], waiting: ['waits'] })
    await press('Send now')
    expect(now()).toEqual({ sent: ['first', 'next', 'waits'], waiting: [] })
    expect(world.processes.length).toBe(2)
    expect(agent().session?.id).toBe('past-a')
    expect(pane().input?.value).toBe('')
  })

  test('Stop during opening, write again, Continue: only the new message goes out', async () => {
    const open = holdOpening('resumeSession')
    await say('first')
    await say('waits')
    expect(world.processes.length).toBe(1)
    await stopReply()
    await say('later')
    expect(now()).toEqual({ sent: [], waiting: ['first', 'waits', 'later'] })
    expect(labels()).toEqual(['Not sent', 'Not sent', 'Send later'])
    open()
    await does('card:go on')
    expect(world.processes.length).toBe(2)
    expect(agent().session?.id).toBe('past-a')
    expect(now()).toEqual({ sent: ['later'], waiting: ['first', 'waits'] })
    await does('reply')
    expect(now()).toEqual({ sent: ['later'], waiting: ['first', 'waits'] })
    expect(labels()).toEqual(['Not sent', 'Not sent'])
    await press('Send now')
    await does('reply')
    expect(now()).toEqual({ sent: ['later', 'first'], waiting: ['waits'] })
    expect(pane().input?.value).toBe('')
    expect(texts('.ai-chat__user-text').filter((text) => text === 'first')).toEqual(['first'])
  })

  test('Stop, switch tabs and come back: Send now releases only the waiting message', async () => {
    await say('first')
    await say('waits')
    await stopReply()
    await does('row:b')
    expect(now()).toEqual({ sent: ['first'], waiting: [] })
    await does('tab:0')
    expect(now()).toEqual({ sent: ['first'], waiting: ['first', 'waits'] })
    expect(labels()).toEqual(['Delivery unconfirmed', 'Not sent'])
    expect(pane().input?.value).toBe('')
    await press('Send now')
    await does('reply')
    expect(world.processes.length).toBe(1)
    expect(agent().session?.id).toBe('past-a')
    expect(now()).toEqual({ sent: ['first', 'waits'], waiting: ['first'] })
    expect(pane().input?.value).toBe('')
  })

  test('a failed start gives the message back once, and a retry reaches the same chat', async () => {
    world.holding = 'send'
    await say('first')
    world.holding = null
    await does('disk:no')
    expect(world.processes.length).toBe(0)
    expect(now()).toEqual({ sent: [], waiting: [] })
    expect(texts('.ai-chat__user-text')).not.toContain('first')
    expect(pane().input?.value).toBe('first')
    await does('send')
    await does('reply')
    expect(world.processes.length).toBe(1)
    expect(agent().session?.id).toBe('past-a')
    expect(now()).toEqual({ sent: ['first'], waiting: [] })
    expect(pane().input?.value).toBe('')
  })

  test.each(['yes', 'no'] as const)('close while opening, answer %s: the draft is still there and the first message has one owner', async (answer) => {
    world.holding = 'send'
    await say('first')
    world.holding = null
    const input = pane().input!
    input.value = 'half'
    input.dispatchEvent(new Event('input'))
    await does('x:0')
    expect(world.confirm).toBeTruthy()
    expect(now()).toEqual({ sent: [], waiting: [] })
    await does(answer)
    await does('disk')
    if (answer === 'yes') await does('row:a')
    expect(world.processes.length).toBe(1)
    expect(now()).toEqual({ sent: answer === 'yes' ? [] : ['first'], waiting: [] })
    expect(pane().input?.value).toBe(answer === 'yes' ? 'first\nhalf' : 'half')
    expect(texts('.ai-chat__user-text').filter((word) => word === 'first')).toEqual(answer === 'yes' ? [] : ['first'])
  })

  test('the past chat from yesterday follows a long reply until the reader scrolls up', async () => {
    await say('first')
    expect(world.processes.length).toBe(1)
    expect(agent().session?.id).toBe('past-a')
    const list = pane().find('.ai-chat__messages')!
    let top = 0
    let height = 300
    Object.defineProperties(list, {
      clientHeight: { get: () => 300 },
      scrollHeight: { get: () => height },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, height - 300) } },
    })
    height = 1500
    agent().say('A'.repeat(1200))
    await world.pass(500)
    expect(top).toBe(1200)
    top = 200
    list.dispatchEvent(new Event('scroll'))
    height = 2500
    agent().say('B'.repeat(1000))
    await does('reply')
    expect(top).toBe(200)
    expect(now()).toEqual({ sent: ['first'], waiting: [] })
    expect(pane().input?.value).toBe('')
  })
})

test('a failed right tab write does not stop rendering, retry or teardown', async () => {
  await world.pass(500)
  const tabs = pane().view['rightTabs']!
  const ids = [...tabs.ids]
  const app = world['app']
  const save = app.saveLocalStorage.bind(app)
  let blocked = true
  const writes = jest.spyOn(app, 'saveLocalStorage').mockImplementation((key, data) => {
    if (blocked && key === 'taskchute-plus.right-chat-tabs.v1') throw new Error('full')
    save(key, data)
  })
  await does('new')
  expect(pane().input).toBeDefined()
  expect(tabs.ids).toEqual(ids)
  blocked = false
  await say('fresh')
  expect(now().sent).toEqual(['fresh'])
  expect(tabs.ids).not.toEqual(ids)
  blocked = true
  await does('new')
  expect(writes.mock.results.filter(r => r.type === 'throw').length).toBeGreaterThan(1)
  world.closePane()
  expect(world.panes).toHaveLength(0)
})

test('a live uncertain row needs new consent for just that attempt', async () => {
  await working('next')
  await stopReply()
  await finish()
  const row = () => Array.from(pane().el.querySelectorAll('.ai-chat__queued'))
    .find(el => el.querySelector('.ai-chat__queued-text')?.textContent === 'one')
  expect(row()?.querySelector('.ai-chat__queued-label')?.textContent).toBe('Delivery unconfirmed')
  const resend = () => Array.from(row()!.querySelectorAll('button')).find(b => b.textContent === 'Resend')!
  const client = agent()
  Object.defineProperty(client, 'currentSessionId', { get: () => client.session?.id })
  const old = resend()
  old.click()
  await world.pass(500)
  expect(world.confirm?.textContent).toMatch(/duplicate/i)
  expect(now().sent).toEqual(['one'])
  await does('no')
  expect(now().sent).toEqual(['one'])
  resend().click()
  await world.pass(500)
  Array.from(world.confirm!.querySelectorAll('button')).find(b => b.textContent === 'Resend')!.click()
  await world.pass(500)
  old.click()
  await finish()
  expect(now()).toEqual({ sent: ['one', 'one'], waiting: ['next'] })
  expect(world.confirm).toBeFalsy()
})

test('right stops two identical multiline entries and sends only the selected original once', async () => {
  const text = 'same\nline'
  await working(text, text)
  const chat = world.manager!.getConversation(pane().shown)!
  const [first, second] = chat.deliveries.filter(d => d.text === text)
  await stopReply()
  const rows = Array.from(pane().el.querySelectorAll('.ai-chat__queued'))
    .filter(el => el.querySelector('.ai-chat__queued-text')?.textContent === text)
  expect(rows).toHaveLength(2)
  const send = Array.from(rows[1].querySelectorAll('button')).find(b => b.textContent === 'Send now')!
  send.click()
  send.click()
  await finish()
  expect(now().sent).toEqual(['one', text])
  expect(chat.deliveries.find(d => d.id === first.id)).toMatchObject({ attempt: 1, handed: false })
  expect(chat.deliveries.find(d => d.id === second.id)).toMatchObject({ attempt: 2, handed: true })
  expect(waiting().filter(t => t === text)).toEqual([text])
})

test.each([false, true])('closing a resumed project chat reads back the original thread and no other conversation, retry %s', async retry => {
  await world.pass(500)
  // The original right view must remain attached to the same app for the retry.
  world.closePane()
  const deps = world.manager!['deps']
  const app = world['app']
  Object.assign(app.vault, deps.app.vault)
  Object.assign(deps, { app })
  world.openPane()
  await world.pass(500)
  const disk = world['storage']
  const save = disk.set.bind(disk)
  let block = false
  jest.spyOn(disk, 'set').mockImplementation((key, data) =>
    block && key === 'taskchute-plus.ai-chat-recovery.v1' ? disk : save(key, data))
  await does('row:b')
  await say('first')
  await say('later')
  const run = world.manager!.getRuns().find(r => r.status === 'running')!
  expect(agent().session?.id).toBe('past-b')
  const input = pane().input!
  input.value = 'draft'
  input.dispatchEvent(new Event('input'))
  block = retry
  await does('x:0')
  await does('yes')
  const manager = world.manager!
  if (retry) {
    expect(manager.chatRecovery('old-run')).toBeUndefined()
    expect(pane().input?.value).toBe('draft')
    expect(waiting()).toEqual(['first', 'later'])
    block = false
    const button = Array.from(pane().el.querySelectorAll('button')).find(b => b.textContent === 'Retry saving')!
    button.click()
    await world.pass(500)
  }
  expect(manager.chatRecovery(run.id)).toBeUndefined()
  const copy = manager.chatRecovery('old-run')
  expect(copy?.owner).toMatchObject({ runId: 'old-run', tabId: 'old-run', sessionId: 'past-b',
    project: manager.getChatThreads()!.find('claude', 'past-b')!.project })
  expect(copy?.draft).toBe('draft')
  const row = pane().find('[data-run="old-run"] .ai-chat__row-self')!
  expect(row.closest('.is-hidden,[hidden]')).toBeNull()
  row.click()
  await world.pass(500)
  expect(now()).toEqual({ sent: ['first'], waiting: ['first', 'later'] })
  expect(labels()).toEqual(['Delivery unconfirmed', 'Not sent'])
  expect(pane().input?.value).toBe('draft')
  const pressCopy = (label: string) => Array.from(pane().el.querySelectorAll<HTMLButtonElement>('button:enabled'))
    .find(b => b.textContent === label)!
  const starts = world.processes.length
  pressCopy('Resume conversation').click()
  await world.pass(500)
  expect(world.processes).toHaveLength(starts + 1)
  expect(now().sent).toEqual(['first'])
  const client = agent()
  expect(client.session?.id).toBe('past-b')
  Object.defineProperty(client, 'currentSessionId', { get: () => client.session?.id })
  const next = pressCopy('Send now')
  expect(next.closest('.ai-chat__queued')?.querySelector('.ai-chat__queued-text')?.textContent).toBe('later')
  next.click()
  next.click()
  await finish()
  expect(now().sent).toEqual(['first', 'later'])
  expect(pane().input?.value).toBe('draft')
})

test('an old duplicate confirmation cannot send after switching chats', async () => {
  await working('next')
  await stopReply()
  await finish()
  const client = agent()
  Object.defineProperty(client, 'currentSessionId', { get: () => client.session?.id })
  await press('Resend')
  const confirm = Array.from(world.confirm!.querySelectorAll('button')).find(b => b.textContent === 'Resend')!
  await does('row:b')
  confirm.click()
  await finish()
  expect(now().sent).toEqual(['one'])
  expect(pane().shown).toBe('claude:past-b')
  expect(pane().input?.value).toBe('')
})

test('right after Stop a close and reopen preserves the warning and both equal multiline rows', async () => {
  const text = 'same\nline'
  await working(text, text)
  await stopReply()
  await finish()
  const run = pane().shown
  await does('x:0')
  await does('yes')
  const row = pane().find('[data-run="' + run + '"] .ai-chat__row-self')!
  expectInterruptedSessionMark()
  selectChatKindFor(row)
  expect(row.closest('.is-hidden,[hidden]')).toBeNull()
  row.click()
  await world.pass(500)
  expect(now()).toEqual({ sent: ['one'], waiting: ['one', text, text] })
  expect(labels()).toEqual(['Delivery unconfirmed', 'Not sent', 'Not sent'])
  expect(pane().input?.value ?? '').toBe('')
})
