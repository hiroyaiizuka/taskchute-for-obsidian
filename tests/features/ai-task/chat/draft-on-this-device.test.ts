/**
 * What is written in a chat on the right and not sent is kept on this device:
 * when it goes there, when it is thrown away, and that it is in no other chat.
 * The real pane and the real manager; everything is pressed on screen.
 */
import { Notice } from 'obsidian'
import { ACTIONS, type ActionName } from '../chatTabs/chatTabsActions'
import { World, type Pane } from '../chatTabs/chatTabsWorld'

jest.mock('obsidian', () => jest.requireActual('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')))
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual('../chatTabs/fakeShells').FakeFitAddon }))

const KEY = 'taskchute-plus.ai-chat-drafts.v1'
const NOT_SAVED = 'Draft not saved. Copy your text before leaving this pane.'
let w: World
const wait = (): Promise<void> => w.pass(500)
const pane = (): Pane => w.pane!
const disk = (): Map<string, unknown> => w['storage']
const drafts = (): string[] => Object.values((disk().get(KEY) ?? {}) as Record<string, string>)
const sent = (): string[] => w.processes.flatMap(({ messages }) => messages)

beforeEach(async () => {
  jest.useFakeTimers()
  w = new World()
  w.canRead = true
  w.openPane()
  await wait()
})
afterEach(() => {
  while (w.pane) w.closePane()
  w.manager?.dispose()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

async function act(name: ActionName): Promise<void> {
  const press = ACTIONS[name] as (world: World, on: Pane) => unknown
  if (!press(w, pane())) throw new Error(`Nothing to press for ${name}`)
  await wait()
}
async function write(text: string, on = pane()): Promise<void> {
  const input = on.input!
  input.value = text
  input.dispatchEvent(new Event('input'))
  await wait()
}
async function say(text: string): Promise<void> {
  await write(text)
  await act('send')
  await act('reply')
}
async function press(el: HTMLElement | undefined): Promise<void> {
  if (!el) throw new Error('Nothing to press')
  el.click()
  await wait()
}
const shownTab = (): { button?: HTMLElement; close?: HTMLElement } => pane().tabs.find(({ id }) => id === pane().shown)!
async function boxes(): Promise<string[]> {
  const found: string[] = []
  for (const { id } of pane().tabs) {
    await press(pane().tabs.find((tab) => tab.id === id)?.button)
    found.push(pane().input?.value ?? '(no box)')
  }
  return found
}
async function again(): Promise<void> {
  w.reload()
  await wait()
}

const EMPTY: ActionName[] = ['new', 'new:course', 'bot']
test.each(EMPTY)('× on a chat that nothing was sent in throws its text away (%s)', async (start) => {
  await act(start)
  await write('half')
  expect(drafts()).toEqual(['half'])
  await press(shownTab().close)
  expect(drafts()).toEqual([])
  await again()
  expect(await boxes()).not.toContain('half')
})
test.each(EMPTY)('Obsidian that closes does not throw it away (%s)', async (start) => {
  await act(start)
  await write('half')
  w.closePane()
  expect(drafts()).toEqual(['half'])
  w.openPane()
  await wait()
  await again()
  expect(drafts()).toEqual(['half'])
  expect((await boxes()).filter((text) => text === 'half')).toHaveLength(1)
  await again()
  expect(drafts()).toEqual(['half'])
})
test('an empty tab that was not looked at since is thrown away too', async () => {
  await act('new')
  await write('half')
  await act('row:a')
  await again()
  expect(drafts()).toEqual(['half'])
  const hidden = pane().tabs.find(({ id }) => id !== pane().shown)!
  await press(hidden.close)
  expect(drafts()).toEqual([])
})

test('every chat has its own text, also after Obsidian was opened again', async () => {
  const texts = ['one', 'two', 'three', 'four']
  await act('new')
  await say('First')
  await write(texts[0])
  await act('new:course')
  await say('Second')
  await write(texts[1])
  await act('row:a')
  await write(texts[2])
  await act('new')
  await write(texts[3])
  expect(await boxes()).toEqual(texts)
  expect(drafts().sort()).toEqual([...texts].sort())
  await again()
  expect(await boxes()).toEqual(texts)
  await act('row:b')
  expect(pane().input?.value).toBe('')
  await act('bot')
  expect(pane().input?.value).toBe('')
  expect(sent()).toEqual(['First', 'Second'])
})

test('only the text is kept, not a picture', async () => {
  await act('new')
  await write('half')
  const picture = { name: 'a.png', type: 'image/png', size: 4, arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)) }
  pane().input!.dispatchEvent(Object.assign(new Event('paste'), { clipboardData: { files: [picture] } }))
  await wait()
  expect(pane().el.querySelectorAll('.ai-chat__composer img')).toHaveLength(1)
  expect(drafts()).toEqual(['half'])
  expect(JSON.stringify([...disk()])).not.toContain('a.png')
})

