import { Notice } from 'obsidian'
import type { SharedChat } from '@/features/ai-task/chat/SharedChatStore'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { ChatPane, list, screens, settle } from './chatPane'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeObsidian(jest.requireActual<Record<string, unknown>>('../../../../__mocks__/obsidian.js')),
)
jest.mock('@/features/ai-task/ui/chat/ChatList', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeChatList())
jest.mock('@/features/ai-task/ui/TerminalViewAdapter', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeTerminalScreen())
jest.mock('@/ui/modals/ConfirmModal', () => ({ showConfirmModal: jest.fn() }))

const asked = jest.mocked(showConfirmModal)
const said = (): unknown[] => jest.mocked(Notice).mock.calls.map(([text]) => text)

let pane: ChatPane

beforeEach(async () => {
  jest.useFakeTimers()
  document.body.empty()
  screens.length = 0
  jest.mocked(Notice).mockClear()
  asked.mockReset().mockResolvedValue(true)
  pane = await new ChatPane().open()
})

afterEach(async () => {
  await pane.close()
  jest.useRealTimers()
})

describe('a terminal that ends by itself', () => {
  test.each([
    ['did not start', { status: 'failed', terminalNotice: { kind: 'start-failed', message: 'Node.js was not found.', seq: 1 } }, 'Node.js was not found.'],
    ['was cut off', { status: 'interrupted', errorMessage: 'The terminal broker is gone' }, 'The terminal broker is gone'],
  ] as const)('one that %s says why, once', async (_what, changes, why) => {
    await pane.pick('New terminal')
    await pane.change('shell 1', { ...changes, exitCode: null })
    expect(said()).toEqual([why])
    expect(pane.tabs).toEqual(['New chat'])

    await pane.close()
    await pane.open()
    expect(said()).toEqual([why])
  })

  test('one that the person left says nothing, also after a command that failed', async () => {
    await pane.pick('New terminal')
    await pane.change('shell 1', { status: 'failed', exitCode: 1, errorMessage: 'Process exited with code 1' })
    expect(pane.tabs).toEqual(['New chat'])
    expect(said()).toEqual([])
  })

  test('one that could not be reached when Obsidian started says nothing', async () => {
    await pane.pick('New terminal')
    await pane.change('shell 1', { status: 'interrupted', exitCode: null, terminalNotice: { kind: 'interrupted', message: 'Gone', seq: 1, quiet: true } })
    expect(pane.tabs).toEqual(['New chat'])
    expect(said()).toEqual([])
  })
})

describe('a message that starts a past chat again', () => {
  const sentTo = (run: string): string[] | undefined => pane.talks.get(run)?.sent

  /** Where the person goes while the AI starts. */
  const elsewhere = {
    'a terminal': () => pane.pick('New terminal'),
    'another chat': () => pane.openPast('B'),
    'the list': () => pane.showList(),
  }
  const places = Object.keys(elsewhere) as (keyof typeof elsewhere)[]

  test.each(places)('leaves %s on screen, and its chat goes on in its own tab', async (place) => {
    await pane.openPast('A')
    const start = pane.waits.hold('resume A')
    await pane.send('go on with A')
    await elsewhere[place]()
    const { screen, tabs } = pane
    const { activeElement } = document

    await start()
    expect(sentTo('run of A')).toEqual(['go on with A'])
    expect(pane.screen).toBe(screen)
    expect(pane.tabs).toEqual(tabs)
    expect(document.activeElement).toBe(activeElement)

    const looked = pane.looked.length
    await pane.press('A')
    expect(pane.screen).toBe('chat A')
    expect(pane.looked).toHaveLength(looked)
    await pane.send('more')
    expect(sentTo('run of A')).toEqual(['go on with A', 'more'])
  })

  test('two of them that start in the other order each get their own', async () => {
    await pane.openPast('A')
    const startA = pane.waits.hold('resume A')
    await pane.send('for A')
    await pane.openPast('B')
    const startB = pane.waits.hold('resume B')
    await pane.send('for B')
    pane.write('half for B')
    await startB()
    await startA()
    expect([sentTo('run of A'), sentTo('run of B')]).toEqual([['for A'], ['for B']])
    expect(pane.screen).toBe('chat B')
    expect(pane.input.value).toBe('half for B')
  })

  const failures = {
    'the AI does not start': { wait: 'resume A', outcome: undefined, error: new Error('no') },
    'its task is busy': { wait: 'task', outcome: null, error: undefined },
  } as const

  describe.each(Object.keys(failures) as (keyof typeof failures)[])('that comes to nothing, as %s', (why) => {
    const { wait, outcome, error } = failures[why]
    let fail: () => Promise<void>

    beforeEach(async () => {
      await pane.openPast('A')
      const answer = pane.waits.hold(wait)
      pane.taskOutcome = outcome
      fail = () => answer(error)
      await pane.send('for A')
    })

    test('comes back before what was written since, and is not in the chat any more', async () => {
      pane.write('half')
      expect(pane.talk).toEqual(['A', '', 'for A', 'Starting Claude'])
      await fail()
      expect(pane.input.value).toBe('for A\nhalf')
      expect(pane.talk).toEqual(['A', ''])
    })

    test.each(places)('waits in its own tab while %s is on screen', async (place) => {
      await elsewhere[place]()
      if (place === 'another chat') pane.write('half for B')
      const { screen } = pane
      const { activeElement } = document
      await fail()
      expect(pane.screen).toBe(screen)
      expect(document.activeElement).toBe(activeElement)
      if (place === 'another chat') expect(pane.input.value).toBe('half for B')
      await pane.press('A')
      expect(pane.input.value).toBe('for A')
    })

    test('is told of when its tab was closed, and is there when the chat is opened again', async () => {
      await pane.press('A', 'close')
      await fail()
      expect(said()).toContain('Your message to “A” was not sent. It is still there when you open the chat again.')
      await pane.openPast('A')
      expect(pane.input.value).toBe('for A')
    })
  })

  test('goes on when the pane is closed meanwhile', async () => {
    await pane.openPast('A')
    const start = pane.waits.hold('resume A')
    await pane.send('for A')
    await pane.close()
    await start()
    expect(sentTo('run of A')).toEqual(['for A'])
    await pane.open()
  })
})

