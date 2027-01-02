/**
 * In a narrow pane one button at the top right leads from a chat to the list
 * and back (LEV-861): what is written, waits or is on its way stays with its
 * chat, goes out once, and goes to no other chat, however often it is pressed.
 */
import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import type { BeforeFirst } from '@/features/ai-task/types'
import { ACTIONS, act, type ActionName, type Step } from '../chatTabs/chatTabsActions'
import { orderOf } from '../chatTabs/chatTabsOrders'
import { run } from '../chatTabs/chatTabsRules'
import { World, type Pane } from '../chatTabs/chatTabsWorld'
import { resized } from '../chatTabs/fakeObsidian'

jest.mock('obsidian', () => jest.requireActual('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')))
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual('../chatTabs/fakeShells').FakeFitAddon }))

const PICTURE = { kind: 'image', name: 'plan.png', mimeType: 'image/png', data: 'AAAA' } as const
const NOTE = { kind: 'note', name: 'Report', path: 'Report.md' } as const

/** More of them at the desk: CHAT_TABS_RUNS=2000. */
const ORDERS = Number(process.env.CHAT_TABS_RUNS ?? 40)

let w: World

beforeEach(async () => {
  jest.useFakeTimers()
  w = new World()
  w.isNarrow = true
  w.openPane()
  await w.pass(500)
})

afterEach(() => {
  jest.restoreAllMocks()
  while (w.pane) w.closePane()
  w.manager?.dispose()
  jest.useRealTimers()
})

const pane = (): Pane => w.pane!
const toggle = (): HTMLButtonElement => pane().find<HTMLButtonElement>('.ai-chat__toggle-list')!

async function press(times = 1): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    expect(toggle().disabled).toBe(false)
    toggle().click()
    await w.pass(500)
  }
}

async function go(...steps: ActionName[]): Promise<void> {
  for (const step of steps) {
    const done = act(step, w)
    if (!done) throw new Error(`Nothing to press for ${step} on ${pane().shown}`)
    await w.pass(500)
  }
}

async function write(text: string, isSent = false): Promise<void> {
  const input = pane().input!
  input.value = text
  input.dispatchEvent(new Event('input'))
  if (isSent) expect(ACTIONS.send(w, pane())).toEqual({ sent: true })
  await w.pass(500)
}

const attach = (text: string): void => pane().view['screen']!.composer.restore({ text, attachments: [PICTURE, NOTE] })
const sent = (): string[][] => w.processes.map(({ messages }) => [...messages])

/** What the person can see of the chat, and what the AIs got. */
function seen(): unknown {
  const { view, shown, tabs, el, xterm } = pane()
  const texts = (selector: string) => Array.from(el.querySelectorAll(`.ai-chat__body ${selector}`), (each) => each.textContent)
  return {
    shown,
    tabs: tabs.map(({ id, name }) => [id, name]),
    box: xterm ? undefined : view['screen']?.composer.draft,
    said: texts('.ai-chat__user-text'),
    replies: texts('.ai-chat__reply'),
    waiting: texts('.ai-chat__queued-text'),
    labels: texts('.ai-chat__queued-label'),
    cards: texts('.ai-chat__card-title'),
    sent: sent(),
    alive: w.processes.map(({ isAlive }) => isAlive),
  }
}

async function there(times: number): Promise<void> {
  const before = seen()
  const chat = pane().shown
  await press()
  expect(pane().shown).toBe('list')
  await press()
  expect(pane().shown).toBe(chat)
  expect(seen()).toEqual(before)
  await press(times - 2)
  expect(seen()).toEqual(before)
}

