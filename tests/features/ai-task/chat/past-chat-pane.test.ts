/** The pane, the manager and the conversations as they are: only the agents and their files are made up. */
import { Notice } from 'obsidian'
import { AcpAuthRequiredError, AcpExitError } from '@/features/ai-task/acp/AcpClient'
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import { AgentSessionHistory, type AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'
import { claudeSessions } from '@/features/ai-task/sessions/claudeSessions'
import { CHAT_THREADS_STORAGE_KEY, ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import { cursorSessions } from '@/features/ai-task/sessions/cursorSessions'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import type { ChatComposer } from '@/features/ai-task/ui/chat/ChatComposer'
import type { ChatView } from '@/features/ai-task/ui/chat/ChatView'
import type { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { jsonl, memorySessionFs } from '@tests/features/ai-task/sessions/memorySessionFs'
import { Device, shareBotWords } from '../aiRunTurnsHarness'
import { ChatPane, list, settle } from './chatPane'
import { fakeConversation, startingModeOf, type FakeAcpClient } from './fakeAcpClient'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeObsidian(jest.requireActual<Record<string, unknown>>('../../../../__mocks__/obsidian.js')),
)
jest.mock('@/features/ai-task/ui/chat/ChatList', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeChatList())
jest.mock('@/ui/modals/ConfirmModal', () => ({ showConfirmModal: () => Promise.resolve(true) }))
jest.mock('@/features/ai-task/ui/TerminalViewAdapter', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeTerminalScreen())

const line = (type: 'user' | 'assistant', uuid: string, parentUuid: string | null, text: string) => ({
  type, uuid, parentUuid, cwd: '/vault', message: { id: uuid, role: type, content: [{ type: 'text', text }] },
})
const MORE = jsonl(line('user', 'c', 'b', 'elsewhere'), line('assistant', 'd', 'c', 'done'))
const TALK = jsonl(line('user', 'a', null, 'asked'), line('assistant', 'b', 'a', 'answered'))

const past = (title: string, host: 'claude' | 'cursor', n: number): AgentSessionListItem => {
  const id = `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`
  const path = host === 'claude' ? `/home/u/.claude/projects/-vault/${id}.jsonl` : `/home/u/.cursor/chats/abc/${id}/meta.json`
  return { host, id, path, cwd: '/vault', title, archived: false, updatedAt: 1 }
}
/** Of the last, only its agent can tell what was said. */
const BOT = 'Bots/Coach'
const chats = { A: past('A', 'claude', 1), B: past('B', 'claude', 2), Closed: past('Closed', 'cursor', 3) }
type Name = keyof typeof chats

class RealPane extends ChatPane {
  readonly files = memorySessionFs(
    '/home/u',
    Object.fromEntries(Object.values(chats).map(({ host, path }) => [path, { content: host === 'claude' ? TALK : '{"schemaVersion":1,"cwd":"/vault"}', mtimeMs: 1 }])),
    ['/vault'],
  )
  readonly agents: FakeAcpClient[] = []
  /** The answer in a chat that only its agent can show. */
  answer = 'said again'
  /** What was waited for may come when the AI is stopped already. */
  onceStopped = (): Promise<void> => Promise.resolve()
  private readonly device = new Device()
  private isWithBot = false

  constructor() {
    super()
    this.device.mode = 'chat'
    this.manager = this.openWindow()
  }

  private openWindow(): AiTaskManager {
    const { deps, manager } = this.device.openWindow()
    if (this.isWithBot) shareBotWords(this.app, deps)
    const sources = new Map([['claude', claudeSessions], ['cursor', cursorSessions]] as const)
    deps.sessionHistory = new AgentSessionHistory(this.files.fs, sources, new SessionArchiveStore({}))
    deps.chatThreads = new ChatThreadStore(this.device.storage())
    const read = manager.readPastChat.bind(manager)
    manager.readPastChat = async (session) => {
      await this.waits.of('read')
      return read(session)
    }
    if (deps.chat) deps.chat.createConversation = (options) => fakeConversation({ ...options, readNote: () => this.waits.of('note').then(() => 'text'), setUp: (client) => {
      client.startingMode = startingModeOf(options)
      this.setUp(client)
    } }).chat
    return manager
  }

  /** The chats that are with a Bot, and what its AI was given of a project in each. */
  async meetBot(...names: Name[]): Promise<void> {
    const threads = names.map((name) => ({ id: name, host: chats[name].host, sessionId: chats[name].id, name, bot: BOT, startedAt: 1, passed: [{ kind: 'memory', path: `Bots/${name}.md` }] }))
    this.device.stored.set(CHAT_THREADS_STORAGE_KEY, { version: 1, threads })
    this.isWithBot = true
    await this.turnOff()
    await this.turnOn()
  }

  /** Puts a note in the message that is being written. */
  attach(path: string): void {
    const { screen } = this.view as unknown as { screen: { composer: ChatComposer } }
    screen.composer.restore({ text: '', attachments: [{ kind: 'note', path, name: path }] })
  }

  /** What each new agent does otherwise. */
  onAgent: (client: FakeAcpClient) => void = () => undefined

  private setUp(client: FakeAcpClient): void {
    this.agents.push(client)
    const start = client.start.bind(client)
    client.start = async () => {
      await this.waits.of('up')
      return start()
    }
    this.onAgent(client)
    // It says what was said, and then that this was all.
    client.resumeSession = async (id) => {
      await this.waits.of('load')
      client.sessions.push(id)
      client.sayMode(true)
      client.events.onUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'asked' } })
      client.events.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: this.answer } })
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

  /** On the row of its task, or by closing it in the list. */
  async stop(name: Name, where: 'task' | 'list' = 'task'): Promise<void> {
    const run = this.runOf(name)
    if (run === undefined) throw new Error(`No AI runs in ${name}`)
    await this.stopRun(run, where)
  }

  async stopRun(run: string, where: 'task' | 'list' = 'task'): Promise<void> {
    if (where === 'list') list().close({ runId: run, title: '' })
    else this.manager?.stopRun(run)
    await settle()
    await this.onceStopped()
    await settle(400)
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

  /** After a stop the first message can be back in the box, ahead of those still waiting. */
  get afterStop(): string[] {
    const queued = Array.from(this.view.contentEl.querySelectorAll('.ai-chat__queued-text'), (el) => el.textContent ?? '')
    return [...this.talk, ...this.input.value.split('\n'), ...queued]
  }

  /** The messages its AI was given and said nothing of, each in a row of its own. */
  get unconfirmed(): string[] {
    return Array.from(this.view.contentEl.querySelectorAll('.ai-chat__queued.has-warning .ai-chat__queued-text'), (el) => el.textContent ?? '')
  }

  /** "Send now" beside a message that waits. */
  async sendNow(text: string): Promise<void> {
    const row = Array.from(this.view.contentEl.querySelectorAll('.ai-chat__queued')).find((el) => el.querySelector('.ai-chat__queued-text')?.textContent === text)
    const button = row?.querySelector<HTMLButtonElement>('.ai-chat__queued-send')
    if (!button) throw new Error(`No "Send now" beside "${text}"`)
    button.click()
    await settle(500)
  }

  /** What the agents were given, in this order. */
  get given(): string[] {
    return this.agents.flatMap(({ prompts }) => prompts.map(([block]) => (block.type === 'text' ? block.text : block.type)))
  }
}

let pane: RealPane
const said = (): (string | undefined)[] => (pane.view as unknown as { conversation: { items: { text?: string }[] } }).conversation.items.map(({ text }) => text)

beforeEach(async () => {
  jest.useFakeTimers({ doNotFake: ['Date'] })
  document.body.empty()
  jest.mocked(Notice).mockClear()
  pane = new RealPane()
  await pane.open()
})

afterEach(async () => {
  await pane.close()
  jest.useRealTimers()
  jest.restoreAllMocks()
})

