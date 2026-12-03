import { isScheduledFor } from '@/features/goal/GoalTreeData'

describe('isScheduledFor (the goal tree "Today" badge)', () => {
  const today = new Date(2026, 11, 3, 9, 0)
  const key = '2026-12-03'

  test('a task with a date is on that date only', () => {
    expect(isScheduledFor({ target_date: key }, key, today.getTime())).toBe(true)
    expect(isScheduledFor({ target_date: '2026-12-04' }, key, today.getTime())).toBe(false)
  })

  test('a one-off task without a date is on the day its note was made, as in the task list', () => {
    expect(isScheduledFor({ tags: ['task'] }, key, today.getTime())).toBe(true)
    expect(isScheduledFor({ tags: ['task'] }, key, new Date(2026, 11, 2, 23, 0).getTime())).toBe(false)
    expect(isScheduledFor(undefined, key, today.getTime())).toBe(true)
    expect(isScheduledFor({ tags: ['task'] }, key, undefined)).toBe(false)
  })

  test('a routine turned off and moved to a day is on that day, as in the task list', () => {
    const off = { isRoutine: true, routine_enabled: false, routine_type: 'daily', routine_interval: 1 }
    expect(isScheduledFor({ ...off, target_date: key }, key)).toBe(true)
    expect(isScheduledFor({ ...off, target_date: '2026-12-04' }, key)).toBe(false)
    expect(isScheduledFor({ ...off, routine_disabled_without_target_date: true }, key)).toBe(false)
  })
})
