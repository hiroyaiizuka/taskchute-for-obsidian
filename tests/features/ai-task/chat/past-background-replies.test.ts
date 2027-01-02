/** Which replies of a past chat are folded into the work, when something went on behind it. */
import { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { PastChats } from '@/features/ai-task/chat/PastChats'
import { workGroups } from '@/features/ai-task/chat/workGroups'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import { claudeUpdates } from '@/features/ai-task/sessions/claudeConversation'
import type { ChatView } from '@/features/ai-task/ui/chat/ChatView'
import { World } from '../chatTabs/chatTabsWorld'
import { FakeAcpClient } from './fakeAcpClient'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('../chatTabs/fakeObsidian')>('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)

type Line = Record<string, unknown>
const CWD = '/vault'
const START: Line = { type: 'user', message: { role: 'user', content: 'Build it.' } }
const says = (text: string): Line => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
/** A call and what it gave. */
const uses = (id: string, name: string, input: Line): Line[] => [
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'done' }] } },
]
/** What the user sent while the AI worked. */
const MEANWHILE: Line = { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'And lint.', origin: { kind: 'human' } } }
/** A line of a kind that is not known, with words in it. */
const UNKNOWN: Line = { type: 'later', message: 'more' }
const LOOK = uses('look', 'Bash', { command: 'ls' })
const TURN = [says('The test failed.'), ...LOOK, says('The build is done.')]

const updatesOf = (...lines: Line[]) =>
  claudeUpdates(lines.map((line, index) => ({ uuid: `l${index}`, parentUuid: index ? `l${index - 1}` : null, ...line })), CWD)
const repliesIn = (items: readonly ChatItem[]) => workGroups(items, false).rows.flatMap((row) => (row.kind === 'reply' ? [row.text] : []))

/** What is read of the file, as a project chat shows it, and the same once it is on screen. */
async function opened(...lines: Line[]): Promise<{ read: string[]; shown: string[]; items: readonly ChatItem[] }> {
  const record = { version: '1', updates: updatesOf(...lines) }
  const past = new PastChats(() => ({ recordOf: () => Promise.resolve(record), recordVersion: () => Promise.resolve('1'), modeOf: () => Promise.resolve(undefined) }))
  const found = await past.read({ host: 'claude', id: 'x', path: '/x.jsonl', cwd: CWD })
  const read = repliesIn(found?.items ?? [])
  const chat = new ChatConversation({ host: 'claude', sessionId: 'x', createClient: (options: unknown) => new FakeAcpClient(options as never) } as never)
  past.open(chat, found)
  return { read, shown: repliesIn(chat.items), items: chat.items }
}

const BEHIND: [string, Line[]][] = [
  ['a command', uses('behind', 'Bash', { command: 'make', run_in_background: true })],
  ['a subagent', uses('behind', 'Agent', { description: 'Look', prompt: 'Look' })],
  ['a task', uses('behind', 'Task', { description: 'Look', prompt: 'Look' })],
]
const AHEAD: [string, Line[]][] = [
  ['a command', uses('behind', 'Bash', { command: 'make' })],
  ['a subagent that was waited for', uses('behind', 'Agent', { description: 'Look', prompt: 'Look', run_in_background: false })],
]
const BETWEEN: [string, Line[]][] = [
  ['nothing between', []],
  ['a message sent meanwhile', [MEANWHILE]],
  ['a gap', [UNKNOWN]],
  ['a gap and a message sent meanwhile', [UNKNOWN, MEANWHILE]],
  ['a message sent meanwhile and a gap', [MEANWHILE, UNKNOWN]],
]
const BOTH = ['The test failed.', 'The build is done.']
const LAST = ['The build is done.']

describe.each(BETWEEN)('a past chat with %s', (_between, between) => {
  test.each(BEHIND)('keeps what was said after %s that went on behind it', async (_what, work) => {
    expect(await opened(START, ...work, ...between, ...TURN)).toMatchObject({ read: BOTH, shown: BOTH })
  })

  test.each(AHEAD)('folds what was said after %s', async (_what, work) => {
    expect(await opened(START, ...work, ...between, ...TURN)).toMatchObject({ read: LAST, shown: LAST })
  })
})

test('the next message of the user ends it, also behind one that was sent meanwhile', async () => {
  const lines = [START, ...BEHIND[0][1], MEANWHILE, says('The test failed.'), { ...START }, says('I look again.'), ...LOOK, says('All is done.')]
  expect(await opened(...lines)).toMatchObject({ shown: ['The test failed.', 'All is done.'] })
})

test('what was sent meanwhile is still a message of its own, where it was sent', async () => {
  const { items } = await opened(START, MEANWHILE, { ...MEANWHILE }, ...TURN)
  expect(items.map((item) => ('text' in item ? item.text : item.kind))).toEqual(['Build it.', 'And lint.', 'And lint.', 'The test failed.', 'tool', 'The build is done.'])
})

describe('after “Read again”', () => {
  let world: World
  beforeEach(() => {
    jest.useFakeTimers()
    world = new World()
  })
  afterEach(() => {
    while (world.panes.length) world.closePane()
    world.turnOff()
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  const repliesOn = (view: ChatView) => Array.from(view.contentEl.querySelectorAll('.ai-chat__reply'), (el) => el.textContent?.trim())
  const button = (view: ChatView) => Array.from(view.contentEl.querySelectorAll<HTMLButtonElement>('button')).find((each) => each.textContent === 'Read again')
  async function openBot(): Promise<ChatView> {
    world.reopenBotThread()
    world.openPane(true)
    await world.pass(600)
    return world.pane!.view
  }
  const fileHolds = (...lines: Line[]) =>
    void jest.spyOn(AgentSessionHistory.prototype, 'recordOf').mockResolvedValue({ version: '2', updates: updatesOf(...lines) })
  /** The AI does not say again what was sent while it worked. */
  function agentSays(...lines: Line[]): void {
    const resume = FakeAcpClient.prototype.resumeSession
    world.sessions.get('past-bot')!.said.splice(0)
    jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockImplementation(function (this: FakeAcpClient, ...given) {
      for (const update of updatesOf(...lines)) this.events.onUpdate(update)
      return resume.apply(this, given)
    })
  }
  async function readAgain(view: ChatView): Promise<void> {
    button(view)!.click()
    await world.pass(600)
  }

  describe.each<[string, Line[], string[]]>([
    ['went on behind it', BEHIND[0][1], BOTH],
    ['was waited for', AHEAD[0][1], LAST],
  ])('of work that %s', (_what, work, replies) => {
    test.each(BETWEEN.slice(0, 2))('the file says the same, with %s', async (_between, between) => {
      const view = await openBot()
      expect(repliesOn(view)).toEqual([])
      fileHolds(START, ...work, ...between, ...TURN)
      await readAgain(view)
      expect(repliesOn(view)).toEqual(replies)
      expect(world.processes).toHaveLength(0)
    })

    test.each(BETWEEN.slice(2))('its AI says the same as the file with %s', async (_between, between) => {
      fileHolds(START, ...work, ...between, ...TURN)
      const view = await openBot()
      expect(repliesOn(view)).toEqual(replies)
      expect(world.processes).toHaveLength(0)
      agentSays(START, ...work, ...TURN)
      await readAgain(view)
      expect(repliesOn(view)).toEqual(replies)
      expect(world.processes.map(({ messages }) => messages)).toEqual([[]])
    })
  })
})
