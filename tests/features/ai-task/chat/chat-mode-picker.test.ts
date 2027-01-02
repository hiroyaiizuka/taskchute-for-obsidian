import type { SessionConfigOption } from '@agentclientprotocol/sdk'
import { MANUAL_MODE_OPTION } from '@/features/ai-task/acp/acpAgents'
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import { ChatModePicker, modeState } from '@/features/ai-task/ui/chat/ChatModePicker'
import { localChat } from '@/features/ai-task/ui/chat/LocalChat'
import { fakeConversation } from './fakeAcpClient'

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const draft = { text: 'Hello', attachments: [] }
const claude: SessionConfigOption = {
  category: 'mode', type: 'select', id: 'permission', name: 'Mode', currentValue: 'default',
  options: [
    { value: 'default', name: 'Manual', description: 'Ask first.' },
    { value: 'auto', name: 'Auto' },
    { value: 'bypassPermissions', name: 'Bypass permissions', description: 'Accepts all permissions' },
  ],
}
const codex: SessionConfigOption = {
  category: 'mode', type: 'select', id: 'mode', name: 'Mode', currentValue: 'workspace-write',
  options: [{ group: 'sandbox', name: 'Sandbox', options: [
    { value: 'workspace-write', name: 'Workspace access', description: '  ' },
    { value: 'agent-full-access', name: 'Full access' },
  ] }],
}

let picker: ChatModePicker
let root: HTMLElement
const trigger = () => root.querySelector('button')!
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!
const rows = () => Array.from(dialog().querySelectorAll<HTMLButtonElement>('[aria-pressed]'))
const action = (label: string) => Array.from(dialog().querySelectorAll('button')).find(b => b.textContent === label)!

beforeEach(() => {
  root = document.body.createDiv()
  picker = new ChatModePicker(root)
})
afterEach(() => {
  picker.close()
  root.remove()
})

async function opened(option = claude) {
  const { chat, clients } = fakeConversation({
    host: option === codex ? 'codex' : 'claude',
    setUp: client => { client.configOptions = [option] },
  })
  chat.start()
  await flush()
  picker.update(chat, { kind: 'current' })
  const client = clients[0]
  const set = jest.spyOn(client, 'setConfigOption')
  return { chat, client, set }
}

test('a disconnected history says its permission is looked up and reply-only has no control', () => {
  const past = localChat('codex', undefined, 'past')
  picker.update(past, modeState(past, { kind: 'disconnected', connect: jest.fn() }))
  expect(root.textContent).toBe('Permissions: Checking…')
  picker.update(fakeConversation({ isReplyOnly: true }).chat, { kind: 'hidden' })
  expect(root.querySelector('button')).toBeNull()
})

test.each(['cursor', 'antigravity'] as const)('%s, which has no permission that skips asking: says that everything is allowed, next to its own mode', async host => {
  const mode: SessionConfigOption = { ...claude, currentValue: 'agent', options: [{ value: 'agent', name: 'Agent' }, { value: 'plan', name: 'Plan' }] }
  const { chat } = fakeConversation({ host, allowsEverything: true, setUp: client => { client.configOptions = [mode] } })
  chat.start()
  await flush()
  picker.update(chat, modeState(chat, { kind: 'connected' }))
  expect(trigger().textContent).toBe('Bypass permissions · Agent')
  expect(trigger().classList.contains('is-danger')).toBe(true)
  trigger().click()
  expect(rows().map(row => row.textContent)).toEqual([expect.stringContaining('Agent'), expect.stringContaining('Plan')])
  rows()[1].click()
  await flush()
  picker.update(chat, modeState(chat, { kind: 'connected' }))
  expect(trigger().textContent).toBe('Bypass permissions · Plan')
})