describe('a message to a past chat is in one place, whatever happens until its AI is started', () => {
  const sentTo = (run: string): string[] | undefined => pane.talks.get(run)?.sent
  /** How the start ends; one that gives no answer does not. */
  const starts: Record<string, (() => Promise<void>) | undefined> = {}
  const outcomes = ['starts', 'fails', 'is busy', 'gives no answer'] as const
  const actions: Record<string, () => Promise<void>> = {
    'nothing is done': () => Promise.resolve(),
    'the pane is closed': () => pane.close(),
    'the pane is closed and opened': async () => {
      await pane.close()
      await pane.open()
    },
    'the pane and the chat are closed and opened': async () => {
      await pane.close()
      await pane.open()
      await pane.openPast('A')
    },
    'AI is turned off': () => pane.turnOff(),
    'AI is turned off and on': async () => {
      await pane.turnOff()
      await pane.turnOn()
    },
    'the pane is closed and AI is turned off': async () => {
      await pane.close()
      await pane.turnOff()
    },
    'the tab is closed': () => pane.press('A', 'close'),
    'the tab is closed and opened': async () => {
      await pane.press('A', 'close')
      await pane.openPast('A')
    },
    'another tab is opened': () => pane.openPast('B'),
    'another tab is opened, and it again': async () => {
      await pane.openPast('B')
      await pane.press('A')
    },
  }

  beforeEach(async () => {
    pane.recorded.add('A')
    await pane.openPast('A')
    const task = pane.waits.hold('task')
    starts['starts'] = () => task()
    starts['fails'] = async () => {
      const fail = pane.waits.hold('resume A')
      await task()
      await fail(new Error('no'))
    }
    starts['is busy'] = () => {
      pane.taskOutcome = null
      return task()
    }
    await pane.send('for A')
  })

  const cases = Object.keys(actions).flatMap((action) => outcomes.flatMap((outcome) => [[outcome, action, 'before'], [outcome, action, 'after']] as const))

  test.each(cases)('it %s, and %s %s that', async (outcome, action, order) => {
    const end = starts[outcome] ?? (() => Promise.resolve())
    for (const step of order === 'before' ? [actions[action], end] : [end, actions[action]]) await step()

    const places = (): number[] => [pane.talk.filter((text) => text === 'for A').length, pane.input.value === 'for A' ? 1 : 0]
    if (pane.isOpen && pane.screen === 'chat A') expect(places().sort()).toEqual([0, 1])
    if (!pane.manager) await pane.turnOn()
    if (!pane.isOpen) await pane.open()
    const run = pane.talks.has('run of A')
    await (run ? pane.openRun('run of A') : pane.openPast('A'))
    const [inChat, inInput] = places()
    expect(inChat + inInput).toBe(1)
    // On its way only while the AI may still start.
    const stopped = action === 'the tab is closed' && order === 'before' && run
    if (stopped) expect(pane.stopAsked).toContain('run of A')
    expect(inInput).toBe((run && !stopped) || (outcome === 'gives no answer' && !action.includes('off')) ? 0 : 1)
    expect(sentTo('run of A') ?? []).toEqual(run && !stopped ? ['for A'] : [])
    // Whoever did not see it come back was told once where it is.
    const isOnScreen = order === 'after' || ['nothing is done', 'the pane is closed and opened', 'the pane and the chat are closed and opened', 'the tab is closed and opened', 'another tab is opened, and it again'].includes(action)
    const sawIt = isOnScreen && (outcome === 'fails' || outcome === 'is busy')
    const told = said().filter((text) => text === 'Your message to “A” was not sent. It is still there when you open the chat again.')
    expect(told).toHaveLength(inInput === 1 && !sawIt ? 1 : 0)
  })
})

describe('a chat whose AI starts while the chat is opened again', () => {
  test.each([
    ['its file is looked for', 'A'],
    ['it is read', 'read A'],
  ])('goes on there, when that is while %s', async (_when, wait) => {
    await pane.openPast('A')
    const start = pane.waits.hold('resume A')
    await pane.send('for A')
    await pane.openPast('B')
    const looked = pane.looked.length
    const load = pane.waits.hold(wait)
    await pane.press('A')
    await start()
    await load()
    expect(pane.screen).toBe('chat A')
    expect(pane.talk).toContain('for A')
    expect(pane.looked).toHaveLength(looked)

    await pane.send('more')
    expect(Array.from(pane.talks, ([run, { sent }]) => [run, sent])).toEqual([['run of A', ['for A', 'more']]])
  })

  test('leaves on screen what was pressed since', async () => {
    await pane.openPast('A')
    const start = pane.waits.hold('resume A')
    await pane.send('for A')
    await pane.openPast('B')
    const load = pane.waits.hold('A')
    await pane.press('A')
    await pane.press('B')
    await start()
    await load()
    expect(pane.screen).toBe('chat B')
  })
})

describe('a past chat that can be read without its AI', () => {
  beforeEach(() => ['A', 'B'].forEach((id) => pane.recorded.add(id)))
  const running = (): number => pane.looked.filter(({ isAlive }) => isAlive).length

  test('is on screen at once, and nothing is said of an AI that starts', async () => {
    await pane.openPast('A')
    expect(pane.screen).toBe('chat A')
    expect(pane.talk).toEqual(['A', ''])
    expect(running()).toBe(0)
  })

  test('starts no AI when its tab is pressed again, or closed', async () => {
    await pane.openPast('A')
    await pane.openPast('B')
    for (const tab of ['A', 'B', 'A']) {
      await pane.press(tab)
      expect(pane.screen).toBe(`chat ${tab}`)
      expect(pane.talk).toEqual([tab, ''])
      expect(running()).toBe(0)
    }
    await pane.press('A', 'close')
    expect(pane.screen).toBe('chat B')
    await pane.press('B', 'close')
    expect(pane.screen).toBe('chat New chat')
    expect(running()).toBe(0)
    expect(pane.runs.size).toBe(0)
  })

  test('is not shown when something else was pressed while it was read', async () => {
    await pane.openPast('B')
    const read = pane.waits.hold('read A')
    await pane.openPast('A')
    await pane.pick('New terminal')
    await read()
    expect(pane.screen).toBe('terminal Terminal')
    expect(pane.looked.map(({ sessionId }) => sessionId)).toEqual(['B'])
  })

  test('shows what is sent before its AI is started, also after another tab, and once when it is there', async () => {
    await pane.openPast('A')
    const start = pane.waits.hold('resume A')
    await pane.send('go on')
    const sent = ['A', '', 'go on', 'Starting Claude']
    expect(pane.talk).toEqual(sent)
    expect(pane.input.value).toBe('')
    await pane.openPast('B')
    expect(pane.talk).toEqual(['B', ''])
    await pane.press('A')
    expect(pane.talk).toEqual(sent)

    await start()
    expect(pane.talk).toEqual(['A', 'go on', 'Starting Claude'])
    expect(pane.talks.get('run of A')?.sent).toEqual(['go on'])
  })
})