describe('ten presses change nothing in', () => {
  test('a new chat with words, a picture and a note, which then go out once', async () => {
    await go('new')
    attach('Half a thought')
    await there(10)
    await go('send')
    expect(sent().flat()).toEqual(['Half a thought'])
  })

  test('a chat whose AI is still starting, with another message behind the first', async () => {
    await go('new:course')
    w.holding = 'send'
    await write('First', true)
    await write('Second', true)
    await write('Still writing')
    expect(w.waits.length).toBeGreaterThan(0)
    expect(sent().flat()).toEqual([])
    await there(10)
    w.holding = null
    while (w.waits.length) await go('disk')
    await go('reply')
    expect(sent().flat()).toEqual(['First', 'Second'])
    expect(pane().input!.value).toBe('Still writing')
  })

  test('a past chat that is being started again', async () => {
    await go('row:a')
    w.holding = 'send'
    await write('Go on', true)
    expect(w.waits.length).toBeGreaterThan(0)
    await there(10)
    w.holding = null
    while (w.waits.length) await go('disk')
    expect(sent().flat()).toEqual(['Go on'])
    expect(w.sessions.get('past-a')!.said.at(-1)).toEqual({ by: 'user', text: 'Go on' })
  })

  test('a chat in the middle of a reply, with a message that waits and words in the box', async () => {
    await go('new')
    await write('One', true)
    await write('Two', true)
    attach('Three')
    await there(10)
    expect(sent().flat()).toEqual(['One'])
    await go('reply')
    expect(sent().flat()).toEqual(['One', 'Two'])
    expect(pane().view['screen']!.composer.draft).toEqual({ text: 'Three', attachments: [PICTURE, NOTE] })
  })

  test('a waiting message that is being handed over in the middle of a reply', async () => {
    await go('new')
    await write('One', true)
    await write('Two', true)
    w.holding = 'now'
    await go('now')
    expect(w.waits.length).toBeGreaterThan(0)
    await there(10)
    w.holding = null
    await go('disk', 'reply')
    expect(sent().flat()).toEqual(['One', 'Two'])
  })

  test('a chat that was stopped, whose waiting message stays unsent', async () => {
    await go('new')
    await write('One', true)
    await write('Two', true)
    pane().find('.ai-chat__send')!.click()
    await w.pass(500)
    await write('Three')
    await there(10)
    await w.pass(5000)
    expect(sent().flat()).toEqual(['One'])
  })

  test('a chat whose AI ended before it was known whether the message arrived', async () => {
    await go('new')
    await write('One', true)
    await write('Two', true)
    await go('agent ends')
    await write('Three')
    await there(10)
    await w.pass(5000)
    expect(sent().flat()).toEqual(['One'])
  })

  test('the copy of a closed chat, whose message may not have arrived', async () => {
    await go('new', 'write', 'send', 'x:0', 'yes', 'row:live')
    expect(pane().find('.ai-chat__queued-label')?.textContent).toBe('Delivery unconfirmed')
    await there(10)
    expect(w.processes).toHaveLength(1)
  })

  test('a terminal, over a chat with words in the box', async () => {
    await go('row:a')
    attach('Under the terminal')
    await go('term', 'key')
    const shell = w.broker.shells[0]
    await there(10)
    expect(pane().showsTerminal).toBe(true)
    await go('key')
    expect(shell.keys).toBe('kk')
    await go('tab:0')
    expect(pane().view['screen']!.composer.draft).toEqual({ text: 'Under the terminal', attachments: [PICTURE, NOTE] })
  })

  test('the chat of another computer, which has no tab', async () => {
    await go('row:far')
    await there(10)
    expect(pane().shown).toBe('far')
  })
})

test('a chat that waits for a sign-in is there again, and after it each message goes out once', async () => {
  await go('new')
  await write('One', true)
  const methods = [{ id: 'browser', name: 'In the browser' }] as never[]
  const [process] = w.processes
  process.signInMethods = methods
  process.fail(Object.assign(new AcpAuthRequiredError('', methods), { refused: true }))
  await w.pass(500)
  await write('Two', true)
  const chat = pane().view['conversation']!
  expect(chat.phase.kind).toBe('signIn')
  await there(10)
  expect(pane().view['conversation']).toBe(chat)
  expect(chat.phase.kind).toBe('signIn')
  expect(sent().flat()).toEqual(['One'])
  if (chat.phase.kind === 'signIn') await chat.signIn(chat.phase.methods[0])
  await w.pass(500)
  while (w.processes.some(({ isWorking, isAlive }) => isWorking && isAlive)) await go('reply')
  // The first was refused for the sign-in, and is asked again.
  expect(sent().flat()).toEqual(['One', 'One', 'Two'])
})

test('pressed again at once, before anything is drawn, it ends where the last press leads', async () => {
  await go('row:a')
  await write('Kept')
  for (let i = 0; i < 10; i += 1) toggle().click()
  await w.pass(1000)
  expect(pane().shown).toBe('claude:past-a')
  expect(pane().input!.value).toBe('Kept')
  for (let i = 0; i < 9; i += 1) toggle().click()
  await w.pass(1000)
  expect(pane().shown).toBe('list')
  expect(pane().tabs).toHaveLength(1)
})

