/** The pane, the manager and the conversations as they are: only the agents and their files are made up. */
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import { AgentSessionHistory, type AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'
import { claudeSessions } from '@/features/ai-task/sessions/claudeSessions'
import { cursorSessions } from '@/features/ai-task/sessions/cursorSessions'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { jsonl, memorySessionFs } from '@tests/features/ai-task/sessions/memorySessionFs'
import { Device } from '../aiRunTurnsHarness'
import { ChatPane, list, settle } from './chatPane'
import { fakeConversation, type FakeAcpClient } from './fakeAcpClient'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeObsidian(jest.requireActual<Record<string, unknown>>('../../../../__mocks__/obsidian.js')),
)
jest.mock('@/features/ai-task/ui/chat/ChatList', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeChatList())
jest.mock('@/features/ai-task/ui/TerminalViewAdapter', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeTerminalScreen())

const line = (type: 'user' | 'assistant', uuid: string, parentUuid: string | null, text: string) => ({
  type, uuid, parentUuid, cwd: '/vault', message: { id: uuid, role: type, content: [{ type: 'text', text }] },
})
const TALK = jsonl(line('user', 'a', null, 'asked'), line('assistant', 'b', 'a', 'answered'))

const past = (title: string, host: 'claude' | 'cursor', n: number): AgentSessionListItem => {
  const id = `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`
  const path = host === 'claude' ? `/home/u/.claude/projects/-vault/${id}.jsonl` : `/home/u/.cursor/chats/abc/${id}/meta.json`
  return { host, id, path, cwd: '/vault', title, archived: false, updatedAt: 1 }
}
/** Of the last, only its agent can tell what was said. */
const chats = { A: past('A', 'claude', 1), B: past('B', 'claude', 2), Closed: past('Closed', 'cursor', 3) }
type Name = keyof typeof chats

class RealPane extends ChatPane {
  readonly files = memorySessionFs(
    '/home/u',
    Object.fromEntries(Object.values(chats).map(({ host, path }) => [path, { content: host === 'claude' ? TALK : '{"schemaVersion":1,"cwd":"/vault"}', mtimeMs: 1 }])),
    ['/vault'],
  )
  readonly agents: FakeAcpClient[] = []
  private readonly device = new Device()

  constructor() {
    super()
    this.device.mode = 'chat'
    this.manager = this.openWindow()
  }

  private openWindow(): AiTaskManager {
    const { deps, manager } = this.device.openWindow()
    const sources = new Map([['claude', claudeSessions], ['cursor', cursorSessions]] as const)
    deps.sessionHistory = new AgentSessionHistory(this.files.fs, sources, new SessionArchiveStore({}))
    if (deps.chat) deps.chat.createConversation = (options) => fakeConversation({ ...options, setUp: (client) => this.setUp(client) }).chat
    return manager
  }

