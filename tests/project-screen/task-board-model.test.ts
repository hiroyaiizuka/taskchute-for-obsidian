import {
  cardsIn,
  columnOf,
  passesDoneFilter,
  type TaskCard,
  type TaskCardFacts,
} from '@/features/project/board/taskBoardModel'
import type { LoggedRun } from '@/features/log/services/ExecutionLogService'

const TODAY = '2026-12-22'

const run = (date: string, start = '09:00:00', stop = '09:30:00', completed = true): LoggedRun => ({ date, start, stop, completed })

const facts = (over: Partial<TaskCardFacts> = {}): TaskCardFacts => ({
  isRoutine: false,
  isToday: false,
  targetDate: null,
  handStatus: null,
  reopenedAt: null,
  runningSince: null,
  runs: [],
  ...over,
})

/** `reopened_at` is written as an instant; the runs are on the local clock. */
const at = (local: string) => new Date(local).toISOString()

describe('columnOf', () => {
  const cases: Array<[string, Partial<TaskCardFacts>, ReturnType<typeof columnOf>]> = [
    ['a task never run and not on today\'s list', {}, 'todo'],
    ['one set for a later day', { targetDate: '2026-12-25' }, 'todo'],
    ['one on today\'s list', { isToday: true, targetDate: TODAY }, 'today'],
    ['one with a timer, whatever else is said of it', { runningSince: 'x', handStatus: 'done', runs: [run(TODAY)] }, 'running'],
    ['one run today', { isToday: true, runs: [run(TODAY)] }, 'done'],
    ['one run on an earlier day', { targetDate: '2026-12-20', runs: [run('2026-12-20')] }, 'done'],
    ['one run earlier and given a later day', { targetDate: '2026-12-25', runs: [run('2026-12-20')] }, 'todo'],
    ['one run earlier and put on today again', { isToday: true, targetDate: TODAY, runs: [run('2026-12-20')] }, 'today'],
    ['one whose run was never finished', { runs: [run('2026-12-20', '09:00:00', '', false)] }, 'todo'],
    ['one marked done by hand', { handStatus: 'done', isToday: true }, 'done'],
    ['one marked not started by hand after a run', { handStatus: 'todo', runs: [run('2026-12-20')] }, 'todo'],
    ['one marked in progress by hand after a run', { handStatus: 'in-progress', runs: [run('2026-12-20')] }, 'todo'],
    ['one put back after its run', { runs: [run('2026-12-20')], reopenedAt: at('2026-12-21T10:00:00') }, 'todo'],
    [
      'one put back and then run again',
      { runs: [run('2026-12-20'), run('2026-12-21', '11:00:00', '11:30:00')], reopenedAt: at('2026-12-21T10:00:00') },
      'done',
    ],
    ['a run past midnight still counts when it was put back before it ended', {
      runs: [run('2026-12-20', '23:30:00', '00:30:00')], reopenedAt: at('2026-12-21T00:10:00'),
    }, 'done'],
    ['a routine run on an earlier day', { isRoutine: true, runs: [run('2026-12-21')] }, 'todo'],
    ['a routine due today', { isRoutine: true, isToday: true, runs: [run('2026-12-21')] }, 'today'],
    ['a routine run today', { isRoutine: true, isToday: true, runs: [run(TODAY)] }, 'done'],
  ]
  test.each(cases)('%s', (_name, over, column) => {
    expect(columnOf(facts(over), TODAY)).toBe(column)
  })
})

test('the done filter goes by the day of the last run', () => {
  const shown = (over: Partial<TaskCardFacts>) =>
    (['today', 'week', 'all'] as const).filter((filter) => passesDoneFilter(facts(over), filter, TODAY))
  expect(shown({ runs: [run(TODAY)] })).toEqual(['today', 'week', 'all'])
  expect(shown({ runs: [run('2026-12-16')] })).toEqual(['week', 'all'])
  expect(shown({ runs: [run('2026-12-15')] })).toEqual(['all'])
  expect(shown({ handStatus: 'done' })).toEqual(['all'])
})

test('running cards go oldest first, done ones newest first, the others keep the project\'s order', () => {
  const card = (name: string, column: TaskCard['column'], over: Partial<TaskCardFacts> = {}): TaskCard => ({
    ...facts(over),
    run: null,
    commentCount: 0,
    column,
    task: { path: name, name, goalPath: null, goalSource: null, isToday: false, subtasks: [] },
  })
  const cards = [
    card('b', 'todo'),
    card('a', 'todo'),
    card('late', 'running', { runningSince: '2026-12-22T03:00:00.000Z' }),
    card('early', 'running', { runningSince: '2026-12-22T01:00:00.000Z' }),
    card('old', 'done', { runs: [run('2026-12-20')] }),
    card('new', 'done', { runs: [run(TODAY)] }),
  ]
  const names = (column: TaskCard['column']) => cardsIn(cards, column).map((each) => each.task.name)
  expect(names('todo')).toEqual(['b', 'a'])
  expect(names('running')).toEqual(['early', 'late'])
  expect(names('done')).toEqual(['new', 'old'])
})
