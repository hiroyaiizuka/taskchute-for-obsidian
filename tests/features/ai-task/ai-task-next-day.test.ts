/**
 * An AI task with a start time whose chat of an earlier day was left open
 * (LEV-706). The numbers are those of the lines the change is held to.
 */
import { AiTaskEditService } from '@/features/ai-task/services/AiTaskEditService'
import type { AiRunRecord } from '@/features/ai-task/types'
import { resumeChatTask } from '@/features/goal/resumeSessionTask'
import { setObsidianLanguage } from '@tests/utils/locale'
import { flush } from './aiRunTurnsHarness'
import { FakeAcpClient } from './chat/fakeAcpClient'
import { DAY, EarlierChat, HOUR, REPORT, TIMERS, type Left } from './earlierChatHarness'
import { TASKS } from './renamedNoteHarness'

const OTHER = `${TASKS}/Other.md`

let days: EarlierChat

beforeEach(() => {
  days = new EarlierChat()
  days.app.aiTask('Report', 'tc-report', days.daily({ scheduled_time: '08:30' }))
})

afterEach(() => {
  setObsidianLanguage('en')
  days.end()
})

const held = () => days.notices().filter((text) => text.includes('has not started'))

/** The AI starts at its time on the first day, and is left like this ten minutes later. */
async function firstDay(left: Left = 'after the reply'): Promise<AiRunRecord> {
  await days.app.openView()
  await days.check()
  expect(days.timers()).toEqual(['Report 16 09:00'])
  days.app.wait(10)
  await days.leave(left)
  return days.live()[0]
}

/** One more message to the chat that is open, and its reply five minutes later. */
async function talk(): Promise<void> {
  days.chat().send({ text: 'And the rest?', attachments: [] })
  await flush()
  days.app.wait(5)
  await days.leave('after the reply')
}

/** Why today's run has not started, by what is said of it. */
const WHY = {
  open: 'because its earlier chat is still open. Close that chat with × and it starts within a minute.',
  working: 'because its AI from an earlier day is still working. It starts within a minute once its reply is complete or you close that chat with ×.',
  asking: 'because its chat from an earlier day is waiting for your answer. Close that chat with × and it starts within a minute.',
  unsent:
    'because its chat from an earlier day has a message that was not sent yet. Close that chat with × and it starts within a minute, but that message is not sent.',
  human:
    'because "Write" is still being timed since an earlier day. Press ■ on the list of that day: both timers end, and it starts within a minute.',
}
const told = (why: keyof typeof WHY) => `Today's run of "Report" has not started, ${WHY[why]}`

/** The check ended nothing, started nothing and told so once. */
function expectHeld(run: Pick<AiRunRecord, 'id'>, prompts: number[], why: keyof typeof WHY = 'open'): void {
  expect(days.live().map(({ id }) => id)).toEqual([run.id])
  expect(days.timers()).toEqual(['Report 16 09:00'])
  expect(days.prompts()).toEqual(prompts)
  expect(held()).toEqual([told(why)])
}

