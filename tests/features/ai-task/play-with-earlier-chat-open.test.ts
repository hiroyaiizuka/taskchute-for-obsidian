/**
 * ▶ on today's row of a daily AI task whose chat of an earlier day was left
 * open (LEV-726). The numbers are those of the lines the change is held to.
 */
import { Notice } from 'obsidian'
import { setObsidianLanguage } from '@tests/utils/locale'
import { flush } from './aiRunTurnsHarness'
import { DAY, EarlierChat, HOUR, REPORT, TIMERS, type Left } from './earlierChatHarness'
import { TASKS, type Obsidian } from './renamedNoteHarness'

const WRITE = `${TASKS}/Write.md`
const NOT_STARTED =
  '"Report" was not started. Its chat from an earlier day is still open. If you are done with it, close it with × and press ▶ again.'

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

const files = () => Object.fromEntries([...app.vault.files].map(([path, { text }]) => [path, text]))

describe('▶ today while the chat of an earlier day is open', () => {
  test.each<[Left]>([['after the reply'], ['in the middle of a reply'], ['waiting for a permission']])(
    '1. left %s: nothing is timed or saved, a notice says so, and that chat comes to the front', async (left) => {
      const earlier = await days.startAndLeave(left)
      await days.nextDay()
      const before = { files: files(), prompts: days.prompts(), row: { ...app.row(REPORT) } }
      await app.play(REPORT)

      expect(days.timers()).toEqual(['Report 16 09:00'])
      expect(app.states()).toEqual({ Report: 'idle' })
      expect(days.notices()).toEqual([NOT_STARTED])
      expect(jest.mocked(Notice).mock.calls[0][1]).toBe(10_000)
      expect(days.fronted).toEqual([earlier.id])
      expect(days.prompts()).toEqual(before.prompts)
      expect(days.live().map(({ id }) => id)).toEqual([earlier.id])
      expect(files()).toEqual(before.files)
      expect(app.row(REPORT)).toEqual(before.row)
    })

  test('1. from the list of the day before, still on screen: the same', async () => {
    const earlier = await days.startAndLeave()
    const copy = await app.duplicate(REPORT)
    app.wait(DAY)
    days.forget()
    await app.views[0].startInstance(copy)
    await flush()
    expect(days.timers()).toEqual(['Report 16 09:00'])
    expect(copy.state).toBe('idle')
    expect(days.notices()).toEqual([NOT_STARTED])
    expect(days.fronted).toEqual([earlier.id])
  })

  test('1. with the timers unreadable: the same, by the day the AI started', async () => {
    await days.startAndLeave()
    await days.nextDay()
    app.vault.files.get(TIMERS)!.text = '{'
    await app.play(REPORT)
    expect(app.states()).toEqual({ Report: 'idle' })
    expect(days.notices()).toEqual([NOT_STARTED])
  })

  test('1. cut off by a restart and gone on with today: the same, as its timer is of the day before', async () => {
    await days.startAndLeave()
    await days.reopen()
    const goneOnWith = await days.goOn()
    days.forget()
    await app.play(REPORT)
    expect(days.live().map(({ id }) => id)).toEqual([goneOnWith])
    expect(days.timers()).toEqual(['Report 16 09:00'])
    expect(app.states()).toEqual({ Report: 'idle' })
    expect(days.notices()).toEqual([NOT_STARTED])
    expect(days.fronted).toEqual([goneOnWith])
  })

  test('1. in Japanese', async () => {
    await days.startAndLeave()
    await days.nextDay()
    setObsidianLanguage('ja')
    await app.play(REPORT)
    expect(days.notices()).toEqual([
      '「Report」は始めていません。前の日の会話が開いたままです。終わっていたら × で閉じて、もう一度 ▶ を押してください。',
    ])
  })

  test('2. × on that chat, then ▶: the AI of today starts and is sent its prompt once', async () => {
    const earlier = await days.startAndLeave()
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
    expect(days.notices()).not.toContain(NOT_STARTED)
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
    expect(days.notices()).not.toContain(NOT_STARTED)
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
    expect(days.notices()).not.toContain(NOT_STARTED)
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
    expect(days.notices()).not.toContain(NOT_STARTED)
  })

  test('3. Obsidian closed in between: ▶ starts the AI of today', async () => {
    await days.startAndLeave()
    await days.reopen()
    await app.play(REPORT)
    expect(days.timers()).toEqual(['Report 16 09:00', 'Report 17 09:00'])
    expect(days.prompts()).toEqual([1])
    expect(days.notices()).not.toContain(NOT_STARTED)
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
    expect(days.notices().filter((text) => text === NOT_STARTED)).toHaveLength(1)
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
