import type { ChatCommandList, ChatConnectionState } from '@/features/ai-task/chat/ChatCommandStore'
import type { App } from 'obsidian'
import { ChatComposer } from '@/features/ai-task/ui/chat/ChatComposer'
import { ChatSlashMenu } from '@/features/ai-task/ui/chat/ChatSlashMenu'
import type { TaskChuteSettings } from '@/types'
import { fakeConversation } from './fakeAcpClient'

const review = { name: 'review', description: 'Check the changes', input: { hint: '[branch]' } }
const commands = [review, { name: 'compact', description: 'Summarize this chat' }]
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

beforeAll(() => {
  window.ResizeObserver = class {
    observe = jest.fn()
    unobserve = jest.fn()
    disconnect = jest.fn()
  }
  Element.prototype.scrollIntoView = jest.fn()
})

afterEach(() => document.body.empty())

function menu(list = commands) {
  const parent = document.body.createDiv()
  const insert = jest.fn()
  const slash = new ChatSlashMenu(parent, { commands: () => list, options: () => [], insert, setOption: jest.fn() })
  const key = (key: string) => slash.handleKey(new KeyboardEvent('keydown', { key }))
  return { parent, slash, key, insert }
}

test('a chat without a command notification does not report a failed search', () => {
  const { parent, slash } = menu([])
  slash.update('/')
  expect(parent.textContent).not.toContain('Nothing matches')
  expect(parent.textContent).toContain('No commands received yet')
})

test('lists the description, hint and keys, filters and keeps Escape closed until the text changes', () => {
  const { parent, slash, key, insert } = menu()
  slash.update('/')
  const row = parent.querySelector('[role=option]')!
  expect(row.textContent).toContain(review.description)
  expect(row.textContent).toContain(review.input.hint)
  expect(parent.textContent).toContain('Enter')
  slash.update('/summ')
  expect(parent.querySelectorAll('[role=option]')).toHaveLength(1)
  expect(parent.textContent).toContain('/compact')
  key('Escape')
  slash.refresh()
  slash.update('/summ')
  expect(slash.isOpen).toBe(false)
  expect(insert).not.toHaveBeenCalled()
  slash.update('/missing')
  expect(parent.textContent).toContain('Nothing matches')
  expect(key('Enter')).toBe(false)
})

test.each(['text /', 'https://example.com', '/Users/', '@notes/', '/name arg', '/a\nb', 'x\n/', '/@'])(
  'leaves %p to the input or mention menu', before => {
    const { slash } = menu()
    slash.update('/')
    slash.update(before)
    expect(slash.isOpen).toBe(false)
  },
)

test('selects by keyboard after wide input and wraps to the last row', () => {
  const { slash, key, insert } = menu()
  slash.update('／')
  key('ArrowUp')
  key('Tab')
  expect(insert.mock.calls).toEqual([['/compact ']])
  slash.update('／ｒｅ')
  key('Enter')
  expect(insert).toHaveBeenLastCalledWith('/review ')
})

test.each(['Enter', 'Tab', 'click'])('%s completes only, then the composer sends one command prompt', async pick => {
  const { chat, clients } = fakeConversation({ instructions: async () => 'project instructions' })
  chat.start()
  await flush()
  const client = clients[0]
  client.events.onUpdate({ sessionUpdate: 'available_commands_update', availableCommands: commands })
  const parent = document.body.createDiv()
  const composer = new ChatComposer(parent, {
    conversation: chat, app: {} as App, recordsFolder: () => '', isOver: false, hosts: ['claude'],
    settings: {} as TaskChuteSettings, onOpenNewTab: jest.fn(), onSend: draft => chat.send(draft, 'user'),
  })
  const input = parent.querySelector('textarea')!
  const type = (text: string) => {
    input.value = text
    input.dispatchEvent(new Event('input'))
  }
  const key = (key: string, isComposing = false) => input.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing }))
  composer.focus()
  type('/re')
  key('Enter', true)
  expect(input.value).toBe('/re')
  if (pick === 'click') parent.querySelector('[role=option]')!.dispatchEvent(new MouseEvent('mousedown'))
  else key(pick)
  expect(input.value).toBe('/review ')
  expect(document.activeElement).toBe(input)
  await flush()
  expect(client.prompts).toEqual([])
  type(input.value + 'main')
  key('Enter')
  await flush()
  expect(client.prompts).toEqual([[{ type: 'text', text: '/review main' }]])
  composer.destroy()
})

test('a new notification replaces saved commands, including an explicit empty list', () => {
  const parent = document.body.createDiv()
  let list: ChatCommandList = { source: 'saved', commands, connection: { kind: 'connected' } }
  const slash = new ChatSlashMenu(parent, {
    commands: () => list, agent: () => 'Claude', options: () => [], insert: jest.fn(), setOption: jest.fn(),
  })
  slash.update('/')
  expect(parent.textContent).toContain('Claude')
  expect(parent.textContent).toContain('Previous commands')
  slash.update('/missing')
  expect(parent.textContent).toContain('Previous commands')
  expect(parent.textContent).toContain('Nothing matches')
  slash.update('/')
  list = { source: 'live', commands: [] }
  slash.refresh()
  expect(parent.textContent).toContain('No commands from this AI')
  expect(parent.textContent).not.toContain('Previous commands')
  expect(parent.querySelector('[role=option]')).toBeNull()
  list = { source: 'live', commands: [review] }
  slash.refresh()
  expect(parent.querySelector('.is-selected')?.textContent).toContain('/review')
  expect(parent.textContent).not.toContain('/compact')
})

