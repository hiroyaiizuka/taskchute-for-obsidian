/**
 * The sign-in of an AI runs out while it answers. What it did anything with is
 * not given to it again by itself: the same work would be done twice. What it
 * turned down without a word still goes out once the user signed in.
 */
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import { Device, flush, taskFile, type Window } from '../aiRunTurnsHarness'
import { FakeAcpClient } from './fakeAcpClient'

const PROJECT = 'Projects/Plan.md'
const ASKED = 'Do the thing'
const NEXT = 'And this'

const chunk = (sessionUpdate: 'agent_message_chunk' | 'agent_thought_chunk', text: string): SessionUpdate => ({ sessionUpdate, content: { type: 'text', text } })
const TOOL: SessionUpdate = { sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'Move a note', status: 'in_progress' }

/** What the agent does with the message before it says that nobody is signed in. */
const BEGUN: Record<string, (agent: FakeAcpClient) => void> = {
  'after a thought': (agent) => agent.events.onUpdate(chunk('agent_thought_chunk', 'Let me see')),
  'after a tool': (agent) => agent.events.onUpdate(TOOL),
  'after a plan': (agent) => agent.events.onUpdate({ sessionUpdate: 'plan', entries: [{ content: 'Look', priority: 'medium', status: 'pending' }] }),
  'while it asks for a permission': (agent) => {
    const over = new AbortController()
    const stop = agent.stop.bind(agent)
    // As AcpClient does.
    agent.stop = () => {
      stop()
      over.abort()
    }
    void agent.events.onPermission(
      { sessionId: 'session-1', toolCall: { toolCallId: 'tool-1', title: 'Delete a note' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] },
      over.signal,
    )
  },
  // None of these is drawn in the chat.
  'after an agent of its own began': (agent) => agent.events.onUpdate({ sessionUpdate: 'subagent_update', sessionId: 'child-1', title: 'Look around' }),
  'after a sound': (agent) => agent.events.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'audio', data: 'AAAA', mimeType: 'audio/wav' } }),
  'halfway through its reply': (agent) => agent.say('I moved one note, and'),
  'after a short reply, with the notice behind it': (agent) => {
    agent.say('I moved one note.')
    agent.say('Not logged in · Please run /login')
  },
  'after a tool, with the notice as its reply': (agent) => {
    agent.events.onUpdate(TOOL)
    agent.say('Not logged in · Please run /login')
  },
}
const TURNED_DOWN: Record<string, (agent: FakeAcpClient) => void> = {
  'right after it was given': () => undefined,
  'after what it says of every conversation': (agent) => {
    agent.events.onUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [] })
    agent.events.onUpdate({ sessionUpdate: 'usage_update', used: 0, size: 200_000 })
  },
  ...Object.fromEntries(
    [
      'Not logged in · Please run /login',
      'Please run /login',
      'Invalid API key · Please run /login',
      'Not logged in',
      'Session expired. Please run /login to sign in again.',
      'OAuth token has expired · Please run /login',
    ].map((notice) => [`with only "${notice}" as its reply`, (agent: FakeAcpClient) => agent.say(notice)]),
  ),
}

type Kind = 'an ordinary chat' | 'an AI task' | 'the chat of a project'
const KINDS: readonly Kind[] = ['an ordinary chat', 'an AI task', 'the chat of a project']

async function asked(kind: Kind) {
  const device = new Device()
  device.mode = 'chat'
  const project = taskFile(PROJECT)
  device.more = () => ({ chatThreads: new ChatThreadStore(device.storage()) })
  const windows: Window[] = []
  const open = (): Window => {
    const window = device.openWindow()
    const { vault } = window.deps.app
    const find = vault.getAbstractFileByPath?.bind(vault)
    vault.getAbstractFileByPath = (path) => (path === PROJECT ? project : (find?.(path) ?? null))
    // The conversation an agent has open, as AcpClient tells.
    const { agents } = window
    const push = agents.push.bind(agents)
    agents.push = (agent) => {
      Object.defineProperty(agent, 'currentSessionId', { get: () => (agent.sessions.length > 0 ? (agent.sessions.includes('anew') ? 'session-2' : 'session-1') : null) })
      return push(agent)
    }
    windows.push(window)
    return window
  }
  const { manager, agents } = open()
  let id = 'ai-run-310'
  if (kind === 'an ordinary chat') id = (await manager.startAgentSession({ host: 'claude', cwd: '/vault', name: '', prompt: ASKED })).id
  if (kind === 'an AI task') id = (await manager.startRun(taskFile('TaskChute/Task/Report.md'))).id
  if (kind === 'the chat of a project') manager.openCoordinator({ id, project: PROJECT, host: 'claude' })
  const chat = manager.getConversation(id)!
  await flush()
  if (kind === 'the chat of a project') {
    expect(chat.sendCoordinator({ text: ASKED, attachments: [] }, jest.fn())).toBe(true)
    await flush()
  }
  expect(agents[0].prompts).toHaveLength(1)
  return { device, open, manager, agents, chat, id, given: () => givenOf(windows) }
}

