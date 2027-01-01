import type { App } from 'obsidian'
import type { TaskChuteSettings } from '@/types'
import { ChatComposer } from '@/features/ai-task/ui/chat/ChatComposer'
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
    rect(100, 520 - (parseInt(clearance() || '12') - 12), 300, 68))
  resize()
  expect(clearance()).toBe('')
  left = 390
  resize()
  expect(clearance()).toBe('30px')
  resize()
  expect(clearance()).toBe('30px')
  left = 410
  resize()
  expect(clearance()).toBe('')
  composer.destroy()
  left = 390
  resize()
  expect(clearance()).toBe('')
})