describe('what was pressed last is on screen', () => {
  const far = (updatedAt: number): SharedChat => ({ id: 'far', host: 'claude', name: 'Far', startedAt: 1, updatedAt, project: 'Course.md', outputs: [] })

  beforeEach(async () => {
    await pane.changeShared([far(1)])
    await pane.pick('New terminal')
    await pane.openPast('A')
  })

  /** What the person presses while a chat is being opened, and what is on screen then. */
  const presses: Record<string, [() => Promise<void>, string]> = {
    'a terminal': [() => pane.press('Terminal'), 'terminal Terminal'],
    'the chat on screen': [() => pane.press('A'), 'chat A'],
    'the list': [() => pane.showList(), 'list'],
    'a chat of another device': [() => pane.openElsewhere('far'), 'elsewhere'],
    'a new terminal': [() => pane.pick('New terminal'), 'terminal Terminal 2'],
    'a new chat': [() => pane.pick('Claude'), 'chat New chat'],
  }

  test.each(Object.keys(presses))('%s, though a past chat that was pressed before has loaded since', async (name) => {
    const [press, screen] = presses[name]
    const load = pane.waits.hold('B')
    await pane.openPast('B')
    await press()
    expect(pane.screen).toBe(screen)
    const looked = pane.looked.length
    await load()
    expect(pane.screen).toBe(screen)
    expect(pane.looked).toHaveLength(looked)
  })

  test.each([['B', 'C'], ['C', 'B']])('of two past chats, whichever loads first (%s)', async (first, second) => {
    const loads = { B: pane.waits.hold('B'), C: pane.waits.hold('C') }
    await pane.openPast('B')
    await pane.openPast('C')
    await loads[first as 'B' | 'C']()
    await loads[second as 'B' | 'C']()
    expect(pane.screen).toBe('chat C')
    expect(pane.looked.filter(({ isAlive }) => isAlive).map(({ sessionId }) => sessionId)).toEqual(['C'])
  })

  test('a terminal, though a new chat has started since; the empty chat is closed', async () => {
    const start = pane.waits.hold('start')
    await pane.pick('Claude')
    pane.write('x')
    pane.write('')
    await settle()
    await pane.press('Terminal')
    await pane.press('New chat', 'close')
    await start()
    expect(pane.screen).toBe('terminal Terminal')
    expect(pane.tabs).toEqual(['Terminal', 'A'])
    expect(pane.stopAsked).toHaveLength(1)
  })

  test.each(['first', 'second'])('a new chat that was pressed twice, when the %s press is done first', async (first) => {
    const start = pane.waits.hold('start')
    const read = pane.waits.hold('instructions')
    await pane.pick('Claude')
    await pane.pick('Claude')
    for (const go of first === 'first' ? [start, read] : [read, start]) await go()
    expect(pane.screen).toBe('chat New chat')
    expect(pane.tabs).toEqual(['Terminal', 'A', 'New chat'])
    expect(pane.stopAsked).toEqual([])
  })

  test.each(['before', 'after'])('a new chat, though something was sent in the empty one before it; that one goes on (sent %s the new one was asked for)', async (order) => {
    await pane.pick('Claude')
    pane.write('x')
    pane.write('')
    await settle()
    const [[id, empty]] = pane.talks
    const send = async (): Promise<void> => {
      await pane.send('do this')
      await settle(100)
    }
    if (order === 'before') await send()
    const start = pane.waits.hold('start')
    if (order === 'after') await pane.press('A')
    pane.view.openNew({ project: 'Course.md' })
    pane.write('x')
    pane.write('')
    if (order === 'after') {
      await pane.press('New chat')
      await send()
    }
    await start()
    if (order === 'after') await pane.press('New chat')
    expect(empty.sent).toEqual(['do this'])
    expect(pane.stopAsked).toEqual([])
    expect(pane.runs.get(id)?.status).toBe('running')
    expect(pane.tabs).toEqual(['Terminal', 'A', 'do this', 'New chat'])
    await pane.press('do this')
    expect(pane.talk).toContain('do this')
  })

  test('a terminal, though a chat was begun with a message; that one goes on', async () => {
    const start = pane.waits.hold('start')
    pane.view.openNew({ send: 'Good morning' })
    await pane.press('Terminal')
    await start()
    expect(pane.screen).toBe('terminal Terminal')
    expect(Array.from(pane.talks.values(), ({ sent }) => sent)).toEqual([['Good morning']])
    expect(pane.stopAsked).toEqual([])
  })

  test('a message for a chat that is open already does not go to the one pressed since', async () => {
    await pane.pick('Claude')
    pane.write('x')
    pane.write('')
    await settle()
    const empty = Array.from(pane.talks.values())[0]
    await pane.press('A')
    const read = pane.waits.hold('instructions')
    pane.view.openNew({ send: 'Good morning' })
    await pane.press('A')
    pane.write('half for A')
    await read()
    expect(pane.screen).toBe('chat A')
    expect(pane.input.value).toBe('half for A')
    expect(empty.sent).toEqual(['Good morning'])
    expect(pane.looked.flatMap(({ sent }) => sent)).toEqual([])
  })

  test('a new chat, with all that was written in the empty one it is started from', async () => {
    await pane.pick('Claude')
    pane.write('half')
    const start = pane.waits.hold('start')
    pane.view.openNew({ project: 'Course.md' })
    pane.write('half a message')
    await start()
    expect(pane.tabs).toEqual(['Terminal', 'A', 'New chat'])
    expect(pane.input.value).toBe('half a message')
  })

  test('another tab, though a command was on its way to a terminal; it is there', async () => {
    pane.replies.set('B', '```sh\nnpm test\n```')
    await pane.openPast('B')
    const answer = pane.waits.hold('probe shell 1')
    pane.putButtons[0].click()
    await pane.press('A')
    pane.input.focus()
    await answer()
    await settle(5000)
    expect(pane.screen).toBe('chat A')
    expect(screens[0].puts).toEqual(['npm test\n'])
    expect(document.activeElement).toBe(pane.input)
  })

  test.each(['Terminal', 'list'])('%s, though the chat of another device under it changed or is gone', async (over) => {
    await pane.openElsewhere('far')
    await (over === 'list' ? pane.showList() : pane.press(over))
    const { screen } = pane
    const { activeElement } = document
    await pane.changeShared([far(2)])
    expect(pane.screen).toBe(screen)
    await pane.changeShared([])
    expect(pane.screen).toBe(screen)
    expect(document.activeElement).toBe(activeElement)
  })

  test('the list, once the chat of another device on screen is gone', async () => {
    await pane.openElsewhere('far')
    await pane.changeShared([far(2)])
    expect(pane.screen).toBe('elsewhere')
    await pane.changeShared([])
    expect(pane.screen).toBe('list')
  })

  test('a tab that is closed while its chat loads stays closed', async () => {
    await pane.openPast('B')
    const load = pane.waits.hold('A')
    await pane.press('A')
    await pane.press('A', 'close')
    await load()
    expect(pane.tabs).toEqual(['Terminal', 'B'])
    expect(pane.screen).toBe('chat B')
  })

  test('closing the tab on screen does not take the place of a chat that loads', async () => {
    const load = pane.waits.hold('B')
    await pane.openPast('B')
    await pane.press('A', 'close')
    await load()
    expect(pane.screen).toBe('chat B')
  })

  test('the list, though the tab of a chat is closed there and a terminal was open before', async () => {
    await pane.press('Terminal')
    await pane.showList()
    await pane.press('A', 'close')
    expect(pane.screen).toBe('list')
  })

  test.each([
    ['another tab', ['B', 'A'], 'chat A'],
    ['a fresh input', ['A'], 'chat New chat'],
  ] as const)('%s, when a terminal is closed and the chat beside it is gone', async (_what, chats, screen) => {
    await pane.close()
    pane.runs.clear()
    await pane.open()
    for (const id of [...chats].reverse()) await pane.openPast(id)
    await pane.pick('New terminal')
    pane.gone.add(chats[0])
    await pane.openElsewhere('far')
    await pane.press('Terminal')
    await pane.changeShared([])
    await pane.press('Terminal', 'close')
    await settle(1000)
    expect(pane.screen).toBe(screen)
    expect(pane.tabs).toEqual(chats.length === 1 ? ['New chat'] : chats.slice(1))
  })

  test('something is on screen when a chat that was pressed is gone, and the one before was closed', async () => {
    const load = pane.waits.hold('B')
    pane.gone.add('B')
    await pane.openPast('B')
    await pane.press('A', 'close')
    await load()
    expect(pane.screen).toBe('terminal Terminal')
  })
})

