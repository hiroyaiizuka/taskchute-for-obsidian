import type { App } from 'obsidian'
import type { TaskChuteSettings } from '@/types'
import { ChatComposer } from '@/features/ai-task/ui/chat/ChatComposer'
import { drawSharedChat } from '@/features/ai-task/ui/chat/sharedChatPane'
import { fakeConversation } from './fakeAcpClient'

beforeAll(() => {
  window.ResizeObserver = class {
    observe = jest.fn()
    unobserve = jest.fn()
    disconnect = jest.fn()
  }
})

afterEach(() => document.body.empty())

function mount() {
  const { chat } = fakeConversation()
  const parent = document.body.createDiv()
  const options = {
    conversation: chat, app: {} as App, recordsFolder: () => '', isOver: false, hosts: ['claude'] as const,
    settings: {} as TaskChuteSettings, onOpenNewTab: jest.fn(), onSend: jest.fn(() => false),
    manualQueue: true, readOnly: false, onDraft: jest.fn(), beforeStop: jest.fn(),
  }
  const composer = new ChatComposer(parent, options)
  const input = parent.querySelector('textarea')!
  const send = parent.querySelector<HTMLButtonElement>('.ai-chat__send')!
  return { composer, options, parent, input, send, chat }
}

test('accepts a project draft before clearing it, including note and image', () => {
  const { composer, options, input, send } = mount()
  const draft = { text: 'ready', attachments: [
    { kind: 'image', mimeType: 'image/png', data: 'YQ==', name: 'plan.png' },
    { kind: 'note', path: 'Plan.md', name: 'Plan' },
  ] } as const
  composer.restore(draft)
  send.click()
  expect(options.onSend).toHaveBeenCalledWith(draft)
  expect(composer.draft).toEqual(draft)
  options.onSend.mockImplementation(() => input.value === 'ready')
  send.click()
  expect(composer.draft).toEqual({ text: '', attachments: [] })
  composer.destroy()
})

test('a read-only project draft cannot be submitted or change settings', () => {
  const { composer, options, input, parent } = mount()
  composer.restore({ text: 'mine', attachments: [] })
  options.readOnly = true
  composer.setOptions(options)
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  expect(options.onSend).not.toHaveBeenCalled()
  expect(input.readOnly).toBe(true)
  expect(Array.from(parent.querySelectorAll('.ai-chat__composer-tools button:enabled'))).toHaveLength(0)
  composer.destroy()
})

test('replaces a saved revision without prepending or publishing it as an edit', () => {
  const { composer, options, input } = mount()
  composer.replaceDraft({ text: 'first', attachments: [] })
  composer.replaceDraft({ text: 'second', attachments: [] })
  input.setSelectionRange(1, 3)
  composer.render()
  expect(input.value).toBe('second')
  expect(input.selectionStart).toBe(1)
  expect(input.selectionEnd).toBe(3)
  expect(options.onDraft).not.toHaveBeenCalled()
  composer.destroy()
})

test('manual waiting text and stop hook apply only to the project queue', () => {
  const { composer, options, input, send, chat } = mount()
  jest.spyOn(chat, 'phase', 'get').mockReturnValue({ kind: 'working' })
  jest.spyOn(chat, 'canStop', 'get').mockReturnValue(true)
  const stop = jest.spyOn(chat, 'stopReply').mockImplementation(() => {
    expect(options.beforeStop).toHaveBeenCalledTimes(1)
  })
  composer.render()
  send.click()
  expect(stop).toHaveBeenCalledTimes(1)
  composer.replaceDraft({ text: 'wait', attachments: [] })
  expect(input.placeholder).toContain('Waiting messages')
  expect(send.getAttribute('aria-label')).toBe('Add to waiting messages')
  composer.destroy()
})

test.each(['paste', 'drop'])('a pending %s cannot send the preceding image or attach after a takeover', async eventType => {
  const { composer, options, input, send, parent } = mount()
  composer.restore({ text: 'draft', attachments: [{ kind: 'image', name: 'old.png', mimeType: 'image/png', data: 'YQ==' }] })
  let finish!: (bytes: ArrayBuffer) => void
  const buffer = new Promise<ArrayBuffer>(resolve => { finish = resolve })
  const event = new Event(eventType, { bubbles: true, cancelable: true })
  Object.defineProperty(event, eventType === 'paste' ? 'clipboardData' : 'dataTransfer', {
    value: { files: [{ type: 'image/png', name: 'new.png', size: 1, arrayBuffer: () => buffer }] },
  })
  input.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  send.click()
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  expect(options.onSend).not.toHaveBeenCalled()
  composer.setOptions({ ...options, readOnly: true })
  composer.replaceDraft({ text: 'elsewhere', attachments: [] })
  finish(new ArrayBuffer(1))
  await buffer
  expect(parent.querySelector('img')).toBeNull()
  expect(input.value).toBe('elsewhere')
  composer.destroy()
})

