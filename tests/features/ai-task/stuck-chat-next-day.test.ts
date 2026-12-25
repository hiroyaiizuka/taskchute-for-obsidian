/**
 * A chat whose AI never finished starting (LEV-763), left over midnight, beside
 * what ends the chats of earlier days (LEV-706). Only on the branch that has
 * both. What was seen of each order is written to STUCK_ROWS.
 */
import { appendFileSync } from 'node:fs'
import type { AiRunRecord } from '@/features/ai-task/types'
import { resumeChatTask } from '@/features/goal/resumeSessionTask'
import { flush } from './aiRunTurnsHarness'
import { FakeAcpClient } from './chat/fakeAcpClient'
import { DAY, EarlierChat, REPORT } from './earlierChatHarness'
import { TASKS } from './renamedNoteHarness'

const RENAMED = `${TASKS}/Renamed.md`

let days: EarlierChat
/** From here on an AI that is started answers. */
let heal: () => void
/** The messages of the windows before this one. */
let earlier: string[]

beforeEach(() => {
  days = new EarlierChat()
  days.app.aiTask('Report', 'tc-report', days.daily({ scheduled_time: '08:30' }))
  const spy = jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementation(() => new Promise(() => undefined))
  heal = () => spy.mockRestore()
  // Each new conversation has an id of its own, as with a real AI.
  let ids = 0
  jest.spyOn(FakeAcpClient.prototype, 'newSession').mockImplementation(async function (this: FakeAcpClient) {
    this.sessions.push('new')
    this.events.onConfig?.(this.configOptions)
    return `session-${++ids}`
  })
  earlier = []
})

afterEach(() => days.end())

const inWindow = () => days.app.agents.flatMap(({ prompts }) => prompts).map(([block]) => (block.type === 'text' ? (block.text.includes('Do the thing') ? 'note' : block.text) : ''))
const got = () => [...earlier, ...inWindow()]
const atWork = () => days.app.agents.filter(({ stopped }) => !stopped).length
const queued = (run?: AiRunRecord) => (run ? days.app.manager.getConversation(run.id)?.queue.map(({ text }) => text) ?? [] : [])

/** What there is now: also kept for the report. */
function look(at: string, run?: AiRunRecord) {
  const seen = {
    timers: days.timers(),
    runs: days.live().map(({ taskPath }) => taskPath.slice(TASKS.length + 1, -3)),
    agents: atWork(),
    got: got(),
    waits: queued(run ?? days.live()[0]),
  }
  if (process.env['STUCK_ROWS']) {
    appendFileSync(process.env['STUCK_ROWS'], `${JSON.stringify({ test: expect.getState().currentTestName, at, ...seen, notices: days.notices() })}\n`)
  }
  return seen
}

/** "Continue", or a message, in the chat of `record`, as ChatView.send does it. */
async function goOn(record: AiRunRecord, text = ''): Promise<string | null | undefined> {
  const { manager, plugin } = days.app
  const chat = manager.getConversation(record.id)!
  const first = chat.items.find(({ kind }) => kind === 'user')
  const id = await resumeChatTask(plugin, {
    host: record.host as never, sessionId: chat.sessionId, cwd: '/vault', title: record.taskName, taskPath: record.taskPath,
    firstMessage: first?.kind === 'user' ? first.text : '', record,
  })
  if (id) {
    const started = manager.getConversation(id)!
    started.takeQueue(chat)
    started.send({ text, attachments: [] })
    if (record.status === 'interrupted') manager.releaseRun(record.id)
  }
  await flush()
  return id
}

/** Its AI is started at its time on the first day and does not answer; with an id, it does and is left in the middle of its reply. */
async function firstDay(hasId = false): Promise<AiRunRecord> {
  if (hasId) heal()
  await days.app.openView()
  await days.check()
  expect(days.timers()).toEqual(['Report 16 09:00'])
  days.app.wait(10)
  return days.live()[0]
}

async function reopenNextDay(): Promise<AiRunRecord> {
  earlier = got()
  await days.reopen(DAY - 10)
  const cutOff = days.app.manager.getRuns().filter(({ status }) => status === 'interrupted')
  expect(cutOff).toHaveLength(1)
  return cutOff[0]
}

const ways: [string, () => Promise<void>][] = [
  ['its start time comes', () => days.check()],
  ['▶ is pressed', () => days.app.play(REPORT)],
]
const kinds: [string, boolean][] = [['without an id', false], ['with an id, to compare', true]]
const FIRST = 'Report 16 09:00'