describe('what runs in a terminal', () => {
  const questions = (): unknown[] => asked.mock.calls.map(([, { title }]) => title)

  beforeEach(async () => {
    pane.replies.set('A', 'Do this:\n```bash\nnpm test\n```')
    await pane.pick('New terminal')
  })

  test('× stops a shell at its prompt at once', async () => {
    await pane.press('Terminal', 'close')
    expect(questions()).toEqual([])
    expect(pane.stopAsked).toEqual(['shell 1'])
  })

  test.each([
    ['a program that has no name to show, such as python3', {}, 'Stop “Terminal” and close?'],
    ['a program whose name is not on the tab yet', { name: 'make' }, 'Stop “make” and close?'],
    ['a job behind the prompt', { name: 'sleep', isBehind: true }, 'Stop “sleep” and close?'],
    ['what cannot be told', null, 'Stop “Terminal” and close?'],
  ] as const)('× asks before it stops %s', async (_what, program, question) => {
    pane.programs.set('shell 1', program)
    asked.mockResolvedValue(false)
    await pane.press('Terminal', 'close')
    expect(questions()).toEqual([question])
    expect(pane.aliveShells).toEqual(['shell 1'])
    expect(pane.stopAsked).toEqual([])
    expect(pane.tabs).toEqual(['Terminal'])

    asked.mockResolvedValue(true)
    await pane.press('Terminal', 'close')
    expect(pane.stopAsked).toEqual(['shell 1'])
  })

  test.each([
    ['at its prompt', undefined, 0],
    ['with a job behind the prompt', { name: 'sleep', isBehind: true }, 0],
    ['with a program that has no name to show', {}, 1],
    ['that cannot be told', null, 1],
  ] as const)('a command goes to the terminal %s, or to a new one', async (_what, program, into) => {
    pane.programs.set('shell 1', program)
    await pane.openPast('A')
    pane.putButtons[0].click()
    await settle(5000)
    expect(screens).toHaveLength(into + 1)
    expect(screens[into].puts).toEqual(['npm test\n'])
    expect(pane.screen).toBe(into === 0 ? 'terminal Terminal' : 'terminal Terminal 2')
  })
})

test('a terminal is on screen when the chat was closed that wanted a new one, which did not start', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  pane.replies.set('A', '```sh\nnpm test\n```')
  await pane.pick('New terminal')
  pane.programs.set('shell 1', { name: 'make' })
  await pane.openPast('A')
  const answer = pane.waits.hold('probe shell 1')
  pane.putButtons[0].click()
  await pane.press('A', 'close')
  pane.startError = new Error('No terminal today')
  await answer()
  expect(said()).toEqual(['No terminal today'])
  expect(pane.tabs).toEqual(['Terminal'])
  expect(pane.screen).toBe('terminal Terminal')
})

describe('while it is found out what runs in a terminal', () => {
  let answer: () => Promise<void>

  beforeEach(async () => {
    await pane.pick('New terminal')
    pane.programs.set('shell 1', { name: 'make' })
    answer = pane.waits.hold('probe shell 1')
    await pane.press('Terminal', 'close')
  })

  test('another × does not ask twice; a later one asks again', async () => {
    asked.mockResolvedValue(false)
    await pane.press('Terminal', 'close')
    await answer()
    expect(asked).toHaveBeenCalledTimes(1)
    expect(pane.stopAsked).toEqual([])
    await pane.press('Terminal', 'close')
    expect(asked).toHaveBeenCalledTimes(2)
  })

  test.each([null, { name: 'make' }])('one whose shell has ended since is not asked about (%j)', async (program) => {
    pane.programs.set('shell 1', program)
    await pane.change('shell 1', { status: 'succeeded', exitCode: 0 })
    await answer()
    expect(asked).not.toHaveBeenCalled()
    expect(pane.tabs).toEqual(['New chat'])
  })

  test('one that another pane has begun to stop is not asked about', async () => {
    pane.stubborn.add('shell 1')
    pane.manager?.stopRun('shell 1')
    await answer()
    expect(asked).not.toHaveBeenCalled()
  })
})

describe('a terminal that is being stopped', () => {
  beforeEach(async () => {
    await pane.openPast('A')
    await pane.pick('New terminal')
  })

  test('has its tab until it has ended', async () => {
    await pane.press('Terminal', 'close')
    expect(pane.aliveShells).toEqual(['shell 1'])
    expect(pane.tabs).toEqual(['A', 'Terminal'])

    await settle(1000)
    expect(pane.aliveShells).toEqual([])
    expect(pane.tabs).toEqual(['A'])
    expect(pane.screen).toBe('chat A')
    expect(said()).toEqual([])
  })

  test('shows that it is, under the name of what ran in it, until it has ended', async () => {
    const tab = (): Element | null => pane.view.contentEl.querySelector('.ai-chat__open-tab[data-tab="shell 1"]')
    const label = (): string | null | undefined => tab()?.querySelector('[role="tab"]')?.getAttribute('aria-label')
    pane.programs.set('shell 1', { name: 'sleep' })
    await pane.change('shell 1', { terminalLabel: 'sleep' })
    expect(label()).toBe('sleep')
    expect(tab()?.querySelector('.is-in_progress')).toBeNull()

    pane.stubborn.add('shell 1')
    await pane.press('sleep', 'close')
    await pane.change('shell 1', { terminalLabel: undefined })
    expect(pane.tabs).toEqual(['A', 'sleep'])
    expect(label()).toBe('sleep\nStopping')
    expect(tab()?.querySelector('.is-in_progress')).not.toBeNull()

    // The chat under it is drawn before the tab goes.
    void pane.change('shell 1', { status: 'stopped', exitCode: null })
    await settle(100)
    expect(pane.tabs).toEqual(['A', 'sleep'])
    await settle(300)
    expect(pane.tabs).toEqual(['A'])
  })

  test('that does not end keeps it, and × can be pressed again', async () => {
    pane.stubborn.add('shell 1')
    pane.programs.set('shell 1', { name: 'make' })
    await pane.press('Terminal', 'close')
    await settle(60_000)
    expect(pane.aliveShells).toEqual(['shell 1'])
    expect(pane.tabs).toEqual(['A', 'Terminal'])

    pane.stubborn.clear()
    await pane.press('Terminal', 'close')
    await settle(1000)
    expect(asked).toHaveBeenCalledTimes(1)
    expect(pane.stopAsked).toEqual(['shell 1', 'shell 1'])
    expect(pane.aliveShells).toEqual([])
    expect(pane.tabs).toEqual(['A'])
  })
})

test('a terminal goes on while the pane is closed, has its tab again when it is opened, and stops with ×', async () => {
  await pane.pick('New terminal')
  await pane.pick('New terminal')
  pane.stubborn.add('shell 2')
  await pane.press('Terminal 2', 'close')
  await pane.close()
  await settle(60_000)
  expect(pane.aliveShells).toEqual(['shell 1', 'shell 2'])

  await pane.open()
  expect(pane.tabs).toEqual(['Terminal', 'Terminal 2'])
  await pane.press('Terminal')
  expect(pane.screen).toBe('terminal Terminal')
  pane.stubborn.clear()
  await pane.press('Terminal', 'close')
  await pane.press('Terminal 2', 'close')
  await settle(1000)
  expect(pane.aliveShells).toEqual([])
  expect(pane.tabs).toEqual(['New chat'])
  expect(pane.screen).toBe('chat New chat')
})

describe('the AI that was started to look at a past chat', () => {
  const running = (): string[] => pane.looked.filter(({ isAlive }) => isAlive).map(({ sessionId }) => sessionId)

  beforeEach(async () => {
    await pane.changeShared([{ id: 'far', host: 'claude', name: 'Far', startedAt: 1, updatedAt: 1, project: 'Course.md', outputs: [] }])
    await pane.openPast('B')
    await pane.openPast('A')
    expect(running()).toEqual(['A'])
  })

  const places: Record<string, () => Promise<void>> = {
    itself: () => Promise.resolve(),
    'a terminal': () => pane.pick('New terminal'),
    'the list': () => pane.showList(),
    'a chat of another device': () => pane.openElsewhere('far'),
  }

  test.each(Object.keys(places))('ends when its tab is closed, with %s on screen', async (place) => {
    await places[place]()
    await pane.press('A', 'close')
    expect(running()).not.toContain('A')
  })

  test('goes on while its tab is there', async () => {
    await pane.press('B', 'close')
    expect(running()).toEqual(['A'])
    expect(pane.screen).toBe('chat A')
  })

  test('is not needed once something was sent', async () => {
    await pane.send('go on')
    expect(running()).toEqual([])
    expect(pane.runs.get('run of A')?.status).toBe('running')
  })
})