test.each(['project', 'sidebar', 'task', 'bot'])('the %s composer keeps its existing hints without a thread question', surface => {
  const { composer, options, input, chat } = mount()
  const phase = jest.spyOn(chat, 'phase', 'get')
  const shared = {
    ...options, manualQueue: surface === 'project',
    placeholder: surface === 'bot' ? 'Talk to the bot' : undefined,
  }
  const message = surface === 'bot' ? 'Talk to the bot' : 'Message Claude'
  const waiting = surface === 'project' ? 'Waiting messages stay here until you send them.' : 'Sent when Claude is done'
  phase.mockReturnValue({ kind: 'idle' })
  composer.setOptions({ ...shared, connection: { kind: 'connected' } })
  expect(input.placeholder).toBe(message)
  phase.mockReturnValue({ kind: 'working' })
  composer.render()
  expect(input.placeholder).toBe(waiting)
  composer.setOptions({ ...shared, readOnly: true, connection: { kind: 'disconnected', reason: 'aiOff' } })
  expect(input.placeholder).toBe(waiting)
  phase.mockReturnValue({ kind: 'ended' })
  composer.render()
  expect(input.placeholder).toBe(message)
  composer.setOptions({ ...shared, connection: { kind: 'disconnected', connect: jest.fn() } })
  expect(input.placeholder).toBe(message)
  composer.destroy()
})

test('the composer clears only the overlapping part of the status bar and releases the space again', () => {
  const bar = document.body.createDiv({ cls: 'status-bar' })
  const { composer, parent, input } = mount()
  const box = input.parentElement!
  const clearance = () => parent.style.getPropertyValue('--ai-chat-clearance')
  const resize = () => window.dispatchEvent(new Event('resize'))
  let left = 410
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height } as DOMRect)
  jest.spyOn(bar, 'getBoundingClientRect').mockImplementation(() => rect(left, 570, 200, 30))
  jest.spyOn(box, 'getBoundingClientRect').mockImplementation(() =>
    rect(100, 515 - (parseInt(clearance() || '17') - 17), 300, 68))
  jest.spyOn(parent, 'getBoundingClientRect').mockReturnValue(rect(100, 520, 300, 80))
  resize()
  expect(clearance()).toBe('')
  left = 390
  resize()
  expect(clearance()).toBe('35px')
  resize()
  expect(clearance()).toBe('35px')
  left = 410
  resize()
  expect(clearance()).toBe('')
  composer.destroy()
  left = 390
  resize()
  expect(clearance()).toBe('')
})

test('css-change refits the empty input height when the font size shrinks from 16px to 12px', () => {
  const listeners = new Map<string, Set<() => void>>()
  const app = {
    workspace: {
      on: (name: string, cb: () => void) => {
        if (!listeners.has(name)) listeners.set(name, new Set())
        listeners.get(name)!.add(cb)
        return { name, cb }
      },
      offref: (ref: { name: string; cb: () => void }) => {
        listeners.get(ref.name)?.delete(ref.cb)
      },
    },
  } as unknown as App
  const { chat } = fakeConversation()
  const parent = document.body.createDiv()
  let lineHeight = 24
  const padding = 8
  const inputProto = HTMLTextAreaElement.prototype
  const scrollSpy = jest.spyOn(inputProto, 'scrollHeight', 'get').mockImplementation(function (this: HTMLTextAreaElement) {
    const fixed = this.style.getPropertyValue('--ai-chat-input-height')
    return fixed && fixed !== 'auto' ? parseInt(fixed) : lineHeight + padding
  })
  const clientSpy = jest.spyOn(inputProto, 'clientHeight', 'get').mockImplementation(function (this: HTMLTextAreaElement) {
    const fixed = this.style.getPropertyValue('--ai-chat-input-height')
    return fixed && fixed !== 'auto' ? parseInt(fixed) : lineHeight + padding
  })
  const onResize = jest.fn()
  try {
    const composer = new ChatComposer(parent, {
      conversation: chat, app, recordsFolder: () => '', isOver: false, hosts: ['claude'] as const,
      settings: {} as TaskChuteSettings, onOpenNewTab: jest.fn(), onSend: jest.fn(() => false),
    }, onResize)
    const input = parent.querySelector('textarea')!
    expect(Math.abs(input.clientHeight - lineHeight - padding)).toBe(0)

    // Shrinking --font-text-size from 16px (lineHeight 24) to 12px (lineHeight 18) leaves a 6px mismatch until css-change refits.
    lineHeight = 18
    expect(Math.abs(input.clientHeight - lineHeight - padding)).toBe(6)
    listeners.get('css-change')?.forEach(cb => cb())
    expect(Math.abs(input.clientHeight - lineHeight - padding)).toBeLessThanOrEqual(1)
    expect(onResize).toHaveBeenCalledTimes(1)

    composer.destroy()
    expect(listeners.get('css-change')?.size ?? 0).toBe(0)
  } finally {
    scrollSpy.mockRestore()
    clientSpy.mockRestore()
  }
})