  private setUp(client: FakeAcpClient): void {
    this.agents.push(client)
    // It says what was said, and then that this was all.
    client.resumeSession = async (id) => {
      await this.waits.of('load')
      client.sessions.push(id)
      client.events.onUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'asked' } })
      client.events.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'said again' } })
      return { replayed: true }
    }
  }

  async openPast(name: string): Promise<void> {
    list().openPast(chats[name as Name])
    await settle(100)
  }

  async turnOff(): Promise<void> {
    this.manager?.dispose()
    await super.turnOff()
  }

  async turnOn(): Promise<void> {
    this.manager = this.openWindow()
    if (this.isOpen) this.view.onAiTaskSettingsChanged()
    await settle()
  }

  runOf(name: Name): string | undefined {
    return this.manager?.getRuns().find(({ sessionId }) => sessionId === chats[name].id)?.id
  }

  /** The words on screen, from the first to those in the input. */
  get words(): string[] {
    const { contentEl } = this.view
    const said = Array.from(contentEl.querySelectorAll('.ai-chat__user-text, .ai-chat__reply, .ai-chat__queued-text'), (el) => el.textContent ?? '')
    return [...said, ...(contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')?.value.split('\n') ?? [])].filter((text) => text !== '')
  }

  /** What the agents were given, in this order. */
  get given(): string[] {
    return this.agents.flatMap(({ prompts }) => prompts.map(([block]) => (block.type === 'text' ? block.text : block.type)))
  }
}

let pane: RealPane

beforeEach(async () => {
  jest.useFakeTimers({ doNotFake: ['Date'] })
  document.body.empty()
  pane = new RealPane()
  await pane.open()
})

afterEach(async () => {
  await pane.close()
  jest.useRealTimers()
  jest.restoreAllMocks()
})

describe('messages to a past chat are each in one place, in their order, whatever happens until its AI has them', () => {
  const refuse = () => new AcpRequestError(-32000, 'no such session')
  /** When it happens. Each opens the chat, and returns how what is waited for ends. */
  const moments: Record<string, { name: Name; begin(): Promise<{ well(): Promise<void>; badly(): Promise<void> }> }> = {
    'its run is being started': {
      name: 'A',
      async begin() {
        const start = pane.waits.hold('task')
        await pane.openPast('A')
        return {
          well: () => start(),
          badly: () => {
            pane.taskOutcome = null
            return start()
          },
        }
      },
    },
    'its AI loads it': {
      name: 'Closed',
      async begin() {
        const load = pane.waits.hold('load')
        await pane.openPast('Closed')
        return { well: () => load(), badly: () => load(refuse()) }
      },
    },
    'its AI loads it, as its file cannot be read any more': {
      name: 'A',
      async begin() {
        const load = pane.waits.hold('load')
        await pane.openPast('A')
        pane.files.append(chats.A.path, jsonl({ type: 'brand-new' }), 2)
        return { well: () => load(), badly: () => load(refuse()) }
      },
    },
  }
  const actions: Record<string, (name: Name) => Promise<void>> = {
    'nothing is done': () => Promise.resolve(),
    'the pane is closed': () => pane.close(),
    'the pane is closed and opened': async () => {
      await pane.close()
      await pane.open()
    },
    'the pane and the chat are closed and opened': async (name) => {
      await pane.close()
      await pane.open()
      await pane.openPast(name)
    },
    'AI is turned off': () => pane.turnOff(),
    'AI is turned off and on': async () => {
      await pane.turnOff()
      await pane.turnOn()
    },
    'the pane is closed and AI is turned off': async () => {
      await pane.close()
      await pane.turnOff()
    },
    'the tab is closed': (name) => pane.press(name, 'close'),
    'the tab is closed and opened': async (name) => {
      await pane.press(name, 'close')
      await pane.openPast(name)
    },
    'another tab is opened': () => pane.openPast('B'),
    'another tab is opened, and it again': async (name) => {
      await pane.openPast('B')
      await pane.press(name)
    },
    'a new chat is started': () => pane.pick('Claude'),
  }
  const ends = ['goes well, after', 'goes well, before', 'goes badly, after', 'goes badly, before', 'does not end, with'] as const
  const cases = Object.keys(moments).flatMap((moment) => ends.flatMap((end) => Object.keys(actions).flatMap((action) => ['one', 'one two'].map((sent) => [moment, end, action, sent] as const))))

  test.each(cases)('%s; that %s this: %s (sent: %s)', async (moment, end, action, texts) => {
    const { name, begin } = moments[moment]
    const sent = texts.split(' ')
    const found = (): string[] => pane.words.filter((text) => sent.includes(text))
    const { well, badly } = await begin()
    for (const text of sent) await pane.send(text)
    await settle(100)
    expect(found()).toEqual(sent)

    const act = () => actions[action](name)
    const finish = end.startsWith('goes well') ? well : end.startsWith('goes badly') ? badly : () => Promise.resolve()
    for (const step of end.endsWith('after') ? [act, finish] : [finish, act]) await step()
    await settle(200)
    if (pane.manager && pane.isOpen && pane.screen === `chat ${name}`) expect(found()).toEqual(sent)

    if (!pane.manager) await pane.turnOn()
    if (!pane.isOpen) await pane.open()
    const run = pane.runOf(name)
    await (run === undefined ? pane.openPast(name) : pane.openRun(run))
    await settle(100)
    expect(found()).toEqual(sent)
    for (const { id } of pane.manager?.getRuns() ?? []) {
      if (id !== run) expect(JSON.stringify(pane.manager?.getConversation(id)?.items)).not.toMatch(/"one"|"two"/u)
    }

    // The agent got them in their order, and each once.
    const waiting = pane.input.value.split('\n').filter(Boolean)
    for (let turn = 0; turn < sent.length; turn += 1) {
      for (const agent of pane.agents) agent.finish()
      await settle(100)
    }
    expect(found()).toEqual(sent)
    const isOver = !end.startsWith('goes well') || action.includes('off')
    expect(pane.given).toEqual(isOver ? sent.slice(0, pane.given.length) : sent.filter((text) => !waiting.includes(text)))
  })
})

test('a message that is sent when the AI runs already, but its start is not over, does not go before the one it is started with', async () => {
  const start = pane.waits.hold('task')
  await pane.openPast('A')
  await pane.send('one')
  await pane.openPast('B')
  const { host, id: sessionId, cwd, title: name } = chats.A
  const run = await pane.manager?.resumeAgentSession({ host, sessionId, cwd, name })
  await settle(100)
  await pane.press('A')
  await settle(100)
  await pane.send('two')
  await settle(100)
  expect(pane.words.filter((text) => ['one', 'two'].includes(text))).toEqual(['one', 'two'])

  pane.taskOutcome = run?.id
  await start()
  await settle(100)
  expect(pane.given).toEqual(['one'])
  expect(pane.input.value).toBe('two')
  await pane.send('two')
  pane.agents.forEach((agent) => agent.finish())
  await settle(100)
  expect(pane.given).toEqual(['one', 'two'])
  expect(pane.words.filter((text) => ['one', 'two'].includes(text))).toEqual(['one', 'two'])
})