describe('a chat that was last used on an earlier day', () => {
  test('1. left alone for four days, it starts once a day, and each day is logged until its last reply', async () => {
    await firstDay()
    for (let day = 2; day <= 4; day += 1) {
      days.app.wait(DAY - 10)
      await days.check()
      await days.check()
      expect(days.prompts()).toHaveLength(day)
      days.app.wait(10)
      await days.leave('after the reply')
    }
    expect(days.prompts()).toEqual([1, 1, 1, 1])
    expect(days.live()).toHaveLength(1)
    expect(days.timers()).toEqual(['Report 19 09:00'])
    expect(days.logged()).toEqual(['Report 16 09:00-09:10', 'Report 17 09:00-09:10', 'Report 18 09:00-09:10'])
    expect(held()).toEqual([])
  })

  test('1. a second reply is the one that counts', async () => {
    await firstDay()
    days.app.wait(HOUR)
    await talk()
    days.app.wait(DAY - 75)
    await days.check()
    expect(days.logged()).toEqual(['Report 16 09:00-10:15'])
    expect(days.prompts()).toEqual([2, 1])
  })

  test('1. started before midnight and done after it, it is of the day it was started', async () => {
    days.app.wait(14 * HOUR + 50)
    await days.app.openView()
    await days.check()
    days.app.wait(30)
    await days.leave('after the reply')
    days.app.wait(9 * HOUR)
    await days.check()
    expect(days.logged()).toEqual(['Report 16 23:50-00:20'])
    expect(days.timers()).toEqual(['Report 17 09:20'])
  })

  test('1. a message that was written before midnight, and went out by itself after it, is of the day before', async () => {
    days.app.wait(14 * HOUR + 50)
    await days.app.openView()
    await days.check()
    days.app.wait(5)
    days.chat().send({ text: 'And then this', attachments: [] })
    days.app.wait(10)
    await days.leave('after the reply')
    days.app.wait(5)
    await days.leave('after the reply')
    expect(days.prompts()).toEqual([2])
    days.app.wait(9 * HOUR)
    await days.check()
    expect(days.logged()).toEqual(['Report 16 23:50-00:10'])
    expect(days.prompts()).toEqual([2, 1])
  })

  test('1. its process ended by itself after the reply', async () => {
    await firstDay()
    days.app.wait(5)
    days.app.agents[0].die()
    await flush()
    days.app.wait(DAY - 15)
    await days.check()
    expect(days.logged()).toEqual(['Report 16 09:00-09:10'])
    expect(days.prompts()).toEqual([1, 1])
  })

  test('5. it can be gone on with from the history', async () => {
    const { sessionId, taskPath } = await firstDay()
    await days.nextDay()
    await days.check()
    await days.close(days.live()[0])
    const id = await resumeChatTask(days.app.plugin, {
      host: 'claude', sessionId: sessionId!, cwd: '/vault', title: 'Report', taskPath,
    })
    await flush()
    expect(days.live().map((run) => run.id)).toEqual([id])
    expect(days.app.agents[2].sessions).toEqual([sessionId])
  })

  test('8. other tasks, and another timer of the same task, go on', async () => {
    days.app.aiTask('Other', 'tc-other', days.daily())
    await firstDay()
    await days.app.play(OTHER)
    await days.app.views[0].startInstance(await days.app.duplicate(REPORT))
    await flush()
    await days.nextDay()
    await days.check()
    expect(days.timers()).toEqual(['Other 16 09:10', 'Report 16 09:10', 'Report 17 09:10'])
    expect(days.logged()).toEqual(['Report 16 09:00-09:10'])
  })
})

