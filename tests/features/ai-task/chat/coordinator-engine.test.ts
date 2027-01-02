import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import { CHAT_THREADS_STORAGE_KEY, ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import { Device, flush, taskFile } from '../aiRunTurnsHarness'
import { fakeConversation, startingModeOf, type FakeAcpClient } from './fakeAcpClient'

const input = { id: 'ai-run-310', project: 'Projects/Plan.md', host: 'claude' } as const
const draft = { text: 'only in the central store', attachments: [] }
const sessionId = 'session-1'

function project(setUp?: (client: FakeAcpClient) => void) {
  const device = new Device()
  device.mode = 'chat'
  const note = taskFile(input.project)
  let current = note
  device.more = () => ({ chatThreads: new ChatThreadStore(device.storage()) })
  const open = () => {
    const win = device.openWindow()
    win.deps.app.vault.getAbstractFileByPath = path => path === current.path ? current : null
    win.deps.chat!.createConversation = options => fakeConversation({
      ...options,
      history: [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'previous reply' } }],
      setUp(client) {
        client.startingMode = startingModeOf(options)
        Object.defineProperty(client, 'currentSessionId', { configurable: true, get: () => client.sessions.length ? sessionId : null })
        win.agents.push(client)
        setUp?.(client)
      },
    }).chat
    return win
  }
  return { ...open(), device, open, note, replace: () => { current = taskFile(note.path) } }
}

test.each(['claude', 'codex'] as const)('%s keeps one conversation and one receipt per turn across reload', async host => {
  const { manager, agents, open } = project()
  const target = { ...input, host }
  const chat = manager.openCoordinator(target)!
  const received = jest.fn()
  expect(manager.openCoordinator(target)).toBe(chat)
  expect(chat.sendCoordinator(draft, received)).toBe(false)
  await flush()
  expect(agents).toHaveLength(1)
  expect(agents[0].prompts).toEqual([])
  expect(chat.sendCoordinator(draft, received)).toBe(true)
  expect(chat.sendCoordinator(draft, received)).toBe(false)
  await flush()
  expect(agents[0].lastPrompt).toBe(draft.text)
  expect(agents[0].prompts).toHaveLength(1)
  expect(received).not.toHaveBeenCalled()
  agents[0].say('previous reply')
  agents[0].finish()
  expect(received).toHaveBeenCalledTimes(1)
  await flush()
  expect(received).toHaveBeenCalledTimes(1)
  expect(manager.getChatThreads()?.list()).toMatchObject([{ ...target, sessionId, role: 'coordinator' }])
  expect(manager.openCoordinator({ ...target, sessionId })).toBe(chat)
  manager.prepareForRendererReload()
  const next = open()
  expect(next.manager.getRun(input.id)?.origin).toMatchObject({ project: input.project, role: 'coordinator' })
  expect(next.manager.getConversation(input.id)?.items).toMatchObject([{ text: draft.text }, { text: 'previous reply' }])
  expect(next.agents).toHaveLength(0)
  const resumed = next.manager.openCoordinator({ ...target, sessionId })!
  await flush()
  expect(next.agents[0].sessions).toEqual([sessionId])
  expect(resumed.items).toMatchObject([{ text: 'previous reply' }])
  expect(resumed.sendCoordinator({ ...draft, text: 'second' }, received)).toBe(true)
  await flush()
  expect(next.agents[0].lastPrompt).toBe('second')
  next.agents[0].finish()
  await flush()
  expect(received).toHaveBeenCalledTimes(2)
  next.manager.dispose()
})

test.each(['signIn', 'interrupted'])('%s at launch never queues or sends a draft', async phase => {
  const { manager, agents } = project(client => {
    if (phase === 'signIn') client.auth = 'unauthenticated'
    else client.failStart = new Error('start failed')
  })
  const chat = manager.openCoordinator(input)!
  await flush()
  expect(chat.phase.kind).toBe(phase)
  expect(chat.sendCoordinator(draft, jest.fn())).toBe(false)
  expect(agents[0].prompts).toEqual([])
  expect(chat.deliveries).toEqual([])
  manager.dispose()
})