test('what is being written stays when the AI on screen is ended from elsewhere, and is there to be sent', async () => {
  pane.addRun('report', 'Report')
  await pane.openRun('report')
  pane.write('half a message')
  pane.talks.get('report')!.phase = { kind: 'ended' }
  await pane.change('report', { status: 'stopped' })
  pane.runs.delete('report')
  await settle(1000)
  expect(pane.tabs).toEqual(['Report'])
  expect(pane.screen).toBe('chat Report')
  expect(pane.input.value).toBe('half a message')
})

describe('the × of a chat', () => {
  const statusOf = (run: string): string | undefined => pane.runs.get(run)?.status
  const presses = {
    'its tab': () => pane.press('Report', 'close'),
    'the list': () => pane.closeInList('report'),
  }
  const both = Object.keys(presses) as (keyof typeof presses)[]

  beforeEach(async () => {
    const report = pane.addRun('report', 'Report')
    Object.assign(pane.runs.get('report')!, { origin: {}, sessionId: report.sessionId })
    await pane.openPast('B')
    await pane.openRun('report')
  })

  const images = () => Array.from(pane.view.contentEl.querySelectorAll('.ai-chat__attachment.is-image img'), image => image.getAttribute('alt'))
  async function draftInB() {
    await pane.press('B')
    pane.write('only B')
    const file = { name: 'only-B.png', type: 'image/png', size: 3, arrayBuffer: () => Promise.resolve(new Uint8Array([1, 2, 3]).buffer) }
    pane.input.dispatchEvent(Object.assign(new Event('paste'), { clipboardData: { files: [file] } }))
    await settle()
    expect(images()).toEqual(['only-B.png'])
  }

  describe.each(both)('on %s', (where) => {
    test.each(['working', 'idle', 'signIn'])('asks first while its AI is there, and ends it: %s', async (kind) => {
      pane.talks.get('report')!.phase = { kind }
      await presses[where]()
      expect(asked.mock.calls.map(([, { title, message }]) => [title, message])).toEqual([
        ['Stop the AI and close?', 'The AI of “Report” is still running. Closing stops it.'],
      ])
      expect(pane.stopAsked).toEqual(['report'])
      expect(pane.tabs).toEqual(['B'])
      expect(pane.screen).toBe(where === 'its tab' ? 'chat B' : 'list')
      await settle(1000)
      expect(statusOf('report')).toBe('stopped')
    })

    test.each(['opening', 'signIn'])('keeps B separate through cancellation, a failed save, and explicit selection: %s', async (kind) => {
      await draftInB()
      await pane.press('Report')
      const report = pane.talks.get('report')!
      report.phase = { kind }
      pane.write('only Report')
      const save = jest.spyOn(pane.manager!, 'prepareChatClose').mockReturnValueOnce('unsaved')
      const look = jest.spyOn(pane.manager!, 'viewConversation')
      asked.mockResolvedValueOnce(false)
      await presses[where]()
      expect(pane.screen).toBe('chat Report')
      expect(pane.input.value).toBe('only Report')
      expect(pane.stopAsked).toEqual([])
      expect(save).not.toHaveBeenCalled()
      await presses[where]()
      await settle(1000)
      expect(pane.stopAsked).toEqual(['report'])
      expect(pane.tabs).toEqual(['B', 'Report'])
      expect(pane.input.value).toBe('only Report')
      expect(pane.view.contentEl.textContent).toContain('Not saved')
      expect(images()).toEqual([])
      expect(look).not.toHaveBeenCalled()
      expect(report.sent).toEqual([])
      await pane.press('B')
      expect(pane.input.value).toBe('only B')
      expect(images()).toEqual(['only-B.png'])
      expect(pane.looked.flatMap(chat => chat.sent)).toEqual([])
    })

    test('says that the timer ends too, and leaves all as it was when that is not wanted', async () => {
      Object.assign(pane.runs.get('report')!, { taskPath: 'TaskChute/Task/Report.md' })
      pane.write('half a message')
      asked.mockResolvedValue(false)
      const { screen } = pane
      await presses[where]()
      await settle(1000)
      expect(asked.mock.calls[0][1].message).toBe('The AI of “Report” is still running. Closing stops it, and the timer.')
      expect(pane.stopAsked).toEqual([])
      expect(statusOf('report')).toBe('running')
      expect(pane.tabs).toEqual(['B', 'Report'])
      expect(pane.screen).toBe(screen)
      expect(pane.input.value).toBe('half a message')
    })

    test('ends one that was cut off without a question', async () => {
      await pane.change('report', { status: 'interrupted' })
      await presses[where]()
      expect(asked).not.toHaveBeenCalled()
      expect(statusOf('report')).toBeUndefined()
      expect(pane.tabs).toEqual(['B'])
    })

    test('keeps what waits for the AI, and what is being written, for when the chat is opened again', async () => {
      Object.assign(pane.runs.get('report')!, { origin: {}, sessionId: 'session of report' })
      pane.talks.get('report')!.queue.push({ text: 'first', attachments: [] }, { text: 'second', attachments: [] })
      pane.write('half a message')
      await presses[where]()
      await settle(1000)
      expect(pane.stopAsked).toEqual(['report'])
      expect(statusOf('report')).toBe('stopped')
      await pane.openPast('B')
      expect(pane.input.value).toBe('')
      // The list now opens a local copy. Waiting messages must not become a single sendable draft.
      const copies = list().active().filter(row => row.sessionId === 'session of report')
      expect(copies.map(row => row.title)).toEqual(['Not sent'])
      copies[0].recover!()
      await settle()
      const body = pane.view.contentEl
      expect(Array.from(body.querySelectorAll('.ai-chat__queued-text'), el => el.textContent)).toEqual(['first', 'second'])
      expect(pane.input.readOnly).toBe(true)
      expect(pane.input.value).toBe('half a message')
      expect(pane.talks.get('report')!.sent).toEqual([])
    })
  })

  test.each(['opening', 'working', 'signIn'])('list close does not open B while returning to the list: %s', async (kind) => {
    await draftInB()
    await pane.press('Report')
    Object.assign(pane.runs.get('report')!, { origin: {}, sessionId: 'session of report' })
    pane.talks.get('report')!.phase = { kind }
    pane.write('only Report')
    const look = jest.spyOn(pane.manager!, 'viewConversation')
    const read = jest.spyOn(pane.manager!, 'readPastChat')
    await pane.closeInList('report')
    await settle(1000)
    expect(pane.screen).toBe('list')
    expect(pane.tabs).toEqual(['B'])
    expect(look).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    expect(pane.stopAsked).toEqual(['report'])
    const recovery = list().active().find(row => row.runId === 'report')!
    recovery.recover!()
    await settle()
    expect(pane.input.value).toBe('only Report')
    await pane.press('B')
    expect(pane.input.value).toBe('only B')
    expect(images()).toEqual(['only-B.png'])
    expect(pane.looked.flatMap(chat => chat.sent)).toEqual([])
  })

  test.each<[string, () => Promise<void>]>([
    ['another tab', () => pane.press('B')],
    ['a terminal', () => pane.pick('New terminal')],
    ['the list', () => pane.showList()],
    ['nothing, as the pane is closed', async () => {
      await pane.close()
      await pane.open()
    }],
  ])('is what ends it: it goes on under %s', async (_what, go) => {
    await go()
    await settle(1000)
    expect(asked).not.toHaveBeenCalled()
    expect(pane.stopAsked).toEqual([])
    expect(statusOf('report')).toBe('running')
  })

  describe('while its AI starts again', () => {
    let start: () => Promise<void>

    beforeEach(async () => {
      await pane.openPast('A')
      start = pane.waits.hold('resume A')
      await pane.send('for A')
    })

    test('asks first, ends what starts, and keeps the message', async () => {
      await pane.press('A', 'close')
      expect(asked).toHaveBeenCalledTimes(1)
      await start()
      await settle(1000)
      expect(pane.talks.get('run of A')?.sent).toEqual([])
      expect(pane.stopAsked).toEqual(['run of A'])
      expect(pane.tabs).toEqual(['B', 'Report'])
      expect(said()).toEqual(['Your message to “A” was not sent. It is still there when you open the chat again.'])
      await pane.openPast('A')
      expect(pane.input.value).toBe('for A')
    })

    test('changes nothing when that is not wanted', async () => {
      asked.mockResolvedValue(false)
      await pane.press('A', 'close')
      await start()
      expect(pane.talks.get('run of A')?.sent).toEqual(['for A'])
      expect(pane.stopAsked).toEqual([])
      expect(pane.screen).toBe('chat A')
    })

    test('ends it when it has started before the question is answered', async () => {
      let answer: (isWanted: boolean) => void = () => undefined
      asked.mockReturnValue(new Promise((resolve) => (answer = resolve)))
      await pane.press('A', 'close')
      await start()
      expect(pane.talks.get('run of A')?.sent).toEqual(['for A'])
      answer(true)
      await settle(1000)
      expect(pane.stopAsked).toEqual(['run of A'])
      expect(pane.tabs).toEqual(['B', 'Report'])
    })

    test.each<[string, string | null, string[]]>([
      ['the run that has its timer by then, and the one before', 'next', ['next', 'report']],
      ['the one before, whose timer goes on, when none starts', null, ['report']],
    ])('of a task that was cut off ends %s', async (_what, outcome, ended) => {
      await pane.change('report', { status: 'interrupted', taskPath: 'TaskChute/Task/Report.md' })
      await pane.openRun('report')
      start = pane.waits.hold('task')
      pane.taskOutcome = outcome
      pane.talks.get('report')!.phase = { kind: 'ended' }
      await pane.send('Go on')
      await pane.press('Report', 'close')
      expect(asked.mock.calls[0][1].message).toBe('The AI of “Report” is still running. Closing stops it, and the timer.')
      expect(pane.ended).toEqual([])
      if (outcome) pane.addRun(outcome, 'Report', 'session of report')
      await start()
      await settle(1000)
      expect(pane.ended).toEqual(ended)
      expect(pane.runs.has('report')).toBe(false)
      await pane.openPast('session of report')
      expect(pane.input.value).toBe('Go on')
    })

    test('lets it go on when the chat was opened again meanwhile', async () => {
      await pane.press('A', 'close')
      await pane.openPast('A')
      await start()
      expect(pane.talks.get('run of A')?.sent).toEqual(['for A'])
      expect(pane.stopAsked).toEqual([])
      expect(pane.screen).toBe('chat A')
    })
  })
})