describe('a chat that is still needed', () => {
  test.each<[Left]>([['in the middle of a reply'], ['waiting for a permission']])(
    '2. left %s, it goes on, today’s does not start, and starts once that has ended', async (left) => {
      const earlier = await firstDay(left)
      await days.nextDay()
      await days.check()
      expectHeld(earlier, [1], left === 'waiting for a permission' ? 'asking' : 'working')

      if (left === 'waiting for a permission') await days.close(earlier)
      else await days.leave('after the reply')
      days.app.wait(1)
      await days.check()
      expect(days.prompts()).toEqual([1, 1])
      expect(days.timers()).toEqual(['Report 17 09:11'])
    })

  test('2. its reply is stopped today: it goes on, and today’s starts once it is closed', async () => {
    const earlier = await firstDay('in the middle of a reply')
    await days.nextDay()
    await days.check()
    days.chat().stopReply()
    await flush()
    for (let minute = 0; minute < 3; minute += 1) {
      days.app.wait(1)
      await days.check()
    }
    expect(days.chat().phase.kind).toBe('idle')
    expectHeld(earlier, [1], 'working')

    await days.close(earlier)
    days.app.wait(1)
    await days.check()
    expect(days.prompts()).toEqual([1, 1])
    expect(days.timers()).toEqual(['Report 17 09:14'])
  })

  test('2. stopping before the automatic prompt is not an unsent user message', async () => {
    jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(() => new Promise(() => undefined))
    const earlier = await firstDay('in the middle of a reply')
    days.chat().stopReply()
    expect(days.chat().phase.kind).toBe('interrupted')
    await days.nextDay()
    await days.check()
    expectHeld(earlier, [0], 'open')
  })

  test('2. Send now still handing a message to the agent when its reply ends is not a waiting message', async () => {
    await firstDay('in the middle of a reply')
    const agent = days.app.agents[0]
    agent.steering = () => new Promise(() => undefined)
    const chat = days.chat()
    chat.send({ text: 'Take this now', attachments: [] })
    void chat.sendNow(chat.queue[0].id)
    await flush()
    expect(agent.steered.length).toBe(1)
    await days.leave('after the reply')
    expect(chat.phase.kind).toBe('idle')
    expect(chat.queue.length).toBe(0)
    await days.nextDay()
    await days.check()
    expect(held()).toEqual([])
    expect(days.prompts()).toEqual([1, 1])
    expect(days.timers()).toEqual(['Report 17 09:10'])
  })

  test('2. a message that waits in it is not lost', async () => {
    const earlier = await firstDay('in the middle of a reply')
    days.chat().send({ text: 'And then this', attachments: [] })
    days.chat().stopReply()
    await flush()
    await days.nextDay()
    await days.check()
    expectHeld(earlier, [1], 'unsent')
    expect(days.chat().queue.map(({ text }) => text)).toEqual(['And then this'])
  })

  test('2. in Japanese', async () => {
    await firstDay('in the middle of a reply')
    await days.nextDay()
    setObsidianLanguage('ja')
    await days.check()
    expect(days.notices()).toEqual([
      '「Report」は、前の日の AI がまだ動いているので、今日の分をまだ始めていません。返事が最後まで終わるか、会話を × で閉じると、1分以内に始まります。',
    ])
  })

  test('3. it is told once a day, however often it is looked at', async () => {
    await firstDay('in the middle of a reply')
    await days.nextDay()
    const opened = jest.spyOn(days.views, 'createBackgroundView')
    for (let minute = 0; minute < 60; minute += 1) {
      await days.check()
      days.app.wait(1)
    }
    expect(held()).toHaveLength(1)
    // What it waits for is in memory; the whole list is not read again for it.
    expect(opened).toHaveBeenCalledTimes(1)
    days.app.wait(DAY)
    await days.check()
    expect(held()).toHaveLength(2)
  })

  describe('3. what was told stays on screen', () => {
    /** Told on two days in a row, of this task and of another one. */
    const toldTwice = async () => {
      days.app.aiTask('Other', 'tc-other', days.daily({ scheduled_time: '08:30' }))
      await days.app.openView()
      await days.check()
      for (let day = 2; day <= 3; day += 1) {
        await days.nextDay()
        await days.check()
      }
      const other = told('working').replace('Report', 'Other')
      expect(days.onScreen()).toEqual([other, other, told('working'), told('working')])
      return { report: days.live().find(({ taskPath }) => taskPath === REPORT)!, other }
    }
    const reply = (run: AiRunRecord) => {
      const agent = days.app.agents[days.app.manager.getRuns().indexOf(run)]
      agent.say('Here it is.')
      agent.finish()
      return flush()
    }

    test('until today’s AI starts at its time, and that of another task stays', async () => {
      const { report, other } = await toldTwice()
      await reply(report)
      expect(days.onScreen()).toHaveLength(4)
      days.app.wait(1)
      await days.check()
      expect(days.app.row(REPORT).state).toBe('running')
      expect(days.onScreen()).toEqual([other, other])
    })

    test.each(['▶', 'a start time typed into its row'])('until the next check after %s started today’s AI', async (how) => {
      const { report, other } = await toldTwice()
      days.app.manager.getConversation(report.id)!.stopReply()
      await flush()
      if (how === '▶') await days.app.play(REPORT)
      else await days.app.type(days.app.row(REPORT), '08:40')
      days.app.wait(1)
      await days.check()
      expect(days.onScreen()).toEqual([other, other])
    })

    test('when today’s row was deleted, as nothing starts then', async () => {
      const { report } = await toldTwice()
      await days.app.delete(REPORT)
      await reply(report)
      days.app.wait(1)
      await days.check()
      expect(days.onScreen()).toHaveLength(4)
    })
  })

  test('4. the human task it is linked to is still timed', async () => {
    const earlier = await firstDay()
    days.app.humanTask('Write', 'tc-write')
    const [timer] = days.app.timers()
    days.app.vault.put(TIMERS, JSON.stringify([
      timer, { ...timer, instanceId: 'write-1', taskPath: `${TASKS}/Write.md`, taskTitle: 'Write', taskId: 'tc-write' },
    ]))
    days.app.manager.linkTimer(earlier.id, 'write-1')
    await days.nextDay()
    await days.check()
    expect(days.timers()).toEqual(['Report 16 09:00', 'Write 16 09:00'])
    expect(days.live().map(({ id }) => id)).toEqual([earlier.id])
    expect(held()).toEqual([told('human')])

    await days.app.stop(`${TASKS}/Write.md`, await days.app.openView(new Date(2026, 11, 16)))
    await days.check()
    expect(days.logged()).toEqual(['Report 16 09:00-09:10', 'Write 16 09:00-09:10'])
    expect(days.prompts()).toEqual([1, 1])
  })

  test('6. when its last reply ended is not known', async () => {
    const earlier = await firstDay()
    delete earlier.replyEndedAt
    await days.nextDay()
    await days.check()
    expectHeld(earlier, [1])
    expect(days.logged()).toEqual([])
  })

  test('6. its timer was set to start after the reply', async () => {
    const earlier = await firstDay()
    const [timer] = days.app.timers()
    days.app.vault.put(TIMERS, JSON.stringify([{ ...timer, startTime: new Date(2026, 11, 16, 9, 30).toISOString() }]))
    await days.nextDay()
    await days.check()
    expect(days.live().map(({ id }) => id)).toEqual([earlier.id])
    expect(days.timers()).toEqual(['Report 16 09:30'])
    expect(held()).toHaveLength(1)
  })

  test.each(['the start time', '▶'])('6. a second row still timed shares it, and the one that started it was stopped: %s', async (how) => {
    const earlier = await firstDay()
    const [view] = days.app.views
    const first = days.app.row(REPORT)
    const copy = await days.app.duplicate(REPORT)
    await view.startInstance(copy)
    days.app.wait(5)
    await view.stopInstance(first)
    await flush()
    expect(days.live().map(({ id }) => id)).toEqual([earlier.id])
    await days.nextDay()

    const start = () => how === '▶' ? days.app.play(REPORT) : days.check()
    await start()
    expect(days.live().map(({ id }) => id)).toEqual([earlier.id])
    expect(days.timers()).toEqual(['Report 16 09:10'])
    expect(days.notices().filter((text) => /has not started|was not started/u.test(text))).toHaveLength(1)

    await days.close(earlier)
    days.app.wait(1)
    await start()
    expect(days.prompts()).toEqual([1, 1])
    expect(days.timers()).toEqual(['Report 17 09:16'])
  })
})

