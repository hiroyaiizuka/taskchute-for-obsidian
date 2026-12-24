import { DEFAULT_BOT_SCHEDULE, lastTime, nextTime, readScheduleChange } from '@/features/bot/botSchedule'
import { runsOfDay } from '@/features/bot/botRuns'
import { jobText, runText, scheduleText } from '@/features/bot/ui/botText'
import type { BotRun } from '@/features/bot/botTypes'

const { patrol, meeting } = DEFAULT_BOT_SCHEDULE
// A Tuesday.
const NOW = new Date(2026, 11, 22, 12, 30)

const run = (over: Partial<BotRun>): BotRun => ({
  runId: 'r',
  kind: 'patrol',
  status: 'done',
  startedAt: new Date(2026, 11, 22, 8).toISOString(),
  endedAt: null,
  cards: 0,
  suggestions: 0,
  skipped: null,
  text: '',
  ...over,
})

describe('when a job runs', () => {
  test('the next and the last time, over the days it does not run', () => {
    expect(nextTime(patrol, NOW)).toEqual(new Date(2026, 11, 22, 16))
    expect(lastTime(patrol, NOW)).toEqual(new Date(2026, 11, 22, 12))
    const friday = new Date(2026, 11, 25, 21)
    expect(nextTime(patrol, friday)).toEqual(new Date(2026, 11, 28, 8))
    const monday = new Date(2026, 11, 28, 7)
    expect(lastTime(patrol, monday)).toEqual(new Date(2026, 11, 25, 20))
  })

  test('once a week, its own time on that day is the last one and not the next', () => {
    const at = new Date(2026, 11, 21, 9)
    expect(lastTime(meeting, at)).toEqual(at)
    expect(nextTime(meeting, at)).toEqual(new Date(2026, 11, 28, 9))
  })

  test('in words', () => {
    expect(jobText(patrol, NOW)).toBe('Weekdays 8, 12, 16, 20:00 · next Today 16:00')
    expect(jobText({ ...meeting, on: false }, NOW)).toBe('Monday 9:00 · Off')
    expect(scheduleText({ days: [0, 1, 2, 3, 4, 5, 6], times: ['09:30'] })).toBe('Every morning 9:30')
    expect(scheduleText({ days: [0, 3], times: ['09:00'] })).toBe('Wed, Sun 9:00')
  })
})

describe('a change an AI offers', () => {
  test('changes only the jobs it has, in order and each once', () => {
    expect(readScheduleChange({ patrol: { on: true, days: [3, 1, 3], times: ['17:00', '9:00'] } }, DEFAULT_BOT_SCHEDULE)).toEqual({
      ...DEFAULT_BOT_SCHEDULE,
      patrol: { on: true, days: [1, 3], times: ['09:00', '17:00'] },
    })
  })

  test.each([
    ['no job', {}],
    ['a day there is not', { patrol: { on: true, days: [7], times: ['09:00'] } }],
    ['a time there is not', { patrol: { on: true, days: [1], times: ['25:00'] } }],
    ['no time', { patrol: { on: true, days: [1], times: [] } }],
    ['one of two jobs broken', { patrol: patrol, meeting: { on: 'yes', days: [1], times: ['09:00'] } }],
  ])('is not taken with %s', (_what, value) => {
    expect(readScheduleChange(value, DEFAULT_BOT_SCHEDULE)).toBeNull()
  })
})

describe('what came of a run', () => {
  test('in words', () => {
    expect(runText(run({ cards: 2 }), NOW)).toBe('Today 8:00 Patrol · 7 things checked · waiting for you 2')
    expect(runText(run({ status: 'skipped', skipped: 'closed', startedAt: new Date(2026, 11, 21, 16).toISOString() }), NOW)).toBe(
      'Yesterday 16:00 Patrol · Did not run, Obsidian was closed',
    )
    expect(runText(run({ status: 'skipped', skipped: 'quota' }), NOW)).toBe('Today 8:00 Patrol · Did not run, nothing was left of the AI’s plan')
  })

  test('only runs of today that ran count against the limit', () => {
    const yesterday = new Date(2026, 11, 21, 8).toISOString()
    expect(runsOfDay([run({}), run({ status: 'failed' }), run({ status: 'skipped' }), run({ startedAt: yesterday })], NOW)).toBe(2)
  })
})