test('opening and stopping before the first handoff leave no saved session number', async () => {
  const { manager, deps, device } = project()
  const chat = manager.openCoordinator(input)!
  await flush()
  expect(chat.sessionId).toBe(sessionId)
  deps.sessionState!.flush()
  expect(JSON.stringify([...device.stored])).not.toContain(sessionId)
  expect(chat.sendCoordinator(draft, jest.fn())).toBe(true)
  chat.stopReply()
  await flush()
  manager.dispose()
  expect(JSON.stringify([...device.stored])).not.toContain(sessionId)
})

test.each(['sign in', 'reload'])('first prompt explicitly refused: %s opens a fresh session without resending', async how => {
  let starts = 0
  const { manager, agents, open, device } = project(client => {
    if (++starts === 1) return
    client.resumeSession = async id => {
      client.sessions.push(id)
      throw new AcpRequestError(-32602, 'Empty sessions are not saved')
    }
    client.newSession = async () => {
      client.sessions.push('new')
      return 'session-2'
    }
    Object.defineProperty(client, 'currentSessionId', { get: () => client.sessions.length ? 'session-2' : null })
  })
  const chat = manager.openCoordinator(input)!
  const received = jest.fn()
  await flush()
  expect(chat.sendCoordinator(draft, received)).toBe(true)
  expect(manager.getChatThreads()?.list()).toEqual([])
  await flush()
  expect(agents[0].prompts).toHaveLength(1)
  expect(new ChatThreadStore(device.storage()).list()).toMatchObject([{ ...input, role: 'coordinator', sessionId }])
  agents[0].fail(new AcpAuthRequiredError('expired', []))
  await flush()
  expect(chat.phase.kind).toBe('signIn')
  expect(chat.deliveries[0].evidence).toBe('authRefused')
  if (how === 'reload') manager.prepareForRendererReload()
  const next = how === 'reload' ? open() : { manager, agents }
  if (how === 'sign in') await chat.recheckSignIn()
  const known = next.manager.getChatThreads()?.list()[0]
  const active = how === 'reload' ? next.manager.openCoordinator({ ...input, sessionId: known?.sessionId })! : chat
  await flush()
  const agent = next.agents.at(-1)!
  expect({ phase: active.phase.kind, sessions: agent.sessions, known: known?.sessionId }).toEqual({
    phase: 'idle', sessions: ['new'], known: undefined,
  })
  expect(agent.prompts).toEqual([])
  expect(received).not.toHaveBeenCalled()
  expect(JSON.stringify([...device.stored])).not.toContain(draft.text)
  expect(next.manager.getRun(input.id)?.id).toBe(input.id)
  expect(next.manager.openCoordinator(input)).toBe(active)
  expect(active.sendCoordinator(draft, received)).toBe(true)
  await flush()
  expect(agent.prompts).toHaveLength(1)
  agent.finish()
  await flush()
  expect(received).toHaveBeenCalledTimes(1)
  expect(new ChatThreadStore(device.storage()).list()).toMatchObject([{ ...input, role: 'coordinator', sessionId: 'session-2' }])
  next.manager.dispose()
  expect(JSON.stringify([...device.stored])).not.toContain(sessionId)
})