test.each(['cursor', 'antigravity'] as const)('%s, for which nobody chose that everything is allowed: says only its own mode', async host => {
  const mode: SessionConfigOption = { ...claude, currentValue: 'plan', options: [{ value: 'agent', name: 'Agent' }, { value: 'plan', name: 'Plan' }] }
  const { chat } = fakeConversation({ host, setUp: client => { client.configOptions = [mode] } })
  chat.start()
  await flush()
  picker.update(chat, modeState(chat, { kind: 'connected' }))
  expect(trigger().textContent).toBe('Plan')
  expect(trigger().classList.contains('is-danger')).toBe(false)
})

test('shows only offered choices with agent text, fallback and a single confirmed tick', async () => {
  const { chat } = await opened()
  trigger().click()
  expect(dialog().getAttribute('aria-label')).toBe('Permissions for this chat')
  expect(rows().map(row => row.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false'])
  expect(rows()[0].textContent).toContain('Ask first.')
  expect(rows()[1].textContent).toContain('Claude decides')
  expect(rows()[2].textContent).toContain('Accepts all permissions')
  expect(rows()[2].textContent).toContain('without asking')
  picker.update(chat, { kind: 'pending', value: 'auto' })
  expect(trigger().textContent).toBe('Pending: Auto')
  trigger().click()
  expect(dialog().querySelector('[aria-pressed="true"]')).toBeNull()
  picker.update(chat, { kind: 'unconfirmed' })
  expect(trigger().textContent).toContain('Unconfirmed')
  trigger().click()
  expect(dialog().querySelector('[aria-pressed="true"]')).toBeNull()
})

test('a single confirmed choice is readable and locked', async () => {
  const { set } = await opened(MANUAL_MODE_OPTION)
  expect(trigger().textContent).toBe('Manual (fixed)')
  expect(trigger().getAttribute('aria-disabled')).toBe('true')
  trigger().click()
  expect(dialog()).toBeNull()
  expect(set).not.toHaveBeenCalled()
})

test.each([claude, codex])('full access requires a fresh confirmation on $id and only applies once', async option => {
  const { set } = await opened(option)
  trigger().click()
  if (option === codex) expect(rows()[0].textContent).toContain('Edit workspace files')
  rows().at(-1)!.click()
  expect(dialog().textContent).toContain('without asking')
  action('Back').click()
  expect(set).not.toHaveBeenCalled()
  rows().at(-1)!.click()
  expect(set).not.toHaveBeenCalled()
  const confirm = action('Allow everything')
  confirm.click()
  confirm.click()
  await flush()
  expect(set.mock.calls).toEqual([[option.id, option === codex ? 'agent-full-access' : 'bypassPermissions', expect.any(Function)]])
})

test('an old confirmation cannot reach another chat or a disconnected agent', async () => {
  const first = await opened()
  trigger().click()
  rows()[2].click()
  const stale = action('Allow everything')
  const second = await opened()
  stale.click()
  trigger().click()
  rows()[2].click()
  second.client.die()
  action('Allow everything').click()
  expect(first.set).not.toHaveBeenCalled()
  expect(second.set).not.toHaveBeenCalled()
})

test.each(['confirmed', 'refused', 'mismatch'])('the agent receives the setting before any prompt (%s)', async result => {
  const { set, client, chat } = await opened()
  const prompt = jest.spyOn(client, 'prompt')
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const apply = set.getMockImplementation()!
  set.mockImplementationOnce(async (id, value) => {
    await wait
    if (result === 'refused') throw new AcpRequestError(-1, 'refused')
    if (result === 'confirmed') await apply.call(client, id, value)
  })
  trigger().click()
  rows()[1].click()
  chat.send(draft, 'user')
  await flush()
  expect(set.mock.calls).toEqual([['permission', 'auto', expect.any(Function)]])
  expect(client.prompts).toHaveLength(0)
  release()
  await flush()
  expect(client.prompts).toHaveLength(result === 'confirmed' ? 1 : 0)
  if (result === 'confirmed') {
    expect(client.lastPrompt).toBe('Hello')
    expect(set.mock.invocationCallOrder[0]).toBeLessThan(prompt.mock.invocationCallOrder[0])
  }
})

test('changing while working leaves the permission card unanswered', async () => {
  const { chat, client, set } = await opened()
  chat.send(draft, 'user')
  await flush()
  const controller = new AbortController()
  const answer = client.events.onPermission({
    sessionId: 'session-1', toolCall: { toolCallId: 't', title: 'Write' },
    options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }],
  }, controller.signal)
  trigger().click()
  rows()[2].click()
  action('Allow everything').click()
  await flush()
  expect(set).toHaveBeenCalledTimes(1)
  expect(chat.needsUser).toBe(true)
  expect(client.prompts).toHaveLength(1)
  controller.abort()
  await expect(answer).resolves.toEqual({ outcome: 'cancelled' })
})