describe('messages to a past chat are each in one place, in their order, whatever happens until its AI has them', () => {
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
        return { well: () => load(), badly: () => load(new AcpRequestError(-32000, 'no such session')) }
      },
    },
    'its AI loads it, as its file cannot be read any more': {
      name: 'A',
      async begin() {
        const load = pane.waits.hold('load')
        await pane.openPast('A')
        pane.files.append(chats.A.path, jsonl({ type: 'user' }), 2)
        return { well: () => load(), badly: () => load(new AcpExitError('out of memory', 1)) }
      },
    },
    'its note is read': {
      name: 'A',
      async begin() {
        const read = pane.waits.hold('note')
        await pane.openPast('A')
        pane.attach('Prices.md')
        return {
          well: () => read(),
          badly: async () => {
            pane.agents[0]?.die()
            await read()
          },
        }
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
    'its tab is pressed': (name) => pane.press(name),
  }
  const ends = ['goes well, after', 'goes well, before', 'goes badly, after', 'goes badly, before', 'does not end, with'] as const
  const cases = Object.keys(moments).flatMap((moment) => ends.flatMap((end) => Object.keys(actions).flatMap((action) => ['one', 'one two'].map((sent) => [moment, end, action, sent] as const))))

  test.each(cases)('%s; that %s this: %s (sent: %s)', async (moment, end, action, texts) => {
    const { name, begin } = moments[moment]
    const sent = texts.split(' ')
    const found = (): string[] => {
      // A confirmed close stops the run. The fake history file has no new lines for what was already sent.
      const given = action.startsWith('the tab is closed') && pane.runOf(name) === undefined ? pane.given : []
      return [...given, ...pane.words.filter((text) => sent.includes(text))]
    }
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

  /** How the chat is over, and whether what its AI never got is in the input at once. */
  const overs: Record<string, { isWritten?: true; holdsQueue?: true; end(name: Name): Promise<void> }> = {
    'AI was turned off and on': {
      async end(name) {
        await pane.turnOff()
        await pane.turnOn()
        await pane.openRun(pane.runOf(name) ?? '')
      },
    },
    'it was stopped': { holdsQueue: true, end: (name) => pane.stop(name) },
    'it was stopped, and another tab was opened': {
      isWritten: true,
      holdsQueue: true,
      async end(name) {
        await pane.stop(name)
        await pane.openPast('B')
        await pane.press(name)
      },
    },
    'it was stopped under another tab': {
      isWritten: true,
      holdsQueue: true,
      async end(name) {
        await pane.openPast('B')
        await pane.stop(name)
        await pane.press(name)
      },
    },
    'it was stopped by closing its tab': {
      isWritten: true,
      async end(name) {
        await pane.press(name, 'close')
        await pane.onceStopped()
        await settle(400)
        expect(pane.runOf(name)).toBeUndefined()
        await pane.openPast(name)
      },
    },
    'it was stopped and closed in the list': {
      isWritten: true,
      async end(name) {
        await pane.stop(name, 'list')
        await pane.openPast(name)
      },
    },
    'it was stopped, and AI was turned off and on': {
      isWritten: true,
      holdsQueue: true,
      async end(name) {
        await pane.stop(name)
        await pane.turnOff()
        await pane.turnOn()
        await pane.openPast(name)
      },
    },
    'AI was turned off and on, and it was closed in the list': {
      isWritten: true,
      async end(name) {
        await pane.turnOff()
        await pane.turnOn()
        await pane.stop(name, 'list')
        await pane.openPast(name)
      },
    },
  }
  const goings = Object.keys(moments).flatMap((moment) =>
    (['goes well', 'goes badly', 'does not end', 'ends too late'] as const)
      // Without a run there is nothing to end; a second message is still in the input then.
      .filter((end) => end === 'goes well' || moment !== 'its run is being started')
      .flatMap((end) => Object.keys(overs).flatMap((over) => (moment === 'its run is being started' ? ['one'] : ['one', 'one two']).map((sent) => [moment, end, over, sent] as const))),
  )

  test.each([false, true])('returning a draft keeps an identical earlier message and the held second one (file readable again: %s)', async (readable) => {
    const { well } = await moments['its AI loads it, as its file cannot be read any more'].begin()
    await pane.send('asked')
    await pane.send('two')
    await pane.openPast('B')
    await pane.stop('A')
    if (readable) {
      pane.files.remove(chats.A.path)
      pane.files.append(chats.A.path, TALK + MORE, 3)
    }
    const starts = pane.agents.length
    await pane.press('A')
    await settle(100)
    expect(pane.agents).toHaveLength(starts)
    expect(pane.given).toEqual([])
    expect(said()).toEqual(readable ? ['asked', 'answered', 'elsewhere', 'done'] : ['asked', 'answered'])
    expect(pane.talk.filter((text) => text === 'asked')).toEqual(['asked'])
    expect(pane.input.value).toBe('asked')
    expect(pane.view.contentEl.querySelector('.ai-chat__queued-label')?.textContent).toBe('Not sent')
    expect(pane.view.contentEl.querySelector('.ai-chat__queued-text')?.textContent).toBe('two')

    pane.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle(100)
    await well()
    await settle(400)
    for (const agent of pane.agents) agent.finish()
    await settle(400)
    expect(pane.given).toEqual(['asked'])
    await pane.sendNow('two')
    expect(pane.given).toEqual(['asked', 'two'])
    expect(pane.agents.filter((agent) => agent.prompts.length).map((agent) => agent.sessions)).toEqual([[chats.A.id]])
  })

  test.each(goings)('%s; that %s; %s, and it is gone on with (sent: %s)', async (moment, end, over, texts) => {
    const { name, begin } = moments[moment]
    const sent = texts.split(' ')
    const { well, badly } = await begin()
    for (const text of sent) await pane.send(text)
    if (end === 'goes well') await well()
    if (end === 'goes badly') await badly()
    if (end === 'ends too late') pane.onceStopped = well
    await settle(200)
    const before = pane.given
    const kept = sent.filter((text) => !before.includes(text))
    const held = overs[over].holdsQueue && sent.includes('two')
    const found = (): string[] => (held ? pane.afterStop : pane.words).filter((text) => kept.includes(text))

    await overs[over].end(name)
    await settle(100)
    // Its tab is named after its file once it is read again.
    expect(pane.screen).toMatch(/^chat (?!B$)/u)
    expect(found()).toEqual(kept)
    if (!overs[over].isWritten) {
      expect(pane.input.value).toBe('')
      await pane.send('three')
      await well()
      await settle(200)
      for (const agent of pane.agents) agent.finish()
      await settle(100)
      expect(pane.words.filter((text) => text === 'three')).toHaveLength(1)
    }
    // They are to be sent again, or not, by the user.
    expect(found()).toEqual(kept)
    expect(pane.input.value).toBe(kept.filter((text) => !held || text !== 'two').join('\n'))
    if (held) {
      expect(pane.view.contentEl.querySelector('.ai-chat__queued-label')?.textContent).toBe('Not sent')
      expect(pane.view.contentEl.querySelector('.ai-chat__queued-text')?.textContent).toBe('two')
    }
    expect(pane.given).toEqual(overs[over].isWritten ? before : [...before, 'three'])
  })
})

async function stopFromSecondPane(whileStarting = false): Promise<void> {
  const first = pane.view
  await pane.open()
  await pane.openPast('A')
  await pane.send('next')
  if (!whileStarting) await pane.send('later')
  await pane.close()
  pane.view = first
  pane.isOpen = true
  await pane.stop('A')
}

test.each(['A', 'B'])('a second stop while showing %s keeps the first unsent message and the draft', async (shown) => {
  await pane.openPast('B')
  await pane.openPast('A')
  const start = pane.waits.hold('up')
  await pane.send('first')
  pane.write('half')
  await pane.stop('A')
  await start()
  if (shown === 'B') await pane.press('B')
  await stopFromSecondPane()
  if (shown === 'A') {
    expect(pane.words.filter((word) => word === 'first')).toEqual(['first'])
    await pane.press('B')
  }
  await pane.press('A')
  await settle(500)
  expect(pane.input.value).toBe('first\nhalf')
  expect(pane.words.filter((word) => ['first', 'later', 'half'].includes(word))).toEqual(['later', 'first', 'half'])
  expect(pane.view.contentEl.querySelector('.ai-chat__queued-label')?.textContent).toBe('Not sent')
  expect(pane.given).toEqual(['next'])
  expect(jest.mocked(Notice).mock.calls).toEqual([[expect.stringContaining('was not sent. It is still there')]])
})

test.each(['Edit', 'Remove'])('%s redraws the queue left by the other pane without switching tabs', async (action) => {
  await pane.openPast('A')
  await pane.send('first')
  await pane.stop('A')
  await stopFromSecondPane()
  const { contentEl } = pane.view
  expect(contentEl.querySelector('.ai-chat__queued-text')?.textContent).toBe('later')
  contentEl.querySelector<HTMLElement>(`.ai-chat__queue [aria-label="${action}"]`)?.click()
  await settle(500)
  expect(pane.input.value).toBe(action === 'Edit' ? 'later' : '')
  expect(contentEl.querySelector('.ai-chat__queued-text')).toBeNull()
  expect(pane.given).toEqual(['first', 'next'])
})

test('Edit follows a held message when it moves to the same position in a new queue', async () => {
  await pane.openPast('A')
  await pane.send('first')
  await pane.send('earlier')
  await pane.stop('A')
  pane.waits.hold('up')
  await stopFromSecondPane(true)
  expect(pane.input.value).toBe('next')
  pane.view.contentEl.querySelector<HTMLElement>('.ai-chat__queue [aria-label="Edit"]')?.click()
  await settle(500)
  expect(pane.input.value).toBe('earlier\nnext')
  expect(pane.view.contentEl.querySelector('.ai-chat__queued-text')).toBeNull()
  expect(pane.given).toEqual(['first'])
})

test('two stops from different right panes keep both queues in order in the remaining tab', async () => {
  await pane.openPast('A')
  await pane.send('first')
  await pane.send('earlier')
  pane.write('half')
  await pane.stop('A')
  await pane.openPast('B')
  const first = pane.view
  await pane.open()
  await pane.openPast('A')
  await pane.send('next')
  await pane.send('later')
  await pane.close()
  pane.view = first
  pane.isOpen = true
  await pane.stop('A')
  await pane.press('A')
  await settle(500)

  const messages = () => pane.words.filter((word) => ['earlier', 'later', 'half'].includes(word))
  expect(messages()).toEqual(['earlier', 'later', 'half'])
  expect(pane.input.value).toBe('half')
  expect(pane.given).toEqual(['first', 'next'])
  await pane.send('resume')
  await settle(500)
  const agent = pane.agents[pane.agents.length - 1]
  agent.finish()
  await settle(500)
  expect(messages()).toEqual(['earlier', 'later'])
  expect(pane.given).toEqual(['first', 'next', 'resume'])
  for (const text of ['earlier', 'later']) {
    await pane.sendNow(text)
    agent.finish()
    await settle(500)
  }
  expect(pane.given).toEqual(['first', 'next', 'resume', 'earlier', 'later'])
  expect(first.contentEl.querySelector('.ai-chat__queued-text')).toBeNull()
})

describe('a chat whose tab is closed is stopped', () => {
  const ways: Record<string, () => Promise<void>> = {
    'with its tab': async () => {
      await pane.press('A', 'close')
      await settle(400)
      expect(pane.runOf('A')).toBeUndefined()
    },
    'in the list': () => pane.stop('A', 'list'),
  }

  test.each(Object.keys(ways))('%s: what its AI never got is there when its tab is back, and that is said', async (way) => {
    await pane.openPast('B')
    await pane.openPast('A')
    await pane.send('one')
    await pane.send('two')
    await ways[way]()
    expect(pane.tabs).toEqual(['B'])
    await pane.openPast('A')
    expect(pane.tabs).toEqual(['B', 'A'])
    expect(jest.mocked(Notice).mock.calls).toEqual([[expect.stringContaining('“A” was not sent. It is still there')]])
    await pane.press('A')
    await settle(100)
    expect(pane.input.value).toBe('two')
    expect(pane.given).toEqual(['one'])
  })

  test.each(Object.keys(ways))('%s: its tab stays closed when nothing is left', async (way) => {
    await pane.openPast('B')
    await pane.openPast('A')
    await pane.send('one')
    await settle(100)
    await ways[way]()
    expect(pane.tabs).toEqual(['B'])
    await pane.close()
    await pane.open()
    await pane.turnOff()
    await pane.turnOn()
    expect(pane.tabs).toEqual(['asked'])
    expect(jest.mocked(Notice)).not.toHaveBeenCalled()
    await pane.openPast('A')
    expect(pane.tabs).toEqual(['asked', 'A'])
    expect(pane.input.value).toBe('')
  })
})

describe.each(['from the list', 'on screen'])('a chat that was cut off is closed in the list, %s', (where) => {
  const cutOffAndClose = async (...sent: string[]): Promise<void> => {
    await pane.openPast('A')
    for (const text of sent) await pane.send(text)
    await settle(100)
    await pane.turnOff()
    await pane.turnOn()
    if (where === 'on screen') await pane.openRun(pane.runOf('A') ?? '')
    await pane.stop('A', 'list')
  }

  test('its tab is back, and that is said, when its AI never got a message', async () => {
    await cutOffAndClose('one', 'two')
    expect([pane.screen, pane.tabs, pane.runOf('A')]).toEqual(['list', ['New chat', 'A'], undefined])
    expect(jest.mocked(Notice).mock.calls).toEqual([[expect.stringContaining('“A” was not sent. It is still there')]])
    await pane.press('A')
    await settle(100)
    expect(pane.input.value).toBe('two')
    expect(pane.given).toEqual(['one'])
  })

  test('nothing is left of it when its AI got all', async () => {
    await cutOffAndClose('one')
    expect([pane.screen, pane.tabs, pane.runOf('A')]).toEqual(['list', ['New chat'], undefined])
    expect(jest.mocked(Notice)).not.toHaveBeenCalled()
    await pane.openPast('A')
    expect(pane.input.value).toBe('')
  })
})

describe('what the AI of a chat that was cut off never got', () => {
  const shown = (): string[] => pane.words.filter((text) => ['one', 'two', 'three'].includes(text))
  beforeEach(async () => {
    const load = pane.waits.hold('load')
    await pane.openPast('Closed')
    await pane.send('one')
    await pane.send('two')
    await pane.turnOff()
    await pane.turnOn()
    await load()
    await pane.openRun(pane.runOf('Closed') ?? '')
  })

  test('stays where it is while it cannot be gone on with', async () => {
    pane.taskOutcome = null
    await pane.send('three')
    await settle(100)
    expect(shown()).toEqual(['one', 'two', 'three'])
    expect(pane.input.value).toBe('three')
    expect(pane.given).toEqual([])
  })

  test('is in the input when the chat is opened again, and that is said, when it was gone on with under another tab', async () => {
    const start = pane.waits.hold('task')
    await pane.send('three')
    await pane.openPast('B')
    await start()
    await settle(100)
    expect(jest.mocked(Notice).mock.calls).toEqual([[expect.stringContaining('was not sent. It is still there')]])
    await pane.openRun(pane.runOf('Closed') ?? '')
    await settle(100)
    expect(shown()).toEqual(['three', 'one', 'two'])
    expect(pane.input.value).toBe('one\ntwo')
    expect(pane.given).toEqual(['three'])
  })
})

test('a chat that is stopped, gone on with and left at once loses nothing when it does not start', async () => {
  await pane.openPast('B')
  await pane.send('hello')
  const load = pane.waits.hold('load')
  await pane.openPast('Closed')
  await pane.send('one')
  const start = pane.waits.hold('task')
  const [b, closed] = pane.tabs
  pane.manager?.stopRun(pane.runOf('Closed') ?? '')
  await Promise.all([pane.send('three'), pane.press(b)])
  pane.taskOutcome = null
  await start()
  await load()
  await pane.press(closed)
  await settle(100)
  expect(pane.input.value.split('\n').sort()).toEqual(['one', 'three'])
  expect(pane.given).toEqual(['hello'])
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

describe('a past chat that only its agent can read', () => {
  const stages = ['starting', 'loading', 'loaded', 'failed', 'sign-in'] as const
  const paths = ['in another pane', 'from the list', 'after another device'] as const

  test.each(paths.flatMap((path) => stages.map((stage) => [path, stage] as const)))('opened again %s while %s', async (path, stage) => {
    await pane.meetBot('Closed')
    const first = pane.view
    const views = [first]
    const ready = stage === 'starting' || stage === 'loading' ? pane.waits.hold(stage === 'starting' ? 'up' : 'load') : undefined
    if (stage === 'failed') pane.onAgent = (client) => {
      client.start = () => Promise.reject(new Error('offline'))
    }
    if (stage === 'sign-in') pane.onAgent = (client) => { client.auth = 'unauthenticated' }
    await pane.openPast('Closed')
    const card = (view: ChatView) => view.contentEl.querySelector('.ai-chat__card-title')?.textContent
    const problem = stage === 'failed' || stage === 'sign-in' ? card(first) : undefined
    if (stage === 'failed' || stage === 'sign-in') expect(problem).toBeTruthy()
    try {
      if (path === 'in another pane') {
        await pane.open(['Closed'])
        views.push(pane.view)
      } else {
        if (path === 'after another device') {
          await pane.changeShared([{ id: 'far', host: 'claude', name: 'Far', startedAt: 1, updatedAt: 1, project: 'Course.md', outputs: [] }])
          await pane.openElsewhere('far')
        }
        await pane.showList()
        await pane.openPast('Closed')
      }
      await settle(500)
      await ready?.()
      await settle(500)
      const displayed = views.map((view) => problem ? card(view) : view.contentEl.querySelector('.ai-chat__user-text')?.textContent)
      expect({ starts: pane.agents.length, displayed }).toEqual({ starts: 1, displayed: views.map(() => problem ?? 'asked') })
      expect(pane.given).toEqual([])
    } finally {
      if (first !== pane.view) await first.onClose()
    }
  })

  test('closing the second pane leaves the replay running in the first', async () => {
    await pane.meetBot('Closed')
    const load = pane.waits.hold('load')
    await pane.openPast('Closed')
    const first = pane.view
    await pane.open(['Closed'])
    await settle(500)
    await pane.close()
    pane.view = first
    pane.isOpen = true
    await load()
    await settle(500)
    expect(pane.words).toContain('asked')
    expect(pane.agents.length).toBe(1)
  })

  test('sharing a replay leaves the held queue in its tab', async () => {
    await pane.meetBot('Closed')
    await pane.openPast('Closed')
    await pane.send('one')
    await pane.send('two')
    await pane.stop('Closed')
    await pane.openPast('B')
    pane.files.touch(chats.Closed.path, 2)
    const load = pane.waits.hold('load')
    await pane.openPast('Closed')
    const right = pane.view
    const queued = (view: ChatView) => Array.from(view.contentEl.querySelectorAll('.ai-chat__queued-text'), (el) => el.textContent)
    const starts = pane.agents.length
    try {
      await pane.open(['Closed'])
      await settle(500)
      await load()
      await settle(500)
      expect(queued(right)).toEqual(['one', 'two'])
      expect(queued(pane.view)).toEqual([])
      expect(Array.from(right.contentEl.querySelectorAll('.ai-chat__queued.has-warning .ai-chat__queued-text'), (el) => el.textContent)).toEqual(['one'])
      right.contentEl.querySelector<HTMLElement>('.ai-chat__queue [aria-label="Edit"]')?.click()
      await settle(500)
      expect(right.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')?.value).toBe('two')
      expect(queued(right)).toEqual(['one'])
      expect(pane.input.value).toBe('')
      expect(pane.given).toEqual(['one'])
      expect(pane.agents.length).toBe(starts)
    } finally {
      await right.onClose()
    }
  })
})

describe('a past chat that went on elsewhere is shown as it is now', () => {
  /** What is on screen before and after, and how it goes on. Replies of the file are drawn as Markdown, which is made up here. */
  const kinds: Record<string, { name: Name; before: string[]; after: string[]; goOn(): void; agents: number }> = {
    'read from its file': {
      name: 'A',
      before: ['asked'],
      after: ['asked', 'elsewhere'],
      goOn: () => pane.files.append(chats.A.path, MORE, 2),
      agents: 0,
    },
    'said by its agent': {
      name: 'Closed',
      before: ['asked', 'said again'],
      after: ['asked', 'said with more'],
      goOn: () => {
        pane.answer = 'said with more'
        pane.files.touch(chats.Closed.path, 2)
      },
      agents: 1,
    },
  }
  const ways: Record<string, (name: Name) => Promise<void>> = {
    'opened from the list': async (name) => {
      await pane.showList()
      await pane.openPast(name)
    },
    'pressed there': (name) => pane.press(name),
    'pressed under a terminal': async (name) => {
      await pane.pick('New terminal')
      await pane.press(name)
    },
  }
  const cases = Object.keys(kinds).flatMap((kind) => Object.keys(ways).map((way) => [kind, way] as const))

  test.each(cases)('%s, when it is %s', async (kind, way) => {
    const { name, before, after, goOn, agents } = kinds[kind]
    await pane.openPast(name)
    expect(said()).toEqual(expect.arrayContaining(before))
    pane.write('half')
    goOn()
    const load = pane.waits.hold('load')
    await ways[way](name)
    if (agents && way !== 'opened from the list') {
      expect(pane.agents).toHaveLength(agents)
      expect(said()).toEqual(expect.arrayContaining(before))
      await pane.openPast(name)
    }
    await settle(100)
    expect(pane.screen).toBe(`chat ${name}`)
    // Never empty while its agent says it again.
    expect(said()).toEqual(expect.arrayContaining(agents > 0 ? before : after))
    await load()
    await settle(100)
    expect(said()).toEqual(expect.arrayContaining(after))
    expect(said()).not.toContain('said again')
    expect(pane.input.value).toBe('half')
    expect(pane.agents).toHaveLength(agents * 2)
  })

  test.each(Object.keys(kinds))('%s, but is left as it is when it did not go on', async (kind) => {
    const { name, agents } = kinds[kind]
    await pane.openPast(name)
    const { input } = pane
    for (const way of Object.values(ways)) await way(name)
    await settle(100)
    expect(pane.input).toBe(input)
    expect(pane.agents).toHaveLength(agents)
  })

  test('also when something is sent while its agent says it again', async () => {
    await pane.openPast('Closed')
    kinds['said by its agent'].goOn()
    const load = pane.waits.hold('load')
    await pane.openPast('Closed')
    await pane.send('one')
    await settle(100)
    expect(said()).toEqual(['asked', 'said again', 'one'])
    await load()
    await settle(100)
    expect(said()).toEqual(['asked', 'said with more', 'one'])
    expect(pane.given).toEqual(['one'])
  })

  test.each(Object.keys(kinds))('%s, but not when its tab was closed meanwhile', async (kind) => {
    const { name, goOn, agents } = kinds[kind]
    await pane.openPast(name)
    goOn()
    const read = pane.waits.hold('read')
    await pane.press(name)
    await pane.press(name, 'close')
    expect([pane.screen, pane.tabs]).toEqual(['chat New chat', ['New chat']])
    await read()
    await settle(100)
    expect([pane.screen, pane.tabs]).toEqual(['chat New chat', ['New chat']])
    expect(pane.agents.map(({ stopped }) => stopped)).toEqual(Array.from({ length: agents }, () => true))
  })

  test('its tab stays, and it is said that it is gone, when its file is', async () => {
    await pane.openPast('A')
    pane.files.remove(chats.A.path)
    await pane.press('A')
    await settle(100)
    expect(pane.screen).toBe('chat A')
    expect(said()).toEqual(['asked', 'answered'])
    expect(jest.mocked(Notice).mock.calls).toEqual([['This chat can no longer be found (its file or folder is gone).']])
  })
})

describe('a new chat is stopped before its AI got a message, so that it cannot be opened again', () => {
  const PROJECT = 'Projects/Site.md'
  /** Why the AI has none yet. */
  const reasons: Record<string, () => void> = {
    'it is starting': () => void pane.waits.hold('up'),
    'nobody is signed in': () => {
      pane.onAgent = (client) => {
        client.auth = 'unauthenticated'
      }
    },
    'nobody is signed in, which it says of a message': () => {
      pane.onAgent = (client) => {
        client.prompt = () => Promise.reject(new AcpAuthRequiredError('expired', []))
      }
    },
    'its note is read': () => void pane.waits.hold('note'),
  }
  const other = (): string => pane.tabs.find((tab) => tab !== 'B') ?? ''
  const ways: Record<string, (run: string) => Promise<void>> = {
    'and another tab is opened': async (run) => {
      await pane.stopRun(run)
      await pane.press('B')
    },
    'under another tab': async (run) => {
      await pane.press('B')
      await pane.stopRun(run)
    },
    'after its tab was closed': async (run) => {
      await pane.press(other(), 'close')
      await pane.stopRun(run)
    },
    'by closing it in the list': (run) => pane.stopRun(run, 'list'),
    'and the pane is closed and opened': async (run) => {
      await pane.stopRun(run)
      await pane.close()
      await pane.open()
      await pane.openPast('B')
    },
    'and AI is turned off and on': async (run) => {
      await pane.stopRun(run)
      await pane.turnOff()
      await pane.turnOn()
      await pane.openPast('B')
    },
  }
  const chatRuns = () => (pane.manager?.getRuns() ?? []).filter(({ mode }) => mode === 'chat')
  const enter = async (): Promise<void> => {
    pane.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle(100)
  }
  /** A new chat of the project beside the tab B, which was sent the messages. */
  const begin = async (reason: string, ...sent: string[]): Promise<string> => {
    await pane.openPast('B')
    reasons[reason]()
    list().createIn(PROJECT)
    await settle(100)
    if (reason === 'its note is read') pane.attach('Prices.md')
    if (!sent.length) {
      pane.write('x')
      pane.write('')
    }
    for (const text of sent) await pane.send(text)
    await settle(100)
    return chatRuns()[0].id
  }

  test.each(Object.keys(reasons).flatMap((reason) => Object.keys(ways).map((way) => [reason, way] as const)))(
    'as %s; stopped %s: what was sent is in a new chat of its project',
    async (reason, way) => {
      const run = await begin(reason, 'one', 'two')
      await ways[way](run)
      await settle(400)
      // Its AI has given it a number: what was sent is in the copy of that chat, which its tab leads to, and else its row.
      if (reason === 'nobody is signed in, which it says of a message' || reason === 'its note is read' || (way === 'and the pane is closed and opened' && (reason === 'it is starting' || reason === 'nobody is signed in'))) {
        const storage = (pane as unknown as { app: Record<string, unknown> }).app
        const { app } = (pane.manager as unknown as { deps: { app: object } }).deps
        Object.assign(app, { loadLocalStorage: storage.loadLocalStorage, saveLocalStorage: storage.saveLocalStorage, workspace: storage.workspace })
        Object.assign((pane.view as unknown as { host: object }).host, { app })
        const isOpen = way === 'and another tab is opened' || way === 'under another tab'
        expect(pane.tabs).toHaveLength(isOpen ? 2 : 1)
        expect(jest.mocked(Notice).mock.calls).toEqual(way.startsWith('and ') ? [] : [[expect.stringContaining('was not sent. It is still there')]])
        if (isOpen) await pane.press(other())
        else {
          const rows = (pane.view as unknown as { activeChats(): { title: string; recover?(): void }[] }).activeChats().filter(({ recover }) => recover)
          expect(rows.map(({ title }) => title)).toEqual([expect.stringMatching(/^Not sent/)])
          rows[0].recover!()
        }
        await settle(400)
        expect(pane.words.filter((text) => /one|two/.test(text)).flatMap((text) => text.split('\n').filter((line) => line !== 'Prices.md'))).toEqual(['one', 'two'])
        expect(pane.tabs).toHaveLength(2)
        const store = (pane.manager as unknown as { deps: { sessionState: AiRunSessionStateStore } }).deps.sessionState
        const kept = [...store.readClosed() ?? [], ...store.readBeforeFirst() ?? []].filter((each) => 'owner' in each)
        expect(kept).toMatchObject([{ owner: { project: PROJECT, surface: 'right' } }])
        const rows = Array.from(pane.view.contentEl.querySelectorAll('.ai-chat__queued'))
        expect(rows.length).toBeGreaterThan(0)
        for (const row of rows) expect(Array.from(row.querySelectorAll('button'), ({ textContent }) => textContent)).toContain('Send now')
        expect(chatRuns()).toHaveLength(0)
        expect(pane.given).toEqual([])
        return
      }
      expect(pane.tabs).toHaveLength(2)
      expect(chatRuns()).toHaveLength(0)

      await pane.press(other())
      await settle(400)
      expect(pane.input.value).toBe('one\ntwo')
      expect(pane.words.filter((text) => ['one', 'two'].includes(text))).toHaveLength(2)
      expect(pane.tabs).toHaveLength(2)
      expect(chatRuns()).toHaveLength(0)
      pane.write(pane.input.value)
      await settle(400)
      expect(chatRuns().map(({ status, origin }) => [status, origin?.project])).toEqual([['running', PROJECT]])
      expect(pane.given).toEqual([])
      expect(jest.mocked(Notice).mock.calls).toEqual(way.startsWith('and ') ? [] : [[expect.stringContaining('was not sent. It is still there')]])
    },
  )

  test('what was sent goes out once when it is sent again', async () => {
    const run = await begin('nobody is signed in', 'one')
    await ways['under another tab'](run)
    pane.onAgent = () => undefined
    await pane.press(other())
    await settle(100)
    await enter()
    expect(pane.given).toEqual(['one'])
    // Neither is it anywhere else.
    await pane.close()
    await pane.open()
    expect(pane.tabs).toEqual(['asked', 'one'])
    expect(pane.input.value).toBe('')
    expect(pane.given).toEqual(['one'])
  })

  test('it stays in its tab while no new chat starts, or another tab is pressed meanwhile', async () => {
    const run = await begin('it is starting', 'one')
    await ways['under another tab'](run)
    const manager = pane.manager as AiTaskManager
    jest.spyOn(manager, 'startAgentSession').mockRejectedValueOnce(new Error('no such folder'))
    await pane.press(other())
    await settle(400)
    expect(pane.input.value).toBe('one')
    pane.write('one')
    await settle(400)
    expect([pane.screen, pane.tabs.length]).toEqual(['chat New chat', 2])

    await Promise.all([pane.press(other()), pane.press('B')])
    await settle(400)
    expect([pane.screen, pane.tabs.length]).toEqual(['chat B', 2])

    // Closed, it is back with the pane.
    await Promise.all([pane.press(other()), pane.press(other(), 'close')])
    await settle(400)
    expect([pane.screen, pane.tabs]).toEqual(['chat B', ['B']])
    await pane.close()
    await pane.open()

    await pane.press(other())
    await settle(400)
    expect(pane.input.value).toBe('one')
  })

  test('it stays in its tab beside the list when no new chat starts, and nothing else is on screen', async () => {
    const run = await begin('it is starting', 'one')
    await ways['under another tab'](run)
    jest.mocked(Notice).mockClear()
    const manager = pane.manager as AiTaskManager
    let starts = 0
    const start = jest.spyOn(manager, 'startAgentSession').mockImplementation(() => {
      starts += 1
      // One that tries again and again would never let go.
      return starts < 5 ? Promise.reject(new Error('no such folder')) : new Promise(() => undefined)
    })
    await pane.press('B', 'close')
    await settle(400)
    expect([starts, pane.screen, pane.tabs.length]).toEqual([0, 'chat New chat', 1])
    pane.write('one')
    await settle(400)
    expect([starts, pane.screen, pane.tabs.length]).toEqual([1, 'chat New chat', 1])
    expect(jest.mocked(Notice).mock.calls).toEqual([['Could not start the chat: no such folder']])

    start.mockRestore()
    await pane.press(other())
    await settle(400)
    expect(pane.input.value).toBe('one')
  })

  test('its tab goes away with nothing in it, and does not come back', async () => {
    const run = await begin('it is starting')
    await pane.press('B')
    await pane.stopRun(run)
    expect(jest.mocked(Notice)).not.toHaveBeenCalled()
    await pane.press(other())
    await settle(400)
    expect(pane.tabs).toEqual(['B'])
    await pane.close()
    await pane.open()
    expect(pane.tabs).toEqual(['asked'])
  })
})

test('what was sent to a Bot is in a new chat with the same Bot', async () => {
  await pane.meetBot()
  pane.waits.hold('up')
  pane.view.openNew({ bot: 'Bots/Rei' })
  await settle(100)
  await pane.send('one')
  await pane.openPast('B')
  await pane.stopRun(pane.manager?.getRuns()[0].id ?? '')
  await pane.press(pane.tabs[0])
  await settle(400)
  expect(pane.input.value).toBe('one')
  expect(pane.manager?.getRuns()).toHaveLength(0)
  pane.write('one')
  await settle(400)
  expect(pane.manager?.getRuns().map(({ origin }) => origin?.bot)).toEqual(['Bots/Rei'])
})

test.each([[[]], [['A']]] as const)('keeps the input beside %j when starting fails while another chat closes', async (beside) => {
  for (const name of [...beside, 'B']) await pane.openPast(name)
  let fail!: (error: Error) => void
  jest.spyOn(pane.manager as AiTaskManager, 'startAgentSession').mockReturnValue(new Promise((_resolve, reject) => (fail = reject)))
  await pane.pick('Claude')
  pane.write('x')
  await pane.press('B', 'close')
  fail(new Error('no such folder'))
  await settle(400)
  expect([pane.screen, pane.tabs]).toEqual(['chat New chat', [...beside, 'New chat']])
  expect(pane.input.value).toBe('x')
  expect(jest.mocked(Notice)).toHaveBeenCalledTimes(1)
})

test('closed tabs of chats that can be opened otherwise do not come back with the pane', async () => {
  await pane.openPast('A')
  pane.write('half')
  await pane.press('A', 'close')
  await pane.pick('Claude')
  pane.write('other half')
  await pane.press('New chat', 'close')
  await pane.close()
  await pane.open()
  expect(pane.tabs).toEqual(['New chat'])
  await pane.openPast('A')
  expect(pane.input.value).toBe('half')
  await pane.pick('Claude')
  await settle(100)
  expect(pane.input.value).toBe('other half')
})

describe('what was being written in a past chat whose file is gone', () => {
  beforeEach(async () => {
    await pane.openPast('A')
    pane.write('half')
    await pane.openPast('B')
    pane.files.remove(chats.A.path)
  })

  test('is in a new chat when its tab is pressed', async () => {
    await pane.press('A')
    await settle(400)
    expect(pane.input.value).toBe('half')
    expect(pane.tabs).toEqual(['B', 'New chat'])
  })

  test('stays in its tab when another one is pressed meanwhile', async () => {
    await Promise.all([pane.press('A'), pane.press('B')])
    await settle(400)
    expect([pane.screen, pane.tabs]).toEqual(['chat B', ['A', 'B']])
  })

  test.each<[string, () => Promise<void>, string]>([
    ['another tab', () => pane.press('B'), 'chat B'],
    ['the list', () => pane.showList(), 'list'],
  ])('leaves %s on screen that is pressed while the list is read again', async (_what, press, screen) => {
    const read = pane.waits.hold('list')
    Object.assign((pane.view as unknown as { list: object }).list, { refresh: () => pane.waits.of('list') })
    await pane.press('A')
    await settle(100)
    await press()
    await read()
    await settle(400)
    expect([pane.screen, pane.tabs]).toEqual([screen, ['B', 'New chat']])
    await pane.press('New chat')
    expect(pane.input.value).toBe('half')
  })
})

describe('what the user did not write', () => {
  async function pressRun(id: string, action: 'close' | 'button'): Promise<void> {
    const tab = Array.from(pane.view.contentEl.querySelectorAll<HTMLElement>('.ai-chat__open-tab')).find((el) => el.dataset['tab'] === id)
    const button = tab?.querySelector<HTMLButtonElement>(`.ai-chat__open-tab-${action}`)
    expect(button?.disabled).toBe(false)
    button?.click()
    await settle()
  }

  const ends: Record<string, (run: string) => Promise<void>> = {
    'its AI is stopped under another tab': async (run) => {
      await pane.openPast('B')
      await pane.stopRun(run)
    },
    'its AI is stopped, and another tab is opened': async (run) => {
      await pane.stopRun(run)
      await pane.openPast('B')
    },
    'its tab is closed, and its AI is stopped': async (run) => {
      await pressRun(run, 'close')
      await pane.stopRun(run)
    },
  }

  test.each(Object.keys(ends).flatMap((end) => [[], ['two']].map((sent) => [end, sent] as const)))('is not in the input when %s (sent: %s)', async (end, sent) => {
    pane.waits.hold('up')
    const run = await pane.manager?.startAgentSession({ host: 'claude', cwd: '/vault', name: 'Task', prompt: 'automatic' })
    await pane.openRun(run?.id ?? '')
    for (const text of sent) await pane.send(text)
    await settle(100)
    await ends[end](run?.id ?? '')
    await settle(400)
    expect(jest.mocked(Notice).mock.calls).toHaveLength(end.includes('another tab is opened') ? 0 : sent.length)
    if (end === 'its tab is closed, and its AI is stopped' && sent.length) {
      await pressRun(run?.id ?? '', 'button')
    } else {
      const tab = pane.tabs.find((each) => each !== 'B')
      if (tab) await pane.press(tab)
    }
    await settle(400)
    expect(pane.words.filter((text) => text === 'automatic')).toEqual([])
    expect(pane.view.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')?.value ?? '').toBe(sent.join())
  })

  test('only the user copy survives an identical automatic opening', async () => {
    pane.waits.hold('up')
    const run = await pane.manager!.startAgentSession({ host: 'claude', cwd: '/vault', name: 'Task', prompt: 'automatic' })
    await pane.openRun(run.id)
    await pane.send('automatic')
    await settle(100)
    expect(pane.manager!.getConversation(run.id)!.deliveries.map(d => d.text)).toEqual(['automatic', 'automatic'])
    await ends['its tab is closed, and its AI is stopped'](run.id)
    await pressRun(run.id, 'button')
    await settle(400)
    expect(pane.input.value).toBe('automatic')
    expect(pane.words.filter((text) => text === 'automatic')).toHaveLength(1)
  })

  test('is not in the input either when it asks the AI to go on', async () => {
    await pane.openPast('A')
    await pane.send('one')
    await settle(100)
    pane.agents[0].die()
    await settle(100)
    pane.waits.hold('up')
    Array.from(pane.view.contentEl.querySelectorAll('button')).find(({ textContent }) => textContent === 'Continue')?.click()
    await settle(100)
    expect(pane.words).toContain('Continue')
    await pane.stop('A')
    await pane.openPast('B')
    await pane.press('A')
    await settle(100)
    expect(pane.input.value).toBe('')
  })
})

test('what is left of the plan is told by a past chat too, as far as it is known, and no AI is started for it', async () => {
  await pane.openPast('A')
  expect(pane.left).toBe('')
  await pane.use(88)
  expect(pane.left).toBe('12% left')
  expect(pane.agents.length).toBe(0)
})

test('what was made in a past chat is below its reply without its AI, and stays there as it is gone on with', async () => {
  const said = (type: 'user' | 'assistant', uuid: string, parentUuid: string, content: object) => ({ type, uuid, parentUuid, cwd: '/vault', message: { id: uuid, role: type, content: [content] } })
  const published = '{"url":"https://claude.ai/artifact/AAAAbbbbCCCCddddEEEEff"}'
  const page = jsonl(
    said('assistant', 'c', 'b', { type: 'tool_use', id: 't1', name: 'mcp__claude-artifacts__publish_version', input: { title: 'Menu' } }),
    said('user', 'd', 'c', { type: 'tool_result', tool_use_id: 't1', content: published }),
    line('assistant', 'e', 'd', 'published'),
    line('user', 'f', 'e', 'thanks'),
  )
  pane.files.append(chats.A.path, page, 2)
  const cards = (): string[] => Array.from(pane.view.contentEl.querySelectorAll('.ai-chat__products'), (el) => `${el.querySelector('.ai-product__name')?.textContent ?? ''} before ${el.nextElementSibling?.textContent ?? ''}`)
  await pane.openPast('A')
  expect([cards(), pane.agents.length]).toEqual([['Menu before thanks'], 0])
  await pane.send('one')
  await settle(400)
  expect([cards(), pane.agents.length]).toEqual([['Menu before thanks'], 1])
})

describe('the chats with a Bot, in the middle', () => {
  let right: ChatView
  let middle: ChatView
  const at = (view: ChatView): RealPane => Object.assign(pane, { view })
  const sent = ['one', 'two']
  const found = (): string[] => pane.words.filter((text) => sent.includes(text))
  const tab = async (id: string, part = 'open'): Promise<void> => {
    const button = middle.contentEl.querySelector<HTMLElement>(`[data-chat="${id}"] > .ai-chat__tab-${part}`)
    if (!button) throw new Error(`No tab "${id}"`)
    button.click()
    await settle(500)
  }
  const middleTabs = (): string[] => Array.from(middle.contentEl.querySelectorAll('.ai-chat__tab-name'), (el) => el.textContent ?? '')
  const talkToBot = async (): Promise<void> => {
    middle.openNew({ bot: BOT })
    await settle(500)
  }
  const begin = async (...open: string[]): Promise<void> => {
    await pane.meetBot('A', 'B', 'Closed')
    right = pane.view
    await pane.open(open)
    middle = pane.view
    await settle(500)
  }

  afterEach(async () => {
    await right.onClose()
    at(middle)
  })

  test('a Bot shows one active fold and keeps its proposal outside it', async () => {
    await begin('A')
    await at(middle).send('Check')
    const agent = pane.agents[0]
    agent.events.onUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Review' } })
    await settle(300)
    expect(middle.contentEl.querySelectorAll('.ai-chat__working')).toHaveLength(1)
    const fold = middle.contentEl.querySelector<HTMLDetailsElement>('.ai-chat__work')!
    expect(fold.open).toBe(false)
    agent.say('Proposed\n```taskchute-choices\n["Go"]\n```')
    agent.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'Read', status: 'completed' })
    agent.say('Ready')
    agent.finish()
    await settle(500)
    expect(middle.contentEl.querySelectorAll('.ai-chat__work')).toHaveLength(2)
    expect(middle.contentEl.querySelector('.ai-chat__working')).toBeNull()
    expect(fold.parentElement!.nextElementSibling?.querySelector('.ai-chat__block')).toBe(middle.contentEl.querySelector('.ai-chat__block'))
    expect(middle.contentEl.querySelectorAll('.ai-chat__block')).toHaveLength(1)
  })

  test('a past one is there at once, without its AI, however it is opened', async () => {
    await begin('A', 'B')
    expect(pane.words).toEqual(['asked'])
    expect(middle.contentEl.querySelector('.ai-chat__passed')?.textContent).toContain('A.md')
    expect(middle.contentEl.querySelector('.ai-chat__working')).toBeNull()
    await tab('B')
    expect(pane.words).toEqual(['asked'])
    await tab('B', 'close')
    expect(pane.words).toEqual(['asked'])
    expect(pane.agents).toHaveLength(0)
  })

  test('stopping one of two runs of the same chat leaves the live run its waiting message', async () => {
    await begin('A')
    await at(right).openPast('A')
    const manager = pane.manager!
    const resume = manager.resumeAgentSession.bind(manager)
    const start = pane.waits.hold('resume')
    jest.spyOn(manager, 'resumeAgentSession').mockImplementation(async (options) => {
      await pane.waits.of('resume')
      return resume(options)
    })
    await at(right).send('right')
    await at(middle).send('middle')
    await start()
    await settle(500)
    expect(pane.agents.length).toBe(2)
    await at(right).send('after right')
    await at(middle).send('after middle')
    const stopped = manager.getRuns().find(({ id }) => manager.getConversation(id)?.queue[0]?.text === 'after middle')!
    const live = pane.agents.find((agent) => agent.lastPrompt === 'right')!
    await pane.close()
    await pane.stopRun(stopped.id)
    live.finish()
    await settle(500)
    expect(live.lastPrompt).toBe('after right')
    expect(pane.given).not.toContain('after middle')
  })

  test.each(['right', 'middle'])('a run stopped with both panes on it leaves one queue when the %s is opened again first', async (first) => {
    await begin('A', 'B')
    await at(right).openPast('A')
    expect(pane.agents.length).toBe(0)
    await pane.send('one')
    await pane.send('two')
    await settle(500)
    at(middle).write('half')
    await pane.stop('A')
    const held = () => [right, middle].flatMap((view) =>
      Array.from(view.contentEl.querySelectorAll('.ai-chat__queued-text'), (el) => el.textContent),
    )
    expect(held()).toEqual(['one', 'two'])
    expect([right, middle].flatMap((view) => at(view).unconfirmed)).toEqual(['one'])
    await at(right).openPast('B')
    await tab('B')
    const openRight = () => at(right).openPast('A')
    const openMiddle = () => tab('A')
    for (const open of first === 'right' ? [openRight, openMiddle] : [openMiddle, openRight]) await open()
    await settle(500)
    expect(held()).toEqual(['one', 'two'])
    expect([right, middle].flatMap((view) => at(view).unconfirmed)).toEqual(['one'])
    expect(at(right).input.value).toBe('')
    expect(at(middle).input.value).toBe('half')
    expect(pane.agents.length).toBe(1)
    expect(pane.given).toEqual(['one'])
  })

  test.each(['right', 'middle'])('what a stopped run left is in the pane that had the chat first, the %s, and in the other once that one is closed', async (which) => {
    await begin('B', 'A')
    const openRight = () => at(right).openPast('A')
    const openMiddle = () => tab('A')
    for (const open of which === 'right' ? [openRight, openMiddle] : [openMiddle, openRight]) await open()
    const [first, second] = which === 'right' ? [right, middle] : [middle, right]
    at(first)
    for (const text of [...sent, 'three']) await pane.send(text)
    await settle(500)
    await pane.stop('A')
    const held = (view: ChatView) => [
      ...Array.from(view.contentEl.querySelectorAll('.ai-chat__queued-text'), (el) => el.textContent),
      view.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')?.value,
    ]
    expect([held(first), held(second)]).toEqual([['one', 'two', 'three', ''], ['']])
    await first.onClose()
    await settle(500)
    expect(held(second)).toEqual(['one', 'two', 'three', ''])
    expect(at(second).unconfirmed).toEqual(['one'])
    expect(pane.given).toEqual(['one'])
    expect(pane.agents.length).toBe(1)
  })

  const loads = { 'its AI got the first': 'A', 'its AI got none': 'Closed' } as const
  const ends: Record<string, (id: string) => Promise<void>> = {
    'closed in the list': async (id) => {
      list().close({ runId: pane.runOf(id as Name) ?? '', title: '' })
      await settle(500)
    },
    'stopped elsewhere': (id) => pane.stop(id as Name),
    'stopped under another tab': async (id) => {
      await tab('B')
      await pane.stop(id as Name)
    },
    'closed with its tab': (id) => tab(id, 'close'),
    'cut off as AI is turned off and on': async () => {
      await pane.turnOff()
      right.onAiTaskSettingsChanged()
      await pane.turnOn()
      right.onAiTaskSettingsChanged()
      await settle(500)
    },
  }
  test.each(Object.keys(loads).flatMap((load) => Object.keys(ends).map((end) => [load, end] as const)))('what was sent, when %s, and it is %s, is in one place', async (load, end) => {
    expect(pane.agents).toHaveLength(0)
    expect(pane.manager?.getRuns()).toHaveLength(0)
    const name = loads[load as keyof typeof loads]
    if (name === 'Closed') pane.waits.hold('load')
    await begin(name, 'B')
    for (const text of sent) await pane.send(text)
    await settle(100)
    const given = pane.given
    await ends[end](name)
    // It is opened again, as from the past chats.
    ;(middle as unknown as { openTab(id: string): void }).openTab(name)
    await settle(500)
    const kept = sent.filter((text) => !given.includes(text))
    const stopped = end.startsWith('stopped')
    const inMiddle = (stopped ? pane.afterStop : found()).filter((text) => kept.includes(text))
    if (stopped) {
      // One alone is back in the input, two are rows of their own.
      expect(pane.input.value).toBe(kept.length === 1 ? kept[0] : '')
      expect(pane.unconfirmed).toEqual(given)
      expect(Array.from(middle.contentEl.querySelectorAll('.ai-chat__queued-text'), (el) => el.textContent)).toEqual(sent.filter((text) => text !== pane.input.value))
    }
    at(right)
    expect(pane.tabs).toEqual(['New chat'])
    expect(pane.input.value).toBe('')
    expect(pane.words).toEqual([])
    expect(pane.agents.flatMap((agent) => agent.sessions)).not.toContain('new')
    const run = pane.runOf(name)
    await (run === undefined ? pane.openPast(name) : pane.openRun(run))
    await settle(500)
    const inRight = found().filter((text) => kept.includes(text))
    expect({ inMiddle, inRight: run === undefined ? inRight : [], given: pane.given }).toEqual({ inMiddle: kept, inRight: [], given })
  })

  test.each(['closed in the list', 'stopped elsewhere', 'closed with its tab'])('what was sent in a new chat its AI never kept, that is %s, is in the next one', async (end) => {
    pane.waits.hold('up')
    await begin('')
    await talkToBot()
    for (const text of sent) await pane.send(text)
    const run = pane.manager?.getRuns()[0].id ?? ''
    if (end === 'closed in the list') list().close({ runId: run, title: '' })
    else if (end === 'stopped elsewhere') pane.manager?.stopRun(run)
    else middle.contentEl.querySelector<HTMLElement>('.ai-chat__tab.is-active > .ai-chat__tab-close')?.click()
    await settle(500)
    await tab(middle.contentEl.querySelector<HTMLElement>('.ai-chat__tab:not(.is-home), .ai-chat__tab:only-child')!.dataset['chat']!)
    await talkToBot()
    expect(found()).toEqual(sent)
    expect(at(right).tabs).toEqual(['New chat'])
    expect(at(right).input.value).toBe('')
    expect(middleTabs()).toEqual(['Home chat', 'New chat'])
  })

  const notSent = expect.stringContaining('was not sent. It is still there')
  const notices = (): unknown[] => jest.mocked(Notice).mock.calls.map(([text]) => text)
  const restart = async (): Promise<void> => {
    await at(middle).turnOff()
    right.onAiTaskSettingsChanged()
    await pane.turnOn()
    right.onAiTaskSettingsChanged()
    await settle(500)
  }
  const closeInList = async (name: Name): Promise<void> => {
    list().close({ runId: pane.runOf(name) ?? '', title: '' })
    await settle(500)
  }
  const openInMiddle = async (id: string): Promise<void> => {
    ;(middle as unknown as { openTab(id: string): void }).openTab(id)
    await settle(500)
  }

  describe('a tab that was not opened since its pane was made is closed with its ×', () => {
    const ways: Record<string, () => Promise<void>> = {
      'another Bot was looked at': async () => {
        await at(middle).close()
        await pane.open([])
        middle = pane.view
        await settle(500)
      },
      'AI was off': restart,
    }
    test.each(Object.keys(ways).flatMap((way) => [true, false].map((isRightOpen) => [way, isRightOpen] as const)))(
      'after %s (the right pane is open: %s): what its AI never got is in it again, and that is said',
      async (way, isRightOpen) => {
        await begin('A', 'B')
        if (!isRightOpen) await right.onClose()
        await tab('B')
        for (const text of sent) await pane.send(text)
        await settle(300)
        await tab('A')
        await ways[way]()
        await tab('B', 'close')
        expect(notices()).toEqual([notSent])
        await openInMiddle('B')
        expect([found(), pane.input.value, pane.given]).toEqual([['one', 'two'], 'two', ['one']])
        expect(pane.unconfirmed).toEqual(['one'])
        expect(at(right).tabs).toEqual(isRightOpen ? ['New chat'] : [])
      },
    )
  })

  describe('one that is over, and is on screen in both panes', () => {
    const alive = (): number => pane.agents.filter(({ isRunning }) => isRunning).length
    const ways: Record<string, () => Promise<void>> = {
      'cut off': async () => {
        await restart()
        await at(right).openRun(pane.runOf('A') ?? '')
      },
      'closed in the list, and opened again there': async () => {
        await at(right).openPast('A')
        await closeInList('A')
        await at(right).openPast('A')
      },
    }
    test.each(Object.keys(ways).flatMap((way) => ['right', 'middle'].map((which) => [way, which] as const)))('has one AI when it was %s, and both go on with it, the %s pane first', async (way, which) => {
      await begin('A', 'B')
      await at(middle).send('zero')
      await settle(300)
      await ways[way]()
      const [first, second] = which === 'right' ? [right, middle] : [middle, right]
      at(first)
      await pane.send('one')
      await settle(500)
      at(second)
      await pane.send('two')
      await settle(500)
      expect([alive(), found(), pane.input.value]).toEqual([1, sent, ''])
      expect(at(first).words.filter((text) => sent.includes(text))).toEqual(sent)
      pane.agents[pane.agents.length - 1].finish()
      await settle(500)
      expect(pane.given).toEqual(['zero', ...sent])
    })

    test('an AI that is still being stopped is not gone on with: another one is started, once', async () => {
      await begin('A', 'B')
      await at(middle).send('zero')
      await settle(300)
      const { runs } = pane.manager as unknown as { runs: Map<string, { record: { status: string }; chat: { end(): void } }> }
      const run = runs.get(pane.runOf('A') ?? '')
      run?.chat.end()
      if (run) run.record.status = 'stopping'
      const open = jest.spyOn(middle, 'openRun')
      await pane.send('one')
      await settle(500)
      expect([pane.agents.length, pane.given, open.mock.calls.length]).toEqual([2, ['zero', 'one'], 0])
    })
  })

  describe('where the keys go', () => {
    const inside = (view: ChatView): boolean => view.contentEl.contains(document.activeElement)
    const both = async (): Promise<void> => {
      await begin('A', 'B')
      document.body.append(right.contentEl, middle.contentEl)
      at(middle)
      pane.write('half of the middle')
      at(right)
      await pane.openPast('A')
    }

    test('they stay on the right when the middle goes over to the AI that is started there', async () => {
      await both()
      pane.input.focus()
      await pane.send('one')
      await settle(500)
      expect([inside(right), inside(middle)]).toEqual([true, false])
      expect(at(middle).input.value).toBe('half of the middle')
    })

    test('they stay where they are when what was being written is in a tab that is still opening', async () => {
      await both()
      await tab('B')
      const read = pane.waits.hold('read')
      await tab('A')
      at(right).input.focus()
      await pane.send('one')
      await settle(500)
      await read()
      await settle(500)
      expect([inside(right), inside(middle)]).toEqual([true, false])
      expect(at(middle).input.value).toBe('half of the middle')
    })

    test('they stay in the middle when they were there, and go there with its tab', async () => {
      await both()
      at(middle).input.focus()
      at(right)
      await pane.send('one')
      await settle(500)
      expect(inside(middle)).toBe(true)
      await tab('B')
      at(right).input.focus()
      await tab('A')
      expect([inside(right), document.activeElement === at(middle).input]).toEqual([false, true])
    })
  })

  describe('one that is closed in one pane, with a message its AI never got, and is open in the other', () => {
    const both = async (): Promise<void> => {
      await begin('A', 'B')
      at(right)
      await pane.openPast('A')
      for (const text of sent) await pane.send(text)
      await settle(500)
    }

    test('in the list, while it is on screen in the middle: it is there, and that is said once', async () => {
      await both()
      await closeInList('A')
      expect(notices()).toEqual([notSent])
      expect(at(middle).words.filter((text) => text === 'two')).toEqual(['two'])
    })

    test('with its × in the middle, while it is on screen on the right: it is there, and that is said once', async () => {
      await both()
      await tab('A', 'close')
      expect(notices()).toEqual([notSent])
      expect(at(right).words.filter((text) => text === 'two')).toEqual(['two'])
    })

    test('nothing is said when its AI got all', async () => {
      await begin('A', 'B')
      at(right)
      await pane.openPast('A')
      await pane.send('one')
      await settle(500)
      await closeInList('A')
      expect(notices()).toEqual([])
    })
  })

  describe('one that is over, with a message its AI never got: it is there when the chat is opened again where it was closed', () => {
    const rights = ['closed', 'on it', 'under another tab', 'without its tab', 'restored'] as const
    const middles = ['closed', 'on it', 'under another tab', 'not opened since', 'without its tab', 'with another Bot'] as const
    const ways = ['closed in the list', 'closed with its tab in the middle', 'stopped elsewhere'] as const
    type Case = { way: (typeof ways)[number]; isRight: (typeof rights)[number]; isMiddle: (typeof middles)[number]; wasCutOff: boolean }
    const hasIt = (where: string): boolean => !['closed', 'without its tab', 'with another Bot'].includes(where)
    const canBe = ({ way, isRight, isMiddle, wasCutOff }: Case): boolean => {
      if (isRight === 'restored' && (!hasIt(isMiddle) || way === 'closed in the list')) return false
      if (way === 'closed in the list') return isRight !== 'closed'
      if (way === 'closed with its tab in the middle') return hasIt(isMiddle)
      // Nothing runs of one that was cut off.
      return !wasCutOff
    }
    // No pane is open that the chat belongs to, so nobody hears that it was stopped, and the message is lost.
    const lost = [
      { way: 'stopped elsewhere', isRight: 'closed', isMiddle: 'closed' },
      { way: 'stopped elsewhere', isRight: 'closed', isMiddle: 'with another Bot' },
    ]
    const isKept = ({ way, isRight, isMiddle }: Case): boolean => !lost.some((each) => each.way === way && each.isRight === isRight && each.isMiddle === isMiddle)
    const cases = [false, true].flatMap((wasCutOff) => ways.flatMap((way) => rights.flatMap((isRight) => middles.map((isMiddle): Case => ({ way, isRight, isMiddle, wasCutOff }))))).filter((each) => canBe(each) && isKept(each))

    test.each(cases)('$way, the right pane $isRight, the middle $isMiddle, cut off before: $wasCutOff', async ({ way, isRight, isMiddle, wasCutOff }) => {
      await pane.meetBot('A', 'B', 'Closed')
      right = pane.view
      await pane.openPast('A')
      for (const text of sent) await pane.send(text)
      await settle(300)
      if (wasCutOff) {
        await pane.turnOff()
        await pane.turnOn()
      }
      const run = pane.runOf('A') ?? ''
      await pane.openRun(run)
      if (isRight === 'under another tab') await pane.openPast('B')
      if (isRight === 'without its tab' || isRight === 'restored') {
        // Closing the tab would stop the run before the action under test.
        await right.onClose()
        if (isRight === 'without its tab') pane['app'].saveLocalStorage('taskchute-plus.right-chat-tabs.v1', null)
        right = (await pane.open()).view
      }
      if (isRight === 'closed') await right.onClose()
      if (isMiddle === 'with another Bot') await pane.open([], { id: 'another', room: 'Bots/Another' })
      else if (isMiddle !== 'closed') await pane.open({ 'without its tab': ['B'], 'not opened since': ['B', 'A'] }[isMiddle as string] ?? ['A', 'B'])
      middle = pane.view
      await settle(500)
      if (isMiddle === 'under another tab') await tab('B')

      if (isRight === 'without its tab' || isRight === 'restored') {
        expect(pane.runOf('A')).toBe(run)
        expect(right.isShowing(run)).toBe(isRight === 'restored')
        if (isRight === 'without its tab') {
          expect(at(right).tabs).toEqual(['New chat'])
          at(middle)
        }
      }
      if (way === 'closed in the list') list().close({ runId: run, title: '' })
      else if (way === 'closed with its tab in the middle') await tab('A', 'close')
      else pane.manager?.stopRun(run)
      await settle(500)
      const said = notices().length

      if (isRight === 'closed') right = (await pane.open()).view
      if (!hasIt(isMiddle) && isMiddle !== 'without its tab') {
        if (isMiddle === 'with another Bot') await middle.onClose()
        middle = (await pane.open(['B'])).view
        await settle(500)
      }
      const places: string[] = []
      for (const name of ['A', 'B'] as const) {
        at(right)
        await pane.openPast(name)
        for (const text of found()) if (text === 'two') places.push(`${name} on the right`)
        at(middle)
        await openInMiddle(name)
        for (const text of found()) if (text === 'two') places.push(`${name} in the middle`)
      }
      expect(pane.given).toEqual(['one'])
      const both = [['A on the right', isRight], ['A in the middle', isMiddle]] as const
      const closedIn = both.filter((_, index) => way === ways[index])
      // Where it is on screen still, or else where it is opened again first: on the right.
      const onScreen = both.filter(([, where], index) => where === 'on it' && way !== ways[index])
      const [[allowed]] = [...onScreen, both[0]]
      expect(places).toHaveLength(1)
      expect(places).toEqual([isRight === 'restored' ? 'A on the right' : allowed])
      if (closedIn.length > 0) expect(said).toBe(1)
    })
  })

  describe('one that goes on in one pane, and is sent a message in the other', () => {
    const image = { kind: 'image', name: 'chart.png', data: 'AAAA', mimeType: 'image/png' } as const
    /** What the AI does as the message comes. */
    const doing: Record<string, () => void> = {
      'is done': () => pane.agents[0].finish(),
      'answers': () => undefined,
      'waits for an answer': () => {
        const request = { sessionId: chats.A.id, toolCall: { toolCallId: 't1', title: 'Look' }, options: [{ optionId: 'yes', name: 'Yes', kind: 'allow_once' }] } as const
        void pane.agents[0].events.onPermission({ ...request, options: [...request.options] }, new AbortController().signal)
      },
    }
    const goOn = async (first: ChatView, second: ChatView): Promise<void> => {
      at(first)
      await pane.send('one')
      pane.write('half of the first pane')
      at(second)
    }
    const both = async (): Promise<void> => {
      await begin('A', 'B')
      at(right)
      await pane.openPast('A')
    }

    test.each(Object.keys(doing))('its AI is not started again, and gets the message and the image once, when it %s', async (what) => {
      await both()
      await goOn(middle, right)
      expect((right as unknown as { shown: { kind: string } }).shown.kind).toBe('past')
      doing[what]()
      await settle(500)
      const { screen } = right as unknown as { screen: { composer: ChatComposer } }
      screen.composer.restore({ text: '', attachments: [image] })
      await pane.send('two')
      await settle(500)
      expect((right as unknown as { shown: { runId: string } }).shown.runId).toBe(pane.runOf('A'))
      expect([pane.agents.length, found(), pane.input.value]).toEqual([1, ['one', 'two'], ''])
      expect([at(middle).input.value, found()]).toEqual(['half of the first pane', ['one', 'two']])

      pane.agents[0].finish()
      await settle(500)
      expect(pane.agents.length).toBe(1)
      expect(pane.given).toEqual(['one', 'two'])
      expect(pane.agents[0].prompts[1].filter(({ type }) => type === 'image')).toEqual([{ type: 'image', data: 'AAAA', mimeType: 'image/png' }])
      expect(pane.input.value).toBe('half of the first pane')
    })

    test('another chat that is on screen in the first pane stays as it is, with what is written in it', async () => {
      await both()
      await goOn(middle, right)
      await tab('B')
      at(middle)
      pane.write('for B')
      at(right)
      await pane.send('two')
      await settle(500)
      at(middle)
      expect([middleTabs(), pane.input.value, found(), pane.agents.length]).toEqual([['Home chat', 'A', 'B'], 'for B', [], 1])
      await tab('A')
      expect(pane.input.value).toBe('half of the first pane')
    })

    test('the middle goes over to it by itself once it goes on on the right, with what is written there', async () => {
      await both()
      at(middle)
      pane.write('half of the middle')
      await goOn(right, middle)
      await settle(500)
      expect([pane.input.value, found()]).toEqual(['half of the middle', ['one']])
      await pane.send('two')
      await settle(500)
      expect([pane.agents.length, found()]).toEqual([1, ['one', 'two']])
      expect(at(right).input.value).toBe('half of the first pane')
    })

    test.each(['right', 'middle'])('it is in the input again, once, where the %s pane cannot go over to that AI', async (which) => {
      await both()
      const [first, second] = which === 'right' ? [middle, right] : [right, middle]
      Object.assign(middle, { followRuns: () => undefined })
      await goOn(first, second)
      const open = jest.spyOn(second, 'openRun').mockImplementation(() => undefined)
      await pane.send('two')
      await settle(500)
      expect(open).toHaveBeenCalledTimes(1)
      expect([pane.input.value, pane.agents.length, pane.given]).toEqual(['two', 1, ['one']])
      expect(at(first).input.value).toBe('half of the first pane')
    })
  })

  test.each(['closed in the list', 'stopped elsewhere'] as const)(
    'what was sent in Home before its AI kept it, that is %s, comes back in Home',
    async (end) => {
      pane.waits.hold('up')
      await begin('')
      for (const text of sent) await pane.send(text)
      const run = pane.manager?.getRuns()[0].id ?? ''
      if (end === 'closed in the list') list().close({ runId: run, title: '' })
      else pane.manager?.stopRun(run)
      await settle(500)
      await talkToBot()
      await tab(middle.contentEl.querySelector<HTMLElement>('.ai-chat__tab.is-home')!.dataset['chat']!)
      expect(found()).toEqual(sent)
      expect(at(right).tabs).toEqual(['New chat'])
      expect(at(right).input.value).toBe('')
      expect(middleTabs()).toEqual(['Home chat', 'New chat'])
    },
  )
})

describe('a waiting message that is handed over in the middle of a reply is in one place', () => {
  const places = (): string[] => pane.words.filter((text) => text === 'two')
  const button = (which: string): HTMLElement | null => pane.view.contentEl.querySelector(which === 'Send now' ? '.ai-chat__queued-send' : `.ai-chat__queued [aria-label="${which}"]`)
  /** Presses the button, and another one before the row is drawn again, while the AI has not said yet whether it takes it. */
  const begin = async (next?: string): Promise<(error?: Error) => Promise<void>> => {
    const steer = pane.waits.hold('steer')
    pane.onAgent = (client) => {
      client.steering = () => pane.waits.of('steer').then(() => isTaken)
    }
    await pane.openPast('A')
    await pane.send('one')
    await pane.send('two')
    await settle(100)
    const other = next === undefined ? null : button(next)
    button('Send now')?.click()
    other?.click()
    await settle(100)
    return steer
  }
  let isTaken = true
  beforeEach(() => void (isTaken = true))

  const ends: Record<string, (steer: (error?: Error) => Promise<void>) => Promise<void>> = {
    'its tab is closed, and the AI takes it': async (steer) => {
      await pane.press('A', 'close')
      await steer()
    },
    'its tab is closed, and the AI does not take it': async (steer) => {
      isTaken = false
      await pane.press('A', 'close')
      await steer()
    },
    'the AI ends': async (steer) => {
      pane.agents[0].die()
      await steer(new AcpExitError('out of memory', 1))
    },
    'the AI ends after its tab is closed': async (steer) => {
      await pane.press('A', 'close')
      pane.agents[0].die()
      await steer(new AcpExitError('out of memory', 1))
    },
    'it is closed in the list': async (steer) => {
      await pane.stop('A', 'list')
      await steer()
    },
    'it is stopped on its task': async (steer) => {
      await pane.stop('A')
      await steer()
    },
    'it is stopped, and that is known first': async (steer) => {
      pane.manager?.stopRun(pane.runOf('A') ?? '')
      await steer()
    },
  }
  test.each(Object.keys(ends))('when %s', async (end) => {
    await ends[end](await begin())
    await settle(400)
    if (/tab is closed|closed in the list/.test(end)) {
      expect(places()).toEqual([])
      const [copy] = pane.manager!.chatRecoveries()
      expect(copy.rows.filter(({ text }) => text === 'two').map(({ evidence }) => evidence)).toEqual(['unknown'])
      await pane.openPast('A')
      expect([places(), pane.input.value]).toEqual([[], ''])
      return
    }
    const run = pane.runOf('A')
    await (run === undefined ? pane.openPast('A') : pane.openRun(run))
    await settle(400)
    expect(places()).toEqual(['two'])
    for (const agent of pane.agents) agent.finish()
    await settle(400)
    expect(places()).toEqual(['two'])
    expect(pane.agents[0].steered.length).toBe(1)
  })

  test.each(['Send now', 'Edit', 'Remove'].flatMap((next) => [true, false].map((takes) => [next, takes] as const)))('when "%s" is pressed at once after it: its AI gets it once (takes it in the middle of the reply: %s)', async (next, takes) => {
    isTaken = takes
    const steer = await begin(next)
    await steer()
    await settle(400)
    expect([places(), pane.input.value, pane.agents[0].steered.length]).toEqual([['two'], '', 1])
    pane.agents[0].finish()
    await settle(400)
    expect([places(), pane.input.value, pane.given]).toEqual([['two'], '', takes ? ['one'] : ['one', 'two']])
  })

  test.each([['does not take it', undefined], ['fails', new AcpRequestError(-32603, 'Internal error')]])('when its AI %s: it waits again, and can be sent or edited again', async (_what, error) => {
    isTaken = false
    const steer = await begin('Send now')
    await steer(error)
    await settle(400)
    isTaken = true
    button('Send now')?.click()
    await settle(400)
    expect([places(), pane.agents[0].steered.length, button('Edit')]).toEqual([['two'], 2, null])
    await pane.send('three')
    await settle(100)
    button('Edit')?.click()
    await settle(100)
    expect([pane.input.value, pane.words.filter((text) => text === 'three')]).toEqual(['three', ['three']])
  })

  test('when it is stopped under another tab: it is held, and that is said', async () => {
    const steer = await begin()
    await pane.openPast('B')
    await pane.stop('A')
    await steer()
    expect(jest.mocked(Notice).mock.calls).toEqual([[expect.stringContaining('was not sent. It is still there')]])
    await pane.press('A')
    await settle(400)
    expect([places(), pane.input.value]).toEqual([['two'], ''])
    const row = Array.from(pane.view.contentEl.querySelectorAll('.ai-chat__queued'))
      .find(el => el.querySelector('.ai-chat__queued-text')?.textContent === 'two')
    expect(row?.querySelector('.ai-chat__queued-label')?.textContent).toBe('Delivery unconfirmed')
    expect(row?.textContent).toMatch(/duplicate/i)
    expect(pane.agents[0].steered).toHaveLength(1)
  })

  test('when AI is turned off and on: it is in the chat, and not in the input once that is gone on with, as it may have arrived', async () => {
    const steer = await begin()
    await pane.turnOff()
    await steer()
    await pane.turnOn()
    await pane.openRun(pane.runOf('A') ?? '')
    await settle(400)
    expect(places()).toEqual(['two'])
    await pane.send('three')
    await settle(400)
    expect([pane.given, pane.input.value]).toEqual([['one', 'three'], ''])
  })
})
