import { VIEW_TYPE_AI_CHAT } from '@/types'
import { flush } from '../aiRunTurnsHarness'
import { EarlierChat, REPORT } from '../earlierChatHarness'
import { ChatPane } from './chatPane'
import { FakeAcpClient } from './fakeAcpClient'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeObsidian(jest.requireActual<Record<string, unknown>>('../../../../__mocks__/obsidian.js')),
)
jest.mock('@/features/ai-task/ui/chat/ChatList', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeChatList())
jest.mock('@/features/ai-task/ui/TerminalViewAdapter', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeTerminalScreen())

let days: EarlierChat
let pane: ChatPane | undefined

beforeEach(() => {
  days = new EarlierChat()
  days.app.aiTask('Report', 'tc-report', days.daily({ scheduled_time: '08:30' }))
})

afterEach(async () => {
  await pane?.close()
  pane = undefined
  days.end()
})

/** Open the earlier task from its history and get one more reply before the agent exits. */
async function answered() {
  await days.startAndLeave()
  await days.reopen(5)
  const { manager } = days.app
  const [cut] = manager.getRuns()
  const session = { host: 'claude' as const, id: cut.sessionId!, cwd: '/vault', path: '/vault/past.jsonl' }
  manager.viewConversation({ host: session.host, sessionId: session.id, cwd: session.cwd }, {
    session, version: '1', items: [{ kind: 'user', id: 1, text: 'Asked', attachments: [] }, { kind: 'reply', id: 2, text: 'Answered' }],
  })
  const id = await days.goOn()
  days.chat().send({ text: 'And the rest?', attachments: [] })
  await flush()
  await days.leave('after the reply')
  expect(days.live()[0].replyEndedAt).toBeDefined()
  days.app.agents[0].die()
  await flush()
  return id
}

describe.each(['stopped', 'failed'])('a restart that %s before taking a message', (how) => {
  test.each([
    ['schedule', true], ['schedule', false], ['▶', true], ['▶', false],
  ] as const)('%s waits for the unsent message (pane open: %s)', async (start, open) => {
    const id = await answered()
    if (start === '▶') await days.nextDay()
    const { workspace } = days.app.vault.app
    const leaves = workspace.getLeavesOfType.bind(workspace)
    if (open) {
      pane = new ChatPane()
      pane.manager = days.app.manager
      await pane.open()
      await pane.openRun(id)
    }
    Object.assign(workspace, { getLeavesOfType: (type: string) =>
      type === VIEW_TYPE_AI_CHAT ? (pane ? [{ view: pane.view }] : []) : leaves(type) })

    const chat = days.chat()
    let fail!: (error: Error) => void
    jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    chat.goOn('Continue')
    await flush()
    chat.send({ text: 'Still here', attachments: [] })
    if (how === 'stopped') chat.stopReply()
    else fail(new Error('offline'))
    await flush()
    expect(chat.phase.kind).toBe('interrupted')
    expect(chat.undelivered?.text).toBe('Still here')
    expect(chat.queue).toMatchObject(how === 'stopped' ? [{ text: 'Still here', isHeld: true }] : [])

    if (start === '▶') await days.app.play(REPORT)
    else {
      await days.nextDay()
      await days.check()
    }
    expect(days.notices()).toContainEqual(expect.stringContaining('a message that was not sent yet'))
    expect(days.live().map((run) => run.id)).toEqual([id])
    expect(days.timers()).toEqual(['Report 16 09:00'])
    expect(days.prompts()).toEqual([1, 0])
    expect(days.chat().undelivered?.text).toBe('Still here')
    expect(chat.items.filter((item) => item.kind === 'user' && item.text === 'Still here').length).toBe(1)
    if (pane) {
      expect(pane.talk.filter((text) => text === 'Still here')).toEqual(['Still here'])
      expect(pane.input.value).toBe('')
    }
  })
})
