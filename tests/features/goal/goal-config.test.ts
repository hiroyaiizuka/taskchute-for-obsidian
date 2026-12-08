import { getGoalFolderPath, isGoalFeatureEnabled, readGoalFields } from '@/features/goal/GoalConfig'

describe('GoalConfig', () => {
  test('reads parent, status, due and order', () => {
    expect(
      readGoalFields({ parent_goal: '[[講座ローンチ]]', status: 'in-progress', due: '2026-12-23', order: 2 }),
    ).toEqual({
      parentLink: '講座ローンチ',
      status: 'in-progress',
      due: '2026-12-23',
      order: 2,
    })
    expect(readGoalFields({ order: '3' }).order).toBe(3)
  })

  test.each([
    [undefined],
    [null],
    [{}],
    [{ parent_goal: 3, status: ['x'], due: 'tomorrow' }],
    [{ parent_goal: '[[]]', status: 'weird', due: 20261223 }],
    [{ parent_goal: { a: 1 }, status: null, due: '2026-1-2', order: 'first' }],
  ])('a malformed frontmatter reads as "not set": %p', (frontmatter) => {
    expect(readGoalFields(frontmatter as Record<string, unknown>)).toEqual({
      parentLink: null,
      status: 'todo',
      due: null,
      order: null,
    })
  })

  test('status spellings like the project board', () => {
    expect(readGoalFields({ status: 'In Progress' }).status).toBe('in-progress')
    expect(readGoalFields({ status: 'in_progress' }).status).toBe('in-progress')
    expect(readGoalFields({ status: 'completed' }).status).toBe('done')
  })

  test('an unquoted YAML date is read too', () => {
    expect(readGoalFields({ due: new Date('2026-12-23T00:00:00Z') }).due).toBe('2026-12-23')
  })

  test('a day the calendar does not have is no due date', () => {
    expect(readGoalFields({ due: '2026-02-31' }).due).toBeNull()
    expect(readGoalFields({ due: '2026-13-01' }).due).toBeNull()
    expect(readGoalFields({ due: '2027-02-29' }).due).toBeNull()
    expect(readGoalFields({ due: '2028-02-29' }).due).toBe('2028-02-29')
  })

  test('off unless turned on; the folder can be unset', () => {
    expect(isGoalFeatureEnabled({})).toBe(false)
    expect(isGoalFeatureEnabled({ goalFeatureEnabled: true })).toBe(true)
    expect(getGoalFolderPath({ goalsFolder: null })).toBeNull()
    expect(getGoalFolderPath({ goalsFolder: '  ' })).toBeNull()
    expect(getGoalFolderPath({ goalsFolder: 'Goals' })).toBe('Goals')
  })
})
