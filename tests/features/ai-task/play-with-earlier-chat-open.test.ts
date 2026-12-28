/**
 * ▶ on today's row of a daily AI task whose chat of an earlier day was left
 * open (LEV-726). The numbers are those of the lines the change is held to.
 */
import { Notice } from 'obsidian'
import type { RunningTasksService } from '@/features/core/services/RunningTasksService'
import type { TaskInstance } from '@/types'
import { setObsidianLanguage } from '@tests/utils/locale'
import { flush } from './aiRunTurnsHarness'
import { DAY, EarlierChat, HOUR, REPORT, TIMERS } from './earlierChatHarness'
import { TASKS, type Obsidian } from './renamedNoteHarness'

const WRITE = `${TASKS}/Write.md`
const NOT_STARTED =
  '"Report" was not started. Its chat from an earlier day is still open. If you are done with it, close it with × and press ▶ again.'
const WORKING = '"Report" was not started. Its AI from an earlier day is still working. Press ▶ again when it is done.'
const WRITE_TIMED =
  '"Report" was not started. "Write" is still being timed since an earlier day. Press ■ on the list of that day to end both timers.'

let days: EarlierChat
let app: Obsidian

beforeEach(() => {
  days = new EarlierChat()
  app = days.app
  app.aiTask('Report', 'tc-report', days.daily())
})

afterEach(() => {
  setObsidianLanguage('en')
  days.end()
})

const refused = () => days.notices().filter((text) => text.includes('was not started'))
const files = () => Object.fromEntries([...app.vault.files].map(([path, { text }]) => [path, text]))

/** Written to today, after its reply. */
async function writeToday(): Promise<void> {
  days.chat().send({ text: 'And the rest?', attachments: [] })
  await flush()
  await days.leave('after the reply')
  days.forget()
}

describe('▶ today while the chat of an earlier day waits since its reply', () => {
  test('its timer ends as of the reply, its AI ends, and the AI of today starts', async () => {
    await app.openView()
    await app.play(REPORT)
    app.wait(10)
    await days.leave('after the reply')
    const [earlier] = days.live()
    await days.nextDay()
    await app.play(REPORT)

    expect(days.logged()).toEqual(['Report 16 09:00-09:10'])
    expect(days.timers()).toEqual(['Report 17 09:10'])
    expect(app.states()).toEqual({ Report: 'running' })
    expect(days.prompts()).toEqual([1, 1])
    expect(days.live()).toHaveLength(1)
    expect(days.live()[0].id).not.toBe(earlier.id)
    expect(days.fronted).toEqual([days.live()[0].id])
    expect(refused()).toEqual([])
  })

  test('the same from the list of the day before, still on screen', async () => {
    await days.startAndLeave()
    const copy = await app.duplicate(REPORT)
    app.wait(DAY)
    days.forget()
    await app.views[0].startInstance(copy)
    await flush()
    expect(days.logged()).toEqual(['Report 16 09:00-09:00'])
    expect(days.timers()).toEqual(['Report 17 09:00'])
    expect(days.prompts()).toEqual([1, 1])
    expect(refused()).toEqual([])
  })

  test('the same when it was written to today', async () => {
    await days.startAndLeave()
    await days.nextDay()
    await writeToday()
    app.wait(5)
    await app.play(REPORT)
    expect(days.logged()).toHaveLength(1)
    expect(days.timers()).toEqual(['Report 17 09:05'])
    expect(days.prompts()).toEqual([2, 1])
  })

  test('the same when Obsidian cut it off, and it was gone on with today', async () => {
    await days.startAndLeave()
    await days.reopen()
    const goneOnWith = await days.goOn()
    await app.play(REPORT)
    expect(days.logged()).toHaveLength(1)
    expect(days.timers()).toEqual(['Report 17 09:00'])
    expect(days.live()).toHaveLength(1)
    expect(days.live()[0].id).not.toBe(goneOnWith)
  })

  test('pressed twice, one AI starts', async () => {
    await days.startAndLeave()
    await days.nextDay()
    await Promise.all([app.play(REPORT), app.play(REPORT)])
    expect(days.timers()).toEqual(['Report 17 09:00'])
    expect(days.prompts()).toEqual([1, 1])
    expect(days.live()).toHaveLength(1)
  })
})