/** How often an agent was given each message, in all windows. */
function givenOf(windows: readonly Window[]): string[] {
  return windows
    .flatMap(({ agents }) => agents)
    .flatMap(({ prompts }) => prompts)
    .map(([block]) => (block.type !== 'text' ? '' : block.text.includes(ASKED) ? ASKED : block.text))
}

async function signOut(agent: FakeAcpClient, chat: ChatConversation): Promise<void> {
  agent.fail(new AcpAuthRequiredError('expired', []))
  await flush()
  expect(chat.phase.kind).toBe('signIn')
}

async function signIn(chat: ChatConversation): Promise<void> {
  await chat.recheckSignIn()
  await flush()
}

/** The sessions the history has of a chat. */
const kept = (device: Device, id: string): string[] => new ChatThreadStore(device.storage()).list().flatMap((thread) => (thread.id === id ? [thread.sessionId] : []))
const onScreen = (chat: ChatConversation): number => chat.items.filter((item) => item.kind === 'user' && item.text.includes(ASKED)).length

afterEach(() => jest.restoreAllMocks())

describe.each(KINDS)('%s', (kind) => {
  describe.each(Object.keys(BEGUN))('signed out %s', (when) => {
    async function halfway() {
      const begun = await asked(kind)
      BEGUN[when](begun.agents[0])
      await flush()
      return begun
    }

    test('is not given the message again once the user signed in, and goes on in the same conversation', async () => {
      const { agents, chat, given } = await halfway()
      const { sessionId } = chat
      await signOut(agents[0], chat)
      expect(chat.deliveries).toMatchObject([{ evidence: 'unknown', handed: true }])
      await signIn(chat)

      expect(given()).toEqual([ASKED])
      expect(chat.phase.kind).toBe('idle')
      expect(chat.needsUser).toBe(false)
      expect(agents[1].sessions).toEqual([sessionId])
      expect(onScreen(chat)).toBe(1)
      expect(chat.items.some((item) => item.kind === 'tool' && item.status === 'in_progress')).toBe(false)
    })

    test('is not given it again after a reload', async () => {
      const { agents, chat, given, manager, open, id } = await halfway()
      await signOut(agents[0], chat)
      manager.prepareForRendererReload()
      const next = open()
      await flush()
      expect(given()).toEqual([ASKED])
      expect(next.manager.getRun(id)).toBeDefined()
    })

    if (kind === 'the chat of a project') return

    test('goes on in a new conversation when the agent did not keep this one, and loses nothing', async () => {
      const { agents, chat, given, device, id } = await halfway()
      chat.send({ text: NEXT, attachments: [] }, 'user')
      await signOut(agents[0], chat)
      expect(kept(device, id)).toEqual(['session-1'])
      jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValue(new AcpRequestError(-32002, 'No such session'))
      jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementation(async function (this: FakeAcpClient) {
        this.sessions.push('anew')
        return 'session-2'
      })
      await signIn(chat)
      expect(given()).toEqual([ASKED])
      expect(chat.phase.kind).toBe('idle')
      expect(chat.items.some((item) => item.kind === 'notice' && item.text.includes('No such session'))).toBe(true)
      // One chat in the history, and it is the one that can be opened.
      expect(kept(device, id)).toEqual(['session-2'])
      expect(onScreen(chat)).toBe(1)
      expect(chat.queue.map(({ isHeld, deliveryWarning }) => [isHeld, !!deliveryWarning])).toEqual([[true, true], [true, false]])
      await chat.prepareResend(chat.deliveries[0], chat, () => true)!.confirmDuplicate!()
      await flush()
      expect(given()).toEqual([ASKED, ASKED])
    })

    test('can be given it again by the user, who is told that it may be there twice', async () => {
      const { agents, chat, given } = await halfway()
      await signOut(agents[0], chat)
      await signIn(chat)
      expect(chat.queue).toMatchObject([{ isHeld: true, shown: true, deliveryWarning: expect.stringMatching(/duplicate/i) }])
      const choice = chat.prepareResend(chat.deliveries[0], chat, () => true)
      expect(choice?.warning).toMatch(/duplicate/i)
      await choice?.confirmDuplicate?.()
      await choice?.confirmDuplicate?.()
      await flush()
      expect(given()).toEqual([ASKED, ASKED])
      expect(onScreen(chat)).toBe(1)
      expect(chat.queue).toEqual([])
    })

    test('keeps what the user wrote meanwhile until they choose it, and sends only that', async () => {
      const { agents, chat, given } = await halfway()
      chat.send({ text: NEXT, attachments: [] }, 'user')
      await signOut(agents[0], chat)
      await signIn(chat)
      expect(given()).toEqual([ASKED])
      const waiting = chat.queue.find(({ text }) => text === NEXT)
      await chat.sendNow(waiting!.id)
      await flush()
      agents[1].finish()
      await flush()
      expect(given()).toEqual([ASKED, NEXT])
      expect(chat.queue).toMatchObject([{ isHeld: true, deliveryWarning: expect.any(String) }])
    })

    test('sends nothing by itself after the reply was stopped', async () => {
      const { agents, chat, given } = await halfway()
      chat.send({ text: NEXT, attachments: [] }, 'user')
      agents[0].cancelTurn = () => undefined
      chat.stopReply()
      await signOut(agents[0], chat)
      await signIn(chat)
      expect(given()).toEqual([ASKED])
      expect(onScreen(chat)).toBe(1)
      expect(chat.queue.some(({ text, isHeld }) => text === NEXT && isHeld)).toBe(true)
    })
  })

  describe.each(Object.keys(TURNED_DOWN))('signed out %s', (when) => {
    test('is given the message once more after the user signed in, unless it is the chat of a project', async () => {
      const { agents, chat, given } = await asked(kind)
      TURNED_DOWN[when](agents[0])
      await signOut(agents[0], chat)
      expect(chat.deliveries).toMatchObject([{ evidence: 'authRefused' }])
      await signIn(chat)
      expect(given()).toEqual(kind === 'the chat of a project' ? [ASKED] : [ASKED, ASKED])
      expect(onScreen(chat)).toBe(1)
      expect(chat.queue).toEqual([])
    })

    if (kind === 'the chat of a project') return

    test('what the user wrote meanwhile goes out after it, each once', async () => {
      const { agents, chat, given } = await asked(kind)
      TURNED_DOWN[when](agents[0])
      chat.send({ text: NEXT, attachments: [] }, 'user')
      await signOut(agents[0], chat)
      await signIn(chat)
      agents[1].finish()
      await flush()
      expect(given()).toEqual([ASKED, ASKED, NEXT])
      expect(chat.queue).toEqual([])
    })
  })
})

