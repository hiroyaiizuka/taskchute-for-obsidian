/**
 * B, for the chat of a task: the same with the real resumeChatTask, the task's
 * note and its timer. That the chat sends the word "Continue" when it has an id
 * is seen on screen in tmp-close-while-starting.test.ts. Temporary, on
 * ci/lev-763-waiting-texts only.
 */
import type { AiRunRecord } from '@/features/ai-task/types'
import { resumeChatTask } from '@/features/goal/resumeSessionTask'
import { flush } from '../aiRunTurnsHarness'
import { EarlierChat, REPORT } from '../earlierChatHarness'
import { FakeAcpClient } from './fakeAcpClient'
import { HAS_STOP, MODEL, note } from './waitingTexts'

const FIRST = 'Report 16 09:00'
let days: EarlierChat
let heal: () => void
/** What the AIs of the window before got. */
let earlier: string[]
let resumed: string[]

beforeEach(async () => {
  days = new EarlierChat()
  days.app.aiTask('Report', 'tc-report', days.daily({ scheduled_time: '08:30', ai_task_args: ['--model', 'opus'] }))
  earlier = []
  resumed = []
  let ids = 0
  jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementation(async function (this: FakeAcpClient) {
    this.configOptions = MODEL
    this.events.onConfig?.(this.configOptions)
    ids += 1
    return `session-${ids}`
  })
  jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockImplementation(async (id: string) => {
    resumed.push(id)
    return { replayed: true }
  })
  const spy = jest.spyOn(FakeAcpClient.prototype, 'setConfigOption').mockImplementation(() => new Promise<void>(() => undefined))
  heal = () => spy.mockRestore()
  await days.app.openView()
  await days.check()
  expect(days.timers()).toEqual([FIRST])
})

afterEach(() => days.end())

function got(): string[] {
  const now = days.app.agents.flatMap(({ prompts }) => prompts).map(([block]) => (block.type === 'text' ? block.text : ''))
  return [...earlier, ...now.map((text) => (text.includes('Do the thing') ? 'the note' : text))]
}

const AS_IT_IS: [string, boolean] = ['as it is', false]
const AFTER_STOP: [string, boolean] = ['after Stop and one more message', true]
const WAYS = HAS_STOP ? [AS_IT_IS, AFTER_STOP] : [AS_IT_IS]

async function closeAndOpen(withStop: boolean): Promise<AiRunRecord> {
  const chat = days.chat()
  expect(chat.sessionId).toBe('session-1')
  chat.send({ text: 'before', attachments: [] })
  if (withStop) {
    chat.stopReply()
    chat.send({ text: 'after', attachments: [] })
  }
  await flush()
  expect({ got: got(), waits: chat.queue.map(({ text }) => text) }).toEqual({ got: [], waits: withStop ? ['before', 'after'] : ['before'] })
  earlier = got()
  await days.reopen(10)
  heal()
  const left = days.app.manager.getRuns().filter(({ status }) => status === 'interrupted')
  expect(left).toHaveLength(1)
  return left[0]
}

describe.each(WAYS)('a task whose chat has its id, closed %s', (_way, withStop) => {
  test('Continue opens that conversation again with the timer that was left, and the note is not sent', async () => {
    const left = await closeAndOpen(withStop)
    const { manager, plugin } = days.app
    const chat = manager.getConversation(left.id)
    if (!chat) throw new Error('No chat')
    expect({ id: chat.sessionId, waits: chat.queue, said: chat.items.map(({ kind }) => kind) }).toEqual({ id: 'session-1', waits: [], said: ['user'] })
    const past = { host: left.host, sessionId: chat.sessionId, cwd: '/vault', title: left.taskName, taskPath: left.taskPath, firstMessage: '', record: left }
    const id = await resumeChatTask(plugin, past as never)
    const started = manager.getConversation(id ?? '')
    if (!started) throw new Error('It did not start')
    started.takeQueue(chat)
    started.send({ text: 'Continue', attachments: [] })
    manager.releaseRun(left.id)
    await flush()
    const seen = { got: got(), resumed, timers: days.timers(), runs: days.live().length }
    note('Continue', seen)
    expect(seen).toEqual({ got: ['Continue'], resumed: ['session-1'], timers: [FIRST], runs: 1 })
  })

  test('the task is stopped, and its row is started once more: the note is sent once, in a new conversation', async () => {
    await closeAndOpen(withStop)
    await days.app.stop(REPORT)
    await days.app.views[0].startInstance(await days.app.duplicate(REPORT))
    await flush()
    const seen = { got: got(), resumed, runs: days.live().length }
    note('stopped, and started once more', seen)
    expect(seen).toEqual({ got: ['the note'], resumed: [], runs: 1 })
  })
})