test('clearance changes notify onResize and also protect bottom panes without a visible composer', () => {
  const bar = document.body.createDiv({ cls: 'status-bar' })
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height } as DOMRect)
  jest.spyOn(bar, 'getBoundingClientRect').mockImplementation(() => rect(100, 574, 300, 26))

  // 1. Live composer notifies onResize only when clearance actually changes.
  const { chat } = fakeConversation()
  const parent = document.body.createDiv()
  const onResize = jest.fn()
  const options = {
    conversation: chat, app: {} as App, recordsFolder: () => '', isOver: false, hosts: ['claude'] as const,
    settings: {} as TaskChuteSettings, onOpenNewTab: jest.fn(), onSend: jest.fn(() => false),
  }
  const composer = new ChatComposer(parent, options, onResize)
  const box = parent.querySelector<HTMLElement>('.ai-chat__composer')!
  const clearance = () => parent.style.getPropertyValue('--ai-chat-clearance')
  jest.spyOn(box, 'getBoundingClientRect').mockImplementation(() =>
    box.classList.contains('is-hidden')
      ? rect(0, 0, 0, 0)
      : rect(100, 515 - (parseInt(clearance() || '17') - 17), 300, 68))
  jest.spyOn(parent, 'getBoundingClientRect').mockImplementation(() => rect(100, 540, 300, 60))
  window.dispatchEvent(new Event('resize'))
  expect(clearance()).toBe('31px')
  expect(onResize).toHaveBeenCalledTimes(1)
  window.dispatchEvent(new Event('resize'))
  expect(onResize).toHaveBeenCalledTimes(1)

  // 2. Ended chat (isOver: true) hides the composer box, but queued rows in parent still clear the status bar.
  parent.style.removeProperty('--ai-chat-clearance')
  composer.setOptions({ ...options, isOver: true })
  window.dispatchEvent(new Event('resize'))
  expect(clearance()).toBe('31px')
  composer.destroy()

  // 3. Shared chat from another device clears the status bar and cleans up.
  const pane = document.body.createDiv({ cls: 'ai-chat__chat' })
  const stop = drawSharedChat(pane, { id: 's', host: 'claude', name: 'Elsewhere', startedAt: 0, updatedAt: 0, outputs: [] }, {
    app: { vault: { getAbstractFileByPath: () => null } } as unknown as App,
    openFile: jest.fn(),
    startedText: 'Today',
  })
  const sharedCard = pane.querySelector<HTMLElement>('.ai-chat__card')!
  const sharedBottom = pane.querySelector<HTMLElement>('.ai-chat__bottom')!
  jest.spyOn(sharedCard, 'getBoundingClientRect').mockImplementation(() =>
    rect(100, 515 - (parseInt(sharedBottom.style.getPropertyValue('--ai-chat-clearance') || '17') - 17), 300, 68))
  jest.spyOn(sharedBottom, 'getBoundingClientRect').mockReturnValue(rect(100, 520, 300, 80))
  window.dispatchEvent(new Event('resize'))
  expect(sharedBottom.style.getPropertyValue('--ai-chat-clearance')).toBe('31px')
  stop()
  expect(sharedBottom.style.getPropertyValue('--ai-chat-clearance')).toBe('')
})

test('a menu over the input knows how much room the main part of the Bot screen leaves it (LEV-854)', () => {
  const observers: Array<() => void> = []
  const mocked = window.ResizeObserver
  window.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      observers.push(() => callback([], this))
    }
    observe = jest.fn()
    unobserve = jest.fn()
    disconnect = jest.fn()
  }
  const { composer, parent } = mount()
  window.ResizeObserver = mocked
  const box = parent.querySelector<HTMLElement>('.ai-chat__composer')!
  const room = () => box.style.getPropertyValue('--ai-chat-menu-room')
  let top = 420
  jest.spyOn(box, 'getBoundingClientRect').mockImplementation(() => ({ top, bottom: top + 90 }) as DOMRect)
  const resized = () => observers.forEach(run => run())

  // The right sidebar and other places keep the height they had.
  resized()
  expect(room()).toBe('')

  const main = document.body.createDiv('bot-view__main')
  main.appendChild(parent)
  jest.spyOn(main, 'getBoundingClientRect').mockReturnValue({ top: 100 } as DOMRect)
  resized()
  expect(room()).toBe('312px')
  expect(box.classList.contains('has-low-menu')).toBe(false)

  // A long draft or a lower window takes the room.
  top = 260
  resized()
  expect(room()).toBe('152px')
  expect(box.classList.contains('has-low-menu')).toBe(true)

  // What the box needs beside the draft: the padding and the buttons, and one row of the attachments (LEV-854).
  const fixed = () => parent.style.getPropertyValue('--ai-chat-composer-fixed')
  const height = (selector: string, px: number) => {
    const el = box.querySelector<HTMLElement>(selector)!
    jest.spyOn(el, 'getBoundingClientRect').mockReturnValue({ height: px } as DOMRect)
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: px })
  }
  let tools = 340
  jest.spyOn(box.querySelector('.ai-chat__composer-tools')!, 'getBoundingClientRect').mockImplementation(() => ({ bottom: tools }) as DOMRect)
  height('textarea', 32)
  resized()
  expect(fixed()).toBe('48px')
  height('textarea', 180)
  tools += 148
  resized()
  expect(fixed()).toBe('48px')
  height('.ai-chat__attachments', 120)
  tools += 120
  resized()
  expect(fixed()).toBe('82px')
  composer.destroy()
})