describe('where it takes a moment to tell whether terminals work, as on Windows', () => {
  let tell: () => Promise<void>

  beforeEach(async () => {
    await pane.close()
    pane = new ChatPane()
    pane.shells = 'unsupported'
    pane.replies.set('A', '```powershell\nnpm test\n```')
    tell = pane.waits.hold('shell support')
    await pane.open()
    await pane.openPast('A')
    pane.write('half')
    pane.input.focus()
  })

  test('the pane works meanwhile, and offers them once they do', async () => {
    expect(pane.putButtons).toHaveLength(0)
    expect(Array.from(pane.addMenu().keys())).not.toContain('New terminal')
    const { input } = pane

    pane.shells = 'supported'
    await tell()
    expect(pane.input).toBe(input)
    expect(input.value).toBe('half')
    expect(document.activeElement).toBe(input)
    expect(pane.putButtons).toHaveLength(1)
    pane.putButtons[0].click()
    await settle(5000)
    expect(screens.map(({ puts }) => puts)).toEqual([['npm test\n']])
    expect(Array.from(pane.addMenu().keys())).toContain('New terminal')
  })

  test('nothing is offered where they do not', async () => {
    await tell()
    expect(pane.putButtons).toHaveLength(0)
    expect(Array.from(pane.addMenu().keys())).not.toContain('New terminal')
  })
})

describe('a command after another one', () => {
  const put = async (command: number): Promise<void> => {
    await pane.press('A')
    pane.putButtons[command].click()
    await settle(5000)
  }
  const lines = (): string[][] => screens.map(({ puts }) => puts)

  beforeEach(async () => {
    pane.replies.set('A', '```bash\nnpm install\n```\n```bash\ncd site\nnpm test\n```')
    await pane.openPast('A')
    pane.putButtons[0].click()
    await settle(5000)
  })

  test('goes to a new terminal while the first one still waits for Enter', async () => {
    await put(1)
    expect(lines()).toEqual([['npm install\n'], ['cd site\nnpm test\n']])
    expect(pane.screen).toBe('terminal Terminal 2')
  })

  test('goes to the same terminal once Enter was pressed there', async () => {
    screens[0].type('\r')
    await put(1)
    expect(lines()).toEqual([['npm install\n', 'cd site\nnpm test\n']])
    await put(0)
    expect(lines()).toEqual([['npm install\n', 'cd site\nnpm test\n'], ['npm install\n']])
  })

  test.each([['Ctrl+C', '\x03'], ['Ctrl+U', '\x15']])('goes to the same terminal once the first was taken away with %s', async (_what, key) => {
    screens[0].type(key)
    await put(1)
    expect(lines()).toEqual([['npm install\n', 'cd site\nnpm test\n']])
  })

  test.each([
    ['of the last of its lines', 1, []],
    ['before the cursor', 0, ['\x1b[D']],
  ] as const)('goes to a new terminal when Ctrl+U took only the part %s away', async (_what, first, keys) => {
    screens[0].type('\r')
    await put(first)
    for (const key of [...keys, '\x15']) screens[0].type(key)
    await put(0)
    expect(lines()).toHaveLength(2)

    screens[0].type('\x03')
    await put(0)
    expect(lines()).toHaveLength(2)
  })

  test.each([
    ['joins nothing that was typed in a terminal and not run', ['rm -rf '], 2],
    ['goes to the same terminal once what was typed was run', ['l', 's', '\r'], 1],
    ['goes to the same terminal once what was typed was taken away', ['l', 's', '\x15'], 1],
    ['goes to the same terminal after its screen was cleared', ['\x0c'], 1],
    ['goes to the same terminal after it answered a program', ['\x1b[?1;2c'], 1],
  ] as const)('%s', async (_what, keys, terminals) => {
    screens[0].type('\r')
    for (const key of keys) screens[0].type(key)
    await put(1)
    expect(lines()).toHaveLength(terminals)
    expect(lines()[terminals - 1]).toContain('cd site\nnpm test\n')
  })

  test('that is pressed before the first has arrived does not join it on its line', async () => {
    screens[0].type('\r')
    await pane.press('A')
    const [first, second] = pane.putButtons
    first.click()
    second.click()
    await settle(5000)
    expect(lines()).toEqual([['npm install\n', 'npm install\n'], ['cd site\nnpm test\n']])
  })
})