test('the first message that was not sent is opened again from its row, and sends nothing by itself', async () => {
  const entry: BeforeFirst = {
    owner: { host: 'claude', surface: 'right', runId: 'pre861', tabId: '00000000-0000-4000-8000-000000000861' },
    revision: 1, unissued: true, draft: 'draft861',
    rows: [{ id: 'msg861', attempt: 1, text: 'words861', hasImage: false, evidence: 'notDelivered', intent: 'closed' }],
  }
  const deps = w.manager!['deps']
  Object.assign(w['app'].vault, deps.app.vault)
  Object.assign(deps, { app: w['app'] })
  expect(deps.sessionState?.saveBeforeFirst?.(entry)).toBe('saved')
  w.closePane()
  w.openPane()
  await w.pass(500)
  await press()
  await go('row:live')
  const words = () => Array.from(pane().el.querySelectorAll('.ai-chat__queued-text'), (el) => el.textContent)
  expect(words()).toEqual(['words861'])
  for (let i = 0; i < 5; i += 1) {
    await press()
    expect(pane().shown).toBe('list')
    await press()
    expect(words()).toEqual(['words861'])
    expect(pane().el.textContent.split('words861')).toHaveLength(2)
    expect(pane().tabs.filter(({ id }) => id === 'pre861')).toHaveLength(1)
  }
  expect(w['storage'].get('taskchute-plus.ai-chat-recovery.v1.before')).toEqual([entry])
  expect(w.processes).toHaveLength(0)
})

describe('while the list is there', () => {
  test('another chat is chosen: the button leads back to that one, and each keeps its words', async () => {
    await go('row:a')
    await write('For A')
    await press()
    await go('row:b')
    await write('For B')
    await there(10)
    expect(pane().shown).toBe('claude:past-b')
    await go('tab:0')
    expect(pane().input!.value).toBe('For A')
  })

  test('the chat is closed with × in the list: there is nothing to go back to', async () => {
    await go('new')
    await write('One', true)
    await go('reply')
    await press()
    expect(pane().shown).toBe('list')
    expect(toggle().disabled).toBe(false)
    await go('row:close')
    if (w.confirm) await go('yes')
    expect(pane().shown).toBe('list')
    expect(toggle().disabled).toBe(true)
    toggle().click()
    await w.pass(500)
    expect(pane().shown).toBe('list')
  })

  test('the shell ends: there is no terminal to go back to', async () => {
    await go('term')
    await press()
    await go('shell ends')
    await w.pass(1000)
    expect(pane().shown).toBe('list')
    expect(toggle().disabled).toBe(true)
  })

  test.each(['deleted', 'archived'])('the past chat is %s: what was written in it is there all the same', async (kind) => {
    await go('row:a')
    await write('Kept')
    await press()
    if (kind === 'deleted') w.sessions.delete('past-a')
    else {
      pane().find('[data-session="past-a"] [aria-label="Archive"]')!.click()
      await w.pass(500)
      expect(pane().find('[data-session="past-a"]:not(.is-hidden)')).toBeUndefined()
    }
    await press()
    expect(pane().shown).toBe('claude:past-a')
    expect(pane().input!.value).toBe('Kept')
    expect(sent().flat()).toEqual([])
  })

  test('with nothing to go back to, a new chat and the rows still lead to the chats, and from there to the terminal', async () => {
    await go('term', 'key', 'new')
    await write('One', true)
    await go('reply')
    await press()
    await go('row:close')
    if (w.confirm) await go('yes')
    expect(toggle().disabled).toBe(true)
    pane().find('.ai-chat__list-nav-button')!.click()
    await w.pass(500)
    expect(pane().input).toBeDefined()
    await go('tab:0')
    expect(pane().showsTerminal).toBe(true)
    await there(10)
    await go('row:a')
    expect(pane().shown).toBe('claude:past-a')
    await go('tab:0', 'key')
    expect(w.broker.shells[0].keys).toBe('kk')
  })

  test('the pane gets wide and narrow again between two chats: the button still leads to the one of before', async () => {
    await go('row:a')
    await write('For A')
    await go('row:b')
    await write('For B')
    await go('tab:0')
    for (let i = 0; i < 3; i += 1) {
      await press()
      for (const isNarrow of [false, true]) {
        w.isNarrow = isNarrow
        resized(pane().el)
        await w.pass(500)
      }
      await press()
      expect(pane().shown).toBe('claude:past-a')
      expect(pane().input!.value).toBe('For A')
    }
  })

  test('AI is turned off: the button rests until a chat is there again', async () => {
    await go('new')
    await write('One', true)
    await press()
    expect(pane().shown).toBe('list')
    await go('off')
    expect(toggle().disabled).toBe(true)
    await w.turnOn()
    await w.pass(1000)
    expect(pane().shown).not.toBe('list')
    expect(toggle().disabled).toBe(false)
    expect(sent().flat()).toEqual(['One'])
  })

  test('the same chat goes on in another pane: its answer is there, and the words here stay', async () => {
    await go('new')
    await write('One', true)
    await write('Mine')
    await press()
    expect(pane().shown).toBe('list')
    await go('pane:2')
    await go('row:live')
    await write('Two', true)
    await go('reply', 'pane:other')
    await press()
    expect(pane().input!.value).toBe('Mine')
    expect(pane().el.querySelector('.ai-chat__body')!.textContent).toContain('Reply 1')
    expect(sent().flat()).toEqual(['One', 'Two'])
  })

  test.each(['chat', 'terminal'])('the pane gets wide and narrow again: the %s is there as before', async (kind) => {
    await go('row:a')
    attach('Kept')
    if (kind === 'terminal') await go('term')
    const { shown } = pane()
    await press()
    for (const isNarrow of [false, true]) {
      w.isNarrow = isNarrow
      resized(pane().el)
      await w.pass(500)
      expect(pane().shown).toBe('list')
      // Beside the list there is nothing that it could make room for.
      expect(toggle().disabled).toBe(!isNarrow)
    }
    await press()
    expect(pane().shown).toBe(shown)
    if (kind === 'terminal') await go('tab:0')
    expect(pane().view['screen']!.composer.draft).toEqual({ text: 'Kept', attachments: [PICTURE, NOTE] })
  })
})