test('measuring the draft leaves the messages where they were (LEV-854)', () => {
  const { composer, input, parent } = mount()
  parent.addClass('ai-chat__body')
  const messages = parent.createDiv('ai-chat__messages')
  // With the height let go the messages are higher for a moment, and the browser moves them up from their end.
  const set = input.style.setProperty.bind(input.style)
  jest.spyOn(input.style, 'setProperty').mockImplementation((name, value) => {
    if (value === 'auto') messages.scrollTop = Math.min(messages.scrollTop, 452)
    set(name, value)
  })
  for (const at of [500, 120]) {
    messages.scrollTop = at
    input.value += 'one more line\n'
    input.dispatchEvent(new Event('input'))
    expect(messages.scrollTop).toBe(at)
  }
  composer.destroy()
})

test('the chat of the Bot screen asks the list for a row of each part and of its messages, and shares what is left (LEV-854)', () => {
  const observers: Array<() => void> = []
  const mocked = window.ResizeObserver
  window.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      observers.push(() => callback([], this))
    }
    observe = jest.fn()
    unobserve = jest.fn()
    disconnect = jest.fn()
  }
  const main = document.body.createDiv('bot-view__main')
  const body = main.createDiv('ai-chat__body')
  const messages = body.createDiv('ai-chat__messages')
  const bottom = body.createDiv('ai-chat__bottom')
  const queue = bottom.createDiv('ai-chat__queue')
  const { chat } = fakeConversation()
  const mounted = new ChatComposer(bottom, {
    conversation: chat, app: {} as App, recordsFolder: () => '', isOver: false, hosts: ['claude'],
    settings: {} as TaskChuteSettings, onOpenNewTab: jest.fn(), onSend: jest.fn(),
  })
  window.ResizeObserver = mocked
  const box = bottom.querySelector<HTMLElement>('.ai-chat__composer')!
  const attachments = box.querySelector<HTMLElement>('.ai-chat__attachments')!
  const hint = box.querySelector<HTMLElement>('.ai-chat-mode__hint')!
  const place = (el: HTMLElement, top: number, height: number) => {
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: height })
    jest.spyOn(el, 'getBoundingClientRect').mockReturnValue({ top, height, bottom: top + height } as DOMRect)
  }
  jest.spyOn(box, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  // 60px over the chat, 74px in the box beside the draft of 32px, and 4px between the rows that wait and the box.
  const low = (height: number) => {
    place(main, 0, height + 60)
    place(body, 60, height)
  }
  place(messages, 60, 20)
  place(bottom, 80, 400)
  place(queue, 80, 120)
  place(box, 204, 274)
  place(attachments, 212, 128)
  place(hint, 340, 40)
  place(box.querySelector<HTMLElement>('textarea')!, 380, 32)
  place(box.querySelector<HTMLElement>('.ai-chat__composer-tools')!, 412, 66)
  const part = (el: HTMLElement) => el.style.getPropertyValue('--ai-chat-part')
  const need = () => main.style.getPropertyValue('--bot-main-chat-need')

  low(400)
  observers.forEach(run => run())
  expect([queue, attachments, hint].map(part)).toEqual(['34px', '34px', '34px'])
  expect(need()).toBe(`${60 + 74 + 4 + 3 * 34 + 74}px`)

  // The list has no more to give. What waits keeps a button in sight, and the others share the rest of 142 - 78.
  low(142)
  observers.forEach(run => run())
  expect([queue, attachments, hint].map(part)).toEqual(['26px', '19px', '19px'])
  expect(need()).toBe(`${60 + 74 + 4 + 3 * 34 + 74}px`)

  mounted.destroy()
  expect(need()).toBe('')
})
