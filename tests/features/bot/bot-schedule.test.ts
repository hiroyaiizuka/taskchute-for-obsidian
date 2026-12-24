import { DEFAULT_BOT_SCHEDULE, lastTime, nextTime } from '@/features/bot/botSchedule'
import { readJobChanges } from '@/features/bot/botJobChange'
import { originalJobs } from '@/features/bot/botJobs'
import { runsOfDay } from '@/features/bot/botRuns'
import { jobText, runText, scheduleText } from '@/features/bot/ui/botText'
import type { BotRun } from '@/features/bot/botTypes'

const { patrol, meeting } = DEFAULT_BOT_SCHEDULE
const jobs = originalJobs()
// A Tuesday.
const NOW = new Date(2026, 11, 22, 12, 30)

const run = (over: Partial<BotRun>): BotRun => ({
  runId: 'r',
  kind: 'patrol',
  name: null,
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
    expect(jobText({ ...patrol, problem: null }, NOW)).toBe('Weekdays 8, 12, 16, 20:00 · next Today 16:00')
    expect(jobText({ ...meeting, on: false, problem: null }, NOW)).toBe('Monday 9:00 · Off')
    expect(scheduleText({ days: [0, 1, 2, 3, 4, 5, 6], times: ['09:30'] })).toBe('Every morning 9:30')
    expect(scheduleText({ days: [0, 3], times: ['09:00'] })).toBe('Wed, Sun 9:00')
  })
})

describe('a change an AI offers', () => {
  test('changes only what it has, in order and each once', () => {
    const [change] = readJobChanges({ patrol: { days: [3, 1, 3], times: ['17:00', '9:00'] } }, jobs) ?? []
    expect(change.before).toMatchObject(patrol)
    expect(change.after).toEqual({ name: jobs[0].name, prompt: jobs[0].prompt, on: true, days: [1, 3], times: ['09:00', '17:00'] })
    expect(readJobChanges({ meeting: { ...meeting } }, jobs)).toEqual([])
  })

  test('deletes a job, gives one another task, and makes a new one', () => {
    const made = { name: 'Friday review', task: 'Write what was done this week.', days: [5], times: ['17:00'] }
    const changes = readJobChanges({ memory: { delete: true }, meeting: { task: 'Ask what comes first.' }, new: [made] }, jobs)
    expect(changes?.map(({ id, after }) => [id, after?.prompt])).toEqual([
      ['memory', undefined],
      ['meeting', 'Ask what comes first.'],
      [null, 'Write what was done this week.'],
    ])
    expect(changes?.[2].after).toMatchObject({ name: 'Friday review', on: true })
  })

  test.each([
    ['no job', {}],
    ['a job there is not', { evening: { on: false } }],
    ['a day there is not', { patrol: { days: [7] } }],
    ['a time there is not', { patrol: { times: ['25:00'] } }],
    ['no time', { patrol: { times: [] } }],
    ['a new one without a task', { new: [{ name: 'Evening', days: [1], times: ['18:00'] }] }],
    ['one of two jobs broken', { patrol, meeting: { on: 'yes' } }],
  ])('is not taken with %s', (_what, value) => {
    expect(readJobChanges(value, jobs)).toBeNull()
  })
})

describe('what came of a run', () => {
  test('in words', () => {
    expect(runText(run({ cards: 2 }), NOW)).toBe('Today 8:00 Patrol · waiting for you 2')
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