describe('the button that puts a command in a terminal', () => {
  test.each([
    ['of a console, only what was typed at its prompt', '```console\n$ npm install\nadded 120 packages\n$ npm test\n```', 'npm install\nnpm test'],
    ['of a console, a command to its last line', '```console\n$ rm -r build \\\n    dist\nremoved\n$ echo a\\\\\na\\\n$ npm test # don\'t\n```', 'rm -r build \\\n    dist\necho a\\\\\nnpm test # don\'t'],
    ['of fish', '```fish\nset -x A 1\n```', 'set -x A 1\n'],
    ['of another shell, all of it', '```bash\necho $HOME\n$ odd\n```', 'echo $HOME\n$ odd\n'],
  ])('puts, %s', async (_what, reply, put) => {
    pane.replies.set('A', reply)
    await pane.openPast('A')
    pane.putButtons[0].click()
    await settle(5000)
    expect(screens.map(({ puts }) => puts)).toEqual([[put]])
  })

  test('copies several lines that the shell would run, without what cannot be seen in them', async () => {
    pane.replies.set('A', '```sh\necho 日本\u001b[201~\u000f語\r\necho a\u200bb\u202e \u6587\u200b\u5b57\n```')
    await pane.pick('New terminal')
    screens[0].runsLines = true
    await pane.openPast('A')
    pane.putButtons[0].click()
    await settle(5000)
    expect(screens[0].puts).toEqual([])
    expect(pane.copied).toEqual(['echo 日本[201~語\necho ab \u6587\u5b57'])
  })

  describe('says that something not seen was taken away', () => {
    const TAKEN = 'Characters that cannot be seen were removed from the command. Check that the names in it are still right.'
    const COPIED = 'This shell would run the lines at once, so they were copied instead. Paste them when you are ready.'

    const put = async (command: string, runsLines: boolean): Promise<void> => {
      pane.replies.set('A', `\`\`\`sh\n${command}\n\`\`\``)
      await pane.pick('New terminal')
      screens[0].runsLines = runsLines
      await pane.openPast('A')
      pane.putButtons[0].click()
    }

    test.each([
      ['a space without a width', 'cat a\u200bb\nls', true],
      ['one between Japanese characters', 'cat 日\u200b本\nls', true],
      ['several of them', 'cat a\u200bb\u00adc\nls\u202e', true],
      ['one at an end', 'cat a\nls\u200b', true],
      ['one at an end that is also a space', 'cat a\nls\ufeff', true],
      ['a key', 'cat a\u001bb\nls', true],
      ['the form of the flag of England', 'cat "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}"\nls', true],
      ['the form of a Mongolian letter', 'cat \u1820\u180b\u1828\nls', true],
      ['nothing', 'cat a\nls', false],
      ['nothing of an emoji', 'mv a.md "🗂\uFE0F Archive"\nmv b.md "🗂\uFE0F Archive"', false],
      ['nothing but how the lines end', 'cat a\r\nls\r', false],
      ['nothing but space around it', '  cat a\nls \u3000', false],
      ['nothing, with a tab in it', 'cat\ta\nls', false],
    ])('of %s', async (_what, command, isTaken) => {
      await put(command, false)
      await settle(5000)
      expect(screens[0].puts).toHaveLength(1)
      expect(said()).toEqual(isTaken ? [TAKEN] : [])
      await pane.close()

      jest.mocked(Notice).mockClear()
      screens.length = 0
      pane = await new ChatPane().open()
      await put(command, true)
      await settle(5000)
      expect(pane.copied).toHaveLength(1)
      expect(said()).toEqual(isTaken ? [COPIED, TAKEN] : [COPIED])
    })

    test.each([
      ['no terminal can be started', async () => {
        await pane.press('Terminal', 'close')
        pane.startError = new Error('No Node.js')
        pane.putButtons[0].click()
        await settle(5000)
      }, ['No Node.js']],
      ['its terminal is closed before it is ready', async () => {
        pane.putButtons[0].click()
        await settle()
        await pane.press('Terminal', 'close')
        await settle(5000)
      }, []],
      ['its terminal is being stopped before it is ready', async () => {
        pane.stubborn.add('shell 1')
        pane.putButtons[0].click()
        await settle()
        await pane.press('Terminal', 'close')
        await settle(5000)
      }, []],
    ])('but not when %s', async (_what, act, heard) => {
      pane.replies.set('A', '```sh\ncat a\u200bb\n```')
      await pane.pick('New terminal')
      await pane.openPast('A')
      await act()
      expect(said()).toEqual(heard)
    })
  })

  test.each([
    ['has no prompt', 'added 120 packages'],
    ['has a document in a command', '$ cat > a.txt <<EOF\nrm -rf old\nEOF\n$ npm test'],
    ['has a text over several lines', '$ git commit -m "one\ntwo"\n$ npm test'],
    ['has a loop over several lines', '$ for f in *; do\n  rm $f\ndone\n$ npm test'],
    ['has a function over several lines', '$ clean() {\n  rm -r dist\n}\n$ npm test'],
    ['goes on after a pipe', '$ cat names |\n  xargs rm\n$ npm test'],
    ['goes on after &&', '$ cd site &&\n  npm test'],
    ['ends before its command does', '$ docker run \\'],
    ['has another command where one goes on', '$ docker run \\\n$ npm test'],
    ['has a second prompt, or a file to write to', '$ rm -r build \\\n> dist'],
  ])('is not there for a console that %s', async (_what, text) => {
    pane.replies.set('A', `\`\`\`console\n${text}\n\`\`\``)
    await pane.openPast('A')
    expect(pane.putButtons).toHaveLength(0)
  })
})

describe('what was being written', () => {
  beforeEach(async () => {
    await pane.changeShared([{ id: 'far', host: 'claude', name: 'Far', startedAt: 1, updatedAt: 1, project: 'Course.md', outputs: [] }])
    await pane.openPast('A')
    pane.write('half a message')
  })

  test.each(['on screen', 'under a terminal'])('is there again when the chat, closed %s, is opened again', async (where) => {
    if (where === 'under a terminal') await pane.pick('New terminal')
    await pane.press('A', 'close')
    expect(asked).not.toHaveBeenCalled()
    expect(pane.tabs).not.toContain('A')
    await pane.openPast('B')
    expect(pane.input.value).toBe('')
    await pane.openPast('A')
    expect(pane.input.value).toBe('half a message')
  })

  test('is there again in a new chat that was closed', async () => {
    await pane.pick('Claude')
    pane.write('half a question')
    await pane.press('New chat', 'close')
    await pane.pick('Claude')
    expect(pane.input.value).toBe('half a question')
    expect(pane.tabs).toEqual(['A', 'New chat'])
  })

  test('stays in an empty chat while another one is started from a chat', async () => {
    await pane.pick('Claude')
    pane.write('half a question')
    await pane.press('A')
    pane.view.openNew({ project: 'Course.md' })
    await settle()
    expect(pane.input.value).toBe('')
    expect(pane.tabs).toEqual(['A', 'New chat', 'New chat'])
    await pane.press('New chat')
    expect(pane.input.value).toBe('half a question')
  })

  test('stays while a chat of another device is looked at', async () => {
    await pane.openElsewhere('far')
    await pane.changeShared([{ ...pane.shared[0], updatedAt: 2 }])
    await pane.press('A')
    expect(pane.input.value).toBe('half a message')
  })
})