describe('▶ today while the chat of an earlier day cannot be ended', () => {
  /** What it is left with on the day before, and what is said of it. */
  const needs: Array<[string, () => Promise<void>, string]> = [
    ['in the middle of a reply', () => Promise.resolve(), WORKING],
    ['waiting for a permission', () => days.leave('waiting for a permission'),
      '"Report" was not started. Its chat from an earlier day is waiting for your answer. Answer it or close it with ×, and press ▶ again.'],
    ['with a message that was not sent', async () => {
      days.chat().send({ text: 'And then this', attachments: [] })
      days.chat().stopReply()
      await flush()
    }, '"Report" was not started. Its chat from an earlier day has a message that was not sent yet. If you close it with ×, that message is not sent.'],
    ['with no time of its reply', async () => {
      await days.leave('after the reply')
      delete days.live()[0].replyEndedAt
    }, NOT_STARTED],
  ]

  test.each(needs)(
    '1. left %s: nothing is timed or saved, a notice says why, and that chat comes to the front', async (_left, leave, said) => {
      const earlier = await days.startAndLeave('in the middle of a reply')
      await leave()
      await days.nextDay()
      const before = { files: files(), prompts: days.prompts(), row: { ...app.row(REPORT) } }
      await app.play(REPORT)

      expect(days.timers()).toEqual(['Report 16 09:00'])
      expect(app.states()).toEqual({ Report: 'idle' })
      expect(days.notices()).toEqual([said])
      expect(jest.mocked(Notice).mock.calls[0][1]).toBe(10_000)
      expect(days.fronted).toEqual([earlier.id])
      expect(days.prompts()).toEqual(before.prompts)
      expect(days.live().map(({ id }) => id)).toEqual([earlier.id])
      expect(files()).toEqual(before.files)
      expect(app.row(REPORT)).toEqual(before.row)
    })

  test('1. with the timers unreadable: the same, by the day the AI started', async () => {
    await days.startAndLeave()
    await days.nextDay()
    app.vault.files.get(TIMERS)!.text = '{'
    await app.play(REPORT)
    expect(app.states()).toEqual({ Report: 'idle' })
    expect(days.prompts()).toEqual([1])
    expect(days.live()).toHaveLength(1)
    expect(days.notices()).toEqual([NOT_STARTED])
  })

  test.each([
    ['its note is named so', 'Write', {}],
    ['its note has a title', 'weekly', { title: 'Write' }],
  ])('1. the human task it is linked to is still timed, and %s: that one goes on', async (_why, name, more) => {
    const human = `${TASKS}/${name}.md`
    app.vault.note(human, { tags: ['task'], taskId: 'tc-write', ...days.daily(more) })
    app.linkedRoutine('Report', 'tc-report', 'Write')
    const earlier = await days.startAndLeave('after the reply', human)
    await days.nextDay()
    await app.play(REPORT)
    expect(days.timers()).toEqual(['Report 16 09:00', `${name} 16 09:00`])
    expect(app.states()).toEqual({ Report: 'idle', [name]: 'idle' })
    expect(days.logged()).toEqual([])
    expect(days.notices()).toEqual([WRITE_TIMED])
    expect(days.fronted).toEqual([earlier.id])
  })

  test('1. in Japanese', async () => {
    await days.startAndLeave('in the middle of a reply')
    await days.nextDay()
    setObsidianLanguage('ja')
    await app.play(REPORT)
    expect(days.notices()).toEqual([
      '「Report」は始めていません。前の日の AI がまだ動いています。終わってから、もう一度 ▶ を押してください。',
    ])
  })

  test('2. × on that chat, then ▶: the AI of today starts and is sent its prompt once', async () => {
    const earlier = await days.startAndLeave('in the middle of a reply')
    await days.nextDay()
    await app.play(REPORT)
    await days.close(earlier)
    expect(days.timers()).toEqual([])
    days.forget()
    await app.play(REPORT)
    expect(days.timers()).toEqual(['Report 17 09:00'])
    expect(days.prompts()).toEqual([1, 1])
    expect(days.live()).toHaveLength(1)
    expect(days.live()[0].id).not.toBe(earlier.id)
    expect(days.fronted).toEqual([days.live()[0].id])
    expect(refused()).toEqual([])
  })
})