describe.each(kinds)('Obsidian was closed on it and opened the next day, %s', (_kind, hasId) => {
  test('A. "Continue": the timer that was left, and one AI', async () => {
    await firstDay(hasId)
    const left = await reopenNextDay()
    heal()
    expect(await goOn(left, hasId ? 'Continue' : '')).toEqual(expect.any(String))
    expect(look('after Continue')).toMatchObject({ timers: [FIRST], runs: ['Report'], agents: 1, got: hasId ? ['note', 'Continue'] : ['note'] })
  })

  describe.each(ways)('B. first %s', (_way, start) => {
    test.each([['"Continue"', ''], ['a message', 'And the rest?']])('then %s in the chat of the day before', async (_what, text) => {
      await firstDay(hasId)
      const left = await reopenNextDay()
      heal()
      await start()
      const before = look('today’s was started')
      expect(before).toMatchObject({ runs: ['Report'], agents: 1 })
      const [today] = days.live()
      expect(await goOn(left, text || (hasId ? 'Continue' : ''))).toBeNull()
      const after = look('after it was refused', left)
      expect(after).toMatchObject({ timers: before.timers, runs: ['Report'], agents: 1, got: before.got })
      expect(days.live()[0].id).toBe(today.id)

      // The chat of today is closed: that of the day before goes on.
      await days.close(today)
      expect(await goOn(left, text || (hasId ? 'Continue' : ''))).toEqual(expect.any(String))
      expect(look('today’s was closed, and it was tried again')).toMatchObject({ timers: [FIRST], runs: ['Report'], agents: 1 })
    })
  })

  describe.each(ways)('C. "Continue", then %s', (_way, start) => {
    test.each([['while its AI works', false], ['after its reply', true]])('%s', async (_when, hasReplied) => {
      await firstDay(hasId)
      const left = await reopenNextDay()
      heal()
      await goOn(left, hasId ? 'Continue' : '')
      days.app.wait(5)
      if (hasReplied) await days.leave('after the reply')
      days.app.wait(5)
      await start()
      const seen = look('after that')
      expect(seen).toMatchObject({ runs: ['Report'], agents: 1 })
      expect(seen.timers).toHaveLength(1)
    })
  })

  test.each([['"Continue"', ''], ['a message', 'And the rest?']])('E. %s and its start time in one moment', async (_what, text) => {
    await firstDay(hasId)
    const left = await reopenNextDay()
    heal()
    const [id] = await Promise.all([goOn(left, text || (hasId ? 'Continue' : '')), days.check()])
    await flush()
    const [run] = days.live()
    const isOfToday = run.sessionId !== left.sessionId || !hasId
    const came = id === run.id ? `the chat there is${isOfToday ? ', a new conversation' : ', the one of the day before'}` : String(id)
    expect(look(`after both; what was asked for came as: ${came}`)).toMatchObject({ runs: ['Report'], agents: 1 })
  })
})

describe.each(ways)('C. gone on with the next day, and stuck again, then %s', (_way, start) => {
  test('nothing else starts', async () => {
    await firstDay()
    const left = await reopenNextDay()
    await goOn(left)
    await start()
    expect(look('after that')).toEqual({ timers: [FIRST], runs: ['Report'], agents: 1, got: [], waits: [] })
  })
})

describe.each(ways)('D. Obsidian stays open over midnight, then %s', (_way, start) => {
  test('while its AI still starts: nothing is ended or started, and it goes on once the AI is stopped', async () => {
    const run = await firstDay()
    days.chat().send({ text: 'And then this', attachments: [] })
    await days.nextDay()
    await start()
    expect(look('after that')).toEqual({ timers: [FIRST], runs: ['Report'], agents: 1, got: [], waits: ['And then this'] })
    expect(days.live()[0].id).toBe(run.id)
  })

  // Whether Stop while it starts counts as "used today" is open: both are looked at.
  const uses: [string, boolean][] = [['counts as used', true], ['does not', false]]
  const stops: [string, boolean, boolean][] = [
    ['on the first day', false, true], ['on the first day, and nothing waits', false, false],
    ['on the next day', true, true], ['on the next day, and nothing waits', true, false],
  ]
  describe.each(uses)('after Stop, which %s', (_use, counts) => {
    test.each(stops)('%s: it stays, and "Continue" sends the first message once', async (_when, isLater, hasMore) => {
      const run = await firstDay()
      if (hasMore) days.chat().send({ text: 'And then this', attachments: [] })
      if (isLater) await days.nextDay()
      const { usedAt } = run
      days.chat().stopReply()
      run.usedAt = counts ? Date.now() : usedAt
      await flush()
      if (!isLater) await days.nextDay()
      await start()
      const waits = hasMore ? ['And then this'] : []
      expect(look('after that')).toEqual({ timers: [FIRST], runs: ['Report'], agents: 0, got: [], waits })
      expect(days.live()[0].id).toBe(run.id)

      heal()
      days.chat().goOn('Continue')
      await flush()
      expect(look('after Continue')).toEqual({ timers: [FIRST], runs: ['Report'], agents: 1, got: ['note'], waits })
    })

    test('of a chat that had replied and was opened again, and its waiting message was taken back', async () => {
      heal()
      await days.app.openView()
      await days.check()
      days.app.wait(10)
      await days.leave('after the reply')
      earlier = got()
      await days.reopen(10)
      const stuck = jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementation(() => new Promise(() => undefined))
      await goOn(days.app.manager.getRuns()[0], 'And the rest?')
      await days.nextDay()
      const [run] = days.live()
      const { usedAt } = run
      const chat = days.chat()
      chat.stopReply()
      run.usedAt = counts ? Date.now() : usedAt
      const [draft] = chat.queue
      chat.unqueue(draft.id)
      await flush()
      stuck.mockRestore()
      await start()
      // Which of the two chats is there is what the count decides.
      const seen = look(days.live()[0]?.id === run.id ? 'the chat of the day before stays' : 'today’s was started')
      expect(seen.timers).toHaveLength(1)
      expect(seen.runs).toEqual(['Report'])
      expect(seen.agents).toBeLessThan(2)
    })
  })
})

test('F. another task’s note is at its path the next day: that one is not started by its chat', async () => {
  await firstDay()
  const left = { ...(await reopenNextDay()) }
  await days.app.vault.rename(REPORT, RENAMED)
  days.app.aiTask('Report', 'tc-other', days.daily())
  heal()
  await expect(goOn({ ...left, taskPath: REPORT })).resolves.toBeUndefined()
  expect(look('after Continue')).toMatchObject({ timers: ['Renamed 16 09:00'], runs: [], agents: 0, got: [] })
})