test.each(['conflict', 'write error', 'replacement', 'answer', 'history', 'stop', 'role change'])('a refusal after %s leaves the original thread in place', async scenario => {
  const { manager, agents, device, replace } = project()
  const chat = manager.openCoordinator(input)!
  const received = jest.fn()
  await flush()
  expect(chat.sendCoordinator(draft, received)).toBe(true)
  await flush()
  const original = manager.getChatThreads()!.find(input.host, sessionId)!
  expect(original.id).toBe(input.id)
  if (scenario === 'conflict') {
    new ChatThreadStore(device.storage()).keep({ ...original, id: 'other', sessionId: 'other' })
  }
  if (scenario === 'write error') {
    const save = device.stored.set.bind(device.stored)
    jest.spyOn(device.stored, 'set').mockImplementation((key, value) => {
      if (key === CHAT_THREADS_STORAGE_KEY) throw new Error('full')
      return save(key, value)
    })
  }
  if (scenario === 'replacement') replace()
  if (scenario === 'role change') manager.getRun(input.id)!.origin!.role = 'asked'
  if (scenario === 'answer') agents[0].say('part of an answer')
  if (scenario === 'history') manager.getChatThreads()!.finished(input.host, sessionId, [[1, 'saved']])
  if (scenario === 'stop') {
    agents[0].cancelTurn = jest.fn()
    chat.stopReply()
  }
  const before = device.stored.get(CHAT_THREADS_STORAGE_KEY)
  agents[0].fail(new AcpAuthRequiredError('expired', []))
  await flush()
  expect(chat.phase.kind).toBe('signIn')
  expect(manager.getChatThreads()?.find(input.host, sessionId)).toBe(original)
  expect(device.stored.get(CHAT_THREADS_STORAGE_KEY)).toEqual(before)
  await chat.recheckSignIn()
  await flush()
  expect(agents[1].sessions).toEqual([sessionId])
  expect(agents[1].prompts).toEqual([])
  expect(received).not.toHaveBeenCalled()
  manager.dispose()
})

test.each(['unknown', 'received'])('a prior %s delivery keeps its session on sign-in without resending', async prior => {
  const { manager, agents, device } = project()
  const chat = manager.openCoordinator(input)!
  const received = jest.fn()
  await flush()
  chat.sendCoordinator(draft, received)
  await flush()
  if (prior === 'received') {
    agents[0].finish()
    await flush()
    expect(received).toHaveBeenCalledTimes(1)
    received.mockClear()
    expect(chat.sendCoordinator({ ...draft, text: 'second' }, received)).toBe(true)
    await flush()
  }
  agents[0].fail(new AcpAuthRequiredError('expired', [], prior === 'received'))
  await flush()
  expect(chat.phase.kind).toBe('signIn')
  await chat.recheckSignIn()
  await flush()
  expect(agents[1].prompts).toEqual([])
  expect(agents[1].sessions).toEqual([sessionId])
  expect(manager.getChatThreads()?.list()).toMatchObject([{ ...input, sessionId }])
  expect(received).not.toHaveBeenCalled()
  manager.dispose()
  expect(JSON.stringify([...device.stored])).not.toContain(prior === 'received' ? 'second' : draft.text)
})

test.each(['stop', 'close', 'off', 'reload'])('%s keeps a partial reply without saving or retrying the unconfirmed line', async how => {
  const { manager, agents, device, open } = project()
  const chat = manager.openCoordinator(input)!
  const received = jest.fn()
  await flush()
  expect(chat.sendCoordinator(draft, received)).toBe(true)
  await flush()
  agents[0].say('part way')
  if (how === 'stop') chat.stopReply()
  if (how === 'close') manager.stopRun(input.id)
  if (how === 'reload') manager.prepareForRendererReload()
  if (how === 'off') manager.dispose()
  agents[0].finish()
  await flush()
  if (how === 'stop' || how === 'close') manager.dispose()
  expect(agents[0].stopped).toBe(true)
  expect(agents[0].prompts).toHaveLength(1)
  expect(chat.queue).toEqual([])
  expect(received).not.toHaveBeenCalled()
  expect(JSON.stringify([...device.stored])).not.toContain(draft.text)
  const next = open()
  expect(next.manager.getConversation(input.id)?.items).toContainEqual(expect.objectContaining({ text: 'part way' }))
  expect(next.agents).toHaveLength(0)
  next.manager.dispose()
})

test('stop during preparation prevents any prompt', async () => {
  const { manager, agents } = project()
  const chat = manager.openCoordinator(input)!
  await flush()
  const received = jest.fn()
  chat.sendCoordinator(draft, received)
  chat.stopReply()
  await flush()
  expect(agents[0].prompts).toEqual([])
  expect(chat.queue).toEqual([])
  expect(received).not.toHaveBeenCalled()
  manager.dispose()
})