describe('a start time typed into a row, while the chat of an earlier day is open', () => {
  const type = (time: string, row = app.row(REPORT)) => app.type(row, time)

  test('that chat waits since its reply: it ends, and the AI of today starts with the timer', async () => {
    await days.startAndLeave()
    await days.nextDay()
    await type('08:40')
    expect(days.logged()).toEqual(['Report 16 09:00-09:00'])
    expect(days.timers()).toEqual(['Report 17 08:40'])
    expect(days.prompts()).toEqual([1, 1])
    expect(days.live()).toHaveLength(1)
  })

  test('that chat is still needed: nothing is timed, and the notice of ▶ says why', async () => {
    const earlier = await days.startAndLeave('in the middle of a reply')
    await days.nextDay()
    await type('08:40')
    expect(days.timers()).toEqual(['Report 16 09:00'])
    expect(app.states()).toEqual({ Report: 'idle' })
    expect(days.notices()).toEqual([WORKING])
    expect(days.fronted).toEqual([earlier.id])
  })

  test('that chat is of a goal or project session, whose note has no prompt of its own: it goes on, as before', async () => {
    app.aiTask('Report', 'tc-report', days.daily({ ai_task_session: true }))
    await app.openView()
    const { instanceId, task } = app.row(REPORT)
    await app.startElsewhere(REPORT)
    await app.manager.startRun(task.file!, { mode: 'chat', instanceId })
    await flush()
    await days.leave('after the reply')
    const [session] = days.live()
    await days.nextDay()
    await type('08:40')
    expect(days.live().map(({ id }) => id)).toEqual([session.id])
    expect(days.prompts()).toEqual([1])
    expect(days.timers()).toEqual(['Report 16 09:00', 'Report 17 08:40'])
    expect(days.logged()).toEqual([])
    expect(refused()).toEqual([])
  })

  test('on the list of that day, a second row shares its AI as before', async () => {
    const earlier = await days.startAndLeave('in the middle of a reply')
    const copy = await app.duplicate(REPORT)
    app.wait(DAY)
    days.forget()
    await type('10:00', copy)
    expect(days.timers()).toEqual(['Report 16 09:00', 'Report 16 10:00'])
    expect(days.live().map(({ id }) => id)).toEqual([earlier.id])
    expect(refused()).toEqual([])
  })
})