test('keyboard navigation and cancelling confirmation restore focus without granting access', async () => {
  const { set } = await opened()
  trigger().click()
  const key = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  expect(document.activeElement).toBe(rows()[0])
  key('ArrowUp')
  expect(document.activeElement).toBe(rows()[2])
  rows()[2].click()
  expect(document.activeElement).toBe(action('Back'))
  key('Escape')
  expect(document.activeElement).toBe(trigger())
  expect(dialog()).toBeNull()
  expect(set).not.toHaveBeenCalled()
})

test('only an explicit press requests the shared connection once and never sends', () => {
  const past = localChat('codex', undefined, 'past')
  const connect = jest.fn()
  const send = jest.spyOn(past, 'send')
  const setOption = jest.spyOn(past, 'setOption')
  picker.update(past, { kind: 'disconnected', connect })
  trigger().click()
  expect(dialog().textContent).toContain('No message will be sent.')
  expect(rows()).toHaveLength(0)
  expect(connect).not.toHaveBeenCalled()
  const start = action('Connect to check')
  start.click()
  start.click()
  expect(connect).toHaveBeenCalledTimes(1)
  picker.update(past, { kind: 'connecting' })
  expect(trigger().textContent).toContain('Connecting')
  expect(trigger().getAttribute('aria-disabled')).toBe('true')
  expect(send).not.toHaveBeenCalled()
  expect(setOption).not.toHaveBeenCalled()
})

test('a connection action cannot follow the user to a different tab', () => {
  const connect = jest.fn()
  picker.update(localChat('claude'), { kind: 'disconnected', connect })
  trigger().click()
  const start = action('Connect to check')
  picker.update(localChat('claude'), { kind: 'disconnected', connect })
  start.click()
  expect(connect).not.toHaveBeenCalled()
})

test('losing ownership while confirming prevents a permission write', async () => {
  let active = true
  picker = new ChatModePicker(root, () => active)
  const { set } = await opened()
  trigger().click()
  rows()[2].click()
  active = false
  action('Allow everything').click()
  expect(set).not.toHaveBeenCalled()
})

test('unknown reported values and authentication never display a stale check', async () => {
  const { chat, set } = await opened({ ...claude, currentValue: 'not-offered' })
  expect(trigger().textContent).toBe('Permissions: Unknown')
  trigger().click()
  expect(dialog().querySelector('[aria-pressed="true"]')).toBeNull()
  expect(dialog().textContent).not.toContain('not-offered')
  picker.update(chat, { kind: 'signIn' })
  expect(trigger().textContent).toContain('Waiting for sign-in')
  trigger().click()
  expect(dialog()).toBeNull()
  expect(set).not.toHaveBeenCalled()
})

test('connection failure offers an explicit retry without reusing old permissions or sending', async () => {
  const { chat, client, set } = await opened()
  const connect = jest.fn()
  picker.update(chat, { kind: 'failed', connect })
  expect(trigger().textContent).toBe('Permissions: Connection failed')
  trigger().click()
  expect(rows()).toHaveLength(0)
  expect(dialog().textContent).toContain('No message will be sent.')
  expect(connect).not.toHaveBeenCalled()
  const retry = action('Try again')
  retry.click()
  retry.click()
  expect(connect).toHaveBeenCalledTimes(1)
  expect(set).not.toHaveBeenCalled()
  expect(client.prompts).toHaveLength(0)
})