test('a tool call before receipt stays after the confirmed message on reload', async () => {
  const { manager, agents, open } = project()
  const chat = manager.openCoordinator(input)!
  await flush()
  chat.sendCoordinator(draft, jest.fn())
  await flush()
  agents[0].say('first part')
  agents[0].events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'Read' })
  agents[0].say('second part')
  agents[0].finish()
  await flush()
  manager.dispose()
  const next = open()
  expect(next.manager.getConversation(input.id)?.items).toMatchObject([
    { text: draft.text }, { text: 'first part' }, { kind: 'tool' }, { text: 'second part' },
  ])
  next.manager.dispose()
})

test('stop while connecting cancels the launch, a deliberate retry opens just once', async () => {
  const { manager, agents } = project()
  const first = manager.openCoordinator(input)!
  first.stopReply()
  await flush()
  expect(first.phase.kind).toBe('interrupted')
  expect(agents).toHaveLength(0)
  const next = manager.openCoordinator(input)!
  await flush()
  expect(agents).toHaveLength(1)
  expect(next.phase.kind).toBe('idle')
  expect(first.sendCoordinator(draft, jest.fn())).toBe(false)
  expect(agents[0].prompts).toEqual([])
  manager.dispose()
})

test('another role taking the session before handoff blocks delivery', async () => {
  const { manager, agents, device } = project()
  const chat = manager.openCoordinator(input)!
  await flush()
  const received = jest.fn()
  expect(chat.sendCoordinator(draft, received)).toBe(true)
  device.stored.set(CHAT_THREADS_STORAGE_KEY, { version: 1, threads: [
    { ...input, sessionId, name: 'other', role: 'asked' },
  ] })
  await flush()
  expect(agents[0].prompts).toEqual([])
  expect(received).not.toHaveBeenCalled()
  manager.dispose()
})

test('rejects a different role even with the same project and session', () => {
  const { manager, agents } = project()
  const thread = { ...input, name: 'Plan', sessionId, role: 'asked' as const }
  manager.getChatThreads()!.keep(thread)
  expect(manager.openCoordinator({ ...input, sessionId })).toBeUndefined()
  expect(manager.openCoordinator(input)).toBeUndefined()
  expect(manager.openCoordinator({ ...input, sessionId, host: 'codex' })).toBeUndefined()
  expect(manager.openCoordinator({ ...input, sessionId, id: 'another' })).toBeUndefined()
  expect(manager.openCoordinator({ ...input, sessionId: 'unknown' })).toBeUndefined()
  expect(manager.getRuns()).toEqual([])
  expect(agents).toHaveLength(0)
  manager.dispose()
})

test('a known coordinator can only resume its own project, session, host and number', () => {
  const { manager, deps } = project()
  deps.app.vault.getAbstractFileByPath = taskFile
  manager.getChatThreads()!.keep({ ...input, name: 'Plan', sessionId, role: 'coordinator' })
  expect(manager.openCoordinator({ ...input, sessionId, project: 'Other.md' })).toBeUndefined()
  expect(manager.openCoordinator({ ...input, sessionId, host: 'codex' })).toBeUndefined()
  expect(manager.openCoordinator({ ...input, sessionId, id: 'another' })).toBeUndefined()
  expect(manager.openCoordinator({ ...input, sessionId: 'unknown' })).toBeUndefined()
  expect(manager.getRuns()).toEqual([])
  manager.dispose()
})