test('a chat on screen keeps its words as the pane gets wide, where the button closes the list instead', async () => {
  await go('row:a')
  await write('Kept')
  w.isNarrow = false
  resized(pane().el)
  await w.pass(500)
  expect(toggle().getAttribute('aria-label')).toBe('Close the list')
  await press()
  expect(pane().shown).toBe('claude:past-a')
  expect(toggle().getAttribute('aria-label')).toBe('Open the list')
  w.isNarrow = true
  resized(pane().el)
  await w.pass(500)
  expect(toggle().getAttribute('aria-label')).toBe('Show the list')
  await there(10)
  expect(pane().input!.value).toBe('Kept')
})

test('a pane that was opened at its list leads back to its empty chat, where + makes no second one', async () => {
  pane().view.showList()
  await w.pass(500)
  await press()
  expect(pane().input!.value).toBe('')
  await go('new')
  expect(pane().tabs).toHaveLength(1)
})

test('the card of a chat leads to the list, and the button back to that chat', async () => {
  await go('new')
  await write('One', true)
  await go('agent ends')
  const { shown } = pane()
  await go('card:list')
  expect(pane().shown).toBe('list')
  await press()
  expect(pane().shown).toBe(shown)
  expect(sent().flat()).toEqual(['One'])
})

/** The eight rules of the tabs, in many orders: the list, and back, after each step break none that the order alone keeps. */
test('the list and back after every step breaks nothing', async () => {
  const broken: string[] = []
  let backs = 0
  const keysOf = async (steps: Step[]) => {
    const { broken, did } = await run(steps)
    backs += did.filter((step) => step === 'back').length
    return new Map(broken.map(({ key, detail }) => [key, detail]))
  }
  for (let seed = 1; seed <= ORDERS; seed += 1) {
    const order: Step[] = ['narrow', ...orderOf(seed)]
    const through = await keysOf(order.flatMap((step): Step[] => [step, 'list', 'back']))
    if (!through.size) continue
    const plain = await keysOf(order)
    for (const [key, detail] of through) if (!plain.has(key)) broken.push(`${seed}: ${key} ${detail} (${order.join(', ')})`)
  }
  expect(broken).toEqual([])
  expect(backs).toBeGreaterThan(ORDERS)
}, 600_000)
