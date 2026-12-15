import { columnFor } from '@/features/command-center/ProjectWorkspace'

describe('columnFor (LEV-424)', () => {
  test('state first, then whether the task is on today', () => {
    expect(columnFor({ path: 'a', isToday: true }, 'done')).toBe('done')
    expect(columnFor({ path: 'a', isToday: false }, 'in-progress')).toBe('doing')
    expect(columnFor({ path: 'a', isToday: true }, 'todo')).toBe('today')
    expect(columnFor({ path: 'a', isToday: false }, 'todo')).toBe('unscheduled')
  })
})