describe('what is said to be given to the AI', () => {
  beforeEach(async () => {
    await pane.openPast('A')
    await pane.writeNotes('Course.md', ['Rooms/AGENTS.md'])
    pane.view.openNew({ project: 'Course.md' })
    await settle(400)
  })

  test('is of the chat on screen, whichever tab was there before', async () => {
    expect(pane.given).toEqual(['Given to the AIAGENTS.md'])
    await pane.press('A')
    expect(pane.given).toEqual([])
    await pane.press('New chat')
    expect(pane.given).toEqual(['Given to the AIAGENTS.md'])
  })

  test.each(['A', 'New terminal'])('is what the project has now, also when that was written while %s was on screen', async (other) => {
    await (other === 'A' ? pane.press('A') : pane.pick(other))
    await pane.writeNotes('Course.md', ['Rooms/CLAUDE.md'])
    await pane.press('New chat')
    await settle(400)
    expect(pane.given).toEqual(['Given to the AICLAUDE.md'])
  })

  test('changes nothing when a note is written while no chat is open, or once the pane is closed', async () => {
    await pane.press('New chat', 'close')
    await pane.press('A', 'close')
    await pane.writeNotes('Course.md', ['Rooms/CLAUDE.md'])
    expect(pane.screen).toBe('chat New chat')
    expect(pane.tabs).toEqual(['New chat'])
    const { contentEl } = pane.view
    await pane.close()
    await pane.writeNotes('Course.md', ['Rooms/AGENTS.md'])
    expect(contentEl.childElementCount).toBe(0)
    await pane.open()
  })
})

describe('that little is left of the plan of the AI', () => {
  afterEach(() => pane.use(0))

  test('is told in every chat, also after a terminal was over it, and until there is enough again', async () => {
    pane.addRun('A')
    pane.addRun('B')
    await pane.openRun('A')
    expect(pane.left).toBe('')
    await pane.use(88)
    expect(pane.left).toBe('12% left')
    await pane.openRun('B')
    await settle(400)
    expect(pane.left).toBe('12% left')

    await pane.pick('New terminal')
    expect(pane.screen).toBe('terminal Terminal')
    await pane.use(95)
    await pane.press('B')
    expect(pane.screen).toBe('chat B')
    expect(pane.left).toBe('5% left')
    await pane.use(10)
    expect(pane.left).toBe('')
  })

  test('is told by the chat in the middle, and what is beside that knows it only while it is', async () => {
    const isTold = (): boolean => pane.view.containerEl.classList.contains('has-quota')
    await pane.close()
    pane.withBot.push('A')
    await pane.use(88)
    await pane.open(['A'])
    await settle(400)
    expect(pane.left).toBe('12% left')
    expect(isTold()).toBe(true)
    pane.view.contentEl.querySelector<HTMLElement>('[data-chat="A"] > .ai-chat__tab-close')?.click()
    await settle(400)
    expect(pane.view.contentEl.querySelector('.ai-chat__tab.is-active')?.textContent).toContain('Home chat')
    expect(pane.input.value).toBe('')
    expect(pane.left).toBe('12% left')
    expect(isTold()).toBe(true)
    await pane.use(10)
    // Bot panes read the current quota when their chat is drawn.
    pane.view.contentEl.querySelector<HTMLElement>('.ai-chat__tab.is-home .ai-chat__tab-open')!.click()
    await settle(400)
    expect(pane.left).toBe('')
    expect(isTold()).toBe(false)
  })
})

describe('the chats with a Bot, in the middle', () => {
  const tab = (id: string, part = 'open'): HTMLElement => {
    const button = pane.view.contentEl.querySelector<HTMLElement>(`[data-chat="${id}"] > .ai-chat__tab-${part}`)
    if (!button) throw new Error(`No tab "${id}"`)
    return button
  }

  beforeEach(async () => {
    await pane.close()
    pane.withBot.push('A', 'B')
    await pane.open(['A', 'B'])
  })

  test('have no row of the right pane over them', () => {
    expect(pane.view.contentEl.querySelector('.ai-chat__pane-tabs')).toBeNull()
    expect(tab('A').getAttribute('aria-selected')).toBe('true')
  })

  test('a message that could not be sent is in its own chat again, with what was written since', async () => {
    const start = pane.waits.hold('resume A')
    await pane.send('to A')
    pane.write('more for A')
    tab('B').click()
    await settle()
    pane.write('for B')
    await start(new Error('No agent'))
    expect(pane.input.value).toBe('for B')
    tab('A').click()
    await settle()
    expect(pane.input.value).toBe('to A\nmore for A')
    tab('B').click()
    await settle()
    expect(pane.input.value).toBe('for B')
    expect(said()).not.toContainEqual(expect.stringContaining('was not sent'))
  })

  test('one whose tab was closed meanwhile is told about', async () => {
    const start = pane.waits.hold('resume A')
    await pane.send('to A')
    tab('A', 'close').click()
    await settle()
    await start(new Error('No agent'))
    expect(pane.input.value).toBe('')
    expect(said()).toContainEqual(expect.stringContaining('was not sent'))
  })

  test('a message to a chat that nothing was sent in before is in it again, once it could not be started and another tab is open', async () => {
    await pane.close()
    const run = pane.addRun('E', '', 'session E')
    await pane.open(['A', 'B'])
    pane.view.openRun('E')
    run.phase = { kind: 'ended' }
    await pane.change('E', { status: 'interrupted' })
    const start = pane.waits.hold('resume session E')
    await pane.send('to E')
    tab('B').click()
    await settle()
    await start(new Error('No agent'))
    expect(pane.input.value).toBe('')
    tab('E').click()
    await settle()
    expect(pane.input.value).toBe('to E')
  })

  test('a message that could not be sent is in its chat, once the Bot is looked at again before that is known', async () => {
    const start = pane.waits.hold('resume A')
    await pane.send('to A')
    await pane.close()
    await pane.open(['A', 'B'])
    await start(new Error('No agent'))
    expect(pane.input.value).toBe('to A')
    tab('B').click()
    await settle()
    tab('A').click()
    await settle()
    expect(pane.input.value).toBe('to A')
  })

  test('the terminals are left to the right pane, which says why one ended', async () => {
    pane.manager?.startShellSession({ name: 'Terminal' })
    await pane.change('shell 1', { status: 'failed', exitCode: null, terminalNotice: { kind: 'start-failed', message: 'Node.js was not found.', seq: 1 } })
    expect(said()).toEqual([])
    await pane.close()
    await pane.open()
    expect(said()).toEqual(['Node.js was not found.'])
  })

  test('a new chat that could not be started brings back none that was closed', async () => {
    tab('B', 'close').click()
    tab('A', 'close').click()
    await settle()
    const start = pane.waits.hold('start')
    pane.write('x')
    pane.write('')
    await start(new Error('No agent'))
    expect(said()).toContainEqual(expect.stringContaining('Could not start the chat'))
    expect(pane.view.contentEl.querySelector('.ai-chat__tab.is-active')?.textContent).toContain('Home chat')
    expect(pane.input.value).toBe('')
  })

  test('the cursor is in what was being written, once the Bot is looked at again', async () => {
    pane.write('half a message')
    await pane.close()
    await pane.open(['A', 'B'])
    expect(pane.input.value).toBe('half a message')
    expect(document.activeElement).toBe(pane.input)
  })
})

test.each(['right pane', 'Bot'])('the %s composer still replaces Stop with Send when writing', async where => {
  if (where === 'Bot') {
    await pane.close()
    pane.withBot.push('A')
    await pane.open(['A'])
  } else await pane.openPast('A')
  await pane.send('first')
  const talk = pane.talks.get('run of A')!
  Object.assign(talk, { canStop: true, phase: { kind: 'working' } })
  pane.write('')
  const stop = '.ai-chat__composer [aria-label="Stop"]'
  expect(pane.view.contentEl.querySelector(stop)).not.toBeNull()
  pane.write('later')
  expect(pane.view.contentEl.querySelector(stop)).toBeNull()
  expect(pane.view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__send')?.disabled).toBe(false)
})