describe('the row of a goal or project session', () => {
  const PLAN = 'Write the plan in full'

  /** It has a start time and a prompt of its own; its chat has replied on the first day. */
  async function firstDayOfSession(): Promise<AiRunRecord> {
    const file = days.app.vault.files.get(days.app.aiTask('Report', 'tc-report', days.daily({ ai_task_session: true })))!.file
    await new AiTaskEditService(days.app.vault.app).save(file, '08:30', { host: 'claude', args: [], prompt: PLAN })
    await days.app.openView()
    const { instanceId } = days.app.row(REPORT)
    await days.app.startElsewhere(REPORT)
    await days.app.manager.startRun(file, { mode: 'chat', instanceId })
    await flush()
    await days.leave('after the reply')
    return days.live()[0]
  }

  test('its open chat goes on with its timer at the start time, and that is all for the day', async () => {
    const session = await firstDayOfSession()
    await days.nextDay()
    await days.check()
    expect(days.live().map(({ id }) => id)).toEqual([session.id])
    expect(days.prompts()).toEqual([1])
    expect(days.timers()).toEqual(['Report 16 09:00'])
    expect(days.logged()).toEqual([])
    expect(days.notices()).toEqual([])

    await days.close(session)
    await days.check()
    expect(days.prompts()).toEqual([1])
  })

  test.each([
    ['closed', async (run: AiRunRecord) => { await days.close(run); await days.nextDay() }, ['Report 17 09:00']],
    ['cut off as Obsidian closed, and its timer stays', () => days.reopen(), ['Report 16 09:00', 'Report 17 09:00']],
  ])('its prompt starts at the start time when its chat was %s', async (_, end, timers) => {
    await end(await firstDayOfSession())
    await days.check()
    expect(days.live()).toHaveLength(1)
    expect(days.app.agents[days.app.agents.length - 1].prompts).toEqual([[{ type: 'text', text: PLAN }]])
    expect(days.timers()).toEqual(timers)
  })
})

describe('Obsidian was closed in between', () => {
  test('7. the timer that is left ends with the last reply, and today’s starts', async () => {
    await firstDay()
    await days.reopen()
    await days.check()
    expect(days.logged()).toEqual(['Report 16 09:00-09:10'])
    expect(days.timers()).toEqual(['Report 17 09:10'])
    expect(days.prompts()).toEqual([1])
    expect(held()).toEqual([])
  })

  test('7. when the reply was not over, the timer stays, and today’s starts', async () => {
    await firstDay('in the middle of a reply')
    await days.reopen()
    await days.check()
    expect(days.logged()).toEqual([])
    expect(days.timers()).toEqual(['Report 16 09:00', 'Report 17 09:10'])
    expect(held()).toEqual([])
  })

  test('7. when a second reply was not over, the first one does not say when the timer ended', async () => {
    await firstDay()
    days.app.wait(HOUR)
    days.chat().send({ text: 'And the rest?', attachments: [] })
    await flush()
    await days.reopen()
    await days.check()
    expect(days.logged()).toEqual([])
    expect(days.timers()).toEqual(['Report 16 09:00', 'Report 17 10:10'])
    expect(held()).toEqual([])
  })

  test('7. a chat used this morning keeps its timer, and today’s starts', async () => {
    await firstDay()
    days.app.wait(22 * HOUR)
    await talk()
    await days.reopen(2 * HOUR)
    await days.check()
    expect(days.timers()).toEqual(['Report 16 09:00', 'Report 17 09:15'])
    expect(held()).toEqual([])
  })
})