test('text that is put in the box without typing is kept', async () => {
  await act('new')
  await say('First')
  await write('waits')
  await act('send')
  await write('later')
  await act('send')
  expect(drafts()).toEqual([])
  const pencil = pane().el.querySelector<HTMLElement>('.ai-chat__queued [aria-label="Edit"]') ?? undefined
  await press(pencil)
  expect(pane().input?.value).toBe('later')
  expect(drafts()).toEqual(['later'])
})

test('a message stays on the device until the chat that is started again has it', async () => {
  await act('row:a')
  await write('go on')
  w.holding = 'start'
  const writes = jest.spyOn(disk(), 'set')
  ACTIONS.send(w, pane())
  await wait()
  expect(sent()).toEqual([])
  expect(drafts()).toEqual(['go on'])
  // Not for a moment without it either.
  expect(writes.mock.calls.filter(([key]) => key === KEY)).toEqual([])
  // More can be written meanwhile.
  await write('and more')
  expect(drafts()).toEqual(['go on\nand more'])
  w.holding = null
  w.waits.splice(0).forEach(({ answer }) => answer(true))
  await wait()
  expect(sent()).toEqual(['go on'])
  expect(pane().input?.value).toBe('and more')
  expect(drafts()).toEqual(['and more'])
})
test.each(['stays', 'goes to another chat'])('a message that could not be sent is in its box, and on the device (%s)', async (where) => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  await act('row:a')
  await write('go on')
  w.holding = 'start'
  ACTIONS.send(w, pane())
  await wait()
  if (where !== 'stays') await act('row:b')
  w.holding = null
  w.waits.splice(0).forEach(({ answer }) => answer(false))
  await wait()
  expect(sent()).toEqual([])
  expect(drafts()).toEqual(['go on'])
  await again()
  expect((await boxes()).filter((text) => text === 'go on')).toHaveLength(1)
})

test('the text of a chat that is closed is in one place only', async () => {
  await act('new')
  await say('First')
  await write('half')
  await press(shownTab().close)
  ACTIONS.yes(w, pane())
  await wait()
  expect(w.manager!.chatRecoveries().map(({ draft }) => draft)).toEqual(['half'])
  expect(drafts()).toEqual([])
})

test('a device that cannot keep it says so once, and writing goes on', async () => {
  await act('new')
  await say('First')
  await write('old')
  const set = disk().set.bind(disk())
  const full = jest.spyOn(disk(), 'set').mockImplementation((key, value) => {
    if (key === KEY) throw new Error('Full')
    return set(key, value)
  })
  jest.mocked(Notice).mockClear()
  await write('newer')
  await write('newer still')
  expect(jest.mocked(Notice).mock.calls.filter(([text]) => text === NOT_SAVED)).toHaveLength(1)
  expect(pane().input?.value).toBe('newer still')
  await act('row:a')
  await press(pane().tabs[0].button)
  expect(pane().input?.value).toBe('newer still')
  full.mockRestore()
  await wait()
  await write('newest')
  expect(drafts()).toEqual(['newest'])
  await act('send')
  expect(drafts()).toEqual([])
  expect(sent()).toEqual(['First', 'newest'])
})

test('what is not understood on the device is not replaced', async () => {
  disk().set(KEY, ['of another version'])
  await act('new')
  await write('half')
  expect(pane().input?.value).toBe('half')
  expect(disk().get(KEY)).toEqual(['of another version'])
})

test('two panes in the same chat: the last one that was written in is kept, no box changes by itself', async () => {
  await act('row:a')
  await write('left')
  const first = pane()
  w.openPane()
  await wait()
  await act('row:a')
  await write('right')
  expect(first.input?.value).toBe('left')
  expect(drafts()).toEqual(['right'])
  await write('', first)
  expect(pane().input?.value).toBe('right')
  expect(drafts()).toEqual(['right'])
})