test('a command sent through the coordinator is handed over once, without the first instructions', async () => {
  const { chat, clients } = fakeConversation({
    coordinatorCurrent: () => true, instructions: async () => 'initial context',
    setUp: client => Object.defineProperty(client, 'currentSessionId', { get: () => 'session-1' }),
  })
  chat.start()
  await flush()
  const client = clients[0]
  client.events.onUpdate({ sessionUpdate: 'available_commands_update', availableCommands: commands })
  const draft = { text: '/review main', attachments: [] }
  expect(chat.sendCoordinator(draft, jest.fn())).toBe(true)
  expect(chat.sendCoordinator(draft, jest.fn())).toBe(false)
  await flush()
  expect(client.prompts).toEqual([[{ type: 'text', text: draft.text }]])
})

test('a queued Codex command waits for its own prompt and keeps attachments after the text', async () => {
  const { chat, clients } = fakeConversation({ host: 'codex', setUp: client => { client.steering = async () => true } })
  chat.start({ text: 'first', attachments: [] })
  await flush()
  const client = clients[0]
  client.events.onUpdate({ sessionUpdate: 'available_commands_update', availableCommands: commands })
  chat.send({ text: '/review next', attachments: [{ kind: 'note', name: 'Note', path: 'Note.md' }] })
  expect(chat.canSendNow(chat.queue[0])).toBe(false)
  expect(client.prompts).toHaveLength(1)
  client.finish()
  await flush()
  expect(client.steered).toEqual([])
  expect(client.prompts.slice(1)).toEqual([[
    { type: 'text', text: '/review next' },
    { type: 'resource', resource: { uri: 'file:///vault/Note.md', mimeType: 'text/markdown', text: 'text of Note.md' } },
  ]])
})

test.each(['unknown', 'saved'] as const)('only the explicit check button requests a connection for %s commands', source => {
  const parent = document.body.createDiv()
  const connect = jest.fn()
  const insert = jest.fn()
  let list: ChatCommandList = { source, commands: source === 'saved' ? commands : [], connection: { kind: 'disconnected', connect } }
  const slash = new ChatSlashMenu(parent, { commands: () => list, options: () => [], insert, setOption: jest.fn() })
  slash.update('/')
  slash.refresh()
  const button = parent.querySelector<HTMLButtonElement>('.ai-chat__slash-check')!
  expect(button.textContent).toBe('Connect to check')
  expect(connect).not.toHaveBeenCalled()
  button.click()
  expect(connect).toHaveBeenCalledTimes(1)
  expect(insert).not.toHaveBeenCalled()
  list = { source: 'live', commands }
  slash.refresh()
  expect(parent.querySelector<HTMLButtonElement>('.ai-chat__slash-check')).toBeNull()
  button.click()
  expect(connect).toHaveBeenCalledTimes(1)
})

test.each([
  ['connecting', 'Connecting to the AI'],
  ['signIn', 'Waiting for sign-in'],
  ['failed', 'Could not connect'],
  ['connected', 'Connected. No command list received'],
] as const)('%s is distinct from an empty notification with or without previous commands', (kind, status) => {
  const connect = jest.fn()
  const connection: ChatConnectionState = kind === 'failed' ? { kind, connect } : { kind }
  const parent = document.body.createDiv()
  let list: ChatCommandList = { source: 'unknown', commands: [], connection }
  const slash = new ChatSlashMenu(parent, { commands: () => list, options: () => [], insert: jest.fn(), setOption: jest.fn() })
  slash.update('/')
  expect(parent.textContent).toContain(status)
  expect(parent.textContent).not.toContain('Nothing matches')
  expect(parent.textContent).not.toContain('No commands from this AI')
  list = { source: 'saved', commands, connection }
  slash.refresh()
  expect(parent.textContent).toContain(status)
  expect(parent.textContent).toContain('Previous commands')
  expect(parent.textContent).toContain('/review')
  const button = parent.querySelector<HTMLButtonElement>('.ai-chat__slash-check')
  expect(connect).not.toHaveBeenCalled()
  if (kind === 'failed') {
    expect(button?.textContent).toBe('Try again')
    button!.click()
    expect(connect).toHaveBeenCalledTimes(1)
  } else expect(button).toBeNull()
})

test('closing the menu leaves the draft and does not connect', () => {
  const parent = document.body.createDiv()
  const connect = jest.fn()
  const insert = jest.fn()
  const slash = new ChatSlashMenu(parent, {
    commands: () => ({ source: 'unknown', commands: [], connection: { kind: 'disconnected', connect } }),
    options: () => [], insert, setOption: jest.fn(),
  })
  slash.update('/')
  expect(parent.textContent).toContain('No message will be sent')
  parent.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click()
  slash.update('/')
  expect(slash.isOpen).toBe(false)
  expect(connect).not.toHaveBeenCalled()
  expect(insert).not.toHaveBeenCalled()
})
