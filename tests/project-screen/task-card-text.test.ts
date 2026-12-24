import { cardTime, elapsed, runRecord, spent } from '@/features/project/ui/taskCardText'
import type { TaskCard } from '@/features/project/board/taskBoardModel'
import type { LoggedRun } from '@/features/log/services/ExecutionLogService'

const NOW = new Date(2026, 11, 22, 15, 0)
const run = (date: string, start: string, stop: string): LoggedRun => ({ date, start, stop, completed: true })
const card = (over: Partial<TaskCard>): TaskCard => ({
  isRoutine: false, isToday: false, targetDate: null, handStatus: null, reopenedAt: null, runningSince: null,
  runs: [], run: null, commentCount: 0, column: 'todo',
  task: { path: 'T.md', name: 'T', goalPath: null, goalSource: null, isToday: false, subtasks: [] },
  ...over,
})
const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000).toISOString()

test('a running clock shows hours only once there are any', () => {
  expect(elapsed(ago(25 * 60 + 1), NOW)).toBe('25:01')
  expect(elapsed(ago(3600 + 5 * 60 + 9), NOW)).toBe('1:05:09')
  // Another device's clock can be ahead.
  expect(elapsed(ago(-5), NOW)).toBe('00:00')
})

test('a done card says when it was started, with the day unless it is today', () => {
  expect(cardTime(card({ column: 'done', runs: [run('2026-12-22', '09:05:00', '09:20:00')] }), NOW)).toBe('Started 09:05')
  expect(cardTime(card({ column: 'done', runs: [run('2026-12-18', '09:05:00', '09:20:00')] }), NOW)).toBe('12/18 Started 09:05')
})

test('the time spent goes past midnight', () => {
  expect(spent({ start: '10:10:00', stop: '10:28:00' })).toBe('18 min')
  expect(spent({ start: '23:30:00', stop: '00:35:00' })).toBe('1 h 5 min')
})

test('the record says where a run started and ended, by day', () => {
  const texts = (it: TaskCard) => runRecord(it, NOW).map(({ text }) => text)
  expect(texts(card({ column: 'done', runs: [run('2026-12-21', '23:30:00', '00:35:00')] }))).toEqual([
    'Yesterday 23:30', 'Today 00:35', '1 h 5 min',
  ])
  expect(texts(card({ column: 'running', runningSince: ago(61) }))).toEqual(['Today 14:58', '01:01'])
  expect(texts(card({ column: 'today' }))).toEqual([])
})
