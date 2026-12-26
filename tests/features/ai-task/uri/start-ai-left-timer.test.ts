/**
 * What `start-ai` answers for a task whose timer of today is on (LEV-706):
 * `aiRunning: false` only when it is certain that its AI is over.
 */
import { AiRequestHandler } from '@/features/ai-task/uri/AiRequestHandler'
import { createAiRequestHost } from '@/features/ai-task/uri/aiRequestHost'
import { flush } from '../aiRunTurnsHarness'
import { EarlierChat, REPORT, TIMERS } from '../earlierChatHarness'
import { TASKS } from '../renamedNoteHarness'

let days: EarlierChat

beforeEach(() => {
  days = new EarlierChat()
  days.app.aiTask('Report', 'tc-report', days.daily())
})

afterEach(() => days.end())

async function startAi() {
  const host = { ...createAiRequestHost(days.app.plugin, days.views), unavailableReason: () => null }
  const answer = await new AiRequestHandler(host).handle({ requestId: 'request-1', op: 'start-ai', taskId: 'tc-report' })
  expect(answer).toMatchObject({ ok: true, reason: 'already_running', task: { taskId: 'tc-report' } })
  return answer!
}

/** Asks at every step from now on until the AI is there, and once more. */
async function askUntilAtWork() {
  const asked: Array<ReturnType<typeof startAi>> = []
  for (let step = 1; days.live().length === 0 && step < 2000; step += 1) {
    asked.push(startAi())
    await (step % 20 === 0 ? new Promise((resolve) => setTimeout(resolve, 0)) : undefined)
  }
  expect(days.live()).toHaveLength(1)
  return Promise.all([...asked, startAi()])
}

/** The same, from the moment that timer is saved: before the one of today is, asking starts the AI. */
function askOnceTimed(timer: string) {
  const { adapter } = days.app.vault
  const { write } = adapter
  return new Promise<Awaited<ReturnType<typeof askUntilAtWork>>>((resolve) => {
    adapter.write = async (path, text) => {
      await write(path, text)
      if (path !== TIMERS || !days.timers().includes(timer)) return
      adapter.write = write
      resolve(askUntilAtWork())
    }
  })
}

test('Obsidian was closed and opened with the timer on: the AI does not run', async () => {
  await days.startAndLeave()
  await days.reopen(10)
  expect(await startAi()).toMatchObject({ aiRunning: false, runs: [] })
  expect(days.timers()).toEqual(['Report 16 09:00'])
})

describe('it is not said', () => {
  test('while the AI runs', async () => {
    await days.startAndLeave()
    const answer = await startAi()
    expect(answer.runs).toHaveLength(1)
    expect(answer).not.toHaveProperty('aiRunning')
  })

  test.each(['Continue', 'a message'])('at any step while %s goes on with the chat that was cut off', async (how) => {
    await days.startAndLeave()
    await days.reopen(10)
    expect(await startAi()).toHaveProperty('aiRunning', false)
    const goesOn = days.goOn().then(async () => {
      if (how === 'a message') days.chat().send({ text: 'And the rest?', attachments: [] })
      await flush()
    })
    const answers = await askUntilAtWork()
    await goesOn
    expect(answers.length).toBeGreaterThan(20)
    for (const answer of [...answers, await startAi()]) expect(answer).not.toHaveProperty('aiRunning')
  })

  test.each(['▶', 'its start time'])('at any step while %s starts today’s AI beside a timer that was left the day before', async (how) => {
    days.app.aiTask('Report', 'tc-report', days.daily({ scheduled_time: '08:30' }))
    await days.startAndLeave('in the middle of a reply')
    await days.reopen()
    const asked = askOnceTimed('Report 17 09:00')
    if (how === '▶') await days.app.play(REPORT)
    else await days.check()
    const answers = await asked
    expect(days.timers()).toEqual(['Report 16 09:00', 'Report 17 09:00'])
    expect(answers.length).toBeGreaterThan(5)
    for (const answer of answers) expect(answer).not.toHaveProperty('aiRunning')
  })

  test.each(['▶', 'its start time'])('at any step while %s starts the AI of a copy of the note, which has the same taskId', async (how) => {
    await days.startAndLeave()
    days.app.aiTask('Copy', 'tc-report', days.daily({ scheduled_time: '08:30' }))
    await days.reopen(10)
    const asked = askOnceTimed('Copy 16 09:10')
    if (how === '▶') await days.app.play(`${TASKS}/Copy.md`)
    else await days.check()
    const answers = await asked
    expect(days.timers()).toEqual(['Copy 16 09:10', 'Report 16 09:00'])
    expect(answers.length).toBeGreaterThan(5)
    for (const answer of answers) expect(answer).not.toHaveProperty('aiRunning')
  })

  test('at any step while another row of the task is on its way to start', async () => {
    await days.startAndLeave()
    await days.reopen(10)
    const copy = await days.app.duplicate(REPORT)
    const starts = days.app.views[0].startInstance(copy)
    const answers = await askUntilAtWork()
    await starts
    await flush()
    expect(answers.length).toBeGreaterThan(20)
    for (const answer of answers) expect(answer).not.toHaveProperty('aiRunning')
  })

  test('for a timer that another device started in the same row while Obsidian was closed', async () => {
    await days.startAndLeave()
    const [timer] = days.app.timers()
    const again = new Date(Date.parse(timer.startTime) + 5 * 60_000).toISOString()
    days.app.vault.put(TIMERS, JSON.stringify([{ ...timer, startTime: again }]))
    await days.reopen(10)
    expect(days.timers()).toEqual(['Report 16 09:05'])
    expect(await startAi()).not.toHaveProperty('aiRunning')
  })

  test('for a timer that no run here is known of', async () => {
    await days.app.openView()
    await days.app.startElsewhere(REPORT)
    expect(await startAi()).not.toHaveProperty('aiRunning')
  })
})