test('a manual follow-up resumes the same session after an unnoticed same-path replacement', async () => {
  const { manager, agents, replace } = project()
  const chat = manager.openCoordinator(input)!
  const received = jest.fn()
  await flush()
  expect(chat.sendCoordinator(draft, received)).toBe(true)
  await flush()
  agents[0].say('previous reply')
  agents[0].finish()
  await flush()
  replace()
  const resumed = manager.openCoordinator({ ...input, sessionId })!
  await flush()
  expect(agents.flatMap(agent => agent.prompts)).toHaveLength(1)
  resumed.sendCoordinator({ ...draft, text: 'continue' }, received)
  await flush()
  expect(agents.flatMap(agent => agent.prompts)).toHaveLength(2)
  expect(agents[1].sessions).toEqual([sessionId])
  expect(agents[1].lastPrompt).toBe('continue')
  agents[1].finish()
  await flush()
  expect(received).toHaveBeenCalledTimes(2)
  expect(manager.getChatThreads()?.list()).toMatchObject([{ ...input, sessionId }])
  manager.dispose()
})

test('a same-path replacement does not interrupt or duplicate a working conversation', async () => {
  const { manager, agents, replace } = project()
  const chat = manager.openCoordinator(input)!
  await flush()
  expect(chat.sendCoordinator(draft, jest.fn())).toBe(true)
  await flush()
  replace()
  expect(manager.openCoordinator({ ...input, sessionId })).toBe(chat)
  await flush()
  expect(agents).toHaveLength(1)
  expect(agents[0].stopped).toBe(false)
  expect(agents[0].prompts).toHaveLength(1)
  manager.dispose()
})

test('a renamed note stays the same, a replacement at the new path gets no prompt', async () => {
  const { manager, agents, note, replace } = project()
  const chat = manager.openCoordinator(input)!
  await flush()
  note.path = 'Projects/New.md'
  manager['followRename'](input.project, note.path)
  expect(manager.openCoordinator(input)).toBeUndefined()
  expect(manager.openCoordinator({ ...input, project: note.path })).toBe(chat)
  chat.sendCoordinator(draft, jest.fn())
  await flush()
  expect(agents[0].lastPrompt).toBe(draft.text)
  agents[0].finish()
  await flush()
  expect(manager.getChatThreads()?.find(input.host, sessionId)?.project).toBe(note.path)
  chat.sendCoordinator({ ...draft, text: 'after rename' }, jest.fn())
  replace()
  await flush()
  expect(agents[0].prompts).toHaveLength(1)
  manager.dispose()
})

test('the session snapshot holds partial output through an unsuccessful resume', async () => {
  let fail = false
  const { manager, agents, deps, device, open } = project(client => {
    if (fail) client.failStart = new Error('not available')
  })
  const chat = manager.openCoordinator(input)!
  await flush()
  chat.sendCoordinator(draft, jest.fn())
  await flush()
  deps.sessionState!.flush()
  agents[0].say('unfinished')
  deps.sessionState!.flush()
  expect(JSON.stringify([...device.stored])).not.toContain(draft.text)
  expect(device.storedRecord().events).toContainEqual({ kind: 'assistant-text', text: 'unfinished' })
  manager.dispose()
  fail = true
  const next = open()
  const resumed = next.manager.openCoordinator({ ...input, sessionId })!
  await flush()
  expect(resumed.phase.kind).toBe('interrupted')
  expect(resumed.items).toContainEqual(expect.objectContaining({ text: 'unfinished' }))
  next.manager.dispose()
  expect(device.storedRecord().events).toContainEqual({ kind: 'assistant-text', text: 'unfinished' })
})

test('plugin replacement reuses the same live turn and accepts its receipt only once', async () => {
  const { manager, agents, deps } = project()
  const chat = manager.openCoordinator(input)!
  const received = jest.fn()
  await flush()
  chat.sendCoordinator(draft, received)
  await flush()
  agents[0].say('partial')
  manager.rebindRuntimeDependencies({ ...deps, chatThreads: new ChatThreadStore({}) })
  expect(manager.openCoordinator({ ...input, sessionId })).toBe(chat)
  expect(chat.sendCoordinator(draft, jest.fn())).toBe(false)
  expect(chat.items).toContainEqual(expect.objectContaining({ text: 'partial' }))
  agents[0].finish()
  await flush()
  expect(received).toHaveBeenCalledTimes(1)
  expect(agents).toHaveLength(1)
  expect(agents[0].prompts).toHaveLength(1)
  manager.dispose()
})
