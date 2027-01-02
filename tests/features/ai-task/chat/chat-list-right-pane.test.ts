import { readFileSync } from 'fs'
import { resolve } from 'path'
import { ChatPane, past, settle } from './chatPane'
import { closeMenu, forgetElements, itemsOfMenu, resized } from '../chatTabs/fakeObsidian'

jest.mock('obsidian', () =>
  jest
    .requireActual<typeof import('../chatTabs/fakeObsidian')>('../chatTabs/fakeObsidian')
    .fakeObsidian(jest.requireActual<Record<string, unknown>>('../../../../__mocks__/obsidian.js')),
)
jest.mock('@/features/ai-task/ui/TerminalViewAdapter', () =>
  jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeTerminalScreen(),
)

const LIST_WIDTH_KEY = 'taskchute-plus.ai-chat-list-width.v1'
const LIST_CLOSED_KEY = 'taskchute-plus.ai-chat-list-closed.v1'
const BOT_KEYS = [
  'taskchute-plus.bot-widths.v1',
  'taskchute-plus.bot-list-closed.v1',
  'taskchute-plus.bot-side-closed.v1',
] as const

let pane: ChatPane
let root: HTMLElement
let width: number

function setWidth(px: number): void {
  width = px
  resized(root)
}

async function open(bot = false): Promise<void> {
  await pane.open(bot ? [] : undefined)
  root = pane.view.contentEl
  root.parentElement!.classList.add('workspace-leaf-content')
  root.classList.add('view-content')
}

function element(selector: string): HTMLElement {
  const el = root.querySelector<HTMLElement>(selector)
  if (!el) throw new Error(`Missing ${selector}`)
  return el
}

const handle = () => element('.taskchute-resize-handle')
const toggle = () => element('.ai-chat__toggle-list')
const listWidth = () => root.style.getPropertyValue('--ai-chat-list-width')
const styleOf = (selector: string) => getComputedStyle(element(selector))

function expectListOnly(): void {
  expect(styleOf('.ai-chat__chat').display).toBe('none')
  expect(styleOf('.ai-chat__list').display).toBe('flex')
  expect(getComputedStyle(handle()).display).not.toBe('none')
  expect(toggle().getAttribute('aria-expanded')).toBe('true')
  expect(toggle().matches(':disabled')).toBe(true)
  expect(pane.view.app.loadLocalStorage(LIST_CLOSED_KEY)).toBe(true)
}

function expectChatOnly(): void {
  expect(styleOf('.ai-chat__chat').display).toBe('flex')
  expect(styleOf('.ai-chat__list').display).toBe('none')
  expect(getComputedStyle(handle()).display).toBe('none')
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  expect(toggle().getAttribute('aria-label')).toBe('Open the list')
  expect(toggle().matches(':disabled')).toBe(false)
}

function expectIdleNewChat(): void {
  expectChatOnly()
  expect(pane.tabs).toEqual(['New chat'])
  expect(pane.screen).toBe('chat New chat')
  expect(pane.input.closest('.ai-chat__composer.is-hidden')).toBeNull()
  expect(pane.input.matches(':disabled, :read-only')).toBe(false)
  expect(pane.input.value).toBe('')
  expect(pane.view.app.loadLocalStorage(LIST_CLOSED_KEY)).toBe(true)
  expect(pane.runs.size).toBe(0)
  expect(pane.looked).toHaveLength(0)
  expect(pane.talks.size).toBe(0)
}

function dragHandle(handle: HTMLElement, fromX: number, toX: number): void {
  handle.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: fromX, pointerId: 1, bubbles: true }))
  handle.dispatchEvent(new PointerEvent('pointermove', { clientX: toX, pointerId: 1, bubbles: true }))
  handle.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 1, bubbles: true }))
}

async function startChat(): Promise<void> {
  closeMenu()
  const add = element('.ai-chat__new')
  expect(getComputedStyle(add).display).not.toBe('none')
  add.click()
  const choice = itemsOfMenu().find((item) => item.title === 'Claude' && !item.isLabel)
  expect(choice).toBeDefined()
  choice?.press()
  await settle()
  expect(pane.input).toBeInstanceOf(HTMLTextAreaElement)
}