test('connected with no mode report differs from an explicit empty list', async () => {
  const { chat } = fakeConversation()
  chat.start()
  await flush()
  picker.update(chat, { kind: 'current' })
  expect(trigger().textContent).toBe('Permissions: Unknown')
  await opened({ id: 'mode', type: 'select', category: 'mode', name: 'Mode', currentValue: 'auto', options: [] })
  expect(trigger().textContent).toBe('Permissions: No choices')
  expect(trigger().getAttribute('aria-disabled')).toBe('true')
})

test('reply-only conversations hide the control across connection states', () => {
  const { chat } = fakeConversation({ isReplyOnly: true })
  for (const connection of [{ kind: 'disconnected', connect: jest.fn() }, { kind: 'connected' }] as const) {
    picker.update(chat, modeState(chat, connection))
    expect(root.querySelector('button')).toBeNull()
  }
})

test('a resumed session without a permissions report drops the old choices', async () => {
  const { chat, clients } = fakeConversation({ host: 'claude' })
  chat.start()
  await flush()
  const first = clients[0]
  first.configOptions = [claude]
  first.events.onConfig?.(first.configOptions)
  chat.send(draft, 'user')
  await flush()
  first.finish()
  await flush()
  first.die()
  picker.update(chat, modeState(chat, { kind: 'failed', connect: () => chat.retryConnection() }))
  trigger().click()
  expect(rows()).toHaveLength(3)
  action('Try again').click()
  await flush()
  expect(clients[1].sessions).toEqual(['session-1'])
  expect(chat.phase.kind).toBe('idle')
  picker.update(chat, modeState(chat, { kind: 'connected' }))
  expect(trigger().textContent).toBe('Permissions: Unknown')
  trigger().click()
  expect(dialog()).toBeNull()
  expect(clients[1].prompts).toHaveLength(0)
})

test('the queued slash confirmation cannot open on a different chat', async () => {
  const first = await opened()
  const second = await opened()
  picker.update(first.chat, { kind: 'current' })
  expect(picker.confirmFullAccess(first.chat, claude.id, 'bypassPermissions')).toBe(true)
  picker.update(second.chat, { kind: 'current' })
  await flush()
  expect(dialog()).toBeNull()
  expect(first.set).not.toHaveBeenCalled()
  expect(second.set).not.toHaveBeenCalled()
})

test.each([['claude', 'Auto'], ['codex', 'Auto review']] as const)('a new %s chat names its permission, offers others and still connects only when asked', (host, name) => {
  const chat = localChat(host)
  const connect = jest.fn()
  picker.update(chat, modeState(chat, { kind: 'disconnected', connect }))
  expect(trigger().textContent).toBe(name)
  trigger().click()
  expect(dialog().textContent).toContain('No message will be sent.')
  expect(rows()).toHaveLength(3)
  expect(rows().filter(row => row.getAttribute('aria-pressed') === 'true')).toHaveLength(1)
  expect(connect).not.toHaveBeenCalled()
  action('Connect to check').click()
  expect(connect).toHaveBeenCalledTimes(1)
})

test.each(['claude', 'codex'] as const)('a past %s chat before its record is read, a failed one and an AI that is off name no permission', host => {
  const connect = jest.fn()
  const label = (...args: Parameters<typeof modeState>) => {
    picker.update(args[0], modeState(...args))
    return trigger().textContent
  }
  expect(label(localChat(host, undefined, 'past'), { kind: 'disconnected', connect })).toBe('Permissions: Checking…')
  expect(label(localChat(host), { kind: 'failed', connect })).toBe('Permissions: Connection failed')
  expect(label(localChat(host), { kind: 'disconnected', reason: 'aiOff' })).toBe('Permissions: Not connected')
})
