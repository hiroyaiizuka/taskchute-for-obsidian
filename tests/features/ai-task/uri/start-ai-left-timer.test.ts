/**
 * What `start-ai` answers for a task whose timer of today is on (LEV-706):
 * `aiRunning: false` only when it is certain that its AI is over.
 */
import { AiRequestHandler } from '@/features/ai-task/uri/AiRequestHandler'
import { createAiRequestHost } from '@/features/ai-task/uri/aiRequestHost'
import { flush } from '../aiRunTurnsHarness'
import { EarlierChat, REPORT, TIMERS } from '../earlierChatHarness'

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

  test('while the chat that was cut off is on its way to go on', async () => {
    await days.startAndLeave()
    await days.reopen(10)
    const goesOn = days.goOn()
    const answers = []
    for (let look = 0; look < 40 && days.live().length === 0; look += 1) answers.push(await startAi())
    await goesOn
    answers.push(await startAi())
    expect(answers.length).toBeGreaterThan(1)
    for (const answer of answers) expect(answer).not.toHaveProperty('aiRunning')
  })

  test('while another row of the task is on its way to start', async () => {
    await days.startAndLeave()
    await days.reopen(10)
    const copy = await days.app.duplicate(REPORT)
    const starts = days.app.views[0].startInstance(copy)
    const answer = await startAi()
    await starts
    await flush()
    expect(answer).not.toHaveProperty('aiRunning')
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