describe('what stays as it was', () => {
  test('3. a second row of the same day shares the AI, and is timed', async () => {
    await days.startAndLeave()
    app.wait(30)
    const copy = await app.duplicate(REPORT)
    days.forget()
    await app.views[0].startInstance(copy)
    await flush()
    expect(days.timers()).toEqual(['Report 16 09:00', 'Report 16 09:30'])
    expect(days.prompts()).toEqual([1])
    expect(refused()).toEqual([])
  })

  test('3. and so it does beside a timer of an earlier day that has the id of today’s row', async () => {
    await days.startAndLeave()
    const [today] = app.timers()
    app.vault.put(TIMERS, JSON.stringify([
      { ...today, date: '2026-12-15', startTime: new Date(2026, 11, 15, 9).toISOString() }, today,
    ]))
    const copy = await app.duplicate(REPORT)
    days.forget()
    await app.views[0].startInstance(copy)
    await flush()
    expect(copy.state).toBe('running')
    expect(refused()).toEqual([])
  })

  /** The list is loaded again while ▶ reads the timers, and then `more` happens. */
  const reloadMeanwhile = (more: () => Promise<void> = async () => undefined) => {
    const [view] = app.views
    const { runningTasksService: timers } = view as unknown as { runningTasksService: RunningTasksService }
    const read = timers.loadAll.bind(timers)
    jest.spyOn(timers, 'loadAll').mockImplementationOnce(async () => {
      const saved = await read()
      await view.reloadTasksAndRestore()
      await more()
      return saved
    })
  }
  const rowNow = ({ instanceId }: TaskInstance) => app.views[0].taskInstances.find((row) => row.instanceId === instanceId)!

  test.each([['stays', false], ['is loaded again meanwhile', true]])('3. that second row is timed when the list %s', async (_list, reloads) => {
    await days.startAndLeave()
    app.wait(30)
    const copy = await app.duplicate(REPORT)
    days.forget()
    if (reloads) reloadMeanwhile()
    await app.views[0].startInstance(copy)
    await flush()
    expect(days.timers()).toEqual(['Report 16 09:00', 'Report 16 09:30'])
    expect(rowNow(copy).state).toBe('running')
    expect(rowNow(copy) === copy).toBe(!reloads)
    expect(days.notices()).toEqual(['Started Report'])
    expect(days.prompts()).toEqual([1])
  })

  test('3. it is not timed again when it was started and stopped on the list loaded meanwhile', async () => {
    await days.startAndLeave()
    const copy = await app.duplicate(REPORT)
    days.forget()
    reloadMeanwhile(async () => {
      await app.views[0].startInstance(rowNow(copy))
      await app.views[0].stopInstance(rowNow(copy))
    })
    await app.views[0].startInstance(copy)
    await flush()
    expect(days.timers()).toEqual(['Report 16 09:00'])
    expect(rowNow(copy).state).toBe('done')
    expect(days.notices().filter((text) => text === 'Started Report')).toHaveLength(1)
  })

  test('3. a task without an AI starts at once, while the list is loaded', async () => {
    app.humanTask('Write', 'tc-write')
    await app.openView()
    const row = app.row(WRITE)
    Object.assign(app.views[0], { loadTasks: () => new Promise(() => undefined) })
    void app.views[0].reloadTasksAndRestore()
    void app.views[0].startInstance(row)
    await flush()
    expect(days.timers()).toEqual(['Write 16 09:00'])
  })

  test('3. `start-ai` answers that it is running, and says and times nothing', async () => {
    await days.startAndLeave()
    await days.nextDay()
    expect(await app.views[0].startAiTaskForRequest('tc-report')).toBe('already-running')
    await flush()
    expect(days.timers()).toEqual(['Report 16 09:00'])
    expect(days.notices()).toEqual([])
    expect(days.fronted).toEqual([])
  })

  test.each(['■', '×'])('3. ended with %s on its day: ▶ starts the AI of today', async (how) => {
    const earlier = await days.startAndLeave()
    app.wait(HOUR)
    if (how === '■') await app.stop(REPORT)
    else await days.close(earlier)
    await new Promise((resolve) => setTimeout(resolve, 50))
    await days.nextDay()
    await app.play(REPORT)
    expect(days.timers()).toEqual(['Report 17 10:00'])
    expect(days.prompts()).toEqual([1, 1])
    expect(refused()).toEqual([])
  })

  test('3. Obsidian closed in between: ▶ starts the AI of today', async () => {
    await days.startAndLeave()
    await days.reopen()
    await app.play(REPORT)
    expect(days.timers()).toEqual(['Report 16 09:00', 'Report 17 09:00'])
    expect(days.prompts()).toEqual([1])
    expect(refused()).toEqual([])
  })

  test('3. on the list of a later day, ▶ is refused for that', async () => {
    await days.startAndLeave()
    await days.nextDay()
    const tomorrow = await app.openView(new Date(2026, 11, 18))
    await app.play(REPORT, tomorrow)
    expect(days.timers()).toEqual(['Report 16 09:00'])
    expect(days.notices()).toEqual(['Cannot start a future task.'])
  })
})

describe('the human task an AI is linked to', () => {
  test('4. ▶ times the human task only, and the notice about its AI comes once', async () => {
    app.humanRoutine('Write', 'tc-write')
    app.linkedRoutine('Report', 'tc-report', 'Write')
    const earlier = await days.startAndLeave('after the reply', WRITE)
    await days.nextDay()
    await app.play(WRITE)
    expect(days.timers()).toEqual(['Report 16 09:00', 'Write 16 09:00', 'Write 17 09:00'])
    expect(app.states()).toEqual({ Report: 'idle', Write: 'running' })
    expect(refused()).toEqual([WRITE_TIMED])
    expect(days.fronted).toEqual([earlier.id])
    expect(days.prompts()).toEqual([1])

    // Told to, the person closes that chat and starts the AI: the pair is one again.
    await days.close(earlier)
    await app.play(REPORT)
    expect(app.states()).toEqual({ Report: 'running', Write: 'running' })
    expect(days.prompts()).toEqual([1, 1])
    await app.stop(WRITE)
    expect(app.states()).toEqual({ Report: 'done', Write: 'done' })
  })
})
