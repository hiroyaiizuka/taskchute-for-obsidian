import { selectChatKindFor } from './chatTabs/selectChatKind'
import { Notice } from 'obsidian'
import { ACTIONS } from './chatTabs/chatTabsActions'
import { World } from './chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatTabs/fakeObsidian')>('./chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeFitAddon }))

const image = { kind: 'image' as const, name: 'p.png', mimeType: 'image/png' as const, data: 'AAAA' }
let w: World
const original = World.leave
const wait = () => w.pass(1000)
const heard = () => w.processes.flatMap(p => p.messages)
const visible = (selector: string, root = w.pane!.el) => {
  if (selector.startsWith('[data-run]') || selector.startsWith('[data-session')) selectChatKindFor(root.querySelector(selector))
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(el => !el.closest('.is-hidden, [hidden]'))
}
async function press(selector: string, title?: string, root = w.pane!.el) {
  const target = visible(selector, root).find(el => !el.matches(':disabled') && (!title || el.textContent === title))
  expect(target).toBeDefined()
  target!.click()
  await wait()
}
async function send(text: string, picture = false) {
  w.pane!.view['screen']!.composer.restore({ text, attachments: picture ? [image] : [] })
  await wait()
  await press('.ai-chat__send')
}
async function reopen() {
  w.reload()
  await wait()
  await press('[data-run] .ai-chat__row-self')
}
function checkPicture() {
  expect(w.pane!.input!.value).toBe('')
  const rows = visible('.ai-chat__queued').filter(r => r.querySelector('.ai-chat__queued-text')?.textContent === 'picture')
  expect(rows).toHaveLength(1)
  expect(rows[0].querySelector('.ai-chat__queued-label')?.textContent).toBe('Delivery unconfirmed')
  expect(visible('button', rows[0]).map(b => b.textContent)).not.toContain('Resend')
  expect(heard().filter(t => t === 'picture')).toHaveLength(1)
  return rows[0]
}

beforeEach(async () => {
  jest.useFakeTimers()
  jest.mocked(Notice).mockClear()
  w = new World()
  w.canRead = true
  w.openPane()
  await wait()
  await press('[data-session="past-bot"] .ai-chat__row-self')
})
afterEach(() => {
  World.leave = original
  while (w.panes.length) w.closePane()
  w.manager?.dispose()
  jest.useRealTimers()
})

describe.each(['quit', 'killed', 'handled'] as const)('right Bot after %s', exit => {
  beforeEach(() => { World.leave = exit })

  test.each([false, true])('Continue keeps the unconfirmed image out of the box, waiting=%s', async waiting => {
    await send('picture', true)
    if (waiting) await send('next')
    w.processes.at(-1)!.die()
    await wait()
    await reopen()
    await press('button', 'Continue')
    ACTIONS.reply(w)
    await wait()
    const row = checkPicture()
    if (waiting) expect(visible('.ai-chat__queued').some(r => r.textContent?.includes('Not sentnext'))).toBe(true)
    expect(heard()).not.toContain('next')
    await press('[aria-label="Remove"]', undefined, row)
    await reopen()
    expect(visible('.ai-chat__queued').some(r => r.textContent?.includes('picture'))).toBe(false)
    expect(w.pane!.input!.value).toBe('')
    expect(heard().filter(t => t === 'picture')).toHaveLength(1)
  })

  test('the unconfirmed image survives another message and a stop', async () => {
    await send('picture', true)
    w.processes.at(-1)!.die()
    await wait()
    await reopen()
    checkPicture()
    await send('other')
    await press('.ai-chat__send[aria-label="Stop"]')
    checkPicture()
    await reopen()
    checkPicture()
  })

  test('a picture already handed over stays unconfirmed across a second restart', async () => {
    await send('picture', true)
    await reopen()
    checkPicture()
    await reopen()
    const row = checkPicture()
    await press('[aria-label="Remove"]', undefined, row)
    await reopen()
    expect(visible('.ai-chat__queued').some(r => r.textContent?.includes('picture'))).toBe(false)
  })

  test('a queued picture never handed to the AI stays in its row, and is not sent without the picture', async () => {
    await send('first')
    await send('picture', true)
    w.processes.at(-1)!.die()
    await wait()
    await reopen()
    await press('button', 'Continue')
    ACTIONS.reply(w)
    await wait()
    expect(heard()).toEqual(['first', 'Continue'])
    expect(w.pane!.input!.value).toBe('')
    const rows = visible('.ai-chat__queued').filter(r => r.querySelector('.ai-chat__queued-text')?.textContent === 'picture')
    expect(rows.map(r => r.querySelector('.ai-chat__queued-label')?.textContent)).toEqual(['Not sent'])
    await press('button', 'Send now', rows[0])
    expect(jest.mocked(Notice).mock.calls.map(([text]) => text)).toContain('Images were not saved. Attach them again before sending.')
    expect(visible('.ai-chat__queued-text').map(r => r.textContent)).toEqual(['first', 'picture'])
    expect(heard()).toEqual(['first', 'Continue'])
  })
})

test('closing the interrupted tab leaves its unconfirmed picture in the same run', async () => {
  World.leave = 'quit'
  await send('picture', true)
  w.processes.at(-1)!.die()
  await wait()
  await reopen()
  await press('.ai-chat__open-tab.is-active .ai-chat__open-tab-close')
  await reopen()
  checkPicture()
})

test('closing a live Bot tab after Continue warns before losing the unconfirmed row', async () => {
  World.leave = 'quit'
  await send('picture', true)
  w.processes.at(-1)!.die()
  await wait()
  await reopen()
  await press('button', 'Continue')
  ACTIONS.reply(w)
  await wait()
  checkPicture()
  await press('.ai-chat__open-tab.is-active .ai-chat__open-tab-close')
  await press('button', 'Stop and close', w.confirm)
  expect(w.confirm?.textContent).toContain('Close without saving')
  await press('button', 'Cancel', w.confirm)
  checkPicture()
})

describe('leaving a Bot chat with an unconfirmed picture', () => {
  beforeEach(async () => {
    World.leave = 'quit'
    await send('picture', true)
    await reopen()
    checkPicture()
  })

  test.each(['right', 'middle'])('%s keeps the partial reply and one unconfirmed picture when AI is turned off', async place => {
    if (place === 'middle') {
      w.closePane()
      w.openPane(true)
      await wait()
    }
    await press('button', 'Continue')
    const agent = w.processes.at(-1)!
    // A chunk only. The agent never finishes the turn or saves this in its history.
    agent.say('Part of the answer')
    await wait()
    const check = () => {
      checkPicture()
      expect(visible('.ai-chat__reply').map(el => el.textContent).filter(text => text === 'Part of the answer')).toHaveLength(1)
    }
    check()
    w.turnOff()
    await wait()
    await w.turnOn()
    await wait()
    if (place === 'right') await press('[data-run] .ai-chat__row-self')
    check()
    // A new renderer has no module-level cache of closed Bot tabs.
    const oldView = w.pane!.view
    w.closePane()
    w.reload()
    oldView['closed'].clear()
    w.openPane(place === 'middle')
    await wait()
    if (place === 'right') await press('[data-run] .ai-chat__row-self')
    check()
  })

  test.each(['before Continue', 'after Continue', 'plugin disabled'])('disposal keeps the row %s', async stage => {
    if (stage === 'after Continue') {
      await press('button', 'Continue')
      ACTIONS.reply(w)
      await wait()
    }
    w.turnOff()
    await wait()
    if (stage === 'plugin disabled') w.closePane()
    await w.turnOn()
    if (stage === 'plugin disabled') w.openPane()
    await wait()
    await press('[data-run] .ai-chat__row-self')
    checkPicture()
    await reopen()
    checkPicture()
  })

  test.each(['list without tab', 'list with tab', 'middle tab'])('%s asks before discarding, and respects both answers', async place => {
    const middle = place === 'middle tab'
    if (place === 'list without tab') {
      await press('.ai-chat__open-tab.is-active .ai-chat__open-tab-close')
      w.reload()
      await wait()
    }
    if (middle) {
      w.openPane(true)
      await wait()
      checkPicture()
    }
    const close = middle ? '.ai-chat__tab-close' : '[data-run] [aria-label="Stop and close"]'
    await press(close)
    expect(w.confirm?.textContent).toContain('picture')
    await press('button', 'Cancel', w.confirm)
    if (!middle) await press('[data-run] .ai-chat__row-self')
    checkPicture()
    await press(close)
    await press('button', 'Close without saving', w.confirm)
    if (middle) w.closePane()
    await wait()
    expect(visible('[data-run]')).toHaveLength(0)
    expect(visible('.ai-chat__queued')).toHaveLength(0)
    w.reload()
    await wait()
    expect(visible('[data-run]')).toHaveLength(0)
    await press('[data-session="past-bot"] .ai-chat__row-self')
    expect(visible('.ai-chat__queued')).toHaveLength(0)
    expect(w.pane!.input!.value).toBe('')
    expect(heard()).toEqual(['picture'])
  })
})

test('a stopped picture still attached in memory also needs confirmation', async () => {
  await send('picture', true)
  await press('.ai-chat__send[aria-label="Stop"]')
  await press('.ai-chat__open-tab.is-active .ai-chat__open-tab-close')
  await press('button', 'Stop and close', w.confirm)
  expect(w.confirm?.textContent).toContain('picture')
  await press('button', 'Cancel', w.confirm)
  expect(visible('.ai-chat__queued')[0]?.textContent).toContain('picture')
  expect(heard()).toEqual(['picture'])
})