const style = document.createElement('style')
beforeAll(() => {
  const css = readFileSync(resolve(__dirname, '../../../../styles.css'), 'utf8')
  const start = css.indexOf('.workspace-leaf-content .view-content.ai-chat {')
  style.textContent = css.slice(start, css.indexOf('.ai-chat__open-tab {', start))
  document.head.appendChild(style)
})

afterAll(() => style.remove())

beforeEach(async () => {
  jest.useFakeTimers()
  forgetElements()
  document.body.empty()
  width = 760
  jest.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
    return this.classList.contains('ai-chat') ? width : 0
  })
  pane = new ChatPane()
  const { history } = pane.manager!.getSessionHistory()!
  history.prepareSearch = () => Promise.resolve()
  history.page = () => Promise.resolve({ items: [], nextCursor: null })
  await open()
})

afterEach(async () => {
  await pane.close()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

test('places tabs, conversation, resize handle, and list in left-to-right DOM and Tab focus order', async () => {
  await startChat()
  const tabs = element('.ai-chat__pane-tabs')
  expect(Array.from(root.children)).toEqual([tabs, element('.ai-chat__chat'), handle(), element('.ai-chat__list')])
  expect(tabs.lastElementChild).toBe(toggle())
  expect(toggle().getAttribute('aria-expanded')).toBe('true')
  expect(toggle().getAttribute('aria-label')).toBe('Close the list')
  // Over the end of the row of the list, which leaves that room free.
  expect(getComputedStyle(toggle()).position).toBe('absolute')
  expect(getComputedStyle(toggle()).insetInlineEnd).toBe('var(--size-4-2)')

  const order = [element('.ai-chat__new'), toggle(), pane.input, handle(), element('.ai-chat__list button')]
  const stops = Array.from(root.querySelectorAll<HTMLElement>('button, textarea, input, [tabindex="0"]'))
  expect(stops.filter((el) => order.includes(el) && el.tabIndex === 0)).toEqual(order)
})

test('starts at 240px, widens on leftward drag, clamps to min 180px and conversation room, and stores in its own key', () => {
  expect(listWidth()).toBe('240px')
  dragHandle(handle(), 520, 460)
  expect(listWidth()).toBe('300px')
  expect(pane.view.app.loadLocalStorage(LIST_WIDTH_KEY)).toBe(300)
  dragHandle(handle(), 460, 640)
  expect(listWidth()).toBe('180px')
  expect(pane.view.app.loadLocalStorage(LIST_WIDTH_KEY)).toBe(180)
  setWidth(680)
  dragHandle(handle(), 500, 100)
  expect(listWidth()).toBe('360px')
  expect(pane.view.app.loadLocalStorage(LIST_WIDTH_KEY)).toBe(360)
  handle().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
  expect(listWidth()).toBe('344px')
  expect(pane.view.app.loadLocalStorage(LIST_WIDTH_KEY)).toBe(344)
  setWidth(640)
  expect(listWidth()).toBe('320px')
  setWidth(760)
  expect(listWidth()).toBe('344px')
  for (const key of BOT_KEYS) expect(pane.view.app.loadLocalStorage(key)).toBeNull()
})

test.each(['drag', 'ArrowLeft'])('%s at the width limit preserves the wider saved list', (action) => {
  setWidth(1000)
  dragHandle(handle(), 760, 500)
  expect(pane.view.app.loadLocalStorage(LIST_WIDTH_KEY)).toBe(500)
  setWidth(700)
  expect(listWidth()).toBe('380px')
  if (action === 'drag') dragHandle(handle(), 320, 280)
  else handle().dispatchEvent(new KeyboardEvent('keydown', { key: action }))
  expect(listWidth()).toBe('380px')
  setWidth(1000)
  expect([listWidth(), pane.view.app.loadLocalStorage(LIST_WIDTH_KEY)]).toEqual(['500px', 500])

  setWidth(700)
  dragHandle(handle(), 320, 340)
  setWidth(1000)
  expect(listWidth()).toBe('360px')
  expect(pane.view.app.loadLocalStorage(LIST_WIDTH_KEY)).toBe(360)
})

test('remembers width and closed state across ChatView reopen and allows starting a new chat with + while closed', async () => {
  await startChat()
  dragHandle(handle(), 520, 448)
  expect(listWidth()).toBe('312px')
  toggle().click()
  expectChatOnly()
  expect(pane.view.app.loadLocalStorage(LIST_CLOSED_KEY)).toBe(true)
  for (const key of BOT_KEYS) expect(pane.view.app.loadLocalStorage(key)).toBeNull()

  await pane.close()
  await open()
  expect(listWidth()).toBe('312px')
  expectIdleNewChat()
  pane.view.showList()
  expectListOnly()
  await startChat()
  expectIdleNewChat()
  await pane.send('First chat')
  await startChat()
  expect(pane.tabs).toHaveLength(2)
  expectChatOnly()
  expect(pane.runs.size).toBe(1)
  expect(pane.talks.get('new 1')?.sent).toEqual(['First chat'])
  toggle().click()
  expect(listWidth()).toBe('312px')
  expect(toggle().getAttribute('aria-expanded')).toBe('true')
  expect(toggle().getAttribute('aria-label')).toBe('Close the list')
  expect(pane.view.app.loadLocalStorage(LIST_CLOSED_KEY)).toBeNull()
})

test('the only visible list cannot be closed', () => {
  pane.view.showList()
  expect(styleOf('.ai-chat__chat').display).toBe('none')
  expect(toggle().matches(':disabled')).toBe(true)
  toggle().click()
  expect(styleOf('.ai-chat__list').display).toBe('flex')
  expect(pane.view.app.loadLocalStorage(LIST_CLOSED_KEY)).toBeNull()
})

test('closing the last tab leaves a fresh input in chat and keeps the list visible in list view', async () => {
  await startChat()
  toggle().click()
  const closed = element('.ai-chat__open-tab').dataset['tab']
  element('.ai-chat__open-tab-close').click()
  await settle()
  expectIdleNewChat()
  expect(element('.ai-chat__open-tab').dataset['tab']).not.toBe(closed)

  pane.view.showList()
  expectListOnly()
  element('.ai-chat__open-tab-button').focus()
  element('.ai-chat__open-tab-close').click()
  await settle()
  expect(pane.tabs).toEqual([])
  expectListOnly()
  await startChat()
  expectIdleNewChat()
})

test('the interrupted chat card reveals the list without changing the preference', async () => {
  pane.addRun('paused').phase = { kind: 'interrupted' }
  pane.view.openRun('paused')
  await settle()
  toggle().click()
  expectChatOnly()
  const button = element('.is-interrupted .ai-chat__card-buttons button:not(.mod-cta)')
  expect(button.textContent).toBe('Open the list of chats')
  button.click()
  await settle()
  expectListOnly()
  element('.ai-chat__open-tab-button').click()
  await settle()
  expectChatOnly()
})

test.each([760, 0])('Open AI chats at %ipx reveals the list when wide and preserves the preference', async (px) => {
  await startChat()
  toggle().click()
  setWidth(px)
  pane.view.showList()
  setWidth(760)
  expectListOnly()
  element('.ai-chat__open-tab-button').click()
  await settle()
  expectChatOnly()
})

async function showTemporaryList(): Promise<void> {
  pane.addRun('report')
  const { history } = pane.manager!.getSessionHistory()!
  history.page = () => Promise.resolve({ items: [{ ...past('earlier'), updatedAt: Date.now(), archived: false }], nextCursor: null })
  await startChat()
  toggle().click()
  pane.view.showList()
  await settle()
  expectListOnly()
}

function press(target: HTMLElement, key: string): KeyboardEvent {
  target.focus()
  expect(document.activeElement).toBe(target)
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

function chooseRow(selector: string): KeyboardEvent {
  return press(element(`${selector} .ai-chat__row-self`), 'Enter')
}

function searchField(): HTMLInputElement {
  const search = element('.ai-chat__list-search')
  search.classList.remove('is-hidden')
  return search.createEl('input', { attr: { type: 'search' } })
}

test('only Enter on the row itself cancels the default action before typing in the chat', async () => {
  await showTemporaryList()
  expect(press(searchField(), 'Enter').defaultPrevented).toBe(false)
  expect(press(element('[data-run="report"] .ai-chat__row-actions button'), 'Enter').defaultPrevented).toBe(false)
  expect(press(element('[data-run="report"] .ai-chat__row-self'), 'ArrowDown').defaultPrevented).toBe(false)
  expectListOnly()
  const enter = chooseRow('[data-run="report"]')
  expect(document.activeElement).toBe(pane.input)
  expect(enter.defaultPrevented).toBe(true)
})

test('finishing a past chat while searching moves focus to the list toggle, not the chat input', async () => {
  await showTemporaryList()
  const finish = pane.waits.hold('earlier')
  chooseRow('[data-session="earlier"]')
  const search = searchField()
  search.focus()
  search.value = 'another chat'
  await finish()
  expectChatOnly()
  expect(document.activeElement).toBe(toggle())
  expect(pane.input.value).toBe('')
  toggle().click()
  expect(search.value).toBe('another chat')
})

test('Enter on an ended chat without a session focuses the list toggle when the composer is hidden', async () => {
  Object.assign(pane.addRun('stopped'), { phase: { kind: 'ended' }, sessionId: undefined, isAlive: false })
  pane.runs.get('stopped')!.status = 'interrupted'
  await showTemporaryList()
  chooseRow('[data-run="stopped"]')
  await settle()
  expectChatOnly()
  expect(pane.input.closest('.ai-chat__composer.is-hidden')).not.toBeNull()
  expect(document.activeElement).toBe(toggle())
})

test.each(['[data-run="report"]', '[data-session="earlier"]'])('Enter on %s moves focus to the chat when the list disappears', async (selector) => {
  await showTemporaryList()
  chooseRow(selector)
  await settle()
  expectChatOnly()
  expect(document.activeElement?.tagName).toBe('TEXTAREA')
  expect(document.activeElement).toBe(pane.input)
})

test('opening a past chat leaves focus in the pane chosen while it was loading', async () => {
  await showTemporaryList()
  const finish = pane.waits.hold('earlier')
  chooseRow('[data-session="earlier"]')
  const editor = document.body.createEl('textarea')
  editor.focus()
  await finish()
  expectChatOnly()
  expect(document.activeElement).toBe(editor)
})

test('showing a different chat does not treat the focused row as a selection', async () => {
  await showTemporaryList()
  element('[data-session="earlier"] .ai-chat__row-self').focus()
  pane.view.openRun('report')
  await settle()
  expectChatOnly()
  expect(document.activeElement).not.toBe(pane.input)
})

const remote = { id: 'far', host: 'claude', name: 'Far', startedAt: 1, updatedAt: 1, project: 'Course.md', outputs: [] } as const

test('Enter on a chat from another computer focuses the list toggle when its row disappears', async () => {
  pane.shared = [remote]
  await showTemporaryList()
  chooseRow('[data-elsewhere="far"]')
  await settle()
  expectChatOnly()
  expect(pane.screen).toBe('elsewhere')
  expect(document.activeElement).toBe(toggle())
  toggle().click()
  expect(styleOf('.ai-chat__list').display).toBe('flex')
})

test('opening and updating a chat from another computer leaves focus in another pane', async () => {
  pane.shared = [remote]
  await showTemporaryList()
  const editor = document.body.createEl('textarea')
  editor.focus()
  await pane.view.openShared(remote.id)
  expectChatOnly()
  expect(document.activeElement).toBe(editor)
  await pane.changeShared([{ ...remote, name: 'Updated', updatedAt: 2 }])
  await settle(300)
  expect(element('.ai-chat__body .ai-chat__name').textContent).toBe('Updated')
  expect(document.activeElement).toBe(editor)
})

test.each(['[data-session="earlier"]', '[data-elsewhere="far"]'])('selecting %s leaves focus on its row when the list stays visible', async (selector) => {
  pane.shared = [remote]
  await showTemporaryList()
  element('.ai-chat__open-tab-button').click()
  await settle()
  toggle().click()
  await settle()
  chooseRow(selector)
  await settle()
  expect(styleOf('.ai-chat__list').display).toBe('flex')
  expect(document.activeElement).toBe(element(`${selector} .ai-chat__row-self`))
})

test('keeps narrow (< 640px) single-pane list/chat navigation and leaves onlyBot views untouched', async () => {
  await startChat()
  toggle().click()
  setWidth(639)
  expect(getComputedStyle(handle()).display).toBe('none')
  expect(styleOf('.ai-chat__chat').display).toBe('flex')
  expect(styleOf('.ai-chat__list').display).toBe('none')
  expect(getComputedStyle(toggle()).display).not.toBe('none')
  expect(toggle().getAttribute('aria-label')).toBe('Show the list')
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  await pane.showList()
  expect(styleOf('.ai-chat__chat').display).toBe('none')
  expect(styleOf('.ai-chat__list').display).toBe('flex')
  // The row of the list takes the place of the tabs; the button stays.
  expect(styleOf('.ai-chat__list').gridRow).toBe('1 / -1')
  expect(styleOf('.ai-chat__pane-tabs').visibility).toBe('hidden')
  expect(getComputedStyle(toggle()).visibility).toBe('visible')
  expect(toggle().getAttribute('aria-label')).toBe('Back to the chat')
  expect(toggle().getAttribute('aria-expanded')).toBe('true')
  expect(pane.view.app.loadLocalStorage(LIST_CLOSED_KEY)).toBe(true)
  setWidth(640)
  expectListOnly()
  element('.ai-chat__open-tab-button').click()
  await settle()
  expectChatOnly()

  await pane.close()
  await open(true)
  expect(root.hasClass('is-only-chat')).toBe(true)
  expect(root.querySelector('.ai-chat__pane-tabs, .taskchute-resize-handle, .ai-chat__list')).toBeNull()
})

test('styles.css keeps conversation in left column 1, puts wide list in right column 3, and hides handle and list when closed', async () => {
  setWidth(640)
  await startChat()
  const input = pane.input
  expect(getComputedStyle(root).gridTemplateColumns).toBe('minmax(0, 1fr) 0 var(--ai-chat-list-width)')
  expect(styleOf('.ai-chat__list').gridColumn).toBe('3')
  expect(styleOf('.ai-chat__list').gridRow).toBe('1 / -1')
  expect(styleOf('.ai-chat__list').display).toBe('flex')
  expect(getComputedStyle(handle()).gridColumn).toBe('2')
  expect(getComputedStyle(handle()).display).not.toBe('none')
  expect(toggle().getAttribute('aria-label')).toBe('Close the list')
  expect(styleOf('.ai-chat__pane-tabs').gridColumn).toBe('1')
  expect(styleOf('.ai-chat__chat').gridColumn).toBe('1')
  toggle().click()
  expect(getComputedStyle(root).gridTemplate).toBe('auto minmax(0, 1fr) / minmax(0, 1fr)')
  expect(getComputedStyle(root).gridTemplateColumns).not.toContain('var(--ai-chat-list-width)')
  expect(styleOf('.ai-chat__list').display).toBe('none')
  expect(getComputedStyle(handle()).display).toBe('none')
  expect(styleOf('.ai-chat__pane-tabs').gridColumn).toBe('1')
  expect(styleOf('.ai-chat__chat').gridColumn).toBe('1')
  expect(styleOf('.ai-chat__chat').display).toBe('flex')
  expect(pane.input).toBe(input)
})