describe('a chat of an earlier day that was used today', () => {
  test.each([['without a word', false], ['with a message', true]])(
    '9. 11. gone on with %s: it goes on, and today’s starts once it is closed', async (_how, says) => {
      await firstDay()
      await days.reopen(22 * HOUR)
      const id = await days.goOn()
      if (says) await talk()
      days.app.wait(2 * HOUR)
      await days.check()
      await days.check()
      expectHeld({ id }, [says ? 1 : 0])

      await days.close(days.live()[0])
      days.app.wait(1)
      await days.check()
      expect(days.timers()).toEqual([says ? 'Report 17 09:16' : 'Report 17 09:11'])
      expect(held()).toHaveLength(1)
    })

  test('9. gone on with and only read, it ends the day after with the reply it had', async () => {
    await firstDay()
    await days.reopen(22 * HOUR)
    await days.goOn()
    days.app.wait(DAY + 2 * HOUR)
    await days.check()
    expect(days.logged()).toHaveLength(1)
    expect(days.timers()).toEqual(['Report 18 09:10'])
  })

  test('10. 11. written to today: it goes on, and today’s starts once it is closed', async () => {
    const earlier = await firstDay()
    days.app.wait(23 * HOUR)
    await talk()
    days.app.wait(HOUR)
    await days.check()
    await days.check()
    expectHeld(earlier, [2])

    await days.close(earlier)
    days.app.wait(1)
    await days.check()
    expect(days.timers()).toEqual(['Report 17 09:16'])
    expect(days.prompts()).toEqual([2, 1])
  })

  test('12. its timer was ended first: what goes on is today’s, and no other one starts', async () => {
    await firstDay()
    await days.reopen(22 * HOUR)
    await days.app.stop(REPORT, await days.app.openView(new Date(2026, 11, 16)))
    const id = await days.goOn()
    days.app.wait(2 * HOUR)
    await days.check()
    expect(days.live().map((run) => run.id)).toEqual([id])
    expect(days.timers()).toEqual(['Report 17 07:10'])
    expect(held()).toEqual([])
  })
})

describe('something goes wrong meanwhile', () => {
  test('the timer cannot be ended: the chat goes on, and it is tried again', async () => {
    const earlier = await firstDay()
    await days.nextDay()
    const { text } = days.app.vault.files.get(TIMERS)!
    days.app.vault.files.get(TIMERS)!.text = '{'
    await days.check()
    expect(days.live().map(({ id }) => id)).toEqual([earlier.id])
    days.app.vault.files.get(TIMERS)!.text = text
    days.app.wait(1)
    await days.check()
    expect(days.logged()).toEqual(['Report 16 09:00-09:10'])
    expect(days.prompts()).toEqual([1, 1])
  })

  test('the timers can be read but not saved: the chat goes on with its timer, and it is tried again', async () => {
    const earlier = await firstDay()
    await days.nextDay()
    const { adapter } = days.app.vault
    const { write } = adapter
    adapter.write = async (path, text) => {
      if (path === TIMERS) throw new Error('disk full')
      await write(path, text)
    }
    await days.check()
    expect(days.live().map(({ id }) => id)).toEqual([earlier.id])
    expect(days.timers()).toEqual(['Report 16 09:00'])
    expect(days.prompts()).toEqual([1])
    adapter.write = write
    days.app.wait(1)
    await days.check()
    expect(days.logged()).toEqual(['Report 16 09:00-09:10'])
    expect(days.timers()).toEqual(['Report 17 09:11'])
    expect(days.prompts()).toEqual([1, 1])
  })

  test('a message is sent while its timer ends: the chat goes on', async () => {
    const earlier = await firstDay()
    await days.nextDay()
    const chat = days.chat()
    days.app.vault.onWrite = () => {
      if (chat.phase.kind === 'idle') chat.send({ text: 'Wait', attachments: [] })
    }
    await days.check()
    expect(days.logged()).toEqual(['Report 16 09:00-09:10'])
    expect(days.live().map(({ id }) => id)).toEqual([earlier.id])
    expect(days.prompts()).toEqual([2])
    expect(held()).toHaveLength(1)
  })
})