test('a second reply is not taken for the first: each turn counts what was said in it', async () => {
  const { agents, chat, given } = await asked('an ordinary chat')
  agents[0].events.onUpdate(TOOL)
  agents[0].say('Done')
  agents[0].finish()
  await flush()
  chat.send({ text: NEXT, attachments: [] }, 'user')
  await flush()
  await signOut(agents[0], chat)
  expect(chat.deliveries).toMatchObject([{ evidence: 'received' }, { evidence: 'authRefused' }])
  await signIn(chat)
  expect(given()).toEqual([ASKED, NEXT, NEXT])
})

test('an agent that ends its turn with the notice after it worked is not asked to go on by itself either', async () => {
  const { agents, chat, given } = await asked('an ordinary chat')
  agents[0].events.onUpdate(TOOL)
  chat.send({ text: NEXT, attachments: [] }, 'user')
  agents[0].say('Not logged in · Please run /login')
  agents[0].auth = 'unauthenticated'
  agents[0].finish()
  await flush()
  expect(chat.phase.kind).toBe('signIn')
  await signIn(chat)
  expect(given()).toEqual([ASKED])
  expect(chat.queue.map(({ text, isHeld, deliveryWarning }) => [text.includes(ASKED), isHeld, !!deliveryWarning])).toEqual([[true, true, true], [false, true, false]])
})

test('what the work of an earlier turn still says is taken for the turn that is cut off: it is not given again either', async () => {
  const { agents, chat, given } = await asked('an ordinary chat')
  agents[0].events.onUpdate(TOOL)
  agents[0].finish()
  await flush()
  chat.send({ text: NEXT, attachments: [] }, 'user')
  await flush()
  agents[0].events.onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'tool-1', status: 'completed' })
  await signOut(agents[0], chat)
  await signIn(chat)
  expect(given()).toEqual([ASKED, NEXT])
  expect(chat.queue).toMatchObject([{ text: NEXT, isHeld: true, deliveryWarning: expect.any(String) }])
})

test('an agent that ends its turn with the notice after a short reply is not given the message again, nor what waited', async () => {
  const { agents, chat, given } = await asked('an ordinary chat')
  chat.send({ text: NEXT, attachments: [] }, 'user')
  agents[0].say('I moved one note.')
  agents[0].say('Not logged in · Please run /login')
  agents[0].auth = 'unauthenticated'
  agents[0].finish()
  await flush()
  expect(chat.phase.kind).toBe('signIn')
  await signIn(chat)
  expect(given()).toEqual([ASKED])
  expect(chat.queue.map(({ text, isHeld, deliveryWarning }) => [text.includes(ASKED), isHeld, !!deliveryWarning])).toEqual([[true, true, true], [false, true, false]])
})

describe.each(['an ordinary chat', 'an AI task'] as const)('%s whose agent cannot open it again right after the sign-in', (kind) => {
  const FAILS: Record<string, () => () => void> = {
    'the conversation is refused with an internal error': () => {
      const spy = jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValue(new AcpRequestError(-32603, 'Internal error'))
      return () => spy.mockRestore()
    },
    'the agent does not start': () => {
      const spy = jest.spyOn(FakeAcpClient.prototype, 'start').mockRejectedValue(new Error('It did not start'))
      return () => spy.mockRestore()
    },
  }

  async function failed(how: string) {
    const begun = await asked(kind)
    const { agents, chat, device, id } = begun
    agents[0].events.onUpdate(TOOL)
    chat.send({ text: NEXT, attachments: [] }, 'user')
    await signOut(agents[0], chat)
    const anew = jest.spyOn(FakeAcpClient.prototype, 'newSession')
    const works = FAILS[how]()
    await signIn(chat)
    expect(chat.phase.kind).toBe('interrupted')
    expect(begun.given()).toEqual([ASKED])
    expect(kept(device, id)).toEqual(['session-1'])
    return { ...begun, anew, works }
  }

  test.each(Object.keys(FAILS))('keeps its record, sends nothing, and goes on in it with "Continue": %s', async (how) => {
    const { agents, chat, given, device, id, anew, works } = await failed(how)
    chat.goOn('Continue')
    await flush()
    expect(chat.phase.kind).toBe('interrupted')
    works()
    chat.goOn('Continue')
    await flush()
    expect(chat.phase.kind).toBe('idle')
    expect(agents.at(-1)!.sessions).toEqual(['session-1'])
    expect(anew).not.toHaveBeenCalled()
    expect(kept(device, id)).toEqual(['session-1'])
    expect(given()).toEqual([ASKED])
    expect(onScreen(chat)).toBe(1)
    expect(chat.queue.map(({ isHeld, deliveryWarning }) => [isHeld, !!deliveryWarning])).toEqual([[true, true], [true, false]])
    await chat.sendNow(chat.queue[1].id)
    await flush()
    agents.at(-1)!.finish()
    await flush()
    expect(given()).toEqual([ASKED, NEXT])
    await chat.prepareResend(chat.deliveries[0], chat, () => true)!.confirmDuplicate!()
    await flush()
    expect(given()).toEqual([ASKED, NEXT, ASKED])
  })

  test.each(Object.keys(FAILS))('begins a new conversation once its agent says that there is none: %s', async (how) => {
    const { chat, given, device, id, works } = await failed(how)
    works()
    jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValue(new AcpRequestError(-32002, 'Resource not found'))
    jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementation(async function (this: FakeAcpClient) {
      this.sessions.push('anew')
      return 'session-2'
    })
    chat.goOn('Continue')
    await flush()
    expect(chat.phase.kind).toBe('idle')
    expect(kept(device, id)).toEqual(['session-2'])
    expect(given()).toEqual([ASKED])
    expect(onScreen(chat)).toBe(1)
    expect(chat.queue.map(({ isHeld, deliveryWarning }) => [isHeld, !!deliveryWarning])).toEqual([[true, true], [true, false]])
  })
})
